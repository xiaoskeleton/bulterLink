package com.xiaoyun.mesh

import android.media.MediaExtractor
import android.media.MediaFormat
import org.json.JSONObject
import java.nio.ByteBuffer

object HistoricalVideo {
 private const val MAX_GAP_MS=250L
 private data class Track(val index:Int,val format:MediaFormat)
 private fun formatValue(format:MediaFormat,key:String)=if(format.containsKey(key))format.getInteger(key)else 0
 private fun rotation(format:MediaFormat)=formatValue(format,MediaFormat.KEY_ROTATION)

 private fun compatible(a:Track?,b:Track?,keys:List<String>):Boolean {
  if(a==null||b==null)return a==null&&b==null
  val x=a.format;val y=b.format
  return x.getString(MediaFormat.KEY_MIME)==y.getString(MediaFormat.KEY_MIME)&&keys.all{formatValue(x,it)==formatValue(y,it)}&&
   listOf("csd-0","csd-1").all{key->x.getByteBuffer(key)?.duplicate()==y.getByteBuffer(key)?.duplicate()}
 }

 internal fun chain(segments:List<JSONObject>,from:Long,to:Long):List<JSONObject> {
  val start=segments.filter{it.getLong("started_ms")<=from&&it.getLong("ended_ms")>=from}.maxByOrNull{it.getLong("ended_ms")}
   ?:error("原始录像分段未覆盖事件开始")
  val selected=mutableListOf(start)
  var covered=start.getLong("ended_ms")
  while(covered<to){
   val next=segments.filter{it.getLong("started_ms") in covered-MAX_GAP_MS..covered+MAX_GAP_MS&&it.getLong("ended_ms")>covered}
    .maxByOrNull{it.getLong("ended_ms")}?:error("事件范围内原始录像中断，无法连续回查")
   selected.add(next)
   covered=next.getLong("ended_ms")
  }
  return selected
 }

 fun clip(node:MeshNode,source:String,from:Long,to:Long,segments:List<JSONObject>):JSONObject {
  val selected=chain(segments,from,to)
  val window=EncodedVideoWindow(node,source)
  val buffer=ByteBuffer.allocate(1024*1024)
  var video:Track?=null
  var audio:Track?=null
  var lastVideo=Long.MIN_VALUE
  var lastAudio=Long.MIN_VALUE
  for((part,segment) in selected.withIndex()){
   val start=segment.getLong("started_ms")
   val nextStart=selected.getOrNull(part+1)?.getLong("started_ms")
   val upper=minOf(to+300,nextStart?.minus(1)?:Long.MAX_VALUE)
   val file=node.capture.recordings.file(segment.getString("file"))
   val extractor=MediaExtractor()
   try {
    extractor.setDataSource(file.path)
    var v:Track?=null
    var a:Track?=null
    for(i in 0 until extractor.trackCount){
     val format=extractor.getTrackFormat(i)
     val mime=format.getString(MediaFormat.KEY_MIME).orEmpty()
     if(v==null&&mime.startsWith("video/"))v=Track(i,format)
     if(a==null&&mime.startsWith("audio/"))a=Track(i,format)
    }
    require(v!=null){"录像中无视频轨"}
    if(part==0){video=v;audio=a}else{
     require(compatible(video,v,listOf(MediaFormat.KEY_WIDTH,MediaFormat.KEY_HEIGHT,MediaFormat.KEY_ROTATION))&&
      compatible(audio,a,listOf(MediaFormat.KEY_CHANNEL_COUNT,MediaFormat.KEY_SAMPLE_RATE))){"录像跨段时编码格式或音轨已改变，无法连续回查"}
    }
    extractor.selectTrack(v.index)
    if(a!=null)extractor.selectTrack(a.index)
    if(part==0)extractor.seekTo((from-start)*1000,MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
    val previousVideo=lastVideo
    val previousAudio=lastAudio
    var firstVideoInPart=true
    while(extractor.sampleTrackIndex>=0){
     val pts=extractor.sampleTime
     val at=start+pts/1000
     if(at>upper+300)break
     if(pts<0||at>upper){
      if(!extractor.advance())break
      continue
     }
     val isAudio=extractor.sampleTrackIndex==a?.index
     if(at>(if(isAudio)previousAudio else previousVideo)){
      if(!isAudio&&firstVideoInPart){
       if(part>0){
        require(at-previousVideo<=MAX_GAP_MS+70){"事件范围内原始录像帧有断点"}
        require(extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC!=0){"录像分段边界缺少关键帧"}
       }
       firstVideoInPart=false
      }
      buffer.clear()
      val size=extractor.readSampleData(buffer,0)
      if(size<0)break
      require(size<=buffer.capacity()){"原始编码样本超过提取预算"}
      val data=ByteArray(size)
      buffer.position(0);buffer.get(data)
      val commonPts=(start-from)*1000+pts
      window.add(isAudio,data,commonPts,extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC,at)
      if(isAudio)lastAudio=maxOf(lastAudio,at)else lastVideo=maxOf(lastVideo,at)
     }
     if(!extractor.advance())break
    }
   }finally{extractor.release()}
  }
  require(lastVideo>=to-300){"原始录像实际帧未覆盖请求末尾，缺少 "+(to-lastVideo)+" 毫秒"}
  val format=video?.format?:error("没有可回查的录像")
  return window.clip(from,to,format,audio?.format,rotation(format)).put("source_segments",selected.size)
 }
}
