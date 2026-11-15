package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.Color
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.util.UUID

object TimelineChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val fixture="fixture209-"+UUID.randomUUID().toString().take(8)
  val cameraA="$fixture-a"
  val cameraB="$fixture-b"
  val name="山竹果$fixture"
  val now=System.currentTimeMillis()-60000
  fun observation(camera:String,at:Long,phase:String,position:String="椅子旁")=JSONObject().put("camera",camera).put("started_ms",at-4000).put("ended_ms",at)
   .put("analysis",JSONObject().put("sightings",JSONArray().put(JSONObject().put("name",name).put("kind","pet").put("position",position).put("confidence",.95)))
    .put("activities",JSONArray().put(JSONObject().put("subject",name).put("type","other").put("status",phase).put("confidence",.95))))
  node.timeline.observe(observation(cameraA,now,"active"),"events/$fixture/a")
  node.timeline.observe(observation(cameraB,now+10000,"active"),"events/$fixture/b")
  node.timeline.observe(observation(cameraB,now+5000,"active"),"events/$fixture/old")
  val latest=node.timeline.find(JSONObject().put("query",name)).getJSONObject("latest")
  require(latest.getString("camera")==cameraB&&latest.getJSONObject("evidence").getString("event_key")=="events/$fixture/b")
  require(latest.getString("room_position")=="椅子旁")
  node.timeline.observe(observation(cameraB,now+15000,"active","画面中央偏左"),"events/$fixture/frame-only")
  val frameOnly=node.timeline.find(JSONObject().put("query",name)).getJSONObject("latest")
  require(frameOnly.getString("position_scope")=="frame_only"&&frameOnly.getString("room_position").isEmpty()&&frameOnly.getString("frame_position")=="画面中央偏左")
  val resident="测试住户$fixture"
  val identity="$fixture-resident"
  node.route("put",JSONObject().put("key","people/$identity/profile").put("value",JSONObject().put("kind","person").put("name",resident)))
  fun face(at:Long,refs:JSONArray)=JSONObject().put("camera",cameraB).put("ended_ms",at)
   .put("media",JSONObject().put("member_reference_ids",refs))
   .put("analysis",JSONObject().put("sightings",JSONArray().put(JSONObject().put("name",resident).put("kind","person").put("member_id",identity).put("confidence",.99))))
  node.timeline.observe(face(now+16000,JSONArray()),"events/$fixture/no-photo")
  require(node.timeline.find(JSONObject().put("query",resident)).isNull("latest"))
  node.timeline.observe(face(now+17000,JSONArray().put(identity)),"events/$fixture/with-photo")
  require(node.timeline.find(JSONObject().put("query",resident)).getJSONObject("latest").getString("member_id")==identity)
  node.route("put",JSONObject().put("key","wiki-path-aliases/people/$identity").put("value",JSONObject().put("path","人物/$resident")))
  for((name,text) in mapOf("生活习惯.md" to "模拟：进门后常浇花","作息与动线.md" to "模拟：书房到客厅")){
   val written=node.route("file.write",JSONObject().put("path","人物/$resident/$name").put("text",text))
   require(!written.has("error")&&!written.optBoolean("queued"))
  }
  val activity=face(now+18000,JSONArray().put(identity))
  activity.getJSONObject("analysis").put("activities",JSONArray(listOf("study","exercise").map{type->
   JSONObject().put("type",type).put("status","active").put("subject",resident).put("member_id",identity).put("confidence",.99)
  }))
  node.timeline.observe(activity,"events/$fixture/active-member")
  val context=node.timeline.context(cameraB)
  val personNotes=(0 until context.length()).map{context.getJSONObject(it)}.filter{it.optString("member_id")==identity&&it.has("learned_routines")}
  require(personNotes.size==1&&personNotes.first().getString("learned_routines").contains("浇花")&&personNotes.first().getString("learned_routes").contains("书房到客厅")){
   "同一成员的习惯与动线须一并读取，且每段只附一次"
  }
  node.timeline.observe(observation(cameraA,now+30000,"ended"),"events/$fixture/end")
  require(node.timeline.context(cameraA).length()==0)
  fun jpeg(occluded:Boolean,inverted:Boolean=false,screen:Int?=null):ByteArray{
   val image=Bitmap.createBitmap(160,120,Bitmap.Config.ARGB_8888)
   for(y in 0 until image.height)for(x in 0 until image.width){
    val value=if(screen!=null&&x>=120)screen else if(occluded)100 else if((x<80)!=inverted)35 else 180
    image.setPixel(x,y,Color.rgb(value,value,value))
   }
   return ByteArrayOutputStream().use{image.compress(Bitmap.CompressFormat.JPEG,90,it);image.recycle();it.toByteArray()}
  }
  val baseline=SceneBaseline(node,fixture)
  val legacy=JSONObject().put("camera",cameraA).put("analysis",JSONObject().put("summary","旧机位摘要").put("risks",JSONArray().put("不应附带")))
  val brief=VideoAnalysis.briefPrevious(legacy)!!.getJSONObject("analysis")
  require(brief.getString("caption")=="旧机位摘要"&&!brief.has("risks"))
  val clear=jpeg(false);val blocked=jpeg(true)
  for(i in 0..8)baseline.sample(ContinuousCamera.Frame(now+2000L*i,clear))
  val before=baseline.reference()?:error("未建立稳定基准")
  require(before.second==null)
  baseline.sample(ContinuousCamera.Frame(now+30000,blocked,.9))
  val occlusion=baseline.reference()?:error("旧机位基准缺失")
  require(occlusion.first.getString("captured_at")==before.first.getString("captured_at")&&occlusion.second!=null)
  require(baseline.reference(now+16000)?.second==null)
  val sampledPreview=baseline.referenceForAnalysis(now+30000){null}
  require(sampledPreview?.first?.optString("image_source")=="sampled_preview")
  var originalLoads=0
  val originalFrame=baseline.referenceForAnalysis(now+30000){at->
   require(at==Instant.parse(before.first.getString("captured_at")).toEpochMilli())
   originalLoads++
   android.util.Base64.encodeToString(clear,android.util.Base64.NO_WRAP)
  }
  require(originalFrame?.first?.optString("image_source")=="original_recording")
  require(baseline.referenceForAnalysis(now+30000){originalLoads++;null}?.first?.optString("image_source")=="original_recording"&&originalLoads==1)
  val moved=jpeg(false,true)
  for(offset in 32000L..648000L step 2000L)baseline.sample(ContinuousCamera.Frame(now+offset,moved))
  require(baseline.reference()?.first?.getString("captured_at")==before.first.getString("captured_at"))
  baseline.classify(JSONObject().put("type","camera_repositioned").put("confidence",.97),now+638000)
  baseline.sample(ContinuousCamera.Frame(now+650000,moved))
  require(baseline.reference()?.first?.getString("captured_at")!=before.first.getString("captured_at"))
  val region=JSONArray(listOf(.75,0,.25,1))
  val screenBaseline=SceneBaseline(node,"$fixture-screen")
  val darkScreen=jpeg(false,screen=0);val brightScreen=jpeg(false,screen=255)
  for(i in 0..8)screenBaseline.sample(ContinuousCamera.Frame(now+2000L*i,if(i%2==0)darkScreen else brightScreen),region)
  val screenReference=screenBaseline.reference()?:error("播放中的屏幕阻止了稳定机位基准")
  require(screenReference.second==null)
  val reloaded=SceneBaseline(node,"$fixture-screen")
  reloaded.sample(ContinuousCamera.Frame(now+18000L,brightScreen),region)
  require(reloaded.reference()?.first?.getString("captured_at")==screenReference.first.getString("captured_at"))
  reloaded.sample(ContinuousCamera.Frame(now+20000L,brightScreen),JSONArray(listOf(.74,0,.25,1)))
  require(reloaded.reference()==null)
  val sample=java.io.File(node.app.filesDir,"timeline-test-audio.mp4")
  val videoResult=if(sample.isFile){
   val output=java.io.File(node.capture.recordings.dir,"fixture209-source.mp4")
   sample.copyTo(output,overwrite=true)
   try{
    val evidence=JSONObject().put("file",output.name).put("started_ms",now).put("ended_ms",now+2170)
    val clip=HistoricalVideo.clip(node,cameraA,now+400,now+1700,listOf(evidence))
    require(clip.getBoolean("audio_present")&&clip.getLong("started_ms")==now+400&&clip.getLong("ended_ms")==now+1700)
    require(clip.getBoolean("original_encoded_frames")&&clip.getString("data").length>1000)
    true
   }finally{output.delete()}
  }else false
  val parts=(0..1).map{java.io.File(node.app.filesDir,"segment212-$it.mp4")}
  val segments=if(parts.all{it.isFile}){
   val original=parts.mapIndexed{index,f->
    val output=java.io.File(node.capture.recordings.dir,"fixture212-$index.mp4")
    f.copyTo(output,overwrite=true)
    output
   }
   try{
    val rows=original.mapIndexed{index,file->JSONObject().put("file",file.name).put("started_ms",now+1200L*index).put("ended_ms",now+1200L*(index+1))}
    val joined=HistoricalVideo.clip(node,cameraA,now+800,now+1700,rows)
    require(joined.getInt("source_segments")==2&&joined.getBoolean("audio_present")&&joined.getLong("ended_ms")==now+1700)
    val broken=listOf(rows[0],JSONObject(rows[1].toString()).put("started_ms",now+1600))
    require(runCatching{HistoricalVideo.clip(node,cameraA,now+800,now+1700,broken)}.isFailure)
    val archived=original.first()
    val metadata=JSONObject(rows.first().toString()).put("device",cameraA).put("original_owner_node_id","fixture-offline-owner")
    java.io.File(archived.path+".json").writeText(metadata.toString())
    node.capture.recordings.index(archived)
    val e=JSONObject().put("source_device_id",cameraA).put("owner_node_id","fixture-offline-owner")
    val body=JSONObject().put("source_device_id",cameraA).put("at_ms",now+500)
    val located=node.timeline.fetchOriginal(e,"life.detail.frame",body,"jpeg")
    require(located.getString("source_device_id")==cameraA&&located.getLong("at_ms")==now+500&&located.getString("jpeg").length>1000)
    val from=Instant.ofEpochMilli(now+500).toString()
    val sampled=node.householdData.frames(JSONObject().put("camera",cameraA).put("from",from).put("to",from).put("max_frames",1))
    require(sampled.getJSONArray("frames").getJSONObject(0).getBoolean("requested_frame_time"))
    require(node.capture.recordings.sampleFrame(cameraB,now+500)==null)
    true
   }finally{original.forEach{node.capture.recordings.forget(it.name);java.io.File(it.path+".json").delete();it.delete()}}
  }else false
  val result=JSONObject().put("cross_segment_audio_video",segments).put("recording_owner_rediscovered",segments).put("original_audio_video",videoResult).put("passed",true).put("cross_camera_last_seen",true).put("late_clip_rejected",true).put("occlusion_reference",true).put("paid_calls",0)
  val realManifest=File(node.app.filesDir,"real-cross-evidence.json")
  if(realManifest.isFile){
   val input=JSONObject(realManifest.readText())
   val real=input.getJSONArray("segments")
   val staged=mutableListOf<File>()
   try{
    for(i in 0 until real.length()){
     val row=real.getJSONObject(i).put("device",cameraB)
     val file=node.capture.recordings.file(row.getString("file"))
     staged.add(file)
     File(file.path+".json").writeText(row.toString())
     node.capture.recordings.index(file)
    }
    val from=input.getLong("from");val to=input.getLong("to")
    val clip=node.capture.recordings.originalClip(cameraB,from,to)
    require(clip.getInt("source_segments")==2&&clip.getBoolean("audio_present"))
    require(clip.getString("source_device_id")==cameraB&&clip.getString("owner_node_id")==node.id)
    require(clip.getLong("started_ms")==from&&clip.getLong("ended_ms")==to)
    File(node.app.filesDir,"real-cross-result.mp4").writeBytes(android.util.Base64.decode(clip.getString("data"),android.util.Base64.DEFAULT))
    result.put("real_recording_segments",2).put("real_recording_request_ms",to-from)
   }finally{
    staged.forEach{node.capture.recordings.forget(it.name);File(it.path+".json").delete();it.delete()}
    realManifest.delete()
   }
  }
  return result
 }
}
