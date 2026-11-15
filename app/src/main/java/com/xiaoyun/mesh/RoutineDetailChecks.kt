package com.xiaoyun.mesh

import android.graphics.BitmapFactory
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.UUID

object RoutineDetailChecks {
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val region=JSONArray(listOf(.25,.25,.5,.5))
  val audio=EvidenceTools.audioSummary(JSONObject().put("pcm","raw-audio").put("speakers",JSONArray().put(JSONObject()
   .put("text","模拟发言").put("start",.2).put("end",.6).put("voice_reference",JSONObject().put("embedding",JSONArray().put(.1))))),"mic","owner","clip.pcm")
  require(audio.getString("text")=="模拟发言"&&audio.getString("owner_node_id")=="owner"&&!audio.toString().contains("embedding")&&!audio.has("pcm"))
  val localized=VideoAnalysis.detailReviewResult("""{"review":"疑似小物体","region":[0.25,0.25,0.5,0.5]}""",true)
  require(localized.getJSONArray("suggested_region").toString()==region.toString())
  require(!VideoAnalysis.detailReviewResult("""{"review":"无法确定","region":[0.8,0.1,0.5,0.5]}""",true).has("suggested_region"))
  val boxed=VideoAnalysis.detailReviewResult("""{"review":"目标","bbox_2d":[658,331,720,412]}""",true).getJSONArray("suggested_region")
  require((0..3).map{boxed.getDouble(it)}==listOf(.633,.306,.112,.131))
  val masks=ScreenMask()
  val mask=masks.forFrame(region,0)!!
  val still=ByteArray(mask.size){90}
  val flash=ByteArray(mask.size){if(mask[it])210.toByte()else 90}
  val gate=VisualGate()
  gate.score(still,mask)
  require(gate.score(flash,mask)==0.0)
  val both=flash.clone()
  for(y in 100..250)for(x in 5..60)both[y*448+x]=180.toByte()
  require(gate.score(both,mask)>.02)
  require(masks.forFrame(JSONArray(listOf(0.0,0.0,1.0,1.0)),0)==null)
  require(masks.forFrame(JSONArray(listOf(0.0,0.0,.25,.5)),90,8,8)!![56])

  val media=File(node.app.filesDir,"timeline-test-audio.mp4")
  require(media.isFile){"缺少模拟器测试录像"}
  val crop=Base64.decode(DetailFrame.extract(media,700,JSONArray(listOf(.25,.25,.25,.25))),Base64.DEFAULT)
  val bounds=BitmapFactory.Options().apply{inJustDecodeBounds=true}
  BitmapFactory.decodeByteArray(crop,0,crop.size,bounds)
  require(bounds.outWidth==160&&bounds.outHeight==120)
  require(runCatching{DetailFrame.extract(media,700,JSONArray(listOf(.9,.9,.2,.2)))}.isFailure)

