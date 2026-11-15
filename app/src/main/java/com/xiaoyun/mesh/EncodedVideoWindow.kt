package com.xiaoyun.mesh
import android.media.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.io.File
import org.json.*
/** Bounded original H264/AAC samples. MP4 edit lists hide decoder preroll without re-encoding or reducing FPS. */
class EncodedVideoWindow(val node:MeshNode,val source:String){
 private data class Sample(val audio:Boolean,val bytes:ByteArray,val pts:Long,val flags:Int,val at:Long)
 private val samples=java.util.ArrayDeque<Sample>();private var bytes=0L
 @Synchronized fun clear(){samples.clear();bytes=0}
 @Synchronized fun add(audio:Boolean,data:ByteArray,pts:Long,flags:Int,wallTime:Long?=null){val at=wallTime?:System.currentTimeMillis()+(pts-System.nanoTime()/1000)/1000;samples.add(Sample(audio,data.copyOf(),pts,flags,at));bytes+=data.size;while(samples.isNotEmpty()&&(at-samples.first.at>12000||bytes>6*1024*1024)){bytes-=samples.removeFirst().bytes.size}}
 @Synchronized fun clip(from:Long,to:Long,video:MediaFormat?,audio:MediaFormat?,rotation:Int):JSONObject{
  require(to>from&&to-from<=4000){"视频片段应不超过4秒"};require(video!=null){"视频编码格式尚未就绪"}
  val first=samples.lastOrNull{!it.audio&&it.at<=from&&it.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME!=0}?:throw Exception("触发点之前缺少视频关键帧，等待下一片段")
  require(from-first.at<=3500){"视频关键帧过旧"};require(samples.any{!it.audio&&it.at>=to-300}){"视频编码尚未覆盖完整片段"}
  val file=File(node.app.cacheDir,"analysis-${java.util.UUID.randomUUID()}.mp4");val writer=MediaMuxer(file.path,MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);val vt=writer.addTrack(video);val hasAudio=audio!=null&&samples.any{it.audio&&it.at in from..to};val au=if(hasAudio)writer.addTrack(audio!!)else -1;writer.setOrientationHint(rotation);writer.start()
  try{val last=HashMap<Boolean,Long>();for(s in samples){if(s.pts<first.pts||s.at>to||s.audio&&!hasAudio)continue;val pts=s.pts-first.pts;if(s.audio&&pts<=(last[true]?:-1L))continue;val info=MediaCodec.BufferInfo();info.set(0,s.bytes.size,pts,s.flags);writer.writeSampleData(if(s.audio)au else vt,ByteBuffer.wrap(s.bytes),info);last[s.audio]=pts};writer.stop()}finally{writer.release()}
  try{val clipped=Mp4WindowEdit.apply(file.readBytes(),from-first.at,to-from);require(clipped.size<2500000){"原始视频片段超过组网传输预算"};return JSONObject().put("data",android.util.Base64.encodeToString(clipped,android.util.Base64.NO_WRAP)).put("format","mp4").put("started_ms",from).put("ended_ms",to).put("decoder_preroll_ms",from-first.at).put("audio_present",hasAudio).put("original_encoded_frames",true)}finally{file.delete()}
 }
}
object Mp4WindowEdit{
 private data class Atom(val name:String,val data:ByteArray,val wide:Boolean=false)
 private fun atoms(b:ByteArray):List<Atom>{var p=0;val out=ArrayList<Atom>();while(p+8<=b.size){val size=ByteBuffer.wrap(b,p,4).int;val wide=size==1;val header=if(wide)16 else 8;require(p+header<=b.size);val n=when(size){0->(b.size-p).toLong();1->ByteBuffer.wrap(b,p+8,8).long;else->size.toLong()};require(n>=header&&n<=b.size-p){"MP4盒结构无效，offset=$p size=$n"};out.add(Atom(String(b,p+4,4,Charsets.US_ASCII),b.copyOfRange(p+header,p+n.toInt()),wide));p+=n.toInt()};require(p==b.size);return out}
 private fun box(a:Atom):ByteArray{val header=if(a.wide)16 else 8;val b=ByteBuffer.allocate(a.data.size+header);b.putInt(if(a.wide)1 else a.data.size+header).put(a.name.toByteArray(Charsets.US_ASCII));if(a.wide)b.putLong((a.data.size+header).toLong());return b.put(a.data).array()}
 private fun bytes(a:List<Atom>)=a.fold(ByteArray(0)){all,x->all+box(x)}
 private fun shift(data:ByteArray,delta:Int):ByteArray=bytes(atoms(data).map{a->if(a.name in listOf("trak","mdia","minf","stbl"))a.copy(data=shift(a.data,delta))else if(a.name in listOf("stco","co64")){val b=a.data.copyOf();val v=ByteBuffer.wrap(b);val count=v.getInt(4);for(i in 0 until count){val at=8+i*(if(a.name=="co64")8 else 4);if(a.name=="co64")v.putLong(at,v.getLong(at)+delta)else v.putInt(at,(v.getInt(at).toLong().and(0xffffffffL)+delta).toInt())};a.copy(data=b)}else a})
 private data class Timing(val scale:Long,val duration:Long)
 private data class Edit(val duration:Long,val mediaTime:Long)

