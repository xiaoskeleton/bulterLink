package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.time.Instant

class VideoEventLifecycle(private val node:MeshNode){
 private val prefix="events/household-lifecycle/"
 private val priorities=listOf("low","normal","high")

 private val current="life/event-current/"
 private val reviewed="life/event-reviewed/"
 private val ended="life/event-ended/"

 private fun active(at:Long):List<JSONObject>{
  val rows=node.store.prefix(current,256)
  return rows.keys().asSequence().mapNotNull(rows::optJSONObject).filter{
   it.optLong("observed_ms") in (at-86400000)..at&&node.store.get(ended+it.getString("id"))?.optBoolean("deleted")!=false
  }.groupBy{it.getString("id")}.values.map{group->group.maxWith(compareBy<JSONObject>{it.optLong("observed_ms")}.thenBy{it.optString("camera")})}
 }

 fun context(camera:String,at:Long,reviews:JSONArray?=null):List<JSONObject>{
  val focus=if(reviews==null)emptySet() else (0 until reviews.length()).map(reviews::getString).toSet()
  val rows=active(at).sortedWith(compareByDescending<JSONObject>{it.optString("id") in focus}.thenByDescending{it.optLong("observed_ms")})
  val (local,remote)=rows.partition{it.optString("camera")==camera}
  return (local.take(8)+remote.take(maxOf(4,12-local.size))+local.drop(8).take(4)).take(12).map{row->
   JSONObject().put("id",row.getString("id")).put("title",row.optString("activity_label")).put("subject",row.optString("subject"))
    .put("detail",row.optString("activity_context")).put("importance",row.optString("importance"))
    .put("camera",row.optString("camera")).put("room",row.optString("room")).put("started_ms",row.optLong("started_ms"))
    .put("last_seen_ms",row.optLong("observed_ms")).put("review_interval_s",row.opt("review_interval_s")?:600).apply{
     row.optString("member_id").takeIf{it.isNotBlank()}?.let{put("member_id",it)}
     row.optJSONArray("event_objects")?.takeIf{it.length()>0}?.let{put("objects",it)}
    }
  }
 }

 fun dueReviews(camera:String,at:Long,temporary:Boolean):JSONArray{
  val events=active(at).filter{it.optString("camera")==camera}
  val lastReview=node.store.get(reviewed+camera)?.optJSONObject("value")?.optLong("at")?:0L
  val args=JSONArray().put(JSONArray(events)).put(camera).put(at).put(lastReview).put(temporary)
  return JSONArray(node.meshKernel.call("openVideoEventReview",args.toString()))
 }

 fun markReview(camera:String,at:Long){
  put(reviewed+camera,JSONObject().put("at",at))
 }

 fun forObservation(key:String):JSONObject{
  val nodes=JSONArray();val result=JSONObject().put("nodes",nodes)
  if(!key.startsWith("events/"))return result
  val row=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")?:return result
  if(row.optString("kind")!="video_observation")return result
  val operations=row.optJSONObject("analysis")?.optJSONArray("event_operations")?:return result
  val start=row.optLong("started_ms");val end=row.optLong("ended_ms")
  if(start<=0||end<start)return result
  val suffix=ScheduledTasks.hash(key).take(16);val seen=HashSet<String>()
  for(i in 0 until minOf(16,operations.length())){
   val operation=operations.optJSONObject(i)?:continue
   val create=operation.optString("action")=="create"
   val id=if(create||operation.optString("action")=="instant")ScheduledTasks.hash("$key:$i").take(32) else operation.optString("event_id")
   if(!id.matches(Regex("[a-f0-9]{32}")))continue
   val offsets=listOf(operation.optDouble("offset_ms"),operation.optDouble("end_offset_ms"))
   for((index,offset) in offsets.withIndex()){
    if(index==1&&(!create||!offset.isFinite()))continue
    val at=if(offset.isFinite())start+kotlin.math.round(offset.coerceIn(0.0,(end-start).toDouble())).toLong() else end
    val stem=prefix+id+"/";val timestamp=Instant.ofEpochMilli(at).toString();val tail="-"+suffix+(if(index==1)"-end" else "")
    val entry=node.store.get(stem+timestamp+tail)?:if(at%1000L==0L)node.store.get(stem+timestamp.replace("Z",".000Z")+tail) else null
    val item=entry?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")?:continue
    if(seen.add(id+":"+item.optString("phase")))nodes.put(item)
   }
  }
  return result
 }