  var now=Instant.parse("2026-11-01T02:00:00Z").toEpochMilli()
  val care=RoutineCare(node){now}
  val member="fixture210-"+UUID.randomUUID().toString().take(8)
  val name="测试成员"
  fun put(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
  put("people/$member/profile",JSONObject().put("id",member).put("name",name).put("kind","person"))
  put("people/$member/care",JSONObject().put("level","occasional"))
  val from=JSONObject().put("room","书房").put("room_id","study")
  fun step(id:String,room:String)=care.observe(JSONObject().put("member_id",member).put("name",name).put("observed_ms",now).put("room_id",id)
   .put("room",room).put("evidence",JSONObject().put("event_key","events/end-$now-$id")),JSONObject(from.toString()).put("evidence",JSONObject().put("event_key","events/start-$now-$id")))
  repeat(5){step("living","客厅");now+=86400000L}
  step("living","客厅")
  step("balcony","阳台")
  step("living","客厅")
  step("balcony","阳台")
  require(care.pending(member)==null)
  now+=86400000L
  step("living","客厅")
  step("balcony","阳台")
  val question=care.pending(member)?:error("未识别跨日期的路线变化")
  require(question.optString("text").contains("阳台"))
  require(listOf("route_start_evidence","evidence","previous_route_start_evidence","previous_evidence").map{question.getJSONObject(it).getString("event_key")}.toSet().size==4)
  val speaker=JSONObject().put("member_id",member).put("name",name)
  val session="fixture-voice"
  val utterance=JSONObject().put("speaker",JSONObject(speaker.toString()).put("identity_basis","连续声纹相似度关联（非重新确认身份）")).put("text","对")
  val group=JSONObject(speaker.toString()).put("utterances",JSONArray().put(utterance))
  val asked=JSONObject(question.toString()).put("status","asked").put("session",session).put("asked_ms",now)
  put("life/care-question/$member",asked)
  require(!care.voiceAnswer(group,"带标签的文本",session))
  utterance.put("speaker",speaker)
  require(!care.voiceAnswer(group,"带标签的文本","other-session"))
  require(care.voiceAnswer(group,"带标签的文本",session))
  require(care.pending(member)==null)
  val syncedMember="$member-synced"
  put("people/$syncedMember/profile",JSONObject().put("id",syncedMember).put("name",name).put("kind","person"))
  put("people/$syncedMember/care",JSONObject().put("level","frequent"))
  for(offset in -6..-1){
   val at=Instant.ofEpochMilli(now+offset*86400000L).toString()
   val room=if(offset==-1)"balcony" else "living"
   put("events/$syncedMember/route-$offset",JSONObject().put("kind","life_journey").put("at",at).put("member_id",syncedMember)
    .put("subject",name).put("room_id",room).put("room","测试房间").put("previous_room_id","study").put("previous_room","书房")
    .put("evidence",JSONObject().put("event_key","events/$syncedMember/end-$offset"))
    .put("first_evidence",JSONObject().put("event_key","events/$syncedMember/start-$offset")))
  }
  care.observe(JSONObject().put("member_id",syncedMember).put("name",name).put("observed_ms",now).put("room_id","balcony").put("room","阳台")
   .put("evidence",JSONObject().put("event_key","events/$syncedMember/today")),from)
  require(care.pending(syncedMember)?.getJSONObject("previous_route_start_evidence")?.getString("event_key")=="events/$syncedMember/start--1")
  val timeline=node.timeline;val camera="screen-"+UUID.randomUUID().toString().take(10)
  fun terminal(id:String,room:String,external:Boolean=false,online:Boolean=true,trusted:Boolean=true)=JSONObject()
   .put("id",id).put("room_id",room).put("external",external).put("online",online).put("trusted",trusted)
  val outputs=JSONArray().put(terminal("camera","study",external=true)).put(terminal("offline","study",online=false))
   .put(terminal("unknown","study",trusted=false)).put(terminal("speaker","study")).put(terminal("another-room","living"))
  require(timeline.careOutput("camera","study",outputs)=="speaker")
  require(timeline.careOutput("camera","",outputs)==null)
  require(timeline.careOutput("another-room","living",outputs)=="another-room")
  val first=System.currentTimeMillis()-50000
  fun screen(at:Long,repositioned:Boolean=false):JSONObject{
   val analysis=JSONObject().put("screen_region",JSONObject().put("box",region).put("visible_edges",true).put("confidence",.99))
   if(repositioned)analysis.put("scene_comparison",JSONObject().put("type","camera_repositioned").put("confidence",.99))
   return JSONObject().put("camera",camera).put("started_ms",at-2000).put("ended_ms",at).put("screen_probe",true).put("scene_reference_attached",repositioned).put("analysis",analysis)
  }
  require(timeline.requestScreen(camera,first))
  timeline.observe(screen(first),"events/screen-first")
  require(timeline.screenSuggestion(camera).isNull("suggestion"))
  require(timeline.requestScreen(camera,first+18000))
  timeline.observe(screen(first+18000),"events/screen-confirmed")
  require(!timeline.screenSuggestion(camera).isNull("suggestion"))
  timeline.observe(screen(first+30000,true),"events/screen-repositioned")
  require(timeline.screenSuggestion(camera).isNull("suggestion"))
  require(timeline.effectiveScreenRegion(camera,JSONObject().put("screenRegion",region).put("screenRegionSavedAt",first))==null)
  val actionTime=Instant.parse("2026-11-02T15:50:00Z").toEpochMilli()
  val actions=(0..2).flatMap{day->listOf("bathroom_visit","listen_music","go_to_bed").mapIndexed{i,type->
   JSONObject().put("activity",type).put("phase","start").put("verified_member",true).put("confidence",.95)
    .put("source_key","events/behavior-$day-$i").put("at",Instant.ofEpochMilli(actionTime+day*86400000L+i*12*60000L).toString())
  }}
  val habits=BehaviorSequences.sequences(actions,setOf("events/behavior-2-2"))
  require(habits.isNotEmpty()&&habits.first().getInt("observed_days")==3)
  require(habits.first().getJSONArray("steps").toString()==JSONArray(listOf("进出卫生间","听音乐","准备睡觉")).toString())
  require(BehaviorSequences.sequences(actions.filter{it.optBoolean("verified_member")&&it.optString("source_key")!="events/behavior-2-2"},setOf("events/behavior-2-2")).isEmpty())
  val other=(0..2).flatMap{day->listOf("折纸","听播客").flatMapIndexed{index,label->listOf("start","end").map{phase->
   val time=actionTime+day*86400000L+index*120000L+(if(phase=="end")720000L else 0)
   JSONObject().put("activity","other").put("activity_label",label).put("phase",phase).put("activity_id","$label-$day")
    .put("source_key","events/$label-$day-$phase").put("at",Instant.ofEpochMilli(time).toString()).put("verified_member",true).put("confidence",.95)
    .put("activity_context","下雨时在桌旁").put("co_participants",JSONArray().put(JSONObject().put("name","乙").put("member_id","fixture-乙").put("evidence","共同折纸")))
  }}}
  val refs=other.map{it.getString("source_key")}.toSet()
  val summary=BehaviorEvidence.summarize(other,refs)
  require(summary.getJSONArray("frequency").length()==2&&summary.getJSONArray("timing").length()==2)
  require(summary.getJSONArray("overlap").getJSONObject(0).getInt("observed_days")==3)
  require(BehaviorEvidence.summarize(other.filter{it.optString("phase")=="start"},refs).getJSONArray("overlap").length()==0)
  val context=BehaviorEvidence.contextSamples(other,setOf(other.last{it.optString("phase")=="start"}.getString("source_key")))
  require(context.length()>2&&context.getJSONObject(0).getJSONArray("co_participants").getJSONObject(0).getString("name")=="乙")
  val initialContext=other.first()
  val changed=JSONObject(initialContext.toString()).put("source_key","events/another-context").put("phase","end").put("activity_context","改到窗边，一起收好纸张")
  val replay=JSONObject(changed.toString()).put("source_key","events/replayed-context")
  val variants=BehaviorEvidence.contextSamples(listOf(initialContext,changed,replay),setOf(changed.getString("source_key")))
  require(variants.length()==2&&variants.getJSONObject(0).getString("phase")=="end")
  require(variants.getJSONObject(1).getString("ref")==initialContext.getString("source_key"))
  val scene=timeline.sceneKnowledge
  val sceneCamera="scene-check-"+UUID.randomUUID().toString().take(10)
  val bitmap=android.graphics.Bitmap.createBitmap(160,120,android.graphics.Bitmap.Config.ARGB_8888)
  bitmap.eraseColor(android.graphics.Color.BLUE)
  val jpeg=java.io.ByteArrayOutputStream().use{out->bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG,80,out);out.toByteArray()}
  bitmap.recycle()
  fun archiveObject(at:Long,angle:String,quality:Double){
   val evidence=JSONObject().put("from_ms",at-1000).put("to_ms",at).put("event_key","events/scene-$at")
    .put("source_device_id",sceneCamera).put("owner_node_id",node.id)
   val observation=JSONObject().put("kind","object").put("name","模拟遥控器").put("visible",true)
    .put("confidence",.99).put("crop_quality",quality).put("view_angle",angle).put("frame_offset_ms",500)
    .put("bbox_2d",JSONArray(listOf(200,200,600,600)))
   scene.archive(sceneCamera,JSONObject().put("sightings",JSONArray().put(observation)),
    listOf(ContinuousCamera.Frame(at-500,jpeg)),evidence)
  }
  archiveObject(actionTime,"front",.70)
  archiveObject(actionTime+2000,"front",.90)
  archiveObject(actionTime+4000,"side",.85)
  val refsByAngle=scene.references("模拟遥控器",listOf(sceneCamera))
  require(refsByAngle.size==2&&refsByAngle[0].getLong("at_ms")==actionTime+1500&&refsByAngle[1].getString("angle")=="side")
  require(refsByAngle.all{Base64.decode(it.getString("jpeg"),Base64.NO_WRAP).size in 100..16000})
  return JSONObject().put("open_habit_context_verified",true).put("habit_sequence_verified",true).put("screen_suggestion_verified",true).put("passed",true).put("masked_screen_and_outside_motion",true).put("original_crop","160x120")
   .put("different_days_required",true).put("speaker_and_session_checked",true).put("scene_object_crops",refsByAngle.size).put("paid_calls",0)
 }
}
