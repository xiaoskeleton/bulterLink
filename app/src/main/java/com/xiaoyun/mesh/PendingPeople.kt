package com.xiaoyun.mesh

import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal class PendingPeople(private val node:MeshNode) {
 private data class Link(val key:String,val index:Int?=null)
 private data class Track(val id:String,var at:Long,var pose:Long,var box:JSONArray,var label:String,var expires:Long,
  var closed:Boolean=false,val links:LinkedHashMap<String,Link> = linkedMapOf(),val events:LinkedHashSet<String> = linkedSetOf())
 private data class Current(val index:Int,val track:Track,val profile:JSONObject?,val labels:List<String>)
 private val tracks=linkedMapOf<String,Track>()
 private val operations=java.util.IdentityHashMap<JSONObject,Track>()
 private val current=mutableListOf<Current>()
 private val handler=Handler(Looper.getMainLooper())
 private val expire=Runnable{prune()}
 private fun label(row:JSONObject)=row.optString("subject").ifBlank{row.optString("name")}.trim()
 private fun value(key:String)=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")

 @Synchronized private fun prune(){
  val now=System.currentTimeMillis()
  tracks.entries.removeAll{it.value.expires<=now}
  current.removeAll{it.profile==null&&it.track.id !in tracks}
  operations.entries.removeAll{it.value.id !in tracks}
  handler.removeCallbacks(expire)
  tracks.values.minOfOrNull{it.expires}?.let{handler.postDelayed(expire,(it-now).coerceAtLeast(1))}
 }
 @Synchronized fun context(at:Long,pose:Long):JSONArray{
  prune()
  return JSONArray(tracks.values.filter{!it.closed&&it.pose==pose&&at-it.at in 0..90000}.sortedByDescending{it.at}.take(8)
   .map{JSONObject().put("id",it.id).put("at_ms",it.at).put("bbox_2d",it.box).put("label",it.label)})
 }
 @Synchronized fun advance(analysis:JSONObject,at:Long,pose:Long,originalLabels:List<String>){
  prune();current.clear();operations.clear()
  val rows=analysis.optJSONArray("sightings")?:JSONArray()
  val interrupted=analysis.optString("occupancy")=="empty"||analysis.optBoolean("invalid_frame")||
   analysis.optJSONObject("scene_comparison")?.optString("type") in listOf("camera_repositioned","camera_rotated")||
   (analysis.optJSONObject("lens_obstruction")?.optDouble("coverage")?:0.0)>=.5
  val stored=JSONArray(tracks.values.map{JSONObject().put("id",it.id).put("at",it.at).put("pose",it.pose).put("box",it.box).put("closed",it.closed)})
  val plan=JSONObject(node.meshKernel.call("pendingPersonPlan",JSONArray().put(stored).put(rows).put(at).put(pose).put(interrupted).toString()))
  val closed=plan.getJSONArray("closed")
  for(i in 0 until closed.length())tracks[closed.getString(i)]?.closed=true
  val matches=plan.getJSONArray("matches")
  for(i in 0 until matches.length()){
   val match=matches.getJSONObject(i);val index=match.getInt("index");val row=rows.getJSONObject(index)
   val id=match.getString("id");val member=row.optString("member_id")
   val profile=if(member.isBlank())null else value("people/$member/profile")
   val existing=tracks[id]
   if(profile?.optString("kind")=="person"&&profile.optString("status") !in setOf("removed","merged")&&existing!=null){
    resolve(existing,profile);tracks.remove(id)
    current.add(Current(index,existing,profile,listOf(originalLabels.getOrElse(index){""},label(row),existing.label)))
   }else if(member.isBlank()){
    val track=existing?:Track("U"+UUID.randomUUID().toString().replace("-","").take(12),at,pose,match.getJSONArray("box"),label(row),0).also{
     if(tracks.size>=16)tracks.values.minByOrNull{t->t.at}?.let{old->tracks.remove(old.id)}
     tracks[it.id]=it
    }
    track.at=at;track.pose=pose;track.box=match.getJSONArray("box");track.label=label(row);track.expires=System.currentTimeMillis()+300000
    current.add(Current(index,track,null,listOf(originalLabels.getOrElse(index){""},track.label)))
   }
  }
  for(field in listOf("event_operations","activities")){
   val rowsForField=analysis.optJSONArray(field)?:continue
   for(i in 0 until rowsForField.length()){
    val op=rowsForField.optJSONObject(i)?:continue
    val hint=op.optString("pending_person_id");op.remove("pending_person_id")
    if(op.optString("member_id").isNotBlank())continue
    val entry=current.singleOrNull{if(hint.isNotBlank())it.track.id==hint else
     (label(op).isNotBlank()&&label(op) in it.labels)||op.optString("event_id") in it.track.events}?:continue
    if(entry.profile!=null)op.put("member_id",entry.profile.getString("id")).put("subject",entry.profile.getString("name"))
    else operations[op]=entry.track
   }
  }
  prune()
 }
 @Synchronized fun rememberObservation(key:String){
  for(entry in current)if(entry.profile==null)add(entry.track,key+"#"+entry.index,Link(key,entry.index))
 }
 @Synchronized fun rememberEvent(op:JSONObject,key:String,id:String){
  if(key.isBlank())return
  val track=operations[op]?:return
  if(id.isNotBlank()){
   track.events.add(id)
   if(track.events.size>240)track.events.remove(track.events.first())
  }
  add(track,key,Link(key))
 }
 private fun add(track:Track,token:String,link:Link){
  track.links[token]=link
  if(track.links.size>240)track.links.remove(track.links.keys.first())
 }
 private fun resolve(track:Track,profile:JSONObject){
  for(link in track.links.values){
   val original=value(link.key)?:continue
   val record=JSONObject(original.toString())
   val row=if(link.index==null)record else record.optJSONObject("analysis")?.optJSONArray("sightings")?.optJSONObject(link.index)
   if(row==null||row.optString("member_id").isNotBlank())continue
   row.put("member_id",profile.getString("id"))
   if(link.index==null)row.put("subject",profile.getString("name")).put("verified_member",true)
   else row.put("name",profile.getString("name")).put("identity_basis","resolved_pending_track")
   node.route("put",JSONObject().put("key",link.key).put("value",record))
  }
 }
}
