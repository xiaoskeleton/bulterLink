package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Locale

internal class HouseholdKnowledge(private val node:MeshNode){
 private val kinds=setOf("household","person","room","device","object")
 private val roots=mapOf("人物" to "person","people" to "person","房间" to "room","rooms" to "room","设备" to "device","devices" to "device","物品" to "object","objects" to "object")
 val categories:JSONObject by lazy { JSONObject(node.app.assets.open("profile-categories.json").bufferedReader().use{it.readText()}) }
 private val types=setOf("summary","habit","preference","routine","merge_candidate")
 private fun hash(text:String)=MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).take(12).joinToString(""){"%02x".format(it)}
 private fun prefix(kind:String,id:String)="family/knowledge/$kind/"+hash(Normalizer.normalize(id.trim().take(240),Normalizer.Form.NFKC).lowercase(Locale.ROOT))+"/"
 private fun rows(data:JSONArray)=List(data.length()){data.getJSONObject(it)}
 private fun put(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
 private fun visible(row:JSONObject)=row.optString("origin")!="archive"||row.optString("maturity")=="conclusion"
 fun read(args:JSONObject):JSONObject{
  val kind=args.optString("kind","household")
  require(kind in kinds){"资料类型无效"}
  val ids=if(kind=="household")listOf("family")else listOf(args.optString("id"),args.optString("name")).filter{it.isNotBlank()}
  val records=LinkedHashMap<String,JSONObject>()
  for(id in ids){
   val data=node.store.prefix(prefix(kind,id),48)
   for(key in data.keys())records[key]=data.getJSONObject(key)
  }
  val origin=args.optString("origin")
  return JSONObject().put("records",JSONArray(records.values.filter{visible(it)&&(origin.isBlank()||it.optString("origin")==origin)}.sortedWith(compareByDescending<JSONObject>{it.optBoolean("confirmed")}.thenByDescending{it.optLong("updated_ms")}.thenBy{it.optString("title")}).take(args.optInt("limit",24).coerceIn(1,48))))
 }
 fun lookup(args:JSONObject):JSONObject {
  val kind=args.getString("kind")
  require(kind in kinds){"资料类型无效"}
  val id=args.optString("id").trim().take(240)
  val name=args.optString("name").trim().take(100)
  val query=args.optString("query").trim().take(100)
  val section=args.optString("section")
  val limit=args.optInt("limit",6).coerceIn(1,12)
  val offset=args.optInt("offset").coerceIn(0,8192)
  val recordId=args.optString("record_id")
  val catalog=when(kind){
   "person"->node.store.prefix("people/%/profile",200,true).let{data->data.keys().asSequence().mapNotNull{k->
    data.optJSONObject(k)?.takeUnless{it.optBoolean("deleted")||it.optString("status") in setOf("merged","removed")}?.let{JSONObject(it.toString()).put("id",k.split('/')[1])}
   }.toList()}
   "room"->node.rooms.rooms()
   "device"->rows(node.route("devices",JSONObject()).getJSONArray("devices"))
   else->emptyList()
  }
  fun basics(row:JSONObject):JSONObject{
   val result=JSONObject()
   for(key in listOf("id","name","kind","room","room_id","source","model","category","color","feature","position","camera","at_ms",
     "status","nickname","gender","birthday","relation","relationship","notes","description","bio","role","species","breed","details")){
    val v=row.opt(key)?:continue
    if(v is String)result.put(key,v.take(180))
    else if(v is Number)result.put(key,v)
   }
   return result
  }
  val matches=catalog.filter{
   if(id.isNotBlank())it.optString("id")==id
   else it.optString("name").contains(name.ifBlank{query},true)
  }.sortedWith(compareByDescending<JSONObject>{it.optString("name").equals(name,true)}.thenBy{it.optString("name")})
  if(kind=="object"&&id.isBlank()&&recordId.isBlank()){
   val list=node.timeline.sceneKnowledge.objectList(JSONObject().put("query",name.ifBlank{query}).put("offset",offset)
    .put("limit",limit).put("include_images",false))
   return JSONObject().put("kind",kind).put("entities",JSONArray(rows(list.getJSONArray("items")).map(::basics)))
    .put("has_more",list.optBoolean("has_more")).put("next_offset",list.optInt("next_offset"))
  }
  val exact=matches.filter{it.optString("name").equals(name,true)}
  val entity=if(id.isNotBlank())matches.singleOrNull() else exact.singleOrNull()
  val selectedId=id.ifBlank{entity?.optString("id").orEmpty()}
  if(kind !in setOf("household","object")&&id.isBlank()&&(name.isBlank()||exact.size>1||entity==null&&matches.isNotEmpty())){
   return JSONObject().put("kind",kind).put("entities",JSONArray(matches.drop(offset).take(limit).map(::basics)))
    .put("has_more",matches.size>offset+limit).put("next_offset",offset+limit)
  }
  val entityName=entity?.optString("name").orEmpty().ifBlank{name}
  val archivedObject=kind=="object"&&selectedId.startsWith("scene/object/")
  val objectIndex=if(archivedObject)node.timeline.sceneKnowledge.objectProfileIndex(selectedId) else null
  val prefixes=(if(kind=="household")listOf("family")else listOf(selectedId,entityName)+objectIndex?.first.orEmpty())
   .filter{it.isNotBlank()}.map{prefix(kind,it)}.distinct()
  val organized=objectIndex?.second
  val organizedId="organized-"+hash(selectedId)
  val objects=node.timeline.sceneKnowledge
  val edits=if(archivedObject)objects.objectEdits(objects.objectIdentity(selectedId))else emptyMap()
  val residentId="resident-"+hash(selectedId)
  val resident=edits["body"]?.takeIf{it.isNotBlank()}?.let{JSONObject().put("title","物品档案").put("body",it).put("origin","resident").put("confirmed",true)}
  fun meta(key:String,row:JSONObject)=JSONObject().put("record_id",key).put("title",row.optString("title").take(120))
   .put("section",categoryFor(kind,row)).put("origin",row.optString("origin"))
   .put("confirmed",row.optBoolean("confirmed")).put("updated_ms",row.optLong("updated_ms"))
   .put("body_chars",row.optString("body").length)
  val objectEntity=if(archivedObject)node.store.get("scene/object-meta/"+selectedId.split('/')[2])
   ?.optJSONObject("value")?.optJSONObject(selectedId) else null
  val output=JSONObject().put("kind",kind).put("id",selectedId).put("name",edits["name"]?:entityName.ifBlank{objectEntity?.optString("name").orEmpty()})
   .put("entity",(entity?:objectEntity)?.let{basics(it).put("id",selectedId)})
  node.store.eventDb.relations.core(kind,selectedId,objectIndex?.first.orEmpty()).takeIf{it.length()>0}?.let{output.put("core",it)}
  if(recordId.isNotBlank()){
   val record=if(recordId==residentId)resident else if(recordId==organizedId)organized else if(prefixes.any{recordId.startsWith(it)})
    node.store.get(recordId)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value") else null
   require(record!=null&&visible(record)){"记录已变更或不属于该实体，请重新查看资料目录"}
   val body=record.optString("body")
   return output.put("record",meta(recordId,record).put("body",body.drop(offset).take(2000)).put("evidence",record.optJSONArray("evidence")))
    .put("has_more",body.length>offset+2000).put("next_offset",offset+2000)
  }
  val page=JSONArray()
  var matched=0
  fun collect(key:String,row:JSONObject){
   if(!visible(row))return
   if(section.isNotBlank()&&categoryFor(kind,row)!=section&&row.optString("type")!=section)return
   if(query.isNotBlank()&&!row.optString("title").contains(query,true)&&!row.optString("body").contains(query,true))return
   if(matched++>=offset)page.put(meta(key,row))
  }
  if(resident!=null)collect(residentId,resident)
  if(organized!=null)collect(organizedId,organized)
  for(stem in prefixes){
   if(page.length()>limit)break
   node.store.db.rawQuery("SELECT k,json FROM kv INDEXED BY kv_key_live WHERE k>=? AND k<? AND deleted=0 ORDER BY k",
    arrayOf(stem,stem.dropLast(1)+"0")).use{cursor->
    while(page.length()<=limit&&cursor.moveToNext())JSONObject(cursor.getString(1)).optJSONObject("value")?.let{collect(cursor.getString(0),it)}
   }
  }
  val more=page.length()>limit
  if(more)page.remove(limit)
  return output.put("records",page).put("has_more",more).put("next_offset",offset+limit)
 }
 fun evidence(keys:JSONArray,member:String=""):JSONObject{
  val records=JSONArray()
  var images=0
  for(i in 0 until minOf(8,keys.length())){
   val key=keys.optString(i)
   if(!key.startsWith("events/"))continue
   val event=node.store.get(key)?.optJSONObject("value")?:continue
   val text=event.optString("text").ifBlank{event.optJSONObject("analysis")?.optString("caption").orEmpty()}.ifBlank{event.optString("title")}
   val record=JSONObject().put("key",key).put("kind",event.optString("kind")).put("at",event.optString("at")).put("text",text.take(1500))
   if(member.isNotBlank()&&images<2){
    val changes=JSONObject().put("analysis",JSONObject().put("changes",event.optJSONObject("analysis")?.optJSONArray("changes")))
    val proof=JSONArray("["+node.meshKernel.call("clothingEvidenceKey",JSONArray().put(changes).put(member).toString())+"]").getString(0)
    val photo=if(proof.isNotBlank())node.store.get(proof)?.optJSONObject("value")else null
    val jpeg=photo?.optString("jpeg").orEmpty()
    if(jpeg.length in 1..100000){
     record.put("image",JSONObject().put("jpeg",jpeg).put("at_ms",photo?.optLong("at")))
     images++
    }
   }
   records.put(record)
  }
  return JSONObject().put("records",records)
 }
 fun importDocument(path:String,text:String,updated:Long=0):Boolean{
  if(text.isBlank()||!path.endsWith(".md",true))return false
  val parts=path.split('/')
  val entity=roots[parts.first()].takeIf{parts.size>=3}
  val kind=entity?:"household";val id=if(entity!=null)parts[1]else "family"
  val key=prefix(kind,id)+"legacy-"+hash(path+"\\0"+text)
  if(node.store.get(key)!=null)return false
  put(key,JSONObject().put("kind",kind).put("entity_id",id).put("title",parts.last().dropLast(3)).put("body",text)
   .put("format","markdown").put("source_path",path).put("confirmed",false).put("origin","import").put("updated_ms",updated))
  return true
 }
 fun brief():String=rows(read(JSONObject().put("limit",32)).getJSONArray("records")).filter{it.optBoolean("confirmed")||it.optString("title") in setOf("助手摘要","家庭设定","voice-brief")}.take(8).joinToString("\n"){it.optString("body")}.take(6000)
 fun corrections():String=rows(read(JSONObject().put("limit",48)).getJSONArray("records")).filter{it.optString("origin")=="perception"||it.optString("title").contains("感知纠错")}.take(6).joinToString("\n"){it.optString("body")}.take(3000)
 fun migrate():Int{
  var after="";var migrated=0
  do{
   val page=node.wikiStorage.list(JSONObject().put("limit",32).put("after",after))
   val files=page.optJSONArray("files")?:JSONArray()
   for(i in 0 until files.length()){
    val path=files.getString(i)
    val row=node.wikiStorage.read(JSONObject().put("path",path))
    if(row.optBoolean("exists")&&!row.optBoolean("truncated")&&importDocument(path,row.optString("text"),row.optLong("modified_ms")))migrated++
   }
   val next=if(page.optBoolean("has_more"))page.optString("next_after")else ""
   if(next==after)break
   after=next
  }while(after.isNotBlank())
  return migrated
 }
 fun confirm(args:JSONObject):JSONObject{
  val kind=args.optString("kind","household");val id=args.optString("id","family")
  val title=args.optString("title").trim().take(100).ifBlank{"住户确认"}
  val body=args.optString("body").trim().take(3000);val quote=args.optString("quote").trim().take(500)
  require(kind in kinds&&id.isNotBlank()&&body.isNotBlank()&&quote.isNotBlank()){"住户资料缺少原话或正文"}
  val record=JSONObject().put("kind",kind).put("entity_id",id).put("title",title).put("body",body).put("quote",quote)
   .put("origin",args.optString("source","resident")).put("confirmed",true).put("updated_ms",System.currentTimeMillis())
  put(prefix(kind,id)+"resident-"+hash(title+"\\0"+body),record)
  return JSONObject().put("saved",true)
 }
 private fun categoryFor(kind:String,row:JSONObject):String{
  val catalog=categories.getJSONObject(kind)
  val type=row.optString("type")
  val legacy=mapOf("habit" to "usage","routine" to "storage","preference" to "usage")
  return if(catalog.has(type))type else legacy[type]?.takeIf(catalog::has)?:"summary"
 }
 fun plan(records:JSONArray,sources:JSONArray,at:Long,profileEvidence:JSONArray?=null):JSONArray{
  require(records.length()<=16){"归档每批最多提交16条资料"}
  val indexed=profileEvidence?.let{rows(it).associateBy{row->row.optString("source_key")}}
  val allowed=rows(profileEvidence?:sources).map{it.getString("source_key")}.toSet()
  data class Group(val value:JSONObject,val bodies:LinkedHashSet<String>,val evidence:LinkedHashSet<String>)
  val grouped=LinkedHashMap<String,Group>()
  for((index,row) in rows(records).withIndex()){
   val kind=row.optString("kind");val id=if(kind=="household")"family"else row.optString("entity_id").trim().take(240)
   val type=row.optString("type");val title=row.optString("title").trim().take(100);val body=row.optString("body").trim().take(3000)
   val refs=row.optJSONArray("evidence")?:JSONArray()
   val evidence=(0 until refs.length()).map{refs.getString(it)}.distinct()
   require(kind in kinds&&(type in types||categories.optJSONObject(kind)?.has(type)==true)&&id.isNotBlank()&&title.isNotBlank()&&body.isNotBlank()&&evidence.size in 1..8){"归档资料必须包含实体、标题、正文和本批事件键"}
   val invalid=(0 until refs.length()).firstOrNull{refs.getString(it) !in allowed}
   require(invalid==null){"records[$index].evidence[$invalid] 不是可引用的本批事件键或档案观察证据；删除该引用，若其余证据不足则省略该条资料"}
   val key=prefix(kind,id)+"archive-"+hash(type+"\\0"+title)
   val group=grouped.getOrPut(key){Group(JSONObject().put("kind",kind).put("entity_id",id).put("type",type).put("title",title)
    .put("origin","archive").put("confirmed",false).put("updated_ms",at),LinkedHashSet(),LinkedHashSet())}
   require(indexed==null||group.bodies.isEmpty()||body in group.bodies){"同一主题只接受一条归纳结论，请合成一条并引用多次观察"}
   group.bodies.add(body)
   group.evidence.addAll(evidence)
  }
  return JSONArray(grouped.map{(key,group)->
   val body=group.bodies.joinToString("\n\n")
   require(body.length<=3000&&group.evidence.size<=8){"合并同一档案主题后超过3000字或8条证据，请精简后重交"}
   require(group.value.optString("type") !in setOf("habit","routine","preference","interest","tendency","clothing","storage")||group.evidence.size>=2){"规律和偏好需要至少两条独立事件依据"}
   if(indexed!=null){
    val kind=group.value.optString("kind");val id=group.value.optString("entity_id")
    val events=group.evidence.map{indexed.getValue(it)}
    require(kind=="household"||events.all{e->e.optJSONArray("entities")?.let{a->rows(a).any{it.optString("kind")==kind&&it.optString("id")==id}}==true}){"档案结论的每条证据都必须关联同一实体 ID"}
    val independent=events.filter{it.optString("kind") in setOf("life_activity","life_journey","object_interaction","scene","operation","resident_note")}
    val episodes=independent.map{it.optString("activity_id").ifBlank{it.optString("source_key")}}.toSet()
    val days=independent.map{it.optString("day").ifBlank{HouseholdTime.instant(it.getString("at")).atOffset(java.time.ZoneOffset.ofHours(8)).toLocalDate().toString()}}.toSet()
    require(episodes.size>=2&&days.size>=2){"详细档案只收录跨至少两天的独立事件支持的结论；单次现象保留在事件数据库，不提交 records"}
   }
   JSONObject().put("key",key).put("value",group.value.put("body",body).put("evidence",JSONArray(group.evidence)).put("maturity","conclusion"))
  })
 }
 fun apply(updates:JSONArray){
  for(row in rows(updates)){
   val key=row.getString("key");val value=row.getJSONObject("value")
   require(key.startsWith("family/knowledge/")){"无效的归档资料键"}
   if((node.store.get(key)?.optJSONObject("value")?.optLong("updated_ms")?:0)<value.getLong("updated_ms"))put(key,value)
  }
 }
}