 private fun timing(atom:Atom):Timing{
  val data=ByteBuffer.wrap(atom.data)
  val wide=data.get(0).toInt()==1
  val offset=if(wide)20 else 12
  val scale=data.getInt(offset).toLong()
  require(scale>0)
  val duration=if(wide)data.getLong(offset+4)else data.getInt(offset+4).toLong() and 0xffffffffL
  return Timing(scale,duration)
 }

 private fun withDuration(atom:Atom,duration:Long,offset:Int,wideOffset:Int):Atom{
  val data=ByteBuffer.wrap(atom.data.copyOf())
  if(data.get(0).toInt()==1)data.putLong(wideOffset,duration)else data.putInt(offset,duration.toInt())
  return atom.copy(data=data.array())
 }

 private fun trackEdits(track:List<Atom>,media:Timing,movieScale:Long):List<Edit>{
  val list=track.firstOrNull{it.name=="edts"}?.let{atoms(it.data).firstOrNull{box->box.name=="elst"}}
   ?:return listOf(Edit(media.duration*movieScale/media.scale,0))
  val data=ByteBuffer.wrap(list.data)
  val version=data.getInt() ushr 24
  require(version in 0..1)
  val wide=version==1
  val count=data.getInt()
  require(count in 0..(data.remaining()/(if(wide)20 else 12)))
  return List(count){
   val duration=if(wide)data.getLong()else data.getInt().toLong() and 0xffffffffL
   val mediaTime=if(wide)data.getLong()else data.getInt().toLong()
   require(duration>=0&&mediaTime>=-1&&data.getInt()==0x00010000){"MP4音画时间映射不受支持"}
   Edit(duration,mediaTime)
  }
 }

 private fun cutEdits(original:List<Edit>,from:Long,duration:Long,movieScale:Long,mediaScale:Long):List<Edit>{
  val until=from+duration
  var moviePosition=0L
  val result=mutableListOf<Edit>()
  for(edit in original){
   val end=moviePosition+edit.duration
   val left=maxOf(from,moviePosition)
   val right=minOf(until,end)
   if(right>left){
    val mediaTime=if(edit.mediaTime<0)-1L else edit.mediaTime+(left-moviePosition)*mediaScale/movieScale
    result.add(Edit(right-left,mediaTime))
   }
   moviePosition=end
   if(moviePosition>=until)break
  }
  val uncovered=duration-result.sumOf{it.duration}
  if(uncovered>0)result.add(Edit(uncovered,-1))
  return result
 }

 private fun editBox(edits:List<Edit>):Atom{
  val wide=edits.any{it.duration>0xffffffffL||it.mediaTime>Int.MAX_VALUE}
  val output=ByteBuffer.allocate(8+edits.size*(if(wide)20 else 12))
   .putInt(if(wide)0x01000000 else 0).putInt(edits.size)
  for(edit in edits){
   if(wide)output.putLong(edit.duration).putLong(edit.mediaTime)
   else output.putInt(edit.duration.toInt()).putInt(edit.mediaTime.toInt())
   output.putInt(0x00010000)
  }
  return Atom("edts",box(Atom("elst",output.array())))
 }

 fun apply(input:ByteArray,skipMs:Long,durationMs:Long):ByteArray{
  require(skipMs>=0&&durationMs>0)
  val root=atoms(input)
  val movieIndex=root.indexOfFirst{it.name=="moov"}
  val dataIndex=root.indexOfFirst{it.name=="mdat"}
  require(movieIndex>=0&&dataIndex>=0)
  val movie=root[movieIndex]
  val children=atoms(movie.data)
  val movieScale=timing(children.first{it.name=="mvhd"}).scale
  val from=skipMs*movieScale/1000
  val duration=durationMs*movieScale/1000
  val adjusted=children.map{child->
   when(child.name){
    "mvhd"->withDuration(child,duration,16,24)
    "trak"->{
     val track=atoms(child.data)
     val media=atoms(track.first{it.name=="mdia"}.data)
     val mediaTiming=timing(media.first{it.name=="mdhd"})
     val edits=cutEdits(trackEdits(track,mediaTiming,movieScale),from,duration,movieScale,mediaTiming.scale)
     val retained=track.filter{it.name!="edts"}.map{if(it.name=="tkhd")withDuration(it,duration,20,28)else it}
     child.copy(data=bytes(retained+editBox(edits)))
    }
    else->child
   }
  }
  val edited=movie.copy(data=bytes(adjusted))
  val delta=box(edited).size-box(movie).size
  return bytes(root.mapIndexed{i,atom->
   if(i!=movieIndex)atom else if(movieIndex<dataIndex&&delta!=0)edited.copy(data=shift(edited.data,delta))else edited
  })
 }
}
