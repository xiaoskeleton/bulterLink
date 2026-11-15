package com.xiaoyun.mesh
import org.json.*
object ArchivePack{
 internal fun addProfileEvidence(packed:JSONObject,events:JSONArray,eventDb:EventDatabase,budget:Int):List<JSONObject>{
  val targets=linkedMapOf<String,JSONObject>()
  val seen=hashSetOf<String>()
  fun rows(a:JSONArray?)=(0 until (a?.length()?:0)).mapNotNull{a?.optJSONObject(it)}
  for(event in rows(events)){
   seen.add(event.optString("source_key"))
   for(entity in rows(event.optJSONArray("entities"))){
    val kind=entity.optString("kind");val id=entity.optString("id")
    if(kind in setOf("person","object","device","room")&&id.isNotBlank())targets["$kind:$id"]=entity
   }
  }
  val from=java.time.Instant.now().minusSeconds(21*86400L).toString()
  val past=targets.values.take(8).map{entity->
   val filter=JSONObject().put("kind",entity.optString("kind")).put("id",entity.optString("id"))
   val records=rows(eventDb.query(JSONObject().put("entities",JSONArray().put(filter)).put("from",from).put("limit",36)).optJSONArray("records"))
   records.filter{it.optString("source_key") !in seen&&it.optString("kind") in setOf("life_activity","life_journey","object_interaction","scene","operation","resident_note")}
    .groupBy{it.optString("day").ifBlank{it.optString("at").take(10)}}.values.flatMap{it.take(2)}.take(8)
  }
  val accepted=mutableListOf<JSONObject>()
  val compact=JSONArray()
  for(i in 0 until 8)for(list in past){
   val row=list.getOrNull(i)?:continue
   if(row.optString("source_key") in seen||accepted.size>=32)continue
   val item=ArchiveBatches.view(row)
   item.put("text",item.optString("text").take(240)).put("entities",JSONArray(rows(row.optJSONArray("entities")).take(8).map{JSONObject().put("kind",it.optString("kind")).put("id",it.optString("id"))}))
   compact.put(item);packed.put("profile_observations",compact)
   if((packed.toString().toByteArray().size+1)/2>budget){compact.remove(compact.length()-1);if(compact.length()==0)packed.remove("profile_observations");return accepted}
   accepted.add(row);seen.add(row.optString("source_key"))
  }
  return accepted
 }
 fun addBehavior(packed:JSONObject,behavior:JSONObject,budget:Int):JSONObject{
  val groups=listOf("behavior_sequences" to behavior.getJSONArray("sequences"),"behavior_observations" to behavior.getJSONArray("observations"))
  for(i in 0 until groups.maxOf{it.second.length()})for((key,items) in groups){
   if(i>=items.length())continue
   val accepted=packed.optJSONArray(key)?:JSONArray().also{packed.put(key,it)}
   accepted.put(items.get(i))
   if((packed.toString().toByteArray(Charsets.UTF_8).size+1)/2>budget)accepted.remove(accepted.length()-1)
   if(accepted.length()==0)packed.remove(key)
  }
  return packed
 }
 fun pack(events:JSONArray):JSONObject{
  val sources=JSONArray();val people=JSONArray();val rows=JSONArray();val sourceMap=HashMap<String,Int>();val personMap=HashMap<String,Int>()
  data class Last(val text:String,var at:Long,val row:Int,val truncated:Boolean)
  val previous=HashMap<String,Last>()
  fun index(map:HashMap<String,Int>,table:JSONArray,v:JSONObject):Int=map.getOrPut(v.toString()){val i=table.length();table.put(v);i}
  val sorted=(0 until events.length()).map{events.getJSONObject(it)}.sortedWith(compareBy<JSONObject>{it.getString("at")}.thenBy{it.getString("source_key")})
  for(e in sorted){val v=ArchiveBatches.view(e);val s=index(sourceMap,sources,JSONObject().put("id",v.getString("device")).put("room",v.optString("room")).put("room_id",v.optString("room_id")));val p=index(personMap,people,JSONObject().put("id",v.optString("person_id")).put("name",v.optString("person").ifBlank{"未知用户"}));val participants=e.optJSONArray("entities")?:JSONArray();val entityKey=(0 until participants.length()).map{participants.getJSONObject(it).let{r->r.optString("kind")+":"+r.optString("id")+":"+r.optString("role")}}.sorted().joinToString(",");val key="$s:$p:$entityKey";val at=HouseholdTime.instant(v.getString("at")).toEpochMilli();val old=previous[key];val truncated=v.optBoolean("excerpt_truncated")
   if(v.optString("kind")=="scene"&&!truncated&&old!=null&&old.text==v.getString("text")&&old.truncated==truncated&&at-old.at in 0L..600000L){val row=rows.getJSONArray(old.row);val meta=row.optJSONObject(6)?:JSONObject();meta.put("count",meta.optInt("count",1)+1).put("until",v.getString("at")).put("last_ref",v.getString("ref"));row.put(6,meta);old.at=at;continue}
   val row=JSONArray().put(v.getString("at")).put(v.getString("kind")).put(s).put(p).put(v.getString("text")).put(v.getString("ref"))
   val metadata=JSONObject()
   if(truncated)metadata.put("excerpt_truncated",true)
   if(v.optString("kind") in setOf("object_interaction","operation","scene","life_activity","life_journey"))
    e.optJSONArray("entities")?.takeIf{it.length()>0}?.let{a->metadata.put("entities",JSONArray((0 until minOf(a.length(),8)).map{a.getJSONObject(it)}))}
   if(v.optString("kind")=="life_activity")metadata.put("verified_member",e.optBoolean("verified_member")&&e.optString("person_id").isNotBlank())
   if(metadata.length()>0)row.put(metadata)
   rows.put(row);if(v.optString("kind")=="scene")previous[key]=Last(v.getString("text"),at,rows.length()-1,truncated)
  }
  return JSONObject().put("format","family_archive_v2").put("sources",sources).put("people",people).put("columns",JSONArray(listOf("at","kind","source_index","person_index","text","ref","metadata"))).put("rows",rows).put("source_events",events.length())
 }
}
