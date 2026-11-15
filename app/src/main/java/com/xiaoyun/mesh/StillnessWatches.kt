package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import kotlin.math.abs
import kotlin.math.ceil

internal class StillnessWatches(private val onClose:(JSONObject)->Unit={}) {
 private data class Watch(val id:String,val reason:String,val box:List<Int>,val seconds:Int,val threshold:Double,
  val armed:Long,val pose:Long,val member:String,val event:String,var started:Long=0,var last:Long=0,
  var samples:Int=0,var total:Double=0.0,var pixels:ByteArray?=null)
 private val active=linkedMapOf<String,Watch>()
 private val recent=mutableMapOf<String,Long>()

 @Synchronized fun hasActive()=active.isNotEmpty()
 @Synchronized fun reset(reason:String="monitoring_stopped"){
  val now=System.currentTimeMillis()
  for((key,w) in active)closed(key,w,reason,now)
  active.clear()
 }

 private fun closed(key:String,w:Watch,reason:String,at:Long){
  if(reason!="monitoring_stopped")recent[key]=at+60000
  onClose(JSONObject().put("watch_id",w.id).put("rule_id",key.takeUnless{it=="automatic"})
   .put("event_id",w.event).put("status",reason).put("started_ms",w.started.takeIf{it>0}?:w.armed)
   .put("ended_ms",at).put("samples",w.samples))
 }
 @Synchronized fun context()=JSONArray(active.values.map{w->JSONObject().put("id",w.id).put("reason",w.reason)
  .put("bbox_2d",JSONArray(w.box)).put("event_id",w.event).put("member_id",w.member)})

 @Synchronized fun expire(at:Long){
  active.entries.removeAll{(key,w)->
   val interrupted=at-(w.last.takeIf{it>0}?:w.armed)>8000
   if(interrupted)closed(key,w,"evidence_interrupted",at)
   interrupted
  }
 }

 @Synchronized fun resolve(analysis:JSONObject,at:Long){
  val ids=analysis.optJSONArray("stillness_resolved")?:JSONArray()
  val events=analysis.optJSONArray("event_operations")?:JSONArray()
  val ended=(0 until events.length()).mapNotNull{events.optJSONObject(it)?.takeIf{row->row.optString("action")=="end"}?.optString("event_id")}.filter{it.isNotBlank()}.toSet()
  val resolved=(0 until ids.length()).map{ids.optString(it)}.toSet()
  active.entries.removeAll{(key,w)->
   val done=w.id in resolved||w.event in ended
   if(done)closed(key,w,"event_resolved",at)
   done
  }
 }

 @Synchronized fun arm(analysis:JSONObject,rules:JSONArray,at:Long,pose:Long,review:JSONArray?,eventIds:Set<String>){
  if(review!=null)return
  analysis.optJSONObject("stillness_watch")?.let{request->
   val reason=request.optString("reason")
   if(reason.isNotBlank())add("automatic",request,request.optJSONArray("bbox_2d"),reason,at,pose,"",request.optString("event_id").takeIf{it in eventIds}.orEmpty())
  }
  val matches=analysis.optJSONArray("rule_matches")?:return
  val byId=(0 until rules.length()).mapNotNull{rules.optJSONObject(it)}.associateBy{it.optString("id")}
  for(i in 0 until matches.length()){
   val match=matches.optJSONObject(i)?:continue
   if(!match.optBoolean("matches")||match.optDouble("confidence") !in .92..1.0)continue
   val rule=byId[match.optString("rule_id").ifBlank{match.optString("id")}]?:continue
   add(rule.optString("id"),rule.optJSONObject("stillness")?:continue,match.optJSONArray("bbox_2d"),rule.optString("condition"),at,pose,match.optString("member_id"),match.optString("event_id").takeIf{it in eventIds}.orEmpty())
  }
 }

 private fun add(key:String,policy:JSONObject,box:JSONArray?,reason:String,at:Long,pose:Long,member:String,event:String){
  if(key in active||active.size>=4||at<(recent[key]?:0))return
  val bounds=(0 until (box?.length()?:0)).map{box!!.optInt(it,-1)}
  if(bounds.size!=4||bounds.any{it !in 0..999}||bounds[2]-bounds[0]<60||bounds[3]-bounds[1]<60)return
  if(!validPolicy(policy))return
  active[key]=Watch(UUID.randomUUID().toString(),reason.take(240),bounds,policy.getInt("seconds"),policy.getDouble("motionBudget"),at,pose,member,event)
 }

 @Synchronized fun sample(frame:ContinuousCamera.Frame,pose:Long,eventEnded:(String)->Boolean={false}):JSONArray?{
  if(active.isEmpty())return null
  val time=frame.time
  val due=JSONArray()
  val iterator=active.iterator()
  val luma by lazy{ReviewedFrameGate.luma(frame.jpeg)}
  for((key,w) in iterator){
   if(time<=w.armed||time-w.last<1000)continue
   if(w.event.isNotBlank()&&eventEnded(w.event)){iterator.remove();closed(key,w,"event_resolved",time);continue}
   if(w.pose!=pose||time-(w.last.takeIf{it>0}?:w.armed)>8000){iterator.remove();closed(key,w,"evidence_interrupted",time);continue}
   val pixels=luma?:continue
   val old=w.pixels
   if(old==null){w.pixels=pixels;w.started=time;w.last=time;w.samples=1;continue}
   val l=w.box[0]*64/1000;val t=w.box[1]*36/1000
   val r=ceil(w.box[2]*64/1000.0).toInt();val b=ceil(w.box[3]*36/1000.0).toInt()
   var changed=0
   for(y in t until b)for(x in l until r){val i=y*64+x;if(abs((pixels[i].toInt() and 255)-(old[i].toInt() and 255))>25)changed++}
   w.total+=maxOf(0.0,changed.toDouble()/((r-l)*(b-t))-.01)
   w.pixels=pixels;w.last=time;w.samples++
   if(w.total>=w.threshold){iterator.remove();closed(key,w,"movement_observed",time);continue}
   if(time-w.started<w.seconds*1000L||w.samples<3)continue
   iterator.remove();closed(key,w,"review_requested",time)
   due.put(JSONObject().put("id",w.id).put("rule_id",key.takeUnless{it=="automatic"}).put("member_id",w.member).put("event_id",w.event)
    .put("reason",w.reason).put("bbox_2d",JSONArray(w.box)).put("started_ms",w.started).put("ended_ms",time)
    .put("samples",w.samples).put("cumulative_change",w.total).put("threshold",w.threshold))
  }
  recent.entries.removeAll{time>=it.value}
  return due.takeIf{it.length()>0}
 }

 companion object{
  fun validPolicy(p:JSONObject):Boolean{
   val s=p.optDouble("seconds")
   return s in 10.0..1800.0&&s==s.toInt().toDouble()&&p.optDouble("motionBudget") in .01..10.0
  }
 }
}
