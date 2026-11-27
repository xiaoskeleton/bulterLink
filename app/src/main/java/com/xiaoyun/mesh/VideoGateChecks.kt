package com.xiaoyun.mesh
import org.json.*
class VideoGateChecks(val node:MeshNode){
 private fun checkObservedPerson(){
  val bitmap=android.graphics.Bitmap.createBitmap(320,240,android.graphics.Bitmap.Config.ARGB_8888)
  bitmap.eraseColor(android.graphics.Color.rgb(135,142,153))
  val output=java.io.ByteArrayOutputStream()
  try{require(bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG,85,output))}finally{bitmap.recycle()}
  val at=System.currentTimeMillis()
  val frame=ContinuousCamera.Frame(at,output.toByteArray())
  val track=VideoPersonTrack()
  val side=JSONObject().put("kind","person").put("name","模拟侧脸").put("member_identity","new").put("head_view","rear_oblique")
   .put("visible",true).put("confidence",.58).put("frame_offset_ms",0).put("bbox_2d",JSONArray(listOf(130,170,310,430)))
   .put("person_bbox_2d",JSONArray(listOf(100,150,440,900)))
  val back=JSONObject(side.toString()).put("head_view","rear")
  val cropped=JSONObject(side.toString()).put("bbox_2d",JSONArray(listOf(0,170,310,430)))
  node.observedMembers.observe(JSONObject().put("sightings",JSONArray(listOf(back,cropped,side))),listOf(frame),node.id,at,track,1){ObservedMembers.PortraitReview(usable=setOf(1))}
  require(!back.has("member_id")&&!cropped.has("member_id"))
  val id=side.optString("member_id")
  require(id.startsWith("observed-")&&node.store.get("people/$id/appearance")!=null)
  require(node.store.get("people/$id/appearance")?.getJSONObject("value")?.getBoolean("portrait_verified")==false)
  val next=frame.copy(time=at+4000)
  val prior=track.candidates(next.time,1){true}
  require(prior.single().memberId==id&&!prior.single().faceAnchored)
  var turned=JSONObject().put("kind","person").put("name",side.getString("name")).put("member_id",id)
   .put("person_track","continued").put("visible",true).put("confidence",.95).put("frame_offset_ms",0)
   .put("person_bbox_2d",JSONArray(listOf(105,155,445,901)))
  val main=JSONObject().put("sightings",JSONArray(listOf(turned.put("frame_no",1))))
  node.observedMembers.acceptVideoPeople(main,listOf(next),null,track,1,prior)
  turned=main.getJSONArray("sightings").getJSONObject(0)
  require(turned.optString("member_id")==id&&turned.optString("identity_basis")=="video_model")
  turned.put("head_view","front").put("bbox_2d",JSONArray(listOf(130,170,400,480)))
  node.observedMembers.observe(JSONObject().put("sightings",JSONArray(listOf(turned))),listOf(next),node.id,next.time,track,1){ObservedMembers.PortraitReview(accepted=setOf(1))}
  val portrait=node.store.get("people/$id/appearance")!!.getJSONObject("value")
  require(portrait.getBoolean("portrait_verified")&&portrait.getString("media_id").startsWith("portrait-"))
 }
 private fun checkExposureAndContext(){
  val width=448
  val dim=ByteArray(width*width){(42+(it*7)%43).toByte()}
  val bright=ByteArray(dim.size){(dim[it]+48).toByte()}
  val moving=bright.copyOf()
  for(y in 90..138)for(x in 115..163)moving[y*width+x]=220.toByte()
  val score=VisualGate();val clipGate=VideoClipGate(node.meshKernel);val config=JSONObject()
  score.score(dim)
  repeat(36){i->
   val s=score.score(if(i%2==0)bright else dim)
   require((if(i==0)s==1.0 else s==0.0)&&clipGate.push(ContinuousCamera.Frame(1000L+i*333,byteArrayOf(),s),config)==null)
  }
  require(score.score(moving)>.02&&score.score(dim)>.02)
  val context=JSONObject("""{"camera":"cam","previous":{"camera":"cam","at":"earlier","analysis":{"changes":[],"activities":[{"type":"drink_water"}]}},"elapsed_seconds":0,"guidance":"","temporary":[{"id":"attention"}],"rules":[{"id":"rule"}],"regional_baseline":{"regions":["desk"]},"first_frame_objects":{"nearby_catalog":[{"id":"cup"}]},"screen_calibration_requested":true,"scene_reference":{"image_attached":true}}""")
  val compact=JSONObject(VideoAnalysis.promptContext(context))
  val previous=compact.getJSONObject("previous")
  require(!previous.has("camera")&&previous.getString("at")=="earlier"&&!previous.getJSONObject("analysis").has("changes"))
  require(previous.getJSONObject("analysis").getJSONArray("activities").length()==1)
  require(compact.getInt("elapsed_seconds")==0&&!compact.has("guidance")&&compact.getBoolean("screen_calibration_requested"))
  for(key in listOf("temporary","rules","regional_baseline","first_frame_objects","scene_reference"))require(compact.has(key))
 }
 private fun checkOngoingExercise(){
  val gate=OngoingExerciseGate()
  val continuing=JSONObject("""{"activity_transition":"continuing","changes":[{"change":"任意新措辞"}]}""")
  gate.analyzed(continuing,4000,true);gate.analyzed(continuing,8000,true)
  require(!gate.shouldAnalyze(9000,13000,.05,false))
  require(gate.shouldAnalyze(9000,13000,.10,false)&&!gate.compactReview)
  require(gate.shouldAnalyze(16000,20000,.05,false)&&gate.compactReview)
  for(result in listOf(JSONObject(),JSONObject().put("activity_transition","changed"),JSONObject().put("activity_transition","uncertain"),JSONObject(continuing.toString()).put("risks",JSONArray().put(JSONObject())))){
   gate.analyzed(continuing,20000,true);gate.analyzed(continuing,24000,true);gate.analyzed(result,28000,result.has("risks"))
   require(gate.shouldAnalyze(28000,32000,.05,false))
  }
  gate.analyzed(continuing,32000,true);gate.analyzed(continuing,36000,true)
  require(gate.shouldAnalyze(36000,40000,.05,true))
  val match=JSONObject().put("rule_matches",JSONArray().put(JSONObject().put("matches",true)))
  gate.analyzed(match,41000,true);gate.analyzed(match,45000,true)
  require(!gate.shouldAnalyze(46000,50000,.05,false))
  gate.analyzed(JSONObject(),51000,false,true)
  require(gate.thresholdScale(110999)==.5&&gate.thresholdScale(111000)==1.0)
  require(gate.shouldAnalyze(52000,56000,.01,false))
 }
 private fun checkEventLifecycle(){
  val quiet=VideoAnalysis.parse("""{"no_change":true}""")
  require(quiet.getBoolean("no_change")&&!quiet.has("changes")&&quiet.getJSONArray("event_operations").length()==0)
  val risk=VideoAnalysis.parse("""{"risks":[{"kind":"fall","evidence":"visible","direct_visual_evidence":true}]}""")
  require(risk.getJSONArray("risks").length()==1&&!risk.has("possible_incident"))
  val lifecycle=VideoEventLifecycle(node)
  val stamp=System.currentTimeMillis()-30000
  val nonce=java.util.UUID.randomUUID().toString()
  fun clip(start:Long)=VideoClipGate.Clip(emptyList(),start,start+4000,"fixture")
  fun operation(action:String,title:String,id:String="",importance:String="low")=JSONObject().put("action",action).put("title",title).put("event_id",id).put("importance",importance).put("detail","隔离测试")
  fun payload(vararg operations:JSONObject)=JSONObject().put("event_operations",JSONArray(operations.toList()))
  val first="events/fixture/$nonce-1";val second="events/fixture/$nonce-2";val third="events/fixture/$nonce-3"
  val ids=(0..2).map{ScheduledTasks.hash("$first:$it").take(32)}
  try{
   val firstClip=clip(stamp)
   val firstAnalysis=payload(operation("create","阅读"),operation("create","宠物活动"),
    operation("instant","喝水").put("offset_ms",1000).put("end_offset_ms",2100))
   require(!lifecycle.apply(firstAnalysis,firstClip,"fixture-study",first,emptyList()).routineUpdatesOnly)
   val instant=lifecycle.read(JSONObject().put("id",ids[2])).getJSONArray("nodes")
   require(instant.length()==1&&instant.getJSONObject(0).getString("phase")=="instant")
   require(instant.getJSONObject(0).getLong("started_ms")==stamp+1000&&instant.getJSONObject(0).getLong("ended_ms")==stamp+2100)
   node.route("put",JSONObject().put("key",first).put("value",JSONObject().put("kind","video_observation")
    .put("started_ms",firstClip.start).put("ended_ms",firstClip.end).put("analysis",firstAnalysis)))
   val shown=lifecycle.forObservation(first).getJSONArray("nodes")
   require((0 until shown.length()).any{shown.getJSONObject(it).optString("id")==ids[2]&&shown.getJSONObject(it).optString("phase")=="instant"})
   val offered=lifecycle.context("fixture-hall",stamp+8000).filter{it.optString("id") in ids}
   require(offered.size==2&&offered.all{it.optString("camera")=="fixture-study"})
   require(lifecycle.apply(payload(operation("update","",ids[0]),operation("update","",ids[1],"normal")),clip(stamp+5000),"fixture-hall",second,offered).routineUpdatesOnly)
   require(!lifecycle.apply(payload(operation("end","",ids[0]),operation("update","",ids[1],"normal")),clip(stamp+10000),"fixture-hall",third,offered).routineUpdatesOnly)
   require(lifecycle.context("fixture-study",stamp+15000).none{it.optString("id")==ids[0]})
   val history=lifecycle.read(JSONObject().put("id",ids[0])).getJSONArray("nodes")
   require(history.length()==3&&history.getJSONObject(0).optString("phase")=="end"&&history.getJSONObject(1).optString("camera")=="fixture-hall")
  }finally{
   node.route("put",JSONObject().put("key",first).put("deleted",true))
   for(id in ids)for(prefix in listOf("events/household-lifecycle/$id/","life/event-current/$id/","life/event-ended/$id")){
    val rows=node.store.prefix(prefix,24);for(key in rows.keys())node.route("put",JSONObject().put("key",key).put("deleted",true))
   }
  }
 }
 fun run():JSONObject{checkExposureAndContext();checkOngoingExercise();require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));checkEventLifecycle();checkObservedPerson();val g=VideoClipGate(node.meshKernel);val cfg=JSONObject();for(t in 1000L..61000L step 333)require(g.push(ContinuousCamera.Frame(t,byteArrayOf(),0.0),cfg)==null);require(g.push(ContinuousCamera.Frame(62000,byteArrayOf(),.1),cfg)==null);require(g.push(ContinuousCamera.Frame(62333,byteArrayOf(),.1),cfg)==null);require(g.push(ContinuousCamera.Frame(62666,byteArrayOf(),0.0),cfg)==null);require(g.push(ContinuousCamera.Frame(63000,byteArrayOf(),0.0),cfg)==null);val c=g.push(ContinuousCamera.Frame(63333,byteArrayOf(),0.0),cfg)!!;require(c.start==62000L&&c.end==63333L);val moving=VideoClipGate(node.meshKernel);var clips=0;for(t in 1000L..15000L step 333)moving.push(ContinuousCamera.Frame(t,byteArrayOf(),.5),cfg)?.let{require(it.end-it.start<=4000);require(it.frames.all{f->f.time in it.start..it.end});clips++};require(clips>=3)
 val a=VideoAnalysis.parse("""{"changes":[{"subject":"猫","change":"上桌","location":"桌面","risk":"不应进入归档"}],"risks":[{"evidence":"不应进入归档"}],"deep_analysis":{"needed":true},"caption":"不应进入归档"}""");val text=VideoAnalysis.changes(a);require(text.contains("上桌")&&!text.contains("不应进入归档"));require(VideoAnalysis.changes(JSONObject().put("changes",JSONArray())).isBlank());return JSONObject().put("passed",true).put("static_skipped",true).put("first_changed_frame",true).put("stranger_tracking_from_complete_head",true).put("four_second_cap",true).put("cross_camera_event_lifecycle",true).put("risk_excluded_from_archive",true).put("clips",clips).put("pixel_gate",VisualGate.checks()).put("keyframe_sheet",checkKeyframes()).put("paid_calls",0)
 }
 private fun checkKeyframes():String{
  val scores=listOf(0.0,.04,.05,.03,.92,.03,.05,0.0,0.0,0.0,0.0)
  val gate=VideoClipGate(node.meshKernel)
  val config=JSONObject()
  var clip:VideoClipGate.Clip?=null
  for((index,score) in scores.withIndex()){
   gate.push(ContinuousCamera.Frame(1000L+index*333,byteArrayOf(),score),config)?.let{clip=it}
  }
  val selected=VideoKeyframes.select(requireNotNull(clip).frames)
  require(selected.size<=4&&selected.first().time==1000L&&selected.any{it.score==.92})
  val bitmap=android.graphics.Bitmap.createBitmap(640,360,android.graphics.Bitmap.Config.ARGB_8888)
  bitmap.eraseColor(android.graphics.Color.RED)
  val jpeg=java.io.ByteArrayOutputStream().use{out->
   bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG,88,out)
   android.util.Base64.encodeToString(out.toByteArray(),android.util.Base64.NO_WRAP)
  }
  bitmap.recycle()
  val frames=JSONArray(selected.map{JSONObject().put("jpeg",jpeg).put("offset_ms",it.time-1000)})
  val media=JSONObject().put("kind","images").put("prompt","测试").put("frames",frames).put("keyframe_montage",true)
  val audit=JSONObject()
  val request=node.modelPolicy.vision(JSONObject(),media,JSONObject().put("inputs",JSONArray().put("image")),audit)
  val content=request.getJSONArray("messages").getJSONObject(0).getJSONArray("content")
  require(audit.getString("layout")=="montage"&&(0 until content.length()).count{content.getJSONObject(it).getString("type")=="image_url"}==1)
  val data=content.getJSONObject(content.length()-1).getJSONObject("image_url").getString("url").substringAfter(',')
  val bytes=android.util.Base64.decode(data,android.util.Base64.NO_WRAP)
  val bounds=android.graphics.BitmapFactory.Options().apply{inJustDecodeBounds=true}
  android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size,bounds)
  require(bounds.outWidth==576*selected.size&&bounds.outHeight==346)
  media.put("structured_video",true).put("common_prefix","公共上下文")
  fun schema(context:JSONObject):JSONObject{
   media.put("video_context",context.toString())
   val messages=node.modelPolicy.vision(JSONObject(),media,JSONObject().put("inputs",JSONArray().put("image"))).getJSONArray("messages")
   val instructions=messages.getJSONObject(2).getString("content")
   return JSONObject(instructions.substringAfter("输出 Schema：\n").substringBefore("\n本轮专用配置："))
  }
  val regular=schema(JSONObject())
  require(!regular.getJSONObject("properties").has("screen_region")&&!regular.getJSONObject("\$defs").has("screen"))
  val calibration=schema(JSONObject().put("screen_calibration_requested",true))
  require(calibration.getJSONObject("properties").has("screen_region")&&calibration.getJSONObject("\$defs").has("screen"))
  return "${bounds.outWidth}x${bounds.outHeight}"
 }
}
