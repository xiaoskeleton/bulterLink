package com.xiaoyun.mesh
import org.json.*
import java.io.File
import android.content.ContentValues
/** Rebuildable local file metadata; originals are opened only by explicit playback/chunk requests. */
class RecordingCatalog(val node:MeshNode,val dir:File){
 @Volatile var ready=false;private set
 init{node.store.db.execSQL("CREATE TABLE IF NOT EXISTS local_recording_catalog(file TEXT PRIMARY KEY,device TEXT,started INTEGER,ended INTEGER,bytes INTEGER,json TEXT)");node.store.db.execSQL("CREATE INDEX IF NOT EXISTS local_recording_source_time ON local_recording_catalog(device,started DESC)");node.store.db.execSQL("CREATE INDEX IF NOT EXISTS local_recording_time ON local_recording_catalog(started DESC)");node.pool.submit{try{for(f in dir.listFiles().orEmpty()){if(f.extension in listOf("mp4","webm"))runCatching{put(f)} };val missing=ArrayList<String>();node.store.db.rawQuery("SELECT file FROM local_recording_catalog",null).use{while(it.moveToNext())if(!File(dir,it.getString(0)).isFile)missing.add(it.getString(0))};for(name in missing)remove(name)}finally{ready=true}}}
 fun put(file:File){if(!file.isFile||file.extension !in listOf("mp4","webm"))return;val sidecar=File(file.path+".json");if(!sidecar.isFile)return;val meta=JSONObject(sidecar.readText()).put("file",file.name).put("bytes",file.length()).put("owner_node_id",node.id).put("complete",true);val row=ContentValues().apply{put("file",file.name);put("device",meta.optString("device"));put("started",meta.optLong("started_ms"));put("ended",meta.optLong("ended_ms"));put("bytes",file.length());put("json",meta.toString())};node.store.db.insertWithOnConflict("local_recording_catalog",null,row,android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)}
 fun remove(name:String){node.store.db.delete("local_recording_catalog","file=?",arrayOf(name))}
 fun list(b:JSONObject):JSONArray{val out=JSONArray();val source=b.optString("camera");val where=ArrayList<String>();val args=ArrayList<String>();if(source.isNotBlank()){where.add("device=?");args.add(source)}
  val from=b.optLong("from_ms");val to=b.optLong("to_ms")
  if(from>0){where.add("ended>=?");args.add(from.toString())}
  if(to>0){where.add("started<=?");args.add(to.toString())}
  val clause=if(where.isEmpty())""else" WHERE "+where.joinToString(" AND ");args.add(b.optInt("limit",200).coerceIn(1,1000).toString());args.add(b.optInt("offset",0).coerceAtLeast(0).toString());node.store.db.rawQuery("SELECT json FROM local_recording_catalog"+clause+" ORDER BY started DESC LIMIT ? OFFSET ?",args.toTypedArray()).use{while(it.moveToNext())out.put(JSONObject(it.getString(0)))};return out}
 fun covering(source:String,from:Long,to:Long):JSONObject?=node.store.db.rawQuery("SELECT json FROM local_recording_catalog WHERE device=? AND started<=? AND ended>=? ORDER BY started DESC LIMIT 1",arrayOf(source,from.toString(),to.toString())).use{if(it.moveToFirst())JSONObject(it.getString(0))else null}
 fun overlapping(source:String,from:Long,to:Long):List<JSONObject>{
  val rows=ArrayList<JSONObject>()
  node.store.db.rawQuery("SELECT json FROM local_recording_catalog WHERE device=? AND started<=? AND ended>=? ORDER BY started DESC LIMIT 8",arrayOf(source,to.toString(),from.toString())).use{
   while(it.moveToNext())rows.add(JSONObject(it.getString(0)))
  }
  return rows
 }
 fun bytes():Long=node.store.db.rawQuery("SELECT COALESCE(SUM(bytes),0) FROM local_recording_catalog",null).use{it.moveToFirst();it.getLong(0)}
}