 fun read(args:JSONObject):JSONObject{
  val id=args.optString("id");require(id.matches(Regex("[a-f0-9]{32}"))){"无效的家庭事件 ID"}
  val stem=prefix+id+"/";val ceiling=stem.dropLast(1)+"0";val before=args.optString("before")
  require(before.isEmpty()||before.startsWith(stem)&&before<ceiling){"无效的事件游标"}
  val limit=args.optInt("limit",24).coerceIn(1,100);val nodes=JSONArray();var next=""
  node.store.db.rawQuery("SELECT k,json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? ORDER BY k DESC LIMIT ?",arrayOf(stem,before.ifBlank{ceiling},(limit+1).toString())).use{cursor->
   var last=""
   while(cursor.moveToNext()){
    if(nodes.length()==limit){next=last;break}
    last=cursor.getString(0);nodes.put(JSONObject(cursor.getString(1)).getJSONObject("value"))
   }
  }
  return JSONObject().put("id",id).put("nodes",nodes).put("before",next)
 }

 data class Result(val routineUpdatesOnly:Boolean=false,val highPriority:Boolean=false,val motionEvents:JSONArray=JSONArray(),val associationEvents:List<VideoAssociation.Entry> = emptyList())

 internal fun apply(analysis:JSONObject,clip:VideoClipGate.Clip,camera:String,observation:String,offered:List<JSONObject>,objectHints:JSONObject=JSONObject(),pendingPeople:PendingPeople?=null):Result{
  val ops=analysis.optJSONArray("event_operations")?:return Result()
  if(ops.length()==0)return Result()
  val available=active(clip.end).associateBy{it.getString("id")}
  val objects=HashMap<String,JSONObject>()
  for(field in listOf("candidates","nearby_catalog")){
   val candidates=objectHints.optJSONArray(field)?:continue
   for(i in 0 until candidates.length()){
    val candidate=candidates.optJSONObject(i)?:continue
    val ids=listOf("track_id","id","object_id").map{candidate.optString(it)}.filter{it.isNotBlank()}
    val id=ids.firstOrNull()?:continue
    for(alias in ids)objects[alias]=JSONObject().put("id",id).put("name",candidate.optString("name"))
   }
  }
  val permitted=offered.map{it.getString("id")}.toSet()
  val seen=HashSet<String>()
  val motionEvents=JSONArray()
  val associationEvents=mutableListOf<VideoAssociation.Entry>()
  var highPriority=false
  var routineUpdatesOnly=ops.length()<=16
  for(i in 0 until minOf(16,ops.length())){
   val op=ops.optJSONObject(i)
   if(op==null){routineUpdatesOnly=false;continue}
   val action=op.optString("action");val create=action=="create";val instant=action=="instant";val fresh=create||instant
   val id=if(fresh)ScheduledTasks.hash("$observation:$i").take(32) else op.optString("event_id")
   val old=if(fresh)null else available[id]
   val title=op.optString("title").trim().take(80);val detail=op.optString("detail").trim().take(300)
   val importanceValue=if(op.isNull("importance"))old?.optString("importance") else op.optString("importance")
   val priority=priorities.indexOf(importanceValue.orEmpty())
   if(action !in listOf("create","instant","update","end")||priority<0||detail.isEmpty()||
    (if(fresh)title.isEmpty() else old==null||id !in permitted||id in seen)){
    routineUpdatesOnly=false;continue
   }
   if(old!=null&&old.optString("camera")!=camera&&node.meshKernel.call("videoEventInView",JSONArray().put(op).put(old).put(camera).put(analysis.optJSONArray("sightings")).toString())!="true"){routineUpdatesOnly=false;continue}
   seen.add(id)
   val offset=op.optDouble("offset_ms").takeIf{it.isFinite()}?.coerceIn(0.0,(clip.end-clip.start).toDouble())
   val observed=offset?.let{clip.start+kotlin.math.round(it).toLong()}?:clip.end
   if(old!=null&&observed<old.optLong("observed_ms")){routineUpdatesOnly=false;continue}
   val importance=priorities[priority]
   pendingPeople?.bindExistingEvent(op,old)
   val member=op.optString("member_id");val profile=node.store.get("people/$member/profile")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
   val requested=JSONArray()
   op.optJSONArray("object_ids")?.let{for(i in 0 until minOf(8,it.length()))objects[it.optString(i)]?.let(requested::put)}
   val related=JSONArray(node.meshKernel.call("continuingVideoObjects",JSONArray().put(op)
    .put(old?.optJSONArray("event_objects")?:JSONArray()).put(requested).toString()))
   val input=node.inputContext(camera);val configuredRoom=input.optString("room")
   val evidence=JSONObject().put("event_key",observation).put("source_device_id",camera).put("owner_node_id",node.id)
    .put("from_ms",clip.start).put("to_ms",clip.end)
   val at=Instant.ofEpochMilli(observed).toString()
   val endTime=op.optDouble("end_offset_ms").takeIf{it in (observed-clip.start).toDouble()..(clip.end-clip.start).toDouble()}?.let{clip.start+kotlin.math.round(it).toLong()}
   val continued=old?.takeUnless{node.meshKernel.call("replacedVideoPerson",JSONArray().put(op).toString())=="true"}
   val row=JSONObject().put("kind","life_activity").put("id",id).put("phase",if(instant)"instant" else if(create)"start" else if(action=="end")"end" else "update")
    .put("activity_label",title.ifBlank{old?.optString("activity_label").orEmpty()}).put("type",old?.optString("type")?:op.optString("activity_type").take(40).ifBlank{"other"})
    .put("subject",profile?.optString("name")?:op.optString("subject").trim().take(80).ifBlank{continued?.optString("subject").orEmpty()})
    .put("member_id",if(profile!=null)member else continued?.optString("member_id").orEmpty()).put("verified_member",profile!=null||continued?.optBoolean("verified_member")==true)
    .put("activity_context",detail).put("importance",importance).put("event_objects",related).put("co_participants",continued?.optJSONArray("co_participants")?:JSONArray()).put("camera",camera)
    .put("room",node.rooms.location(camera,configuredRoom)).put("room_id",node.rooms.roomId(camera,configuredRoom)).put("observed_ms",observed)
    .put("started_ms",old?.optLong("started_ms")?:observed).put("ended_ms",if(instant)endTime?:observed else if(action=="end")observed else JSONObject.NULL)
    .put("evidence",evidence).put("first_evidence",old?.optJSONObject("first_evidence")?:evidence).put("at",at)
   if(!instant&&action!="end"&&endTime==null){
    val args=JSONArray().put(op.opt("review_interval_s")).put(old?.opt("review_interval_s"))
    row.put("review_interval_s",node.meshKernel.call("videoReviewInterval",args.toString()).toInt())
   }
   val ref=pendingPeople?.mention(op)?:row.optString("member_id").takeIf{it.isNotBlank()}?.let{
    val sightings=analysis.optJSONArray("sightings")?:JSONArray()
    val sighting=(0 until sightings.length()).mapNotNull(sightings::optJSONObject).firstOrNull{person->person.optString("member_id")==it}
    val description=JSONTokener(node.meshKernel.call("videoPersonDescription",JSONArray().put(sighting?:JSONObject().put("subject",op.optString("subject"))).toString())).nextValue()
    JSONObject().put("id","person:"+it).put("member_id",it).put("name",row.optString("subject"))
     .put("label",op.optString("subject").ifBlank{row.optString("subject")}).put("display",description)
   }?:node.meshKernel.call("continuedVideoPersonRef",JSONArray().put(row).put(continued).put(op.optString("subject").trim().take(80)).toString())
    .takeUnless{it=="null"}?.let(::JSONObject)
   if(ref!=null){
    val updated=JSONObject(node.meshKernel.call("attachVideoPersonText",JSONArray().put(row).put(ref)
     .put(JSONArray(listOf("activity_label","activity_context","subject"))).put(true).toString()))
    for(field in updated.keys())row.put(field,updated.get(field))
    val mention=ref.optString("member_id").ifBlank{ref.getString("id")}
    row.put("subject","[[p:$mention]]")
    val references=row.optJSONObject("person_refs")?:JSONObject().also{row.put("person_refs",it)}
    if(!references.has(mention))references.put(mention,ref)
   }
   row.put("co_participants",JSONArray(node.meshKernel.call("videoEventCompanions",JSONArray().put(op)
    .put(old?.optJSONArray("co_participants")).put(analysis.optJSONArray("sightings")).put(row).toString())))
   val withObjects=JSONObject(node.meshKernel.call("attachVideoObjectText",JSONArray().put(row).toString()))
   for(field in withObjects.keys())row.put(field,withObjects.get(field))
   val key=prefix+id+"/"+at+"-"+ScheduledTasks.hash(observation).take(16)
   if(node.store.get(key)?.optBoolean("deleted")==false){routineUpdatesOnly=false;continue}
   node.route("put",JSONObject().put("key",key).put("value",row))
   val associationKeys=mutableListOf(key)
   pendingPeople?.rememberEvent(op,key,id,row.optJSONArray("co_participants"))
   if(action=="end")put(ended+id,JSONObject().put("observed_ms",observed).put("evidence",evidence))
   else if(create&&endTime!=null){
    val end=endTime;val endedAt=Instant.ofEpochMilli(end).toString()
    val edge=prefix+id+"/"+endedAt+"-"+ScheduledTasks.hash(observation).take(16)+"-end"
    associationKeys.add(edge)
    put(edge,JSONObject(row.toString()).put("phase","end").put("at",endedAt).put("observed_ms",end).put("ended_ms",end))
    pendingPeople?.rememberEvent(op,edge,id,row.optJSONArray("co_participants"))
    put(ended+id,JSONObject().put("observed_ms",end).put("evidence",evidence))
   }else if(!instant){
    val currentKey=current+id+"/"+ScheduledTasks.hash(camera).take(16)
    if((node.store.get(currentKey)?.optJSONObject("value")?.optLong("observed_ms")?:-1)<=observed){put(currentKey,row);associationKeys.add(currentKey);pendingPeople?.rememberEvent(op,currentKey,id,row.optJSONArray("co_participants"))}
   }
   if(action!="end")associationEvents.add(VideoAssociation.Entry(row,associationKeys))
   if(!instant){
    val ids=JSONArray()
    op.optJSONArray("object_ids")?.let{for(j in 0 until it.length())ids.put(it.optString(j))}
    for(j in 0 until related.length())ids.put(related.optJSONObject(j)?.optString("id"))
    motionEvents.put(JSONObject().put("id",id).put("closed",action=="end"||create&&endTime!=null)
     .put("member_id",row.optString("member_id")).put("pending_person_id",op.optString("pending_person_id"))
     .put("subject",row.optString("subject")).put("person_changed",op.optBoolean("person_changed"))
     .put("objects",ids).put("replaced_objects",op.optJSONArray("replaced_object_ids")))
   }
   highPriority=highPriority||importance=="high"
   if(routineUpdatesOnly)routineUpdatesOnly=node.meshKernel.call("videoUpdateAllowsBackoff",JSONArray().put(action).put(importance).toString())=="true"
  }
  return Result(routineUpdatesOnly,highPriority,motionEvents,associationEvents)
 }

 private fun put(key:String,value:JSONObject){node.route("put",JSONObject().put("key",key).put("value",value))}
}
