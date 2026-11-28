package com.xiaoyun.mesh
import android.content.ContentValues
import org.json.*
import java.time.Instant
import java.time.format.DateTimeFormatterBuilder
/** Structured, rebuildable local index. Source operations synchronize through the authenticated mesh. */
class EventDatabase(val store:MeshStore){
 companion object{
  private val transcriptCharacters=Regex("[\\p{L}\\p{N}]")
  fun hasTranscriptText(text:String)=transcriptCharacters.containsMatchIn(text)
  private fun transcriptText(value:JSONObject)=value.optString("text").ifBlank{value.optString("transcript")}.ifBlank{value.optJSONObject("result")?.optString("text").orEmpty()}
 }
 val relations=EntityRelations(store)
 private val db=store.db;@Volatile var ready=false;private set
 @Volatile private var stopped=false;private var worker:Thread?=null
 private var entityWorker:Thread?=null
 @Volatile private var entityReady=false
 private val cache=object:android.util.LruCache<String,String>(512*1024){override fun sizeOf(k:String,v:String)=v.length*2}
 private val stamp=DateTimeFormatterBuilder().appendInstant(3).toFormatter()
 private val observationKinds=setOf("scene","life_activity","life_journey")
 private fun eventTime(kind:String,value:JSONObject):String?=runCatching{
  val end=value.optLong(if(kind=="transcript")"end_ms" else "ended_ms")
  val time=when{
   kind in setOf("scene","transcript")&&end>0->Instant.ofEpochMilli(end)
   kind in observationKinds->Instant.parse(value.optString("at").ifBlank{value.optString("timestamp")})
   else->Instant.parse(value.optString("timestamp").ifBlank{value.optString("at")})
  }
  stamp.format(Instant.ofEpochMilli(time.toEpochMilli()))
 }.getOrNull()
 private fun hasVersion(version:Int)=db.rawQuery("SELECT 1 FROM family_event_meta WHERE version=?",arrayOf(version.toString())).use{it.moveToFirst()}
 init{db.execSQL("CREATE TABLE IF NOT EXISTS family_events(k TEXT PRIMARY KEY,id TEXT,clock TEXT,seq INTEGER,at TEXT,kind TEXT,person_id TEXT,person TEXT,source TEXT,room_id TEXT,room TEXT,text TEXT,payload TEXT)");for((name,cols)in listOf("time" to "at,k","person" to "person_id,at","source" to "source,at","room" to "room_id,at","kind" to "kind,at","pending" to "seq,k"))db.execSQL("CREATE INDEX IF NOT EXISTS family_event_$name ON family_events($cols)");db.execSQL("CREATE INDEX IF NOT EXISTS family_event_journey ON family_events(person_id,at,k) WHERE kind='life_journey'");db.execSQL("CREATE TABLE IF NOT EXISTS family_event_meta(version INTEGER PRIMARY KEY)");db.execSQL("CREATE INDEX IF NOT EXISTS family_event_transcripts ON family_events(source,at,k) WHERE kind='transcript'");ready=hasVersion(3)&&hasVersion(5)}
 private fun value(key:String)=db.rawQuery("SELECT json FROM kv WHERE k=? AND deleted=0",arrayOf(key)).use{if(it.moveToFirst())JSONObject(it.getString(0)).optJSONObject("value")else null}
 private fun clean(v:Any?,n:Int=800)=v?.toString().orEmpty().replace(Regex("[\\r\\n\\t]+")," ").take(n)
 fun compact(op:JSONObject):JSONObject?{
  val v=op.optJSONObject("value")?:return null;if(op.optBoolean("deleted"))return null
  val key=op.getString("key");if(key.startsWith(EntityRelations.OBJECT_EVENTS))return relations.objectEvent(op)
  var kind="";var text=""
  if(key.startsWith("dialogue/")&&v.optString("mode") !in listOf("archive","wiki_merge")&&v.optString("user").isNotBlank()){kind=if(v.optString("turn_id").isNotBlank()&&value("events/command/"+v.getString("turn_id"))!=null)"dialogue_result"else"command";if(v.optString("origin")=="background_task"||v.optJSONObject("speaker")?.optBoolean("background_task")==true){kind="background_task";text="系统任务（非住户新发言）："+clean(v.optString("user"))}else text="住户指令："+clean(v.optString("user"));if(v.optString("reply").isNotBlank())text+="；管家答复："+clean(v.optString("reply"),400)}
  else if(key.startsWith("events/"))when(v.optString("kind")){
   "command_received"->{kind="command";text="收到住户请求："+clean(v.optString("text"))}
   "transcript"->{if(v.optBoolean("filtered_echo")||v.optBoolean("is_echo")||v.optBoolean("enrollment_capture"))return null;kind="transcript";val heard=transcriptText(v);if(!hasTranscriptText(heard))return null;text="环境转写（不等同于给管家的指令）："+clean(heard)}
   "video_observation"->{kind="scene";val a=v.optJSONObject("analysis")?:runCatching{JSONObject(v.optString("observation").trim().removePrefix("```json").removeSuffix("```").trim())}.getOrNull();val changes=VideoAnalysis.changes(a);if(changes.isBlank())return null;text="画面变化："+changes}
   "life_activity"->{
    kind="life_activity"
    val phase=when(v.optString("phase")){"instant"->"即时完成";"end"->"结束";"context"->"观察到情境变化";"update"->"更新";else->"开始"}
    text=clean(v.optString("subject"),80)+" · "+clean(v.optString("activity_label").ifBlank{v.optString("type")},60)+" · "+phase
    val partners=v.optJSONArray("co_participants")?:JSONArray()
    val names=(0 until minOf(4,partners.length())).mapNotNull{partners.optJSONObject(it)?.optString("name")}.filter{it.isNotBlank()}
    if(names.isNotEmpty())text+="；共同参与："+names.joinToString("、"){clean(it,60)}
    if(v.optString("activity_context").isNotBlank())text+="；情境："+clean(v.optString("activity_context"),180)
   }
   "life_journey"->{kind="life_journey";text=clean(v.optString("subject"),80)+" 先在"+clean(v.optString("previous_room"),60)+"出现，后在"+clean(v.optString("room"),60)+"出现；途经路线未知"}
   "resident_note"->{kind="resident_note";text=clean(v.optString("quote").ifBlank{v.optString("note")})}
   "incident"->{if(!v.optBoolean("confirmed"))return null;kind="incident";text="待核实异常："+clean(v.optString("caption").ifBlank{v.optString("description")}.ifBlank{v.optString("evidence")})}
   "agent_tool","ui_operation","device_operation","operation_result","rule_execution"->{if(v.optString("mode") in listOf("archive","wiki_merge")||v.optString("operation_id").startsWith("care-question:"))return null;val a=v.optJSONObject("arguments")?:JSONObject();val tool=v.optString("tool").ifBlank{v.optString("kind")};if(v.optString("kind")=="agent_tool"&&tool !in listOf("set_device_power","set_device_property","run_device_action","device_service","miio_request"))return null;if(tool=="miio_request"&&a.optString("method") !in listOf("set_properties","action"))return null;kind="operation";val target=a.optString("did").ifBlank{a.optString("device_id")}.ifBlank{a.optString("entity_id")}.ifBlank{a.optJSONObject("body")?.optString("entity_id").orEmpty()}.ifBlank{v.optString("device")};text="设备操作："+clean(target,100)+"；"+clean(v.optString("content").ifBlank{tool},100);if(a.has("enabled"))text+="；"+if(a.optBoolean("enabled"))"开启"else"关闭";if(a.has("property"))text+="；属性="+clean(a.opt("property"),80);if(a.has("value"))text+="；值="+clean(a.opt("value"),100);val receipt=v.optJSONObject("receipt")?:v.optJSONObject("result")?:JSONObject();text+="；结果："+clean(receipt.optString("error").ifBlank{v.optString("error")}.ifBlank{if(receipt.has("ok")&&!receipt.optBoolean("ok"))"失败"else"已返回回执"},200)}
   else->return null
  }else return null
  val at=eventTime(kind,v)?:return null
  val input=v.optString("input_device").ifBlank{v.optString("input_device_id")}.ifBlank{v.optString("camera")}.ifBlank{v.optString("source_device_id")}.ifBlank{op.getString("node")};val roomId=v.optString("room_id").ifBlank{value("room-assignments/$input")?.optString("room_id").orEmpty()};val room=v.optString("room").ifBlank{value("rooms/$roomId")?.optString("name").orEmpty()}.ifBlank{"未设置房间"};val speaker=if(kind in setOf("life_activity","life_journey"))JSONObject().put("name",v.optString("subject")).put("member_id",v.optString("member_id"))else v.optJSONObject("speaker")?:JSONObject()
  return JSONObject().put("event_id",key).put("id",op.getString("id")).put("source_key",key).put("source_clock",op.getString("clock")).put("at",at).put("kind",kind).put("person",speaker.optString("name").ifBlank{v.optString("actor")}.ifBlank{"未知用户"}).put("person_id",speaker.optString("member_id")).put("input_device",input).put("input_name",value("terminal-labels/$input")?.optString("name")?.takeIf{it.isNotBlank()}?:input).put("room_id",roomId).put("room",room).put("text",text).put("owner",op.getString("node")).apply{if(kind=="life_activity")put("activity_id",v.optString("id")).put("phase",v.optString("phase")).put("importance",v.opt("importance")).put("observed_ms",v.opt("observed_ms")).put("activity",v.optString("type")).put("activity_label",v.optString("activity_label")).put("co_participants",v.optJSONArray("co_participants")?:JSONArray()).put("activity_context",v.optString("activity_context")).put("person_text",v.optJSONObject("person_text")).put("person_refs",v.optJSONObject("person_refs")).put("object_refs",v.optJSONObject("object_refs")).put("confidence",v.opt("confidence")).put("verified_member",v.optBoolean("verified_member")).put("started_ms",v.optLong("started_ms")).put("ended_ms",v.opt("ended_ms")).put("evidence",v.optJSONObject("evidence")).put("first_evidence",v.optJSONObject("first_evidence"));if(kind=="life_journey")put("previous_at",v.optString("previous_at")).put("previous_room",v.optString("previous_room")).put("previous_room_id",v.optString("previous_room_id")).put("evidence",v.optJSONObject("evidence")).put("first_evidence",v.optJSONObject("first_evidence"))}
 }
 fun accept(op:JSONObject){val key=op.getString("key");if(key.startsWith(EntityRelations.SCENE_ENTITIES)){
  val ref=op.optJSONObject("value")?.optString("event_key").orEmpty()
  if(ref.startsWith("events/"))store.get(ref)?.takeIf{it.optJSONObject("value")?.optString("kind")=="video_observation"}?.let(::accept)
  return
 };if(key.startsWith(EntityRelations.PREFIX)){relations.accept(op);return};if(!key.startsWith("events/")&&!key.startsWith("dialogue/")&&!key.startsWith(EntityRelations.OBJECT_EVENTS))return;cache.evictAll();val e=compact(op);val entities=if(e==null)JSONArray()else relations.entities(e,op.optJSONObject("value")?:JSONObject());relations.indexEvent(key,entities);e?.put("entities",entities);if(e==null){db.delete("family_events","k=?",arrayOf(key));return};val seq=db.rawQuery("SELECT seq FROM ops WHERE id=?",arrayOf(op.getString("id"))).use{if(it.moveToFirst())it.getLong(0)else 0};val row=ContentValues().apply{put("k",key);put("id",e.getString("id"));put("clock",e.getString("source_clock"));put("seq",seq);put("at",e.getString("at"));put("kind",e.getString("kind"));put("person_id",e.getString("person_id"));put("person",e.getString("person"));put("source",e.getString("input_device"));put("room_id",e.getString("room_id"));put("room",e.getString("room"));put("text",e.getString("text"));put("payload",e.toString())};db.insertWithOnConflict("family_events",null,row,android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)}
 private data class TimeRepair(val key:String,val clock:String,val kind:String,val at:String,val payload:String,val original:String)
 private fun repairPage(after:String,transcriptOnly:Boolean):Pair<Int,String>{
  val rows=ArrayList<TimeRepair>()
  db.rawQuery("SELECT f.k,f.clock,f.kind,f.at,f.payload,k.json FROM family_events f JOIN kv k ON k.k=f.k AND k.clock=f.clock AND k.deleted=0 WHERE f.k>? AND "+(if(transcriptOnly)"f.kind='transcript'" else "f.kind IN ('scene','life_activity','life_journey','transcript')")+" ORDER BY f.k LIMIT 128",arrayOf(after)).use{
   while(it.moveToNext())rows.add(TimeRepair(it.getString(0),it.getString(1),it.getString(2),it.getString(3),it.getString(4),it.getString(5)))
  }
  db.beginTransaction()
  try{
   for(row in rows){
    val value=JSONObject(row.original).getJSONObject("value")
    if(row.kind=="transcript"&&!hasTranscriptText(transcriptText(value))){
     db.delete("family_events","k=? AND clock=?",arrayOf(row.key,row.clock))
     continue
    }
    val at=eventTime(row.kind,value)?:continue
    if(at==row.at)continue
    val payload=JSONObject(row.payload).put("at",at)
    val update=ContentValues().apply{put("at",at);put("payload",payload.toString())}
    db.update("family_events",update,"k=? AND clock=?",arrayOf(row.key,row.clock))
   }
   db.setTransactionSuccessful()
  }finally{db.endTransaction()}
  cache.evictAll()
  return rows.size to (rows.lastOrNull()?.key?:after)
 }
 private fun buildPage(after:String):Pair<Int,String>{
  val rows=ArrayList<JSONObject>()
  db.rawQuery("SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>? AND k>='dialogue/' AND k<'events0' AND (k<'dialogue0' OR k>='events/') ORDER BY k LIMIT 128",arrayOf(after)).use{
   while(it.moveToNext())rows.add(JSONObject(it.getString(0)))
  }
  db.beginTransaction()
  try{
   for(op in rows){
    val current=db.rawQuery("SELECT clock FROM kv WHERE k=? AND deleted=0",arrayOf(op.getString("key"))).use{it.moveToFirst()&&it.getString(0)==op.getString("clock")}
    if(current)accept(op)
   }
   db.setTransactionSuccessful()
  }finally{db.endTransaction()}
  return rows.size to (rows.lastOrNull()?.getString("key")?:after)
 }
 @Synchronized fun start(){
  startEntityBackfill()
  if(ready||worker?.isAlive==true||stopped)return
  worker=Thread({
   try{
    android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
    val transcriptOnly=hasVersion(3);val repair=transcriptOnly||hasVersion(2)
    var after=""
    while(!stopped){
     val (count,next)=if(repair)repairPage(after,transcriptOnly)else buildPage(after)
     if(count<128){
      db.execSQL("INSERT OR IGNORE INTO family_event_meta VALUES(2),(3),(4),(5)")
      cache.evictAll()
      ready=true
      break
     }
     after=next
     Thread.yield()
    }
   }catch(_:Exception){}
  },"family-events-index").also{it.start()}
 }
 private fun startEntityBackfill(){
  if(stopped||entityWorker?.isAlive==true)return
  if(hasVersion(6)){entityReady=true;return}
  entityWorker=Thread({
   android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
   try{
    for(prefix in listOf("dialogue/","events/",EntityRelations.OBJECT_EVENTS,EntityRelations.PREFIX)){
     var after=""
     while(!stopped){
      val ops=ArrayList<JSONObject>()
      val projected=ready&&(prefix=="events/"||prefix=="dialogue/")
      val sql=if(projected)"SELECT v.json FROM family_events f JOIN kv v ON v.k=f.k AND v.clock=f.clock AND v.deleted=0 WHERE f.k>=? AND f.k<? AND f.k>? ORDER BY f.k LIMIT 128"
       else "SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? AND k>? ORDER BY k LIMIT 128"
      db.rawQuery(sql,arrayOf(prefix,prefix.dropLast(1)+"0",after)).use{while(it.moveToNext())ops.add(JSONObject(it.getString(0)))}
      synchronized(store){
       db.beginTransaction()
       try{
        for(op in ops){
         val current=store.get(op.getString("key"))
         if(current?.optBoolean("deleted")==false&&current.optString("clock")==op.optString("clock"))accept(op)
        }
        db.setTransactionSuccessful()
       }finally{db.endTransaction()}
      }
      if(ops.size<128)break
      after=ops.last().getString("key");Thread.yield()
     }
    }
    if(!stopped){db.execSQL("INSERT OR IGNORE INTO family_event_meta VALUES(6)");entityReady=true;cache.evictAll()}
   }catch(e:Exception){android.util.Log.e("EntityRelations","Entity index backfill failed",e)}
  },"family-entity-index").also{it.start()}
 }
 private data class ActivitySummary(
  val row:JSONObject,var start:Long=Long.MAX_VALUE,var end:Long?=null,
  val rooms:MutableMap<String,Long> = linkedMapOf(),var related:Boolean=false
 )
 private fun activityPerson(row:JSONObject):JSONObject{
  val id=Regex("^\\[\\[p:(U[a-f0-9]{12})\\]\\]$").matchEntire(row.optString("person"))?.groupValues?.get(1)?:return row
  if(row.optString("kind")!="life_activity"||row.optJSONObject("person_refs")?.has(id)==true)return row
  val member=value("internal/pending-person/resolved/"+id)?.optString("member_id").orEmpty()
  val name=if(member.isBlank())"" else value("people/"+member+"/profile")?.optString("name").orEmpty()
  val cameraHash=ScheduledTasks.hash(row.optString("input_device")).take(16)
  val label=value("internal/pending-person/state/"+id+"/"+cameraHash)?.optString("label").orEmpty()
  if(name.isBlank()&&label.isBlank())return row
  val refs=row.optJSONObject("person_refs")?:JSONObject().also{row.put("person_refs",it)}
  refs.put(id,JSONObject().put("id",id).put("label",label).apply{if(name.isNotBlank()){put("member_id",member);put("name",name)}})
  return row
 }
 fun activities(b:JSONObject):JSONObject{
  val kind=b.optString("kind","life_activity")
  require(kind in listOf("life_activity","life_journey","related")){"无效的生活事件类别"}
  val group=b.optString("group")
  val room=b.optString("room")
  val importance=b.optString("importance")
  val before=b.optJSONObject("before")
  val cutoff=b.optString("from").takeIf{it.isNotBlank()}?.let(HouseholdTime::utc).orEmpty()
  val count=b.optInt("limit",20).coerceIn(1,100)
  val cacheKey="activities:"+b.toString()
  cache.get(cacheKey)?.let{return JSONObject(it)}
  fun earlier(row:JSONObject):Boolean{
   val at=row.getString("at")
   return before==null||at<before.getString("at")||(at==before.getString("at")&&row.getString("source_key")<before.getString("key"))
  }
  fun cursor(row:JSONObject)=JSONObject().put("at",row.getString("at")).put("key",row.getString("source_key"))
  val groups=linkedMapOf<String,ActivitySummary>()
  val nodes=mutableListOf<JSONObject>()
  val related=kind=="related"
  val entities=b.optJSONArray("entities")
  val aliases=b.optJSONArray("person_aliases")
  for(i in 0 until minOf(entities?.length()?:0,8)){
   val entity=entities?.optJSONObject(i)?:continue
   if(entity.optString("kind")=="person"&&aliases!=null)entity.put("_aliases",aliases)
  }
  val (clauses,values)=relations.filters(entities,true,"family_events.k")
  val match=if(!related)"1" else "(("+(clauses.joinToString(" AND ").ifBlank{"0"})+") OR (?<>'' AND person=?) OR (?<>'' AND room=?) OR (?<>'' AND source=?))"
  val person=b.optString("person")
  val roomAlias=b.optString("room_alias")
  val device=b.optString("device")
  val args=values+listOf(person,person,roomAlias,roomAlias,device,device)
  val lower=if(group.isNotBlank()&&b.optLong("started_ms")>0)stamp.format(Instant.ofEpochMilli(b.optLong("started_ms")))else cutoff
  val upper=b.optString("observed_at").takeIf{group.isNotBlank()&&it.isNotBlank()}?.let(HouseholdTime::utc)?:"9999"
  fun mergeNode(summary:ActivitySummary,row:JSONObject,matches:Boolean){
   val at=Instant.parse(row.getString("at")).toEpochMilli()
   summary.related=summary.related||matches
   val rowKind=row.optString("kind")
   val start=if(rowKind=="life_journey")runCatching{Instant.parse(row.optString("previous_at")).toEpochMilli()}.getOrDefault(0)else row.optLong("started_ms")
   summary.start=minOf(summary.start,start.takeIf{it>0}?:at)
   if(summary.end==null&&(row.optString("phase") in setOf("end","instant")||rowKind!="life_activity"))
    summary.end=row.optLong("ended_ms").takeIf{it>0}?:at
   for(name in listOf(row.optString("previous_room"),row.optString("room")))
    if(name.isNotBlank()&&name!="未设置房间")summary.rooms[name]=at
  }
  val query=if(related)db.rawQuery("SELECT payload,$match AS related FROM family_events WHERE at>=? AND (kind='life_activity' OR $match) ORDER BY at DESC,k DESC",(args+cutoff+args).toTypedArray())
   else db.rawQuery("SELECT payload,1 AS related FROM family_events WHERE kind=? AND at>=? AND at<=? ORDER BY at DESC,k DESC",arrayOf(kind,lower,upper))
  query.use{
   while(it.moveToNext()){
    val row=JSONObject(it.getString(0))
    val key=row.optString("activity_id").ifBlank{row.getString("source_key")}
    if(group.isNotBlank()){
     if(key==group&&earlier(row))nodes.add(activityPerson(row).put("camera",row.optString("input_device")))
     if(nodes.size>count)break
     continue
    }
    val timestamp=row.getString("at")
    val summary=groups[key]?:if(timestamp<cutoff)continue else ActivitySummary(row).also{groups[key]=it}
    mergeNode(summary,row,it.getInt(1)!=0)
   }
  }
  val result=if(group.isNotBlank()){
   JSONObject().put("nodes",JSONArray(nodes.take(count)))
    .put("before",if(nodes.size>count)cursor(nodes[count-1])else JSONObject.NULL)
  }else{
   if(cutoff.isNotBlank()){
    val oldest=groups.values.filter{it.row.optString("kind")=="life_activity"}.minOfOrNull{it.start}
    if(oldest!=null&&oldest<Instant.parse(cutoff).toEpochMilli()){
     val range=listOf(stamp.format(Instant.ofEpochMilli(oldest)),cutoff)
     val params=if(related)args+range else range
     db.rawQuery("SELECT payload,$match AS related FROM family_events WHERE kind='life_activity' AND at>=? AND at<? ORDER BY at DESC,k DESC",params.toTypedArray()).use{
      while(it.moveToNext()){
       val row=JSONObject(it.getString(0))
       groups[row.optString("activity_id")]?.let{summary->mergeNode(summary,row,it.getInt(1)!=0)}
      }
     }
    }
   }
   val records=mutableListOf<JSONObject>()
   val rooms=linkedSetOf<String>()
   for((key,summary) in groups){
    if(!summary.related)continue
    val names=summary.rooms.keys.sortedBy{summary.rooms[it]}
    rooms.addAll(names)
    val rating=summary.row.optString("importance").takeIf{it in listOf("low","normal","high")}?: "unrated"
    if((importance.isNotBlank()&&rating!=importance)||(room.isNotBlank()&&room !in summary.rooms)||!earlier(summary.row)||records.size>count)continue
    records.add(activityPerson(summary.row).put("activity_group",key).put("started_ms",summary.start)
     .put("ended_ms",summary.end?:JSONObject.NULL).put("rooms",JSONArray(names)))
   }
   val selected=records.take(count)
   JSONObject().put("records",JSONArray(selected)).put("rooms",JSONArray(rooms.toList()))
    .put("has_more",records.size>count).put("before",selected.lastOrNull()?.let(::cursor)?:JSONObject.NULL)
    .put("index_ready",ready)
  }
  val encoded=result.toString()
  if(encoded.length<64000)cache.put(cacheKey,encoded)
  return result
 }
 fun archivePage(b:JSONObject,keys:List<String>?):JSONObject{
  val size=b.optInt("limit",6).coerceIn(1,6)
  val prefix=b.optString("prefix","events/")
  require(prefix.isNotEmpty())
  var after=b.optLong("cursor").coerceAtLeast(0)
  val clauses=mutableListOf("seq>?","k>=?","k<?")
  val args=mutableListOf(after.toString(),prefix,prefix.dropLast(1)+(prefix.last()+1))
  if(keys!=null)clauses.add(archiveKeyCondition(keys))
  for((field,operator) in listOf("from" to ">=","to" to "<=")){
   val value=b.optString(field)
   if(value.isBlank())continue
   clauses.add("at$operator?")
   args.add(HouseholdTime.utc(value))
  }
  val query=b.optString("query").take(200)
  if(query.isNotBlank()){
   clauses.add("instr(lower(text||' '||person||' '||room),lower(?))>0")
   args.add(query)
  }
  args.add((size+1).toString())
  val records=JSONArray()
  val source=if(keys==null&&b.optString("from").isNotBlank()&&b.optString("to").isNotBlank())"family_events INDEXED BY family_event_time" else "family_events"
  val more=db.rawQuery("SELECT seq,k,clock,kind,at,source,room,person,text FROM "+source+" WHERE "+
   clauses.joinToString(" AND ")+" ORDER BY seq,k LIMIT ?",args.toTypedArray()).use{cursor->
   while(records.length()<size&&cursor.moveToNext()){
    after=cursor.getLong(0)
    val value=JSONObject().put("kind",cursor.getString(3)).put("at",cursor.getString(4))
     .put("input_device",cursor.getString(5)).put("room",cursor.getString(6)).put("person",cursor.getString(7))
     .put("text",clean(cursor.getString(8),450))
    records.put(JSONObject().put("key",cursor.getString(1)).put("clock",cursor.getString(2)).put("value",value))
   }
   records.length()==size&&cursor.moveToNext()
  }
  return JSONObject().put("records",records).put("cursor",after).put("has_more",more)
   .put("view","evidence_excerpt").put("index_ready",ready)
 }
 fun query(b:JSONObject,archiveKeys:List<String>?=null):JSONObject{val cacheKey=JSONArray().put(b).put(archiveKeys?.let{JSONArray(it)}).toString();cache.get(cacheKey)?.let{return JSONObject(it)};val clauses=ArrayList<String>();val args=ArrayList<String>();clauses.add("1=1");val (filters,values)=relations.filters(b.optJSONArray("entities"),true,"family_events.k");clauses.addAll(filters);args.addAll(values);if(archiveKeys!=null)clauses.add(archiveKeyCondition(archiveKeys));for((field,op)in listOf("from" to ">=","to" to "<="))if(b.optString(field).isNotBlank()){clauses.add("at$op?");args.add(HouseholdTime.utc(b.getString(field)))};for((field,col)in listOf("kind" to "kind","event_id" to "k","device" to "source"))if(b.optString(field).isNotBlank()){clauses.add("$col=?");args.add(b.getString(field))};if(b.optString("speaker").isNotBlank()){clauses.add("person_id=?");args.add(b.getString("speaker").let{if(it=="__unknown__")""else it})};for((field,a,c)in listOf(Triple("person","person_id","person"),Triple("room","room_id","room")))if(b.optString(field).isNotBlank()){clauses.add("($a=? OR $c=?)");args.add(b.getString(field));args.add(b.getString(field))};if(b.optString("query").isNotBlank()){clauses.add("instr(text,?)>0");args.add(b.getString("query").take(200))};if(b.optString("before").isNotBlank()){val cursor=JSONObject(String(android.util.Base64.decode(b.getString("before"),android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP)));clauses.add("(at<? OR (at=? AND k<?))");args.add(cursor.getString("at"));args.add(cursor.getString("at"));args.add(cursor.getString("key"))};val limit=b.optInt("limit",30).coerceIn(1,100);args.add((limit+1).toString());val rows=ArrayList<JSONObject>();db.rawQuery("SELECT payload FROM family_events WHERE "+clauses.joinToString(" AND ")+" ORDER BY at DESC,k DESC LIMIT ?",args.toTypedArray()).use{while(it.moveToNext())rows.add(JSONObject(it.getString(0)))};val selected=rows.take(limit);val last=selected.lastOrNull();val cursor=if(last==null)""else android.util.Base64.encodeToString(JSONObject().put("at",last.getString("at")).put("key",last.getString("source_key")).toString().toByteArray(),android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING);val out=JSONObject().put("records",JSONArray(if(b.optBoolean("captions")&&b.optString("kind")=="transcript"&&b.optString("device").isNotBlank())selected.map{it.put("caption",caption(it.getString("source_key")))}else selected)).put("index_ready",ready).put("entity_index_ready",entityReady).put("has_more",rows.size>limit).put("before",cursor).put("scope","本终端已收到的全网同步事件，原始事件不由模型改写");if(out.toString().length<64000)cache.put(cacheKey,out.toString());return out}
 private fun caption(key:String):JSONObject?{
  val row=store.get(key)?.optJSONObject("value")?:return null
  val text=transcriptText(row).trim()
  val start=row.optLong("start_ms",0)
  val end=row.optLong("end_ms",0)
  if(!hasTranscriptText(text))return null
  val speaker=row.optJSONObject("speaker")?:JSONObject()
  val member=speaker.optString("member_id")
  val candidate=speaker.optString("candidate_name")
  val name=if(member.isNotBlank())speaker.optString("name").ifBlank{"未知用户"}else if(candidate.isNotBlank())"疑似$candidate" else "未知用户"
  return JSONObject().put("text",text).put("speaker",name)
   .put("speaker_key",member.ifBlank{speaker.optString("voice_session_id")}.ifBlank{row.optString("local_speaker")}.ifBlank{"unknown"})
   .put("start_ms",start.takeIf{it>0}?:JSONObject.NULL).put("end_ms",end.takeIf{it>0}?:JSONObject.NULL)
 }
 fun activityHistory(person:String,from:String):List<JSONObject>{
  val rows=ArrayList<JSONObject>()
  db.rawQuery("SELECT payload FROM family_events WHERE person_id=? AND kind='life_activity' AND at>=? ORDER BY at DESC,k DESC LIMIT 384",arrayOf(person,from)).use{
   while(it.moveToNext())rows.add(JSONObject(it.getString(0)))
  }
  return rows
 }
 fun journeyHistory(person:String,from:String,before:String):List<JSONObject>{
  val rows=ArrayList<JSONObject>()
  db.rawQuery("SELECT payload FROM family_events WHERE person_id=? AND kind='life_journey' AND at>=? AND at<? ORDER BY at DESC,k DESC LIMIT 384",arrayOf(person,from,before)).use{
   while(it.moveToNext())rows.add(JSONObject(it.getString(0)))
  }
  return rows
 }
 fun pending(through:Long,after:String="",limit:Int=128,scope:String="all"):List<JSONObject>{
  val filter=when(scope){"interactions"->" AND j.kind='object_interaction' AND j.person_id<>''";"structured"->" AND j.kind<>'transcript' AND (j.kind<>'object_interaction' OR j.person_id='')";"transcript"->" AND j.kind='transcript'";else->""}
  val rows=ArrayList<JSONObject>()
  db.rawQuery("SELECT j.payload FROM family_events j WHERE seq<=? AND k>?"+filter+" AND NOT EXISTS(SELECT 1 FROM kv p WHERE p.k='archive/processed/'||j.id AND p.deleted=0) ORDER BY k LIMIT ?",arrayOf(through.toString(),after,limit.toString())).use{while(it.moveToNext())rows.add(JSONObject(it.getString(0)))}
  return rows
 }
 fun close(){stopped=true;worker?.interrupt();worker?.join(1000);entityWorker?.interrupt();entityWorker?.join(1000)}
}
