package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Locale

internal class ObjectTracks(private val node:MeshNode) {
 private val prefix="scene/object-events/"
 private val actions=setOf("pickup","carry_out","carry_in","put_down","drink","use","move")
 private val carrying=setOf("pickup","carry_in","drink","use")
 private fun normalized(value:String)=Normalizer.normalize(value,Normalizer.Form.NFKC).lowercase(Locale.ROOT).replace(Regex("[^\\p{L}\\p{N}]"),"")
 private fun rows(key:String,limit:Int):List<JSONObject>{
  val value=node.store.prefix(key,limit)
  return value.keys().asSequence().mapNotNull(value::optJSONObject).toList()
 }
 private fun recent(at:Long)=rows(prefix,96).filter{at-it.optLong("at_ms") in 0..900000}
  .sortedWith(compareByDescending<JSONObject>{it.optLong("at_ms")}.thenBy{it.optString("id")})
  .distinctBy{it.optString("track_id")}
 fun context(camera:String,at:Long)=JSONArray(recent(at).filter{
  it.optString("camera")==camera||it.optString("action")=="carry_out"&&at-it.optLong("at_ms")<=90000
 }.take(8).map{row->JSONObject().apply{
  for(field in listOf("track_id","name","camera","room","at_ms","action","position","member_id"))put(field,row.opt(field))
 }})
 @Synchronized fun observe(rows:List<JSONObject>,camera:String,room:String,evidence:JSONObject,anchors:Map<Int,JSONObject> = emptyMap(),explicitIdentity:Boolean=false):Map<Int,String>{
  val at=evidence.getLong("to_ms");val recent=recent(at);val used=HashSet<String>();val links=HashMap<Int,String>()
  for((index,row) in rows.take(24).withIndex()){
   val motion=row.optJSONObject("motion")?:continue
   val name=row.optString("name").trim().take(80);val position=row.optString("room_position").ifBlank{row.optString("position")}.trim().take(120)
   val action=motion.optString("action");val member=motion.optString("member_id").take(80)
   if(row.optString("kind")!="object"||!row.optBoolean("visible")||name.isBlank()||!motion.optBoolean("direct")||
    !motion.optBoolean("single_item")||action !in actions||motion.optDouble("confidence") !in .9..1.0)continue
   val from=normalized(motion.optString("from_position"))
   val candidates=recent.filter{prior->
    val gap=at-prior.optLong("at_ms");val before=prior.optString("action")
    if(gap<=0||ObjectIdentity.label(prior.optString("name"))!=ObjectIdentity.label(name))return@filter false
    val sameCarrier=member.isNotBlank()&&member==prior.optString("member_id")
    if(prior.optString("camera")!=camera)return@filter action=="carry_in"&&before=="carry_out"&&gap<=90000&&
     room.isNotBlank()&&prior.optString("room").isNotBlank()&&room!=prior.optString("room")&&sameCarrier
    if(before in carrying&&sameCarrier&&gap<=90000&&action!="carry_in")return@filter true
    from.isNotBlank()&&from==normalized(prior.optString("position"))&&before in setOf("put_down","move")&&action in setOf("pickup","drink","use","move")
   }
   val previousId=motion.optString("previous_id")
   val anchoredTrack=anchors[index]?.optString("track_id").orEmpty().takeIf{it.isNotBlank()&&it !in used}
   val anchored=anchoredTrack?.let{track->recent.firstOrNull{it.optString("track_id")==track}?:events(track).firstOrNull{it.optLong("at_ms")<at}}
   val previous=anchored?:candidates.singleOrNull()?.takeUnless{explicitIdentity}?.takeIf{candidate->
    val track=candidate.optString("track_id")
    track !in used&&((track==previousId&&rows.count{row->row.optJSONObject("motion")?.optString("previous_id")==previousId}==1)||
     (previousId.isBlank()&&from.isNotBlank()&&from==normalized(candidate.optString("position"))&&candidate.optString("camera")==camera))
   }
   val id=MessageDigest.getInstance("SHA-256").digest((evidence.getString("event_key")+":"+index).toByteArray()).joinToString(""){"%02x".format(it)}.take(24)
   val track=previous?.optString("track_id")?:anchoredTrack?:id
   used.add(track);links[index]=track
   val event=JSONObject().put("id",id).put("track_id",track).put("name",name).put("camera",camera).put("room",room).put("room_id",evidence.optString("room_id"))
    .put("position",position).put("action",action).put("member_id",member).put("at_ms",at).put("event_key",evidence.getString("event_key"))
   if(previous!=null){
    event.put("previous_event_key",previous.optString("event_key"))
    if(previous.optString("camera")!=camera)event.put("previous_room",previous.optString("room"))
   }
   node.route("put",JSONObject().put("key",prefix+track+"/"+id).put("value",event))
   if(motion.optBoolean("entry_from_outside")&&evidence.optLong("from_ms",at)<at){
    val originKey="scene/object-origins/$track"
    val previousOrigin=node.store.get(originKey)?.optJSONObject("value")
    val args=JSONArray().put(motion).put(event).put(previousOrigin?:JSONObject.NULL)
    val origin=node.meshKernel.assist("objectEntry",args.toString())
    if(origin!="null")node.route("put",JSONObject().put("key",originKey).put("value",JSONObject(origin)))
   }
  }
  return links
 }
 fun events(id:String)=if(id.matches(Regex("[0-9a-f]{24}")))rows(prefix+id+"/",24).sortedByDescending{it.optLong("at_ms")}.take(16)else emptyList()
}
