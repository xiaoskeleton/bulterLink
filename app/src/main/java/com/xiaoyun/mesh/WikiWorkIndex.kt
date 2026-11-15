package com.xiaoyun.mesh
import android.content.ContentValues
import org.json.JSONObject
/** Typed projection: Android SQLite does not universally ship the JSON1 extension. */
class WikiWorkIndex(val store:MeshStore){
 @Volatile var ready=false;private set
 @Volatile private var stopped=false
 private var started=false
 init{
  val db=store.db
  db.execSQL("DROP INDEX IF EXISTS wiki_write_queue")
  db.execSQL("DROP INDEX IF EXISTS wiki_merge_daily")
  db.execSQL("CREATE TABLE IF NOT EXISTS wiki_work_index(k TEXT PRIMARY KEY,clock TEXT,kind TEXT,status TEXT,day TEXT)")
  db.execSQL("CREATE INDEX IF NOT EXISTS wiki_work_status ON wiki_work_index(kind,status,clock)")
  db.execSQL("CREATE INDEX IF NOT EXISTS wiki_work_day ON wiki_work_index(kind,day)")
  db.execSQL("CREATE TABLE IF NOT EXISTS wiki_work_version(v INTEGER PRIMARY KEY)")
  ready=db.rawQuery("SELECT 1 FROM wiki_work_version WHERE v=1",null).use{it.moveToFirst()}
 }
 @Synchronized fun accept(op:JSONObject){
  val key=op.getString("key");val kind=when{key.startsWith("wiki-write-requests/")->"write";key.startsWith("runtime/wiki-merge/attempts/")->"merge";else->return}
  val clock=op.getString("clock");val previous=store.db.rawQuery("SELECT clock FROM wiki_work_index WHERE k=?",arrayOf(key)).use{if(it.moveToFirst())it.getString(0)else ""};if(clock<previous)return
  val value=op.optJSONObject("value");val status=if(op.optBoolean("deleted"))"deleted"else value?.optString("status").orEmpty()
  val row=ContentValues().apply{put("k",key);put("clock",clock);put("kind",kind);put("status",status);put("day",value?.optString("day").orEmpty())}
  store.db.insertWithOnConflict("wiki_work_index",null,row,android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)
 }
 @Synchronized fun start(){if(ready||started)return;started=true
  Thread({try{
   for(prefix in listOf("wiki-write-requests/","runtime/wiki-merge/attempts/")){
    var after="";val upper=prefix.dropLast(1)+"0"
    while(!stopped){val rows=ArrayList<JSONObject>();store.db.rawQuery("SELECT json FROM kv INDEXED BY kv_key_live WHERE k>=? AND k<? AND k>? ORDER BY k LIMIT 128",arrayOf(prefix,upper,after)).use{while(it.moveToNext())rows.add(JSONObject(it.getString(0)))}
     for(row in rows)accept(row);if(rows.size<128)break;after=rows.last().getString("key")
    }
   }
   if(!stopped){store.db.execSQL("INSERT OR REPLACE INTO wiki_work_version VALUES(1)");ready=true}
  }catch(e:Exception){android.util.Log.e("XiaoyunWikiIndex","Wiki projection rebuild failed",e)}},"wiki-work-index").start()
 }
 fun pending():Int=store.db.rawQuery("SELECT COUNT(*) FROM wiki_work_index WHERE kind='write' AND status='pending'",null).use{it.moveToFirst();it.getInt(0)}
 fun attempts(day:String):Int{require(ready){"Wiki索引正在准备，请稍后再试"};return store.db.rawQuery("SELECT COUNT(*) FROM wiki_work_index WHERE kind='merge' AND day=? AND status<>'deleted'",arrayOf(day)).use{it.moveToFirst();it.getInt(0)}}
 fun close(){stopped=true}
}
