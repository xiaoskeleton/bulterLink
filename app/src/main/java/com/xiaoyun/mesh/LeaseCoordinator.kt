package com.xiaoyun.mesh
import org.json.*
import android.os.SystemClock
import java.util.UUID
class LeaseCoordinator(val node:MeshNode){
 data class Held(val owner:String,val token:String,val until:Long)
 private val held=HashMap<String,Held>()
 @Synchronized fun vote(request:JSONObject):JSONObject{if(request.optString("purpose")=="voice")return node.voiceArbiter.vote(request);val key=request.getString("key");val owner=request.getString("owner");val token=request.getString("token");if(!node.running&&!request.optBoolean("release"))return JSONObject().put("granted",false);val old=held[key];val now=SystemClock.elapsedRealtime();if(request.optBoolean("release")){if(old?.owner==owner&&old.token==token)held.remove(key);return JSONObject().put("released",true)};if(node.membership.removed(owner))return JSONObject().put("granted",false);val allowed=old==null||old.until<now||(old.owner==owner&&old.token==token);if(allowed)held[key]=Held(owner,token,now+90000);return JSONObject().put("granted",allowed)}
 fun <T> withLease(key:String,action:()->T):T{val members=node.prefs.getStringSet("members",setOf(node.id))!!.toSet()+node.id;val request=JSONObject().put("key",key).put("owner",node.id).put("token",UUID.randomUUID().toString());val votes=ArrayList<JSONObject>();var count=if(vote(request).getBoolean("granted"))1 else 0
 try{for(peer in node.peers.values.filter{it.optBoolean("trusted")&&it.optString("id") in members&&System.currentTimeMillis()-it.optLong("seenAt")<30000}.distinctBy{it.optString("id")})try{val r=node.http(peer.getString("url")+"/lease",request,node.key());if(r.optBoolean("granted")){count++;votes.add(peer)}}catch(_:Exception){};require(count>=members.size/2+1){"没有取得家庭多数节点执行租约；当前仅可查询，避免重复操作"};require(node.running){"管家已停止"};return action()}finally{request.put("release",true);vote(request);for(peer in votes)try{node.http(peer.getString("url")+"/lease",request,node.key())}catch(_:Exception){}}}
}
