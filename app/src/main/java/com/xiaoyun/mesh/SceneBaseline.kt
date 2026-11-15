package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.time.Instant
import kotlin.math.abs

class SceneBaseline(node:MeshNode,camera:String){
 private data class Shape(val mode:String,val values:List<Double?>,val usable:Boolean)
 private data class Candidate(val shape:Shape,val since:Long)
 private data class Reference(val at:Long,val shape:Shape,val jpeg:String)
 private data class OriginalImage(val at:Long,val jpeg:String)
 private val dir=File(node.app.filesDir,"scene-baselines")
 private val key=MessageDigest.getInstance("SHA-256").digest(camera.toByteArray()).take(12).joinToString(""){"%02x".format(it)}
 private var last=0L
 var lastSavedAt=0L
  private set
 private var quietSince=0L
 private var current:Shape?=null
 private var approved:Candidate?=null
 private var candidate:Candidate?=null
 private val references=mutableMapOf<String,Reference?>()
 private val originalImages=mutableMapOf<String,OriginalImage>()
 private val shapeHistory=java.util.ArrayDeque<Candidate>()
 private val screenMask=ScreenMask()
 private var maskKey=""
 private var excluded=BooleanArray(48)
 private fun difference(a:Shape,b:Shape)=a.values.zip(b.values).mapNotNull{(x,y)->if(x!=null&&y!=null)abs(x-y) else null}.average()
 private fun file(mode:String)=File(dir,"$key-$mode.json")
 private fun read(mode:String)=runCatching{
  val v=JSONObject(file(mode).readText());val grid=v.getJSONArray("shape")
  require(grid.length()==48&&v.optString("mask_key")==maskKey)
  Reference(v.getLong("at"),Shape(mode,List(grid.length()){if(grid.isNull(it))null else grid.getDouble(it)},true),v.getString("jpeg"))
 }.getOrNull()
 private fun shape(jpeg:ByteArray):Shape?{
  val bitmap=BitmapFactory.decodeByteArray(jpeg,0,jpeg.size,BitmapFactory.Options().apply{inSampleSize=4})?:return null
  val width=bitmap.width
  val height=bitmap.height
  if(width<8||height<6){bitmap.recycle();return null}
  val pixels=IntArray(width*height)
  bitmap.getPixels(pixels,0,width,0,0,width,height)
  bitmap.recycle()
  val luma=List(48){index->
   if(excluded[index])null else {
    val x0=(index%8)*width/8;val x1=(index%8+1)*width/8
    val y0=(index/8)*height/6;val y1=(index/8+1)*height/6
    var sum=0.0
    for(y in y0 until y1)for(x in x0 until x1){
     val pixel=pixels[y*width+x]
     sum+=.299*((pixel shr 16) and 255)+.587*((pixel shr 8) and 255)+.114*(pixel and 255)
    }
    sum/((x1-x0)*(y1-y0))
   }
  }
  val visible=luma.filterNotNull()
  if(visible.isEmpty())return null
  val mean=visible.average()
  return Shape(if(mean<52)"dark" else "lit",luma.map{it?.minus(mean)},visible.max()-visible.min()>=24)
 }
 @Synchronized fun sample(frame:ContinuousCamera.Frame,region:JSONArray?=null,manualSince:Long=0){
  val key=region?.toString().orEmpty()
  if(key!=maskKey){
   maskKey=key
   // Preview JPEGs have already been rotated to the orientation of the region selector.
   val mask=screenMask.forFrame(region,0,64,36)
   excluded=BooleanArray(48){cell->
    val x=(cell%8)*8;val y=(cell/8)*6
    mask!=null&&(y until y+6).any{row->(x until x+8).any{col->mask[row*64+col]}}
   }
   references.clear();originalImages.clear();shapeHistory.clear()
   current=null;quietSince=0;last=0;candidate=null;approved=null
  }
  if(frame.score>.025){quietSince=0;if(manualSince==0L)candidate=null}else if(quietSince==0L)quietSince=frame.time
  if(frame.time-last<2000)return
  last=frame.time
  val shape=shape(frame.jpeg)?:return
  current=shape
  shapeHistory.addLast(Candidate(shape,frame.time))
  if(shapeHistory.size>128)shapeHistory.removeFirst()
  if(!references.containsKey(shape.mode))references[shape.mode]=read(shape.mode)
  if(!shape.usable||(manualSince==0L&&quietSince==0L)){candidate=null;return}
  val oldCandidate=candidate
  if(oldCandidate==null||oldCandidate.shape.mode!=shape.mode||difference(oldCandidate.shape,shape)>6)candidate=Candidate(shape,frame.time)
  val old=references[shape.mode]
  val delta=old?.let{difference(it.shape,shape)}?:0.0
  val large=old!=null&&delta>18
  val wait=if(manualSince>0L)6000L else if(large)60000L else 12000L
  if(frame.time-maxOf(candidate!!.since,if(manualSince>0L)manualSince else quietSince)<wait)return
  if(manualSince==0L&&old!=null&&frame.time-old.at<6*3600000L&&delta<7)return
  if(manualSince==0L&&large&&approved?.let{it.shape.mode==shape.mode&&frame.time-it.since in 0..1800000&&difference(shape,it.shape)<=6}!=true)return
  val ref=Reference(frame.time,shape,Base64.encodeToString(frame.jpeg,Base64.NO_WRAP))
  dir.mkdirs()
  val dest=file(shape.mode)
  val temporary=File(dir,dest.name+".tmp")
  temporary.writeText(JSONObject().put("at",ref.at).put("shape",JSONArray(shape.values)).put("jpeg",ref.jpeg).put("mask_key",maskKey).toString())
  if(!temporary.renameTo(dest))return
  references[shape.mode]=ref
  lastSavedAt=frame.time
  originalImages.remove(shape.mode)
  if(manualSince>0){
   val opposite=if(shape.mode=="lit")"dark" else "lit"
   file(opposite).delete()
   references.remove(opposite);originalImages.remove(opposite)
  }
  candidate=null
 }
 fun savedFrame(beforeAt:Long=Long.MAX_VALUE):JSONObject {
  return listOf("lit","dark").mapNotNull { lighting ->
   runCatching {
    val path=file(lighting)
    require(path.length() in 1..1600000)
    val saved=JSONObject(path.readText())
    JSONObject().put("jpeg",saved.getString("jpeg")).put("lighting",lighting)
     .put("captured_at",Instant.ofEpochMilli(saved.getLong("at")).toString()).put("at",saved.getLong("at"))
   }.getOrNull()
  }.filter { it.optLong("at") in 1..beforeAt }.maxByOrNull { it.optLong("at") } ?: JSONObject()
 }
 @Synchronized fun inventoryReady(at:Long)=quietSince>0&&at-quietSince>=12000&&shapeAt(at)?.usable==true
 @Synchronized fun stableAt(at:Long)=quietSince>0&&at-quietSince>=60000
 @Synchronized fun quietStartedAt()=quietSince
 @Synchronized fun classify(verdict:JSONObject?,at:Long):Boolean{
  if(verdict==null||verdict.optString("type")!="camera_repositioned"||verdict.optDouble("confidence") !in .92..1.0||at<=(approved?.since?:0L))return false
  val shape=shapeAt(at)?.takeIf{it.usable}?:return false
  approved=Candidate(shape,at)
  return true
 }
 private fun shapeAt(at:Long):Shape?{
  val samples=shapeHistory.descendingIterator()
  while(samples.hasNext()){
   val sample=samples.next()
   if(sample.since<=at)return sample.shape.takeIf{at-sample.since<=3000}
  }
  return null
 }
 @Synchronized fun reference(atMs:Long?=null):Pair<JSONObject,JSONObject?>?{
  val shape=(if(atMs==null)current else shapeAt(atMs))?:return null
  val ref=references[shape.mode]?:return null
  if(atMs!=null&&ref.at>atMs)return null
  val at=Instant.ofEpochMilli(ref.at).toString()
  val metadata=JSONObject().put("captured_at",at).put("lighting",shape.mode)
  val image=if(!shape.usable||difference(ref.shape,shape)>=12)image(ref.jpeg) else null
  return metadata to image
 }
 private fun image(jpeg:String)=JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,$jpeg"))
 fun referenceForAnalysis(atMs:Long,loadOriginal:(Long)->String?):Pair<JSONObject,JSONObject?>?{
  val ref=reference(atMs)?:return null
  if(ref.second==null)return ref
  val (metadata,preview)=ref
  val mode=metadata.getString("lighting")
  val captured=Instant.parse(metadata.getString("captured_at")).toEpochMilli()
  val cached=synchronized(this){originalImages[mode]?.takeIf{it.at==captured}?.jpeg}
  val original=cached?:runCatching{loadOriginal(captured)}.getOrNull()
  if(original==null)return metadata.put("image_source","sampled_preview") to preview
  if(cached==null)synchronized(this){
   if(references[mode]?.at==captured)originalImages[mode]=OriginalImage(captured,original)
  }
  return metadata.put("image_source","original_recording") to image(original)
 }
}
