package com.xiaoyun.mesh
import android.content.Context
import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import org.json.*
class MeshStore(context:Context){
 val db=SQLiteDatabase.openOrCreateDatabase(context.getDatabasePath("mesh.db").apply{parentFile?.mkdirs()},null)
 private val reads=object:android.util.LruCache<String,String>(4*1024*1024){override fun sizeOf(key:String,value:String)=value.length*2}
 private val lists=object:android.util.LruCache<String,String>(2*1024*1024){override fun sizeOf(key:String,value:String)=value.length*2}
 private fun invalidate(key:String){reads.remove(key);for(k in lists.snapshot().keys){val pattern=k.substringBefore('\n');if(Regex("^"+pattern.split('%').joinToString(".*"){Regex.escape(it)}).containsMatchIn(key))lists.remove(k)}}
 var onMemberMutation:((JSONObject)->Unit)?=null
 private var issuedClock=0L
 lateinit var wikiWork:WikiWorkIndex;private set
 lateinit var usage:ModelUsage;private set
 lateinit var history:HistoryProjection;private set
 lateinit var eventDb:EventDatabase;private set
 lateinit var scheduleIndex:ScheduleIndex;private set
 lateinit var wikiLinks:WikiLinkIndex;private set
 init{db.enableWriteAheadLogging();db.execSQL("CREATE TABLE IF NOT EXISTS ops(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,node TEXT,k TEXT,clock TEXT,json TEXT)");db.execSQL("CREATE INDEX IF NOT EXISTS op_clock ON ops(clock)");db.execSQL("CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,clock TEXT,json TEXT,deleted INTEGER)");db.execSQL("CREATE INDEX IF NOT EXISTS kv_key_live ON kv(k,deleted)");db.execSQL("CREATE INDEX IF NOT EXISTS kv_live_clock ON kv(deleted,clock DESC)");wikiWork=WikiWorkIndex(this);wikiWork.start();usage=ModelUsage(db);usage.start();history=HistoryProjection(db,context);history.start();eventDb=EventDatabase(this);eventDb.start();wikiLinks=WikiLinkIndex(this);scheduleIndex=ScheduleIndex(this)}
 @Synchronized fun clock(node:String):String{val last=db.rawQuery("SELECT clock FROM ops ORDER BY clock DESC LIMIT 1",null).use{if(it.moveToFirst())it.getString(0).take(16).toLongOrNull()?:0 else 0};issuedClock=maxOf(System.currentTimeMillis(),last+1,issuedClock+1);return "%016d".format(java.util.Locale.US,issuedClock)+":"+node+":"+java.util.UUID.randomUUID()}
 @Synchronized fun merge(items:JSONArray){db.beginTransaction();try{for(i in 0 until items.length()){val o=items.getJSONObject(i);if(db.rawQuery("SELECT 1 FROM ops WHERE id=?",arrayOf(o.getString("id"))).use{it.moveToFirst()})continue;require(o.toString().toByteArray().size<=1000000);val key=o.getString("key");require(key.length<=512);val v=ContentValues().apply{put("id",o.getString("id"));put("node",o.getString("node"));put("k",key);put("clock",o.getString("clock"));put("json",o.toString())};if(db.insertWithOnConflict("ops",null,v,SQLiteDatabase.CONFLICT_IGNORE)<0)continue;val old=db.rawQuery("SELECT clock FROM kv WHERE k=?",arrayOf(key)).use{if(it.moveToFirst())it.getString(0)else ""};if(o.getString("clock")>old){val latest=ContentValues().apply{put("k",key);put("clock",o.getString("clock"));put("json",o.toString());put("deleted",if(o.optBoolean("deleted"))1 else 0)};db.insertWithOnConflict("kv",null,latest,SQLiteDatabase.CONFLICT_REPLACE);invalidate(key);wikiWork.accept(o);history.accept(o);usage.accept(o);eventDb.accept(o);wikiLinks.accept(o);scheduleIndex.accept(o);if(key.startsWith("people/"))onMemberMutation?.invoke(o)}};db.setTransactionSuccessful()}finally{db.endTransaction()}}
 @Synchronized fun page(cursor:Long=0,limit:Int=64,through:Long=Long.MAX_VALUE):JSONObject{val a=JSONArray();var next=cursor;var bytes=0;db.rawQuery("SELECT seq,json FROM ops WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?",arrayOf(cursor.toString(),through.toString(),limit.coerceIn(1,128).toString())).use{while(it.moveToNext()){val raw=it.getString(1);val size=raw.toByteArray().size;if(bytes+size>1000000&&a.length()>0)break;bytes+=size;next=it.getLong(0);a.put(JSONObject(raw))}};val more=db.rawQuery("SELECT 1 FROM ops WHERE seq>? AND seq<=? LIMIT 1",arrayOf(next.toString(),through.toString())).use{it.moveToFirst()};return JSONObject().put("ops",a).put("cursor",next).put("has_more",more)}
 @Synchronized fun data(compact:Boolean=false,view:String=""):JSONObject{if(compact&&view.isNotBlank())return uiData(view);val out=JSONObject();db.rawQuery("SELECT json FROM kv WHERE deleted=0 AND (k LIKE 'config/%' OR k LIKE 'people/%' OR k LIKE 'devices/%' OR k LIKE 'terminal-labels/%' OR k IN (SELECT k FROM kv WHERE deleted=0 ORDER BY clock DESC LIMIT 500)) ORDER BY clock DESC",null).use{while(it.moveToNext()){val o=JSONObject(it.getString(0));val key=o.getString("key");if(compact&&key.startsWith("wiki/"))continue;val value=o.opt("value");if(compact&&key.startsWith("people/")&&value is JSONObject){if(value.has("data")){value.remove("data");value.put("has_media",true)};value.remove("embedding");value.optJSONArray("samples")?.let{a->for(i in 0 until a.length())a.optJSONObject(i)?.remove("embedding")}};out.put(key,value)}};return out}
 private fun uiData(view:String):JSONObject{val out=JSONObject();fun add(rows:JSONObject){for(k in rows.keys()){val v=rows.opt(k);if(k.startsWith("people/")&&v is JSONObject){if(v.has("data")){v.remove("data");v.put("has_media",true)};v.remove("embedding");v.remove("samples")};out.put(k,v)}}
  add(prefix("config/",1000));add(prefix("terminal-labels/",500));add(prefix("people/%/profile",200));add(prefix("people/%/appearance",200,true));add(prefix("devices/",500));if(view=="对话")add(prefix("dialogue/",30));if(view=="转写")add(prefix("events/",200));if(view=="信息流")add(prefix("events/",32));return out}
 @Synchronized fun referenceEventPage(stem:String,after:String,id:String):List<Pair<String,JSONObject>>{
  val upper=stem.dropLast(1)+(stem.last()+1)
  return db.rawQuery("SELECT k,json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>? AND k<? AND instr(json,?)>0 ORDER BY k LIMIT 128",
   arrayOf(after,upper,id)).use{rows->buildList{
    while(rows.moveToNext()){
     val op=JSONObject(rows.getString(1))
     op.optJSONObject("value")?.let{add(rows.getString(0) to it)}
    }
   }}
 }
 @Synchronized fun prefix(prefix:String,limit:Int=1000,compact:Boolean=false):JSONObject{val cacheKey=prefix+"\n"+limit+":"+compact;val cacheable=listOf("config/","rooms/","room-","people/","terminal-labels/","devices/").any{prefix.startsWith(it)};if(cacheable)lists.get(cacheKey)?.let{return JSONObject(it)};val out=JSONObject();db.rawQuery("SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? AND k LIKE ? ORDER BY clock DESC LIMIT ?",run{val stem=prefix.takeWhile{it!='%'&&it!='_'};val upper=if(stem.isEmpty())"\uffff"else stem.dropLast(1)+(stem.last()+1);arrayOf(stem,upper,prefix+"%",limit.toString())}).use{while(it.moveToNext()){val o=JSONObject(it.getString(0));val value=o.opt("value");if(compact&&value is JSONObject){if(value.has("data")){value.remove("data");value.put("has_media",true)};value.remove("embedding");value.remove("samples")};out.put(o.getString("key"),value)}};if(cacheable&&out.toString().length<=65536)lists.put(cacheKey,out.toString());return out}
 @Synchronized fun count():Long=db.rawQuery("SELECT COUNT(*) FROM ops",null).use{it.moveToFirst();it.getLong(0)}
 @Synchronized fun get(key:String):JSONObject?{reads.get(key)?.let{return JSONObject(it)};return db.rawQuery("SELECT json FROM kv WHERE k=?",arrayOf(key)).use{if(!it.moveToFirst())null else{val raw=it.getString(0);if(raw.length<=65536)reads.put(key,raw);JSONObject(raw)}}}
 @Synchronized fun keys(prefix:String,limit:Int=1000,after:String="",wikiOnly:Boolean=false):JSONArray{val out=JSONArray();val stem=prefix.substringBefore('%');val upper=if(stem.isEmpty())"\uffff"else stem.dropLast(1)+(stem.last()+1);val extra=if(wikiOnly)" AND k GLOB '*.md' AND k NOT GLOB 'wiki/raw/*' AND k NOT GLOB 'wiki/archive-input/*'"else"";db.rawQuery("SELECT k,clock FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? AND k>? AND k LIKE ?"+extra+" ORDER BY k LIMIT ?",arrayOf(stem,upper,after,prefix+"%",limit.coerceIn(1,50000).toString())).use{while(it.moveToNext())out.put(JSONObject().put("key",it.getString(0)).put("clock",it.getString(1)))};return out}

 @Synchronized fun materialize(key:String,op:JSONObject){val v=ContentValues().apply{put("k",key);put("clock",op.getString("clock"));put("json",op.toString());put("deleted",0)};db.insertWithOnConflict("kv",null,v,SQLiteDatabase.CONFLICT_REPLACE);invalidate(key)}
 fun close(){wikiWork.close();eventDb.close();usage.close();history.close();db.close()}
}
