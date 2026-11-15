package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.UUID
import java.security.MessageDigest

class EntityRelations(private val store:MeshStore){
 companion object {
  const val PREFIX="family/relations/"
  const val OBJECT_EVENTS="scene/object-events/"
  const val SCENE_ENTITIES="scene/event-entities/"
  fun sceneKey(event:String)=SCENE_ENTITIES+MessageDigest.getInstance("SHA-256").digest(event.toByteArray())
   .take(12).joinToString(""){"%02x".format(it)}
  private val kinds=setOf("person","object","device","room","terminal")
  private val actions=mapOf("pickup" to "拿起","put_down" to "放下","use" to "使用","drink" to "使用饮水",
   "move" to "移动","carry_out" to "带出","carry_in" to "带入")
 }
 private val db=store.db
 init{
  db.execSQL("CREATE TABLE IF NOT EXISTS family_event_entities(event_key TEXT,kind TEXT,entity_id TEXT,role TEXT,PRIMARY KEY(event_key,kind,entity_id,role))")
  db.execSQL("CREATE INDEX IF NOT EXISTS family_event_entity_lookup ON family_event_entities(kind,entity_id,event_key,role)")
  db.execSQL("CREATE TABLE IF NOT EXISTS family_relation_rows(id TEXT PRIMARY KEY,updated_ms INTEGER,payload TEXT)")
  db.execSQL("CREATE INDEX IF NOT EXISTS family_relation_time ON family_relation_rows(updated_ms,id)")
  db.execSQL("CREATE TABLE IF NOT EXISTS family_relation_entities(relation_id TEXT,kind TEXT,entity_id TEXT,PRIMARY KEY(relation_id,kind,entity_id))")
  db.execSQL("CREATE INDEX IF NOT EXISTS family_relation_entity_lookup ON family_relation_entities(kind,entity_id,relation_id)")
 }
 private fun rows(a:JSONArray?,limit:Int=24)=(0 until minOf(a?.length()?:0,limit)).mapNotNull{a?.optJSONObject(it)}
 private fun value(k:String)=store.get(k)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
 fun objectEvent(op:JSONObject):JSONObject?{
  val v=op.optJSONObject("value")?:return null
  val action=actions[v.optString("action")]?:return null
  val time=v.optLong("at_ms");val track=v.optString("track_id");val original=v.optString("event_key")
  if(time<=0||track.isBlank()||original.isBlank())return null
  val at=HouseholdTime.utc(Instant.ofEpochMilli(time).toString())
  val member=v.optString("member_id");val camera=v.optString("camera")
  val person=value("people/$member/profile")?.optString("name").orEmpty().ifBlank{"未知用户"}
  val roomId=v.optString("room_id").ifBlank{value("room-assignments/$camera")?.optString("room_id").orEmpty()}
  return JSONObject().put("event_id",op.getString("key")).put("id",op.getString("id"))
   .put("source_key",op.getString("key")).put("source_clock",op.getString("clock")).put("at",at)
   .put("kind","object_interaction").put("person",person).put("person_id",member).put("input_device",camera)
   .put("input_name",value("terminal-labels/$camera")?.optString("name").orEmpty().ifBlank{camera})
   .put("room_id",roomId).put("room",v.optString("room")).put("owner",op.getString("node"))
   .put("text",person+action+v.optString("name")+v.optString("position").takeIf{it.isNotBlank()}?.let{" · $it"}.orEmpty())
   .put("object_id",track).put("object_name",v.optString("name")).put("action",v.optString("action"))
   .put("position",v.optString("position")).put("evidence",JSONObject().put("event_key",original))
   .put("previous_event_key",v.optString("previous_event_key"))
 }
 fun entities(event:JSONObject,raw:JSONObject):JSONArray{
  val entities=LinkedHashMap<Triple<String,String,String>,JSONObject>()
  fun add(kind:String,id:String,name:String,role:String){
   if(id.isBlank())return
   val key=Triple(kind,id.take(240),role)
   entities.putIfAbsent(key,JSONObject().put("kind",kind).put("id",key.second).put("name",name.take(100)).put("role",role))
  }
  add("person",event.optString("person_id"),event.optString("person"),"actor")
  for(row in rows(event.optJSONArray("co_participants"),8))add("person",row.optString("member_id"),row.optString("name"),"participant")
  add("room",event.optString("room_id"),event.optString("room"),"location")
  add("room",event.optString("previous_room_id"),event.optString("previous_room"),"previous_location")
  val source=event.optString("input_device");val owner=event.optString("owner")
  val external=rows(value("config/inputs")?.optJSONArray("sources"),128).any{it.optString("id")==source}
  add(if(external)"device" else "terminal",source,event.optString("input_name"),"input")
  add("terminal",owner,value("terminal-labels/$owner")?.optString("name").orEmpty(),"recording_node")
  add("object",event.optString("object_id"),event.optString("object_name"),"object")
  for(item in rows(raw.optJSONArray("event_objects"),8))add("object",item.optString("id"),item.optString("name"),"object")
  if(event.optString("kind")=="scene")for(row in rows(value(sceneKey(event.optString("source_key")))?.optJSONArray("objects"),8))
   add("object",row.optString("id"),row.optString("name"),"observed")
  if(event.optString("kind")=="scene")for(row in rows(raw.optJSONObject("analysis")?.optJSONArray("sightings"))){
   if(row.optBoolean("visible")&&row.optDouble("confidence",0.0)>=.85)add("person",row.optString("member_id"),row.optString("name"),"observed")
  }
  if(event.optString("kind")=="operation"){
   val args=raw.optJSONObject("arguments")?:raw.optJSONObject("request")?:JSONObject()
   val target=listOf(args.optString("did"),args.optString("device_id"),args.optString("entity_id"),
    args.optJSONObject("body")?.optString("entity_id").orEmpty(),raw.optString("device")).firstOrNull{it.isNotBlank()}.orEmpty()
   add("device",target,raw.optString("device_name"),"target")
  }
  return JSONArray(entities.values)
 }
 fun indexEvent(key:String,entities:JSONArray){
  db.delete("family_event_entities","event_key=?",arrayOf(key))
  for(e in rows(entities,48))db.execSQL("INSERT OR IGNORE INTO family_event_entities VALUES(?,?,?,?)",
   arrayOf(key,e.getString("kind"),e.getString("id"),e.getString("role")))
 }
 fun filters(raw:JSONArray?,events:Boolean,key:String):Pair<List<String>,List<String>>{
  val where=ArrayList<String>();val params=ArrayList<String>()
  val table=if(events)"family_event_entities" else "family_relation_entities"
  val link=if(events)"event_key" else "relation_id"
  for(e in rows(raw,8)){
   val kind=e.optString("kind");require(kind in kinds){"实体类型无效"}
   val ids=(listOf(e.optString("id"))+(e.optJSONArray("_aliases")?.let{a->(0 until minOf(a.length(),48)).map{a.optString(it)}}?:emptyList()))
    .map{it.take(240)}.filter{it.isNotBlank()}.distinct().take(48)
   val role=e.optString("role").take(32)
   val constraint=if(ids.isEmpty())"" else " AND e.entity_id IN ("+ids.joinToString(","){"?"}+")"
   where.add("EXISTS (SELECT 1 FROM $table e WHERE e.$link=$key AND e.kind=?"+constraint+
    (if(events&&role.isNotBlank())" AND e.role=?" else "")+")")
   params.add(kind);params.addAll(ids);if(events&&role.isNotBlank())params.add(role)
  }
  return where to params
 }
 fun accept(op:JSONObject){
  val key=op.getString("key");if(!key.startsWith(PREFIX))return
  val id=key.removePrefix(PREFIX)
  db.delete("family_relation_entities","relation_id=?",arrayOf(id))
  if(op.optBoolean("deleted")){db.delete("family_relation_rows","id=?",arrayOf(id));return}
  val row=op.optJSONObject("value")?:return
  val from=row.optJSONObject("from")?:return;val to=row.optJSONObject("to")?:return
  db.execSQL("INSERT OR REPLACE INTO family_relation_rows VALUES(?,?,?)",arrayOf(id,row.optLong("updated_ms"),row.toString()))
  for(e in listOf(from,to))db.execSQL("INSERT OR IGNORE INTO family_relation_entities VALUES(?,?,?)",
   arrayOf(id,e.getString("kind"),e.getString("id")))
 }
 fun list(b:JSONObject):JSONObject{
  val (filters,values)=filters(b.optJSONArray("entities"),false,"r.id")
  val clauses=filters.toMutableList();val params=values.toMutableList()
  val name=b.optString("name").trim().take(100)
  if(name.isNotBlank()){clauses.add("instr(r.payload,?)>0");params.add(name)}
  val size=b.optInt("limit",12).coerceIn(1,50);val offset=b.optInt("offset").coerceIn(0,8192)
  params.add((size+1).toString());params.add(offset.toString())
  val output=JSONArray()
  db.rawQuery("SELECT r.payload FROM family_relation_rows r WHERE "+clauses.joinToString(" AND ").ifBlank{"1=1"}+
   " ORDER BY r.updated_ms DESC,r.id DESC LIMIT ? OFFSET ?",params.toTypedArray()).use{
   while(it.moveToNext()){
    val row=JSONObject(it.getString(0))
    row.put("evidence_count",row.optJSONArray("evidence")?.length()?:0);row.remove("evidence");row.remove("description");output.put(row)
   }
  }
  val more=output.length()>size;if(more)output.remove(size)
  return JSONObject().put("relations",output).put("has_more",more).put("next_offset",offset+size)
 }
 fun core(kind:String,id:String,aliases:List<String> = emptyList(),before:Long=Long.MAX_VALUE):JSONObject{
  if(kind !in setOf("person","object")||id.isBlank())return JSONObject()
  val ids=(listOf(id)+aliases).toSet()
  val labels=if(kind=="person")setOf("夫妻","配偶","妻子","丈夫","婚姻关系")
   else setOf("持有","持有者","归属","所有者","拥有","属于","所有权")
  val entities=JSONArray().put(JSONObject().put("kind",kind).put("id",id).put("_aliases",JSONArray(aliases)))
  val query=JSONObject().put("entities",entities).put("limit",50)
  val matches=LinkedHashMap<String,JSONObject>();val keyRelationships=JSONArray()
  for(row in rows(list(query).optJSONArray("relations"),50)){
   if(row.optLong("updated_ms")>before)continue
   val from=row.getJSONObject("from");val to=row.getJSONObject("to")
   val side=if(from.optString("kind")==kind&&from.optString("id") in ids)"from" else "to"
   val counterpart=if(side=="from")to else from
   val other=counterpart.getString("id");val otherKind=counterpart.getString("kind")
   val name=if(otherKind=="person")value("people/$other/profile")?.optString("name").orEmpty().ifBlank{counterpart.optString("name")} else counterpart.optString("name")
   val entry=JSONObject().put("id",other).put("name",name).put("relation_id",row.optString("id"))
   val specialized=row.optString("status")=="confirmed"&&row.optString("name") in labels&&otherKind=="person"
   val targets=row.optJSONArray("core_targets")
   if(!(if(targets==null)specialized else (0 until targets.length()).any{targets.optString(it)==side}))continue
   if(specialized)matches[other]=entry
   else if(keyRelationships.length()<8)keyRelationships.put(entry.put("kind",otherKind).put("relation",row.optString("name"))
    .put("direction",if(side=="from")"outgoing" else "incoming").put("status",row.optString("status")).put("evidence_count",row.optInt("evidence_count")))
  }
  return JSONObject().apply{
   if(matches.isNotEmpty())put(if(kind=="person")"spouses" else "holders",JSONArray(matches.values.take(4)))
   if(keyRelationships.length()>0)put("key_relationships",keyRelationships)
  }
 }
 fun objectUse(person:String,target:String):JSONObject{
  val interactions=JSONArray()
  db.rawQuery("SELECT f.payload FROM family_event_entities p JOIN family_events f ON f.k=p.event_key "+
   "WHERE p.kind='person' AND p.entity_id=? AND p.role='actor' AND f.kind='object_interaction' AND instr(f.text,?)>0 "+
   "ORDER BY f.at DESC,f.k DESC LIMIT 24",arrayOf(person,target)).use{
   while(interactions.length()<5&&it.moveToNext()){
    val row=JSONObject(it.getString(0))
    if(row.optString("object_name")!=target)continue
    val summary=JSONObject()
    for(key in listOf("object_id","action","at","person","position","evidence"))summary.put(key,row.opt(key))
    interactions.put(summary)
   }
  }
  val query=JSONObject().put("entities",JSONArray().put(JSONObject().put("kind","person").put("id",person)).put(JSONObject().put("kind","object"))).put("limit",24)
  val relations=rows(list(query).optJSONArray("relations")).filter{row->
   listOfNotNull(row.optJSONObject("from"),row.optJSONObject("to")).any{it.optString("kind")=="object"&&it.optString("name")==target}
  }.take(4)
  return JSONObject().put("interactions",interactions).put("relations",JSONArray(relations))
 }
 fun get(id:String):JSONObject{
  require(id.matches(Regex("[a-f0-9-]{24,36}"))){"关系 ID 无效"}
  return value(PREFIX+id)?:error("关系不存在")
 }
 private fun endpoint(raw:JSONObject?):JSONObject{
  val kind=raw?.optString("kind").orEmpty();val id=raw?.optString("id").orEmpty().trim().take(240)
  require(kind in kinds&&id.isNotBlank()){"关系两端需指定实体类型和稳定 ID"}
  return JSONObject().put("kind",kind).put("id",id).put("name",raw?.optString("name").orEmpty().trim().take(100))
 }
 fun plan(input:JSONObject,source:String="resident",allowed:Set<String> = emptySet(),now:Long=System.currentTimeMillis()):JSONObject{
  val from=endpoint(input.optJSONObject("from"));val to=endpoint(input.optJSONObject("to"))
  val name=input.optString("name").trim().take(80);val description=input.optString("description").trim().take(1200)
  require(name.isNotBlank()&&description.isNotBlank()&&(from.getString("kind")!=to.getString("kind")||from.getString("id")!=to.getString("id"))){"需填写关系名、说明和两个不同实体"}
  val refs=input.optJSONArray("evidence")?:JSONArray()
  val evidence=(0 until minOf(refs.length(),8)).map{refs.optString(it).trim().take(280)}.filter{it.isNotBlank()}.distinct()
  if(source=="archive"){
   require(evidence.isNotEmpty()){"evidence 至少引用一条本轮提供的事件"}
   val invalid=(0 until refs.length()).firstOrNull{refs.optString(it).trim().take(280) !in allowed}
   require(invalid==null){"evidence[$invalid] 未进入本轮证据范围；使用本批事件或已提供的历史观察，证据不足就省略该条关系"}
   val covered=HashSet<String>()
   for(key in evidence)db.rawQuery("SELECT kind,entity_id FROM family_event_entities WHERE event_key=?",arrayOf(key)).use{
    while(it.moveToNext())covered.add(it.getString(0)+":"+it.getString(1))
   }
   require(listOf(from,to).all{it.getString("kind")+":"+it.getString("id") in covered}){"关系两端需要出现在所引用的事件里"}
  }else require(evidence.all{value(it)!=null&&listOf("events/","dialogue/",OBJECT_EVENTS).any(it::startsWith)}){"找不到所选证据"}
  val requested=input.optString("id")
  val id=if(source=="archive")MessageDigest.getInstance("SHA-256")
   .digest(listOf(from.getString("kind"),from.getString("id"),name,to.getString("kind"),to.getString("id")).joinToString("\n").toByteArray()).take(12).joinToString(""){"%02x".format(it)}
   else if(requested.isNotBlank())get(requested).getString("id") else UUID.randomUUID().toString()
  val rawTargets=input.optJSONArray("core_targets")
  val holding=name in setOf("持有","持有者","归属","所有者","拥有","属于","所有权")
  val coreTargets=rawTargets?.let{a->(0 until minOf(a.length(),2)).map{a.optString(it)}.filter{
   (it=="from"||it=="to")&&(!holding||(if(it=="from")from else to).optString("kind")=="object")
  }.distinct()}
  require(source!="archive"||coreTargets.isNullOrEmpty()||evidence.size>=2){"推断关系进入核心资料需要至少两条独立证据"}
  return JSONObject().put("id",id).put("from",from).put("to",to).put("name",name).put("description",description)
   .put("core_targets",coreTargets?.let{JSONArray(it)})
   .put("evidence",JSONArray(evidence)).put("status",if(source=="archive"||input.optString("status")=="inferred")"inferred" else "confirmed")
   .put("source",source).put("updated_ms",now)
 }
 fun canApply(row:JSONObject):Boolean{
  if(row.optString("source")!="archive")return true
  val old=store.get(PREFIX+row.getString("id"))
  val value=old?.optJSONObject("value")
  return old?.optBoolean("deleted")!=true&&value?.optString("source")!="resident"&&(value?.optLong("updated_ms")?:0)<row.optLong("updated_ms")
 }
}
