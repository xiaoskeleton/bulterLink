package com.xiaoyun.mesh
import org.json.*
import android.content.ContentValues
import java.util.UUID
class SyncProgress(val node:MeshNode){
 private val db get()=node.store.db
 private val active=java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
 init{db.execSQL("CREATE TABLE IF NOT EXISTS sync_local(k TEXT PRIMARY KEY,json TEXT NOT NULL)")}
 private fun read(key:String):JSONObject?=db.rawQuery("SELECT json FROM sync_local WHERE k=?",arrayOf(key)).use{if(it.moveToFirst())JSONObject(it.getString(0))else null}
 @Synchronized private fun write(key:String,value:JSONObject){val text=value.toString();if(read(key)?.toString()==text)return;db.insertWithOnConflict("sync_local",null,ContentValues().apply{put("k",key);put("json",text)},android.database.sqlite.SQLiteDatabase.CONFLICT_REPLACE)}
 val epoch:String=run{val previous=read("epoch")?.optString("id");if(!previous.isNullOrBlank())previous else UUID.randomUUID().toString().also{write("epoch",JSONObject().put("id",it))}}
 private fun key(id:String):String{val family=java.security.MessageDigest.getInstance("SHA-256").digest(node.key().toByteArray()).joinToString(""){"%02x".format(it)}.take(24);return "peer:$family:$id"}
 private fun head():Long=db.rawQuery("SELECT COALESCE(MAX(seq),0) FROM ops",null).use{it.moveToFirst();it.getLong(0)}
 private fun get(id:String)=read(key(id))
 private fun save(id:String,p:JSONObject)=write(key(id),p)
 private fun prepare(id:String,remote:String,head:Long):JSONObject{val p=get(id);return if(p==null||p.optString("local_epoch")!=epoch||p.optString("remote_epoch")!=remote||p.optLong("received")>head||(p.optJSONObject("bootstrap")?.optLong("through")?:0)>head)JSONObject().put("local_epoch",epoch).put("remote_epoch",remote).put("received",0).put("bootstrap",JSONObject().put("through",head).put("after",""))else p}
 private fun header(b:JSONObject):JSONObject{val p=get(b.getString("id"));return JSONObject().put("protocol",2).put("epoch",epoch).put("head",head()).put("received_from_requester",if(p?.optString("local_epoch")==epoch&&p.optString("remote_epoch")==b.optString("sender_epoch"))p.optLong("received")else 0)}
 fun receive(b:JSONObject):JSONObject{val result=header(b);val h=result.getLong("head");if(b.getString("phase")=="hello")return result.put("ops",JSONArray()).put("id",node.id).put("members",JSONArray(node.prefs.getStringSet("members",setOf(node.id))!!.toList())).put("resources",node.resources());require(b.optString("receiver_epoch")==epoch){"同步数据库已更换，请重新握手"};val through=minOf(b.optLong("through",h),h);require(through>=0)
 when(b.getString("phase")){
 "inventory"->{val after=b.optString("after");require(after.length<=160);val ids=JSONArray();var more=false;db.rawQuery("SELECT id FROM ops WHERE id>? AND seq<=? ORDER BY id LIMIT 513",arrayOf(after,through.toString())).use{while(it.moveToNext()){if(ids.length()==512){more=true;break};ids.put(it.getString(0))}};return result.put("ids",ids).put("after",if(ids.length()>0)ids.getString(ids.length()-1)else after).put("has_more",more)}
 "fetch"->{val ids=b.getJSONArray("ids");require(ids.length()<=128);val ops=JSONArray();var bytes=0;for(i in 0 until ids.length()){val id=ids.getString(i);require(id.length<=160);val raw=db.rawQuery("SELECT json FROM ops WHERE id=? AND seq<=?",arrayOf(id,through.toString())).use{if(it.moveToFirst())it.getString(0)else null}?:continue;val size=raw.toByteArray().size;if(bytes+size>1000000&&ops.length()>0)break;ops.put(JSONObject(raw));bytes+=size};return result.put("ops",ops)}
 "pull"->{val cursor=b.optLong("cursor");require(cursor in 0..through);val page=node.store.page(cursor,128,through);for(k in page.keys())result.put(k,page.get(k));return result}
 else->throw Exception("未知同步阶段")}}
 private fun missing(ids:JSONArray):MutableList<String>{val out=ArrayList<String>();for(i in 0 until ids.length()){val id=ids.getString(i);val known=db.rawQuery("SELECT 1 FROM ops WHERE id=?",arrayOf(id)).use{it.moveToFirst()};if(!known)out.add(id)};return out}
 fun sync(peer:JSONObject):Boolean{
  fun request(body:JSONObject):JSONObject{body.put("id",node.id).put("members",JSONArray(node.prefs.getStringSet("members",setOf(node.id))!!.toList())).put("sender_epoch",epoch);return node.http(peer.getString("url")+"/sync",body,node.key())}
  val hello=request(JSONObject().put("phase","hello").put("hello",true).put("ops",JSONArray()).put("cursor",9007199254740991L).put("sentCursor",0));if(hello.optBoolean("removed")){node.membership.accept(JSONObject().put("op",hello.getJSONObject("membership_op")));return true};if(hello.optInt("protocol")!=2)return false
  val id=hello.getString("id");require(id!=node.id&&id.matches(Regex("[A-Za-z0-9_-]{1,100}")));if(!active.add(id))return true
  try{val remote=hello.getString("epoch");val h=hello.getLong("head");val p=prepare(id,remote,h);val newlyTrusted=!peer.optBoolean("trusted");node.members(hello.getJSONArray("members").put(id));peer.put("sync_phase",if(p.has("bootstrap"))"inventory"else "catchup").put("id",id).put("resources",hello.getJSONObject("resources")).put("trusted",true).put("last_error","").put("seenAt",System.currentTimeMillis()).put("sentCursor",hello.optLong("received_from_requester")).put("receivedCursor",p.optLong("received")) .put("syncing",p.has("bootstrap"));if(newlyTrusted&&p.has("bootstrap"))node.cloudCredentials.refreshOnJoin();var scanned=0;var received=0
   fun ask(body:JSONObject):JSONObject{val r=request(body.put("receiver_epoch",remote));require(r.optString("epoch")==remote){"同步期间数据库已更换"};peer.put("seenAt",System.currentTimeMillis());return r}
   for(batch in 0 until 8){if(!node.running)return true
    if(p.has("bootstrap")){val boot=p.getJSONObject("bootstrap");val page=ask(JSONObject().put("phase","inventory").put("through",boot.getLong("through")).put("after",boot.getString("after")));val ids=page.getJSONArray("ids");scanned+=ids.length();val missing=missing(ids);while(missing.isNotEmpty()){val r=ask(JSONObject().put("phase","fetch").put("through",boot.getLong("through")).put("ids",JSONArray(missing.take(128))));val ops=r.getJSONArray("ops");require(ops.length()>0){"同步索引对应记录缺失"};node.merge(ops);received+=ops.length();val got=(0 until ops.length()).map{ops.getJSONObject(it).getString("id")}.toSet();missing.removeAll(got)};boot.put("after",page.getString("after"));if(!page.optBoolean("has_more")){p.put("received",boot.getLong("through"));p.remove("bootstrap")};save(id,p);if(p.has("bootstrap"))continue}
    val page=ask(JSONObject().put("phase","pull").put("cursor",p.getLong("received")).put("through",h));val ops=page.getJSONArray("ops");node.merge(ops);received+=ops.length();p.put("received",page.getLong("cursor"));save(id,p);peer.put("syncing",page.optBoolean("has_more"));if(!page.optBoolean("has_more"))break
   };peer.put("receivedCursor",p.getLong("received")).put("syncing",p.has("bootstrap")||peer.optBoolean("syncing")).put("sync_phase",if(p.has("bootstrap"))"inventory"else if(peer.optBoolean("syncing"))"catchup"else"ready").put("sync_stats",JSONObject().put("ids_scanned",scanned).put("operations_received",received));node.terminals.remember(peer);node.publish(JSONObject().put("type","sync").put("active",node.peers.values.any{it.optBoolean("syncing")}||node.wikiConflicts.pending()));return true
  }finally{active.remove(id)}
 }
}
