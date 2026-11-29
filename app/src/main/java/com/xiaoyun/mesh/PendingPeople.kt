package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import kotlin.math.abs

internal class PendingPeople(private val node:MeshNode,private val camera:String) {
 private data class Current(val index:Int,val track:JSONObject,val profile:JSONObject?,val labels:List<String>,
  val links:MutableMap<String,JSONObject> = linkedMapOf(),val events:MutableSet<String> = linkedSetOf())
 data class Context(val tracks:JSONArray,val images:JSONArray,val imageIds:JSONArray)
 private val suffix=ScheduledTasks.hash(camera).take(16)
 private val operations=java.util.IdentityHashMap<JSONObject,Current>()
 private val current=mutableListOf<Current>()
 private var singlePerson=false
 private fun visiblePerson(row:JSONObject)=row.optString("kind")=="person"&&row.optBoolean("visible",true)&&row.optString("person_track")!="left"
 private fun lookup(at:Long):List<JSONObject>{
  val now=System.currentTimeMillis()
  val seen=linkedMapOf<String,JSONObject>()
  for(row in values(node.store.prefix(statePrefix,512))){
   val id=row.optString("id")
   if(!valid.matches(id)||row.optLong("expires")<=now||at-row.optLong("at") !in 0..idleMs)continue
   val old=seen[id]
   val local=row.optString("camera")==camera&&!row.optBoolean("closed")
   val oldLocal=old?.optString("camera")==camera&&old?.optBoolean("closed")==false
   if(old==null||(if(local!=oldLocal)local else row.optLong("at")>old.optLong("at")))seen[id]=row
  }
  return seen.values.sortedByDescending{it.optLong("at")}.take(16)
 }
 @Synchronized fun context(at:Long,pose:Long):Context{
  val tracks=JSONArray();val images=JSONArray();val ids=JSONArray()
  for(row in lookup(at)){
   val id=row.getString("id")
   if(value(node,resolvedPrefix+id)!=null)continue
   val source=row.optString("camera")
   val local=source==camera&&row.optLong("pose")==pose&&!row.optBoolean("closed")&&at-row.optLong("at")<=90000
   val sample=value(node,samplePrefix+id+"/"+ScheduledTasks.hash(source).take(16))
   val attach=ids.length()<2&&sample?.optString("jpeg")?.isNotBlank()==true
   if(attach&&sample!=null){
    ids.put(id)
    images.put(JSONObject().put("type","text").put("text","下一张是临时人物 $id 在 $source 的历史参考截图，不是本次现场。"))
    images.put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,"+sample.getString("jpeg"))))
   }
   if(local||attach)tracks.put(JSONObject().put("id",id).put("camera",source).put("at_ms",row.optLong("at"))
    .put("bbox_2d",row.optJSONArray("box")).put("label",row.optString("label")).put("clothing",row.optString("clothing"))
    .put("reference_image",attach).put("same_view",local))
   if(tracks.length()>=8)break
  }
  return Context(tracks,images,ids)
 }
 @Synchronized fun advance(analysis:JSONObject,at:Long,pose:Long,originalLabels:List<String>,offeredImages:JSONArray=JSONArray(),offeredEvents:List<JSONObject> = emptyList()){
  current.clear();operations.clear()
  val rows=analysis.optJSONArray("sightings")?:JSONArray()
  singlePerson=items(rows).count(::visiblePerson)==1
  val interrupted=analysis.optString("occupancy")=="empty"||analysis.optBoolean("invalid_frame")||
   analysis.optJSONObject("scene_comparison")?.optString("type") in listOf("camera_repositioned","camera_rotated")||
   (analysis.optJSONObject("lens_obstruction")?.optDouble("coverage")?:0.0)>=.5
  val prior=lookup(at)
  val updates=items(analysis.optJSONArray("event_operations")).filter{op->op.optString("action") in listOf("update","end")&&
   offeredEvents.any{it.optString("id")==op.optString("event_id")&&it.optString("camera")==camera}}
  val replaced=updates.filter{node.meshKernel.call("replacedVideoPerson",JSONArray().put(it).toString())=="true"}.map{it.getString("event_id")}.toSet()
  val eventIds=updates.map{it.getString("event_id")}.filter{it !in replaced}
  val plan=JSONObject(node.meshKernel.call("pendingPersonPlan",JSONArray().put(JSONArray(prior.filter{row->strings(row.optJSONArray("events")).none{it in replaced}})).put(rows)
   .put(at).put(pose).put(interrupted).put(camera).put(offeredImages).put(JSONArray(eventIds)).toString()))
  val closed=plan.getJSONArray("closed")
  for(i in 0 until closed.length()){
   val key=statePrefix+closed.getString(i)+"/"+suffix
   value(node,key)?.takeUnless{it.optBoolean("closed")}?.let{put(node,key,JSONObject(it.toString()).put("closed",true))}
  }
  for(match in items(plan.getJSONArray("matches"))){
   val index=match.getInt("index");val row=rows.getJSONObject(index);val id=match.optString("id")
   val resolved=if(id.isBlank())null else value(node,resolvedPrefix+id)
   val member=row.optString("member_id")
   val previous=if(resolved==null||member==resolved.optString("member_id"))prior.firstOrNull{it.optString("id")==id}else null
   val profile=if(member.isBlank())null else value(node,"people/$member/profile")
   val nextToSamePerson=member.isNotBlank()&&(0 until rows.length()).any{i->i!=index&&rows.optJSONObject(i)?.let{other->other.optString("kind")=="person"&&other.optBoolean("visible",true)&&other.optString("member_id")==member}==true}
   if(profile?.optString("kind")=="person"&&profile.optString("status") !in setOf("removed","merged")&&previous!=null&&!nextToSamePerson&&
    (resolved==null||resolved.optString("member_id")==member)){
    if(resolved==null)put(node,resolvedPrefix+id,JSONObject().put("member_id",member).put("expires",System.currentTimeMillis()+2*idleMs))
    current.add(Current(index,previous,profile,listOf(originalLabels.getOrElse(index){""},label(row),previous.optString("label"))))
   }else if(row.optString("member_id").isBlank()){
    val useId=previous?.optString("id")?:"U"+UUID.randomUUID().toString().replace("-","").take(12)
    val old=value(node,statePrefix+useId+"/"+suffix)
    val track=JSONObject().put("id",useId).put("camera",camera).put("at",at).put("pose",pose).put("box",match.optJSONArray("box"))
     .put("label",JSONArray("["+node.meshKernel.call("videoPersonDescription",JSONArray().put(row).put(old?.optString("label")).toString())+"]").getString(0)).put("closed",false).put("clothing",row.optString("clothing").take(80))
      .put("spatial",match.optBoolean("spatial")).put("angle",row.optString("view_angle")).put("offset",row.optLong("frame_offset_ms",-1)).put("expires",System.currentTimeMillis()+idleMs)
    if(previous==null){
     val summary=JSONObject(track.toString());summary.remove("offset")
     put(node,statePrefix+useId+"/"+suffix,summary.put("events",JSONArray()))
    }
    val events=(strings(old?.optJSONArray("events"))+strings(previous?.optJSONArray("events"))).toCollection(linkedSetOf())
    current.add(Current(index,track,null,listOf(originalLabels.getOrElse(index){""},label(row)),events=events))
   }
  }
  for(entry in current){
   val profile=entry.profile
   val ref=JSONObject().put("id",entry.track.getString("id"))
    .put("label",entry.labels.firstOrNull{it.isNotBlank()&&it!=profile?.optString("name")}?:entry.track.optString("label"))
    .put("display",entry.track.optString("label")).put("member_id",profile?.optString("id")).put("name",profile?.optString("name"))
   val updated=JSONObject(node.meshKernel.call("attachVideoObservationPerson",JSONArray().put(analysis).put(entry.index).put(ref).toString()))
   for(key in updated.keys())if(key!="sightings")analysis.put(key,updated.get(key))
  }
  for(i in 0 until rows.length()){
   val row=rows.optJSONObject(i)?:continue
   val id=row.optString("member_id")
   if(id.isBlank())continue
   val profile=value(node,"people/$id/profile")?.takeIf{it.optString("kind")=="person"}?:continue
   val ref=JSONObject().put("id",id).put("member_id",id).put("label",originalLabels.getOrNull(i)?.ifBlank{null}?:profile.optString("name")).put("name",profile.optString("name"))
   val updated=JSONObject(node.meshKernel.call("attachVideoObservationPerson",JSONArray().put(analysis).put(i).put(ref).toString()))
   for(key in updated.keys())if(key!="sightings")analysis.put(key,updated.get(key))
  }
  for(row in items(rows)){
   row.remove("pending_person_id");row.remove("pending_person_confidence");row.remove("pending_person_evidence")
  }
  for(field in listOf("event_operations","activities"))for(op in items(analysis.optJSONArray(field))){
   val hint=op.optString("pending_person_id").ifBlank{op.optJSONObject("person_refs")?.keys()?.asSequence()?.firstOrNull{valid.matches(it)}.orEmpty()};op.remove("pending_person_id")
   if(op.optString("member_id").isNotBlank())continue
   val entry=current.singleOrNull{
    val actor=JSONObject().put("subject",label(op)).put("event_id",op.optString("event_id"))
    val events=it.events+strings(it.track.optJSONArray("events"))
    node.meshKernel.call("videoPendingEventMatch",JSONArray().put(actor).put(hint).put(it.track.optString("id"))
     .put(JSONArray(it.labels)).put(JSONArray(events)).put(singlePerson).toString())=="true"
   }?:continue
   val ref=JSONObject().put("id",entry.track.getString("id")).put("label",label(op).ifBlank{entry.track.optString("label")})
    .put("display",entry.track.optString("label")).put("member_id",entry.profile?.optString("id")).put("name",entry.profile?.optString("name"))
   val updated=JSONObject(node.meshKernel.call("attachVideoPersonText",JSONArray().put(op).put(ref)
    .put(JSONArray(listOf("title","detail","subject","description"))).put(true).toString()))
   for(key in updated.keys())op.put(key,updated.get(key))
   if(entry.profile!=null)op.put("member_id",entry.profile.getString("id")).put("subject","[[p:"+entry.profile.getString("id")+"]]")
   else operations[op]=entry
  }
 }
 @Synchronized fun rememberObservation(key:String){
  for(entry in current)if(entry.profile==null)add(entry,key+"#"+entry.index,JSONObject().put("key",key).put("index",entry.index))
 }
 @Synchronized fun bindExistingEvent(op:JSONObject,previous:JSONObject?){
  if(op.optString("member_id").isNotBlank()||operations.containsKey(op)||!singlePerson||current.size!=1||
   previous==null||previous.optString("member_id").isNotBlank()||previous.optString("camera")!=camera)return
  val entry=current.single()
  val evidence=previous.optJSONObject("evidence")?:return
  val original=evidence.optString("event_key").ifBlank{return}
  val at=evidence.optLong("to_ms",-1)
  if(at<0)return
  val shard=value(node,linkPrefix+entry.track.getString("id")+"/"+suffix+"/"+at)?:return
  if(items(shard.optJSONArray("links")).none{it.optString("key")==original&&it.has("index")})return
  val people=items(value(node,original)?.optJSONObject("analysis")?.optJSONArray("sightings")).filter(::visiblePerson)
  if(people.size!=1||people[0].optString("member_id").isNotBlank())return
  if(entry.profile!=null)op.put("member_id",entry.profile.getString("id")).put("subject",entry.profile.getString("name"))
  else operations[op]=entry
 }
 @Synchronized fun mention(op:JSONObject):JSONObject?{
  val track=operations[op]?.track?:return null
  return JSONObject().put("id",track.getString("id")).put("label",track.optString("label"))
 }
 @Synchronized fun rememberEvent(op:JSONObject,key:String,id:String,companions:JSONArray?=null){
  if(key.isBlank())return
  for(i in 0 until (companions?.length()?:0)){
   val pending=companions?.optJSONObject(i)?.optString("pending_person_id").orEmpty()
   val other=current.firstOrNull{it.profile==null&&it.track.optString("id")==pending}?:continue
   add(other,key+"#companion",JSONObject().put("key",key).put("companion",true))
  }
  val entry=operations[op]?:return
  if(id.isNotBlank())entry.events.add(id)
  add(entry,key,JSONObject().put("key",key))
 }
 private fun add(entry:Current,token:String,link:JSONObject){
  entry.links[token]=link
  if(entry.links.size>240)entry.links.remove(entry.links.keys.first())
 }
 @Synchronized fun flush(frames:List<ContinuousCamera.Frame>,start:Long){
  for(entry in current){
   if(entry.profile!=null)continue
   val track=entry.track;val at=track.getLong("at");val key=track.getString("id")+"/"+suffix
   val offset=track.optLong("offset",-1)
   val summary=JSONObject(track.toString());summary.remove("offset")
   put(node,statePrefix+key,summary.put("events",JSONArray(entry.events.toList().takeLast(240))))
   for((prefix,companion) in listOf(linkPrefix to false,companionLinkPrefix to true)){
    val links=entry.links.values.filter{it.optBoolean("companion")==companion}
    if(links.isNotEmpty())put(node,prefix+key+"/"+at,JSONObject().put("links",JSONArray(links)))
   }
   val old=value(node,samplePrefix+key)
   if(!track.optBoolean("spatial")||old!=null&&at-old.optLong("at")<60000||frames.isEmpty())continue
   val target=if(offset>=0)start+offset else at
   val frame=frames.minByOrNull{abs(it.time-target)}?.takeIf{abs(it.time-target)<=1200}?:continue
   val box=node.timeline.sceneKnowledge.box(track.optJSONArray("box"))?:continue
   val jpg=node.timeline.sceneKnowledge.crop(frame.jpeg,box)?:continue
   if(jpg.length<=40000)put(node,samplePrefix+key,JSONObject().put("id",track.getString("id")).put("at",at)
    .put("jpeg",jpg).put("captured_at",frame.time).put("angle",track.optString("angle")).put("clothing",track.optString("clothing")).put("input_device_id",camera).put("expires",track.getLong("expires")+60000))
  }
  if(current.any{it.profile!=null})maintain(node)
 }
 companion object{
  private const val idleMs=86400000L
  private const val grace=30000L
  private const val statePrefix="internal/pending-person/state/"
  private const val samplePrefix="internal/pending-person/sample/"
  private const val resolvedPrefix="internal/pending-person/resolved/"
  private const val linkPrefix="internal/pending-person/links/"
  private const val companionLinkPrefix="internal/pending-person/companion-links/"
  private val valid=Regex("U[a-f0-9]{12}")
  private fun label(row:JSONObject)=row.optString("subject").ifBlank{row.optString("name")}.trim()
  private fun items(rows:JSONArray?)=(0 until (rows?.length()?:0)).mapNotNull{rows?.optJSONObject(it)}
  private fun strings(rows:JSONArray?)=(0 until (rows?.length()?:0)).mapNotNull{rows?.optString(it)}
  private fun values(rows:JSONObject)=rows.keys().asSequence().mapNotNull(rows::optJSONObject).toList()
  private fun value(node:MeshNode,key:String)=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
  private fun put(node:MeshNode,key:String,row:JSONObject?){
   node.route("put",JSONObject().put("key",key).put("value",row?:JSONObject.NULL).put("deleted",row==null))
  }
  fun maintain(node:MeshNode){
   if(!node.running)return
   val now=System.currentTimeMillis()
   val states=node.store.prefix(statePrefix,4096)
   val groups=states.keys().asSequence().mapNotNull{key->states.optJSONObject(key)?.let{key to it}}.groupBy{it.second.optString("id")}
   for((id,rows) in groups){
    if(!valid.matches(id))continue
    val resolved=value(node,resolvedPrefix+id)
    val profile=resolved?.optString("member_id")?.let{value(node,"people/$it/profile")}
    val expired=rows.all{it.second.optLong("expires")+grace<=now}
    if(!expired&&profile==null)continue
    if(node.personAppearance.supplementsEnabled&&profile?.optString("kind")=="person"&&profile.optString("status") !in setOf("observed","removed","merged")){
     for(sample in values(node.store.prefix(samplePrefix+id+"/",16))){
      val angle=sample.optString("angle");val at=sample.optLong("captured_at")
      if(angle !in listOf("side","rear")||at<=0||sample.optString("jpeg").isBlank())continue
      val key="person-appearance/pending/"+profile.getString("id")+"/"+angle+"/"+at
      if(node.store.get(key)==null)put(node,key,JSONObject().put("at",at).put("pose",angle).put("jpeg",sample.getString("jpeg"))
       .put("clothing",sample.optString("clothing")).put("input_device_id",sample.optString("input_device_id")))
     }
    }
    for(prefix in listOf(linkPrefix,companionLinkPrefix)){
     val linked=node.store.prefix(prefix+id+"/",50000)
     for(key in linked.keys()){
     val links=items(linked.getJSONObject(key).optJSONArray("links"))
     val applied=if(profile?.optString("kind")=="person"&&profile.optString("status") !in setOf("removed","merged"))
      links.map{attribute(node,it,profile,id)}.all{it} else false
      if(applied||expired)put(node,key,null)
     }
    }
    if(expired){
     for((key,_) in rows)put(node,key,null)
     for(key in node.store.prefix(samplePrefix+id+"/",64).keys())put(node,key,null)
    }
   }
   for(prefix in listOf(samplePrefix,resolvedPrefix)){
    val entries=node.store.prefix(prefix,4096)
    for(key in entries.keys())if(entries.getJSONObject(key).optLong("expires")+grace<=now)put(node,key,null)
   }
  }
  private fun attribute(node:MeshNode,link:JSONObject,profile:JSONObject,trackId:String):Boolean{
   val key=link.optString("key")
   if(!key.startsWith("events/")&&!key.startsWith("life/event-current/"))return true
   val original=value(node,key)?:return false
   val record=JSONObject(original.toString())
   if(link.optBoolean("companion")){
    val args=JSONArray().put(record).put(trackId).put(profile).toString()
    val updated=JSONObject(node.meshKernel.call("resolvedVideoEventCompanionRecord",args))
    if(updated.length()>0)put(node,key,updated)
    return true
   }
   val sighting=link.has("index")
   val row=if(sighting)record.optJSONObject("analysis")?.optJSONArray("sightings")?.optJSONObject(link.getInt("index")) else record
   val member=profile.getString("id")
   if(row==null||row.optString("member_id").let{it.isNotBlank()&&it!=member})return true
   val people=record.optJSONObject("analysis")?.optJSONArray("sightings")
   if(sighting&&people!=null&&(0 until people.length()).any{i->i!=link.getInt("index")&&people.optJSONObject(i)?.let{other->other.optString("kind")=="person"&&other.optBoolean("visible",true)&&other.optString("member_id")==member}==true})return true
   val ref=JSONObject().put("id",trackId).put("label",row.optString("name").ifBlank{row.optString("subject")})
    .put("member_id",member).put("name",profile.getString("name"))
   row.put("member_id",member)
   if(sighting)row.put("name",profile.getString("name")).put("identity_basis","resolved_pending_track")
   else row.put("subject","[[p:$member]]").put("verified_member",true)
   if(sighting){
    val analysis=JSONObject(node.meshKernel.call("attachVideoObservationPerson",JSONArray().put(record.getJSONObject("analysis"))
     .put(link.getInt("index")).put(ref).toString()))
    record.put("analysis",analysis)
    put(node,key,record)
   }else{
    val updated=JSONObject(node.meshKernel.call("attachVideoPersonText",JSONArray().put(record).put(ref)
     .put(JSONArray(listOf("activity_label","activity_context","title","text","subject"))).put(true).toString()))
    put(node,key,updated)
   }
   return true
  }
 }
}
