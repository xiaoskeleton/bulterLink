package com.xiaoyun.mesh
import android.database.sqlite.SQLiteDatabase
import android.content.ContentValues
import android.content.Context
import org.json.*
/** Rebuildable local read indexes. Original synchronized records remain authoritative. */
class HistoryProjection(val db:SQLiteDatabase,context:Context){
 private val errorGroupFields=context.assets.open("core/error-group-fields.json").bufferedReader().use { reader ->
  val fields=JSONArray(reader.readText());(0 until fields.length()).map(fields::getString)
 }
 private val errorGroupMigration=Any()
 @Volatile private var errorGroupsReady=false
 private val shutdownMessages=context.assets.open("core/shutdown-messages.json").bufferedReader().use{reader->
  val messages=JSONArray(reader.readText())
  (0 until messages.length()).map(messages::getString).toSet()
 }
 private val cameraOfflineMessages=context.assets.open("core/camera-offline-messages.json").bufferedReader().use{reader->
  val messages=JSONArray(reader.readText())
  (0 until messages.length()).map(messages::getString)
 }
 private fun cameraOffline(kind:String,camera:String,message:String)=
  kind=="input_error"&&camera.startsWith("xiaomi-camera-")&&cameraOfflineMessages.any{message.contains(it,true)}
 @Volatile var ready=false;private set
 @Volatile var indexed=0;private set
 @Volatile var failure="";private set
 @Volatile private var stopped=false
 private var worker:Thread?=null
 init{db.execSQL("CREATE TABLE IF NOT EXISTS history_operations(k TEXT PRIMARY KEY,clock TEXT,json TEXT)");db.execSQL("CREATE INDEX IF NOT EXISTS history_operations_clock ON history_operations(clock DESC)");db.execSQL("CREATE TABLE IF NOT EXISTS history_dialogues(turn TEXT PRIMARY KEY,k TEXT,clock TEXT,json TEXT)");db.execSQL("CREATE INDEX IF NOT EXISTS history_dialogue_key ON history_dialogues(k)");db.execSQL("CREATE TABLE IF NOT EXISTS history_projection_version(v INTEGER PRIMARY KEY)")
  db.execSQL("CREATE TABLE IF NOT EXISTS history_monitor(k TEXT PRIMARY KEY,clock TEXT,at TEXT,camera TEXT,json TEXT)");db.execSQL("CREATE INDEX IF NOT EXISTS history_monitor_clock ON history_monitor(clock DESC)");db.execSQL("CREATE INDEX IF NOT EXISTS history_monitor_camera_clock ON history_monitor(camera,clock DESC)");
  db.execSQL("CREATE TABLE IF NOT EXISTS history_errors(k TEXT PRIMARY KEY,clock TEXT,kind TEXT,json TEXT)");db.execSQL("CREATE INDEX IF NOT EXISTS history_errors_clock ON history_errors(clock DESC)");db.execSQL("CREATE INDEX IF NOT EXISTS history_errors_kind_clock ON history_errors(kind,clock DESC)");
  val hasGroupKey=db.rawQuery("PRAGMA table_info(history_errors)",null).use{rows->
   generateSequence{if(rows.moveToNext())rows.getString(1)else null}.any{it=="group_key"}
  }
  if(!hasGroupKey)db.execSQL("ALTER TABLE history_errors ADD COLUMN group_key TEXT")
  removeHiddenErrors()
  db.execSQL("CREATE TABLE IF NOT EXISTS history_dialogue_people(person TEXT,k TEXT,at TEXT,PRIMARY KEY(person,k))");db.execSQL("CREATE INDEX IF NOT EXISTS history_dialogue_person_time ON history_dialogue_people(person,at DESC,k)");ready=db.rawQuery("SELECT 1 FROM history_projection_version WHERE v=4",null).use{it.moveToFirst()}
 }
 private fun removeHiddenErrors(){
  if(db.rawQuery("SELECT 1 FROM history_projection_version WHERE v=6",null).use{it.moveToFirst()})return
  db.beginTransaction()
  try{
   val obsolete=mutableListOf<String>()
   db.rawQuery("SELECT k,json FROM history_errors",null).use{rows->
    while(rows.moveToNext()){
     val row=JSONObject(rows.getString(1))
     val message=row.optString("message")
     if(message.trim() in shutdownMessages||cameraOffline(row.optString("kind"),row.optString("camera"),message))
      obsolete.add(rows.getString(0))
    }
   }
   for(key in obsolete)db.delete("history_errors","k=?",arrayOf(key))
   db.execSQL("INSERT OR IGNORE INTO history_projection_version(v) VALUES(6)")
   db.setTransactionSuccessful()
  }finally{db.endTransaction()}
 }
 @Synchronized fun start(){if(ready||worker?.isAlive==true||stopped)return;worker=Thread({try{android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);var cursor="";while(!stopped){val batch=ArrayList<JSONObject>();db.rawQuery("SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>? AND ((k>='dialogue/' AND k<'dialogue0') OR (k>='operations/' AND k<'operations0') OR (k>='events/' AND k<'events0' AND (json LIKE '%\"kind\":\"agent_tool\"%' OR json LIKE '%\"kind\":\"rule_execution\"%' OR json LIKE '%\"kind\":\"video_observation\"%' OR json LIKE '%\"kind\":\"video_error\"%' OR json LIKE '%\"kind\":\"video_structured_error\"%' OR json LIKE '%\"kind\":\"rule_error\"%' OR json LIKE '%error%' OR json LIKE '%failed%'))) ORDER BY k LIMIT 128",arrayOf(cursor)).use{c->while(c.moveToNext()&&!stopped)batch.add(JSONObject(c.getString(0)))};if(stopped)break;var completed=false;db.beginTransaction();try{for(op in batch){if(stopped)break;val current=db.rawQuery("SELECT clock,deleted FROM kv WHERE k=?",arrayOf(op.getString("key"))).use{c->c.moveToFirst()&&c.getString(0)==op.getString("clock")&&c.getInt(1)==0};if(current)accept(op);indexed++};if(!stopped){if(batch.size<128){db.execSQL("INSERT OR IGNORE INTO history_projection_version(v) VALUES(4)");completed=true};db.setTransactionSuccessful()}}finally{db.endTransaction()};if(completed)ready=true;if(ready||stopped)break;cursor=batch.last().getString("key");Thread.yield()}}catch(e:Exception){if(!stopped)failure=e.message?:"历史索引整理失败"}},"household-history-index").also{it.start()}}
 fun status()=JSONObject().put("ready",ready).put("indexed",indexed).put("error",failure)
 fun close(){stopped=true;worker?.interrupt();worker?.join(1000)}
 private fun acceptMonitor(op:JSONObject,key:String,value:JSONObject?){
  val kind=value?.optString("kind")
  if(op.optBoolean("deleted")||value==null){
   db.delete("history_monitor","k=?",arrayOf(key));return
  }
  if(kind !in setOf("video_observation","rule_execution")){
   db.delete("history_monitor","k=?",arrayOf(key));return
  }
  val analysis=value.optJSONObject("analysis")?:runCatching{VideoAnalysis.parse(value.optString("observation"))}.getOrNull()
  if(kind=="video_observation"&&VideoAnalysis.isUnchangedObservation(analysis)){
   db.delete("history_monitor","k=?",arrayOf(key));return
  }
  val entry=JSONObject(value.toString()).put("event_key",key).put("owner_node_id",op.getString("node"))
  if(analysis!=null)entry.put("analysis",analysis)
  val row=ContentValues().apply{
   put("k",key);put("clock",op.getString("clock"));put("at",value.optString("at").ifBlank{value.optString("timestamp")})
   put("camera",value.optString("camera"));put("json",entry.toString())
  }
  db.insertWithOnConflict("history_monitor",null,row,SQLiteDatabase.CONFLICT_REPLACE)
 }
 private fun acceptError(op:JSONObject,key:String,value:JSONObject?){
  val kind=value?.optString("kind").orEmpty()
  val error=value?.opt("error") as? String
  val status=value?.optString("status").orEmpty()
  if(op.optBoolean("deleted")||value==null||!kind.contains("_error")&&!kind.endsWith("_failed")&&status !in setOf("error","failed")&&error.isNullOrBlank()){
   db.delete("history_errors","k=?",arrayOf(key));return
  }
  val message=error?.takeIf{it.isNotBlank()}?:value.optJSONObject("receipt")?.optString("error")?.takeIf{it.isNotBlank()}
   ?:value.optString("reason").ifBlank{status.ifBlank{"执行异常"}}
  val camera=value.optString("camera").ifBlank{value.optString("source_device_id").ifBlank{value.optString("input_device")}}
  if(message.trim() in shutdownMessages||cameraOffline(kind,camera,message)){
   db.delete("history_errors","k=?",arrayOf(key));return
  }
  val result=JSONObject().put("kind",kind).put("at",value.optString("timestamp").ifBlank{value.optString("at")})
   .put("node",op.optString("node")).put("camera",camera)
   .put("stage",value.optString("stage")).put("model",value.optString("model"))
   .put("message",message.take(1000))
  val identity=JSONArray().put(op.optString("node")).put(value.optString("camera").ifBlank{value.optString("source_device_id")})
  for(field in errorGroupFields)identity.put(value.optString(field))
  identity.put(message)
  val digest=java.security.MessageDigest.getInstance("SHA-256").digest(identity.toString().toByteArray())
  val group=android.util.Base64.encodeToString(digest,android.util.Base64.NO_WRAP)
  val row=ContentValues().apply{
   put("k",key);put("clock",op.getString("clock"));put("kind",kind);put("json",result.toString());put("group_key",group)
  }
  db.insertWithOnConflict("history_errors",null,row,SQLiteDatabase.CONFLICT_REPLACE)
 }
 fun errorDetail(key:String):JSONObject{
  val summary=db.rawQuery("SELECT json FROM history_errors WHERE k=?",arrayOf(key)).use{
   if(it.moveToFirst())JSONObject(it.getString(0))else error("异常记录不存在")
  }
  val event=db.rawQuery("SELECT json FROM kv WHERE k=? AND deleted=0",arrayOf(key)).use{
   if(it.moveToFirst())JSONObject(it.getString(0)).getJSONObject("value")else error("异常记录不存在")
  }
  fun redact(value:String)=value.replace(Regex("(Bearer\\s+|(?:api[_-]?key|token|password|authorization)\\s*[:=]\\s*)[^\\s,;]+",RegexOption.IGNORE_CASE)){it.groupValues[1]+"[已隐藏]"}
  summary.put("key",key).put("message",redact(event.optString("error").ifBlank{summary.optString("message")}).take(8000))
  for(field in listOf("status","code","error_code","http_status","reason","call_id","turn_id","elapsed_ms","finish_reason","started_ms","ended_ms","provider")){
   val value=event.opt(field)
   if(value is String||value is Number)summary.put(field,redact(value.toString()).take(1000))
  }
  return summary
 }
 fun newestErrorClock():String=db.rawQuery("SELECT clock FROM history_errors ORDER BY clock DESC LIMIT 1",null)
  .use{if(it.moveToFirst())it.getString(0)else ""}
 fun unreadErrors(through:String):Int=db.rawQuery("SELECT COUNT(*) FROM history_errors WHERE clock>?",arrayOf(through))
  .use{it.moveToFirst();it.getInt(0)}
 private fun ensureErrorGroups(){
  if(errorGroupsReady)return
  synchronized(errorGroupMigration){
   if(errorGroupsReady)return
   var cursor=""
   while(true){
    val batch=ArrayList<JSONObject>()
    db.rawQuery("SELECT kv.json FROM history_errors h JOIN kv ON kv.k=h.k WHERE h.group_key IS NULL AND h.k>? AND kv.deleted=0 ORDER BY h.k LIMIT 128",arrayOf(cursor)).use{rows->
     while(rows.moveToNext())batch.add(JSONObject(rows.getString(0)))
    }
    if(batch.isEmpty())break
    db.beginTransaction()
    try{
     for(op in batch){
      val key=op.getString("key")
      if(db.rawQuery("SELECT 1 FROM history_errors WHERE k=? AND clock=? AND group_key IS NULL",arrayOf(key,op.getString("clock"))).use{it.moveToFirst()})
       acceptError(op,key,op.optJSONObject("value"))
     }
     db.setTransactionSuccessful()
    }finally{db.endTransaction()}
    cursor=batch.last().getString("key")
   }
   errorGroupsReady=true
  }
 }
 fun errors(b:JSONObject):JSONObject{
  val grouped=b.optBoolean("grouped")
  if(grouped)ensureErrorGroups()
  val clauses=mutableListOf("1=1");val args=mutableListOf<String>()
  for((field,sql) in listOf("before" to "clock<?","kind" to "kind=?","query" to "instr(lower(json),lower(?))>0")){
   val value=b.optString(field).trim().take(200)
   if(value.isNotBlank()&&(!grouped||field!="before")){clauses.add(sql);args.add(value)}
  }
  val count=b.optInt("limit",40).coerceIn(1,100)
  val select=if(grouped)"json,MAX(clock) AS clock,k,COUNT(*) AS occurrences"else"json,clock,k"
  var sql="SELECT $select FROM history_errors WHERE "+clauses.joinToString(" AND ")
  if(grouped){
   sql+=" GROUP BY COALESCE(group_key,k)"
   val cutoff=b.optString("before").trim().take(200)
   if(cutoff.isNotEmpty()){sql+=" HAVING MAX(clock)<?";args.add(cutoff)}
  }
  args.add((count+1).toString())
  val page=JSONArray();var before="";var more=false
  db.rawQuery(sql+" ORDER BY clock DESC LIMIT ?",args.toTypedArray()).use{c->
   while(c.moveToNext()){
    if(page.length()==count){more=true;break}
    val row=JSONObject(c.getString(0)).put("key",c.getString(2));if(grouped)row.put("occurrences",c.getInt(3))
    page.put(row);before=c.getString(1)
   }
  }
  return JSONObject().put("records",page).put("before",before).put("has_more",more).put("index_ready",ready)
 }
 fun accept(op:JSONObject){val key=op.getString("key");if(!key.startsWith("events/")&&!key.startsWith("operations/")&&!key.startsWith("dialogue/"))return;val value=op.optJSONObject("value");if(key.startsWith("events/")){acceptMonitor(op,key,value);acceptError(op,key,value)};if(key.startsWith("dialogue/")){db.delete("history_dialogues","k=?",arrayOf(key));db.delete("history_dialogue_people","k=?",arrayOf(key));if(op.optBoolean("deleted")||value==null||value.optString("turn_id").isBlank())return;for(person in ConversationPeople.speakers(value))db.execSQL("INSERT OR REPLACE INTO history_dialogue_people VALUES(?,?,?)",arrayOf(ConversationPeople.id(person),key,value.optString("at")));val small=JSONObject();for(k in listOf("speaker","input_device","user","at","turn_id"))if(value.has(k))small.put(k,value.get(k));val reduced=JSONObject(op.toString()).put("value",small);val row=ContentValues().apply{put("turn",value.getString("turn_id"));put("k",key);put("clock",op.getString("clock"));put("json",reduced.toString())};db.insertWithOnConflict("history_dialogues",null,row,SQLiteDatabase.CONFLICT_REPLACE);return}
  val tool=value?.optString("tool").orEmpty();val control=value?.optString("kind")=="rule_execution"||value?.optString("kind") in listOf("agent_tool","ui_operation")&&(tool in listOf("set_device_power","set_device_property","run_device_action","device_service")||tool=="miio_request"&&value?.optJSONObject("arguments")?.optString("method") in listOf("set_properties","action"));if(op.optBoolean("deleted")||!control){db.delete("history_operations","k=?",arrayOf(key));return};val row=ContentValues().apply{put("k",key);put("clock",op.getString("clock"));put("json",op.toString())};db.insertWithOnConflict("history_operations",null,row,SQLiteDatabase.CONFLICT_REPLACE)
 }
}
