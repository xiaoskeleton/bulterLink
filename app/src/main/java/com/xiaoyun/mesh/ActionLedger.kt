package com.xiaoyun.mesh
import org.json.JSONObject
/** Persist before external effects. An interrupted/uncertain request must not be retried automatically. */
class ActionLedger(val node:MeshNode){
 private val voteLock=Any()
 init{node.store.db.execSQL("CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY,request TEXT,status TEXT,result TEXT)");node.store.db.execSQL("CREATE TABLE IF NOT EXISTS action_votes(id TEXT PRIMARY KEY,request TEXT,owner TEXT,token TEXT,status TEXT,result TEXT)")}
 /** Durable quorum reservation survives leader/process changes. An uncertain effect is never replayed. */
 fun vote(b:JSONObject):JSONObject=synchronized(voteLock){
  val id=b.getString("id");require(id.length in 1..160);val raw=b.getString("request");require(raw.length<=100000)
  require(b.getString("owner") in (node.prefs.getStringSet("members",setOf(node.id))!!+node.id)){"操作来源未加入家庭"}
  if(!b.optBoolean("finish"))node.store.db.execSQL("INSERT OR IGNORE INTO action_votes(id,request,owner,token,status) VALUES(?,?,?,?,'pending')",arrayOf(id,raw,b.getString("owner"),b.getString("token")))
  return node.store.db.rawQuery("SELECT request,owner,token,status,result FROM action_votes WHERE id=?",arrayOf(id)).use{c->
   if(!c.moveToFirst())return@use JSONObject().put("granted",false)
   require(c.getString(0)==raw){"操作ID已用于另一请求"}
   val owned=c.getString(1)==b.getString("owner")&&c.getString(2)==b.getString("token")
   if(b.optBoolean("finish")&&owned){val result=b.getJSONObject("result");node.store.db.execSQL("UPDATE action_votes SET status='done',result=? WHERE id=?",arrayOf(result.toString(),id));return@use JSONObject().put("done",true).put("result",result)}
   if(c.getString(3)=="done")JSONObject().put("done",true).put("result",JSONObject(c.getString(4)))else JSONObject().put("granted",owned)
  }
 }
 private fun distributed(id:String,raw:String,work:()->JSONObject):JSONObject{
  val members=node.prefs.getStringSet("members",setOf(node.id))!!.toSet()+node.id
  val ballot=JSONObject().put("id",id).put("request",raw).put("owner",node.id).put("token",java.util.UUID.randomUUID().toString())
  val peers=node.peers.values.filter{it.optBoolean("trusted")&&it.optString("id") in members&&System.currentTimeMillis()-it.optLong("seenAt")<8000}.distinctBy{it.optString("id")}
  var count=0;val accepted=ArrayList<JSONObject>()
  fun inspect(result:JSONObject):JSONObject?{if(result.optBoolean("done"))return result.getJSONObject("result").put("deduplicated",true);if(result.optBoolean("granted"))count++;return null}
  inspect(vote(ballot))?.let{return it}
  for(peer in peers)try{val reply=node.http(peer.getString("url")+"/command",JSONObject().put("operation","action.vote").put("data",ballot),node.key());inspect(reply)?.let{return it};if(reply.optBoolean("granted"))accepted.add(peer)}catch(_:Exception){}
  require(count>=node.meshMajority(members.size)){"未取得操作ID的多数持久预留；不执行设备写入"}
  val result=work();ballot.put("finish",true).put("result",result);vote(ballot)
  for(peer in accepted)runCatching{node.http(peer.getString("url")+"/command",JSONObject().put("operation","action.vote").put("data",ballot),node.key())}
  return result
 }
 @Synchronized fun execute(id:String,request:JSONObject,local:Boolean=false,work:()->JSONObject):JSONObject{
 require(id.length in 1..160)
 val raw=request.toString()
 node.store.db.rawQuery("SELECT request,status,result FROM actions WHERE id=?",arrayOf(id)).use{c->if(c.moveToFirst()){
 require(c.getString(0)==raw){"操作ID已用于另一请求"}
 if(c.getString(1)=="done")return JSONObject(c.getString(2)).put("deduplicated",true)
 throw Exception("此前操作结果不确定，请先查询真实设备状态；不会自动重复执行")
 }}
 node.store.db.execSQL("INSERT INTO actions(id,request,status) VALUES(?,?,'pending')",arrayOf(id,raw))
 try{val result=if(local)work() else distributed(id,raw,work);node.store.db.execSQL("UPDATE actions SET status='done',result=? WHERE id=?",arrayOf(result.toString(),id));runCatching{node.record("operation_result",JSONObject().put("operation_id",id).put("request",JSONObject(raw)).put("receipt",result))};node.publish(JSONObject().put("type","changed"));return result}
 catch(e:Exception){node.store.db.execSQL("UPDATE actions SET status='uncertain' WHERE id=?",arrayOf(id));throw e}
 }
}
