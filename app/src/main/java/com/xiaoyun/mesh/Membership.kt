package com.xiaoyun.mesh
import org.json.*
import java.util.UUID
class Membership(val node:MeshNode){
 private val confirmations=java.util.concurrent.ConcurrentHashMap<String,Pair<String,Long>>()
 fun removed(id:String)=node.store.get("mesh/members/$id")?.optJSONObject("value")?.optString("status")=="removed"
 fun status()=JSONObject().put("removed",node.prefs.getBoolean("familyRemoved",false)||removed(node.id))
 fun preview(b:JSONObject):JSONObject{val all=node.terminals.list();val target=(0 until all.length()).map{all.getJSONObject(it)}.firstOrNull{it.optString("id")==b.optString("device")&&!it.optBoolean("external")}?:node.store.get("mesh/members/"+b.optString("device"))?.optJSONObject("value")?.takeIf{it.optString("access")=="internet"&&it.optString("status")=="active"}?:throw Exception("终端不存在");val token=UUID.randomUUID().toString();confirmations[token]=target.getString("id") to System.currentTimeMillis()+120000;return JSONObject().put("token",token).put("id",target.getString("id")).put("name",target.optString("name")).put("room",target.optString("room")).put("self",target.optBoolean("self"))}
 fun remove(b:JSONObject):JSONObject{val confirmation=confirmations.remove(b.optString("token"));require(b.optBoolean("confirmed")&&confirmation!=null&&confirmation.first==b.optString("device")&&confirmation.second>System.currentTimeMillis()){"请在确认弹窗中确认移出终端"};val target=b.getString("device");val peer=node.peers.values.firstOrNull{it.optString("id")==target};val key="mesh/members/$target";val remote=node.store.get(key)?.optJSONObject("value")?.optString("access")=="internet";fun revoke():JSONObject{node.route("put",JSONObject().put("key",key).put("value",JSONObject().put("id",target).put("status","removed").put("actor",node.id).put("removed_at",java.time.Instant.now().toString())));return node.store.get(key)!!};val op=if(remote)revoke()else node.leases.withLease("membership:$target"){revoke()};if(peer!=null)runCatching{node.http(peer.getString("url")+"/command",JSONObject().put("operation","terminal.removed").put("data",JSONObject().put("op",op)),node.key())};apply();return JSONObject().put("removed",true).put("device",target)}
 fun accept(b:JSONObject):JSONObject{if(node.prefs.getBoolean("joiningFamily",false))return JSONObject().put("join_required",true);val op=b.getJSONObject("op");require(op.getString("key")=="mesh/members/"+node.id&&op.getJSONObject("value").optString("status")=="removed");node.merge(JSONArray().put(op));apply();return JSONObject().put("removed",true)}
 fun denied(id:String):JSONObject{val op=node.store.get("mesh/members/$id");return JSONObject().put("removed",true).put("membership_op",op).put("id",node.id).put("ops",JSONArray().apply{if(op!=null)put(op)}).put("cursor",0).put("ack",0).put("has_more",false).put("members",JSONArray()).put("resources",JSONObject().put("service_running",false))}
 fun apply(){if(node.prefs.getBoolean("joiningFamily",false))return;val members=node.prefs.getStringSet("members",setOf(node.id))!!;val live=members.filterNot{removed(it)}.toSet();if(live!=members)node.prefs.edit().putStringSet("members",live).apply();for(peer in node.peers.values)if(removed(peer.optString("id")))peer.put("trusted",false).put("syncing",false);if(removed(node.id)&&!node.prefs.getBoolean("familyRemoved",false))detach()}
 fun detach(){node.prefs.edit().putBoolean("familyRemoved",true).commit();node.publish(JSONObject().put("type","membership_removed"));android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({node.app.stopService(android.content.Intent(node.app,MeshService::class.java))},300)}
 private fun hash(s:String)=java.security.MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString(""){"%02x".format(it)}
 fun invitation():JSONObject{require(!status().optBoolean("removed"));val token=UUID.randomUUID().toString()+UUID.randomUUID().toString();val expires=System.currentTimeMillis()+86400000;node.route("put",JSONObject().put("key","mesh/invitations/"+hash(token)).put("value",JSONObject().put("expires_at",expires).put("issued_by",node.id)));return JSONObject().put("familyKey",JSONObject().put("familyKey",node.key()).put("token",token).toString()).put("expires_at",expires)}
 private val enrollmentRedemption=Any()
 fun join(b:JSONObject):JSONObject{
  require(node.running&&!status().optBoolean("removed"))
  val id=b.getString("id");require(id.matches(Regex("[A-Za-z0-9_-]{1,100}"))){"终端ID无效"}
  val token=hash(b.getString("token"));val key="mesh/invitations/$token"
  fun read():Pair<JSONObject,String>{
   val invite=node.store.get(key)?.optJSONObject("value")?:throw IllegalStateException("邀请已失效")
   val args=JSONArray().put(invite).put(id).put(b.optString("_sender")).put(node.id).put(System.currentTimeMillis())
   val approval=node.meshKernel.call("invitation",args.toString()).removeSurrounding("\"")
   require(approval=="issuer"||approval=="quorum"){
    if(approval=="wrong-issuer")"请通过接收申请的终端完成入网" else "邀请已使用或过期"
   }
   return invite to approval
  }
  fun consume():JSONObject{
   val (invite)=read()
   if(invite.has("used_by")){
    val op=node.store.get("mesh/members/$id")
    require(!removed(id)&&op?.optJSONObject("value")?.optString("status")=="active"){"邀请已失效"}
    return JSONObject().put("joined",true).put("op",op)
   }
   val active=JSONObject().put("id",id).put("status","active").put("joined_at",java.time.Instant.now().toString()).put("actor",node.id)
   node.route("put",JSONObject().put("key","mesh/members/$id").put("value",active))
   node.route("put",JSONObject().put("key",key).put("value",JSONObject(invite.toString()).put("used_by",id)))
   node.members(JSONArray().put(id))
   return JSONObject().put("joined",true).put("op",node.store.get("mesh/members/$id"))
  }
  if(read().second=="issuer")return synchronized(enrollmentRedemption){consume()}
  return node.leases.withLease("join:$token"){consume()}
 }
}
