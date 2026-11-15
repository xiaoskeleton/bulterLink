package com.xiaoyun.mesh
import org.json.*
object WikiWriteChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val members=node.prefs.getStringSet("members",setOf(node.id))!!.toSet();val peers=HashMap(node.peers);val path="家庭认识/组网稳定测试.md";var clock=0L;val old=node.store.get("config/wiki")?.optJSONObject("value")
  val memoryKey="runtime/wiki-mesh-memory"
  val memory=node.store.get(memoryKey)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
  fun putMemory(value:JSONObject?)=node.route("put",JSONObject().put("key",memoryKey).put("value",value?:JSONObject()).put("deleted",value==null))
  try{
   putMemory(null)
   node.prefs.edit().putStringSet("members",setOf(node.id)).commit();node.peers.clear();node.cluster.tick()
   node.route("configure",JSONObject().put("key","wiki").put("value",JSONObject().put("stabilizeSeconds",300)))
   val writer=node.wikiWrites;writer.now={clock};writer.resetStability();writer.enabled=true
   require(writer.status().getInt("stabilize_seconds")==300)
   val queued=writer.write(JSONObject().put("path",path).put("text","暂存的资料"));require(queued.optBoolean("queued")&&!queued.optBoolean("committed"))
   clock=299999;require(!writer.ready());clock=300000;require(writer.ready())
   val request=node.store.get("wiki-write-requests/"+queued.getString("request_id"))!!.getJSONObject("value")
   val result=writer.receive(request);require(result.optBoolean("committed"))
   require(node.route("file.read",JSONObject().put("path",path)).getString("text")=="暂存的资料")
   node.prefs.edit().putStringSet("members",setOf(node.id,"synthetic-wiki-peer")).commit()
   node.peers["wiki-peer"]=JSONObject().put("id","synthetic-wiki-peer").put("url","http://127.0.0.1:1").put("trusted",true).put("seenAt",System.currentTimeMillis())
   require(!writer.ready()&&writer.status().getLong("remaining_seconds")==300L)
   val peer=node.peers.getValue("wiki-peer");val ids=listOf(node.id,peer.getString("id")).sorted()
   val topology=JSONObject().put("members",JSONArray(ids)).put("online",JSONArray(ids)).put("priorities",JSONArray(ids.map{JSONArray().put(it).put(0)}))
   putMemory(JSONObject().put("leader",peer.getString("id")).put("topology",topology))
   node.cluster.tick()
   require(node.cluster.status().getString("leader")==peer.getString("id")&&writer.status().getLong("remaining_seconds")==0L)
   return JSONObject().put("remembered_leader_restored",true).put("default_wait_seconds",300).put("wait_until_last_change",true).put("queued_before_stability",true).put("committed_after_stability",true).put("model_calls",0)
  }finally{
   putMemory(memory)
   node.wikiWrites.enabled=false;node.wikiWrites.now={android.os.SystemClock.elapsedRealtime()};node.wikiWrites.resetStability();node.route("put",JSONObject().put("key","wiki/$path").put("deleted",true));node.prefs.edit().putStringSet("members",members).commit();node.peers.clear();node.peers.putAll(peers);node.route("configure",JSONObject().put("key","wiki").put("value",old?:JSONObject().put("stabilizeSeconds",300)))
  }
 }
}
