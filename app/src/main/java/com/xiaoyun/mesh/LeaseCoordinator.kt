package com.xiaoyun.mesh
import org.json.*
import android.os.SystemClock
import java.util.UUID
class LeaseCoordinator(val node:MeshNode){
 data class Held(val owner:String,val token:String,val until:Long)
 private val held=HashMap<String,Held>()
 @Synchronized fun vote(request:JSONObject):JSONObject{
  if(request.optString("purpose")=="voice")return node.voiceArbiter.vote(request)
  val key=request.getString("key")
  val owner=request.getString("owner")
  request.getString("token")
  if(!request.optBoolean("release")&&node.membership.removed(owner))return JSONObject().put("granted",false)
  val old=held[key]?.let{JSONObject().put("owner",it.owner).put("token",it.token).put("until",it.until)}
  val args=JSONArray().put(old?:JSONObject.NULL).put(request).put(SystemClock.elapsedRealtime()).put(node.running)
  val result=JSONObject(node.meshKernel.call("lease",args.toString()))
  val hold=result.optJSONObject("hold")
  if(hold==null)held.remove(key) else held[key]=Held(hold.getString("owner"),hold.getString("token"),hold.getLong("until"))
  return result.getJSONObject("reply")
 }
 fun <T> withLease(key:String,action:()->T):T{val members=node.prefs.getStringSet("members",setOf(node.id))!!.toSet()+node.id;val request=JSONObject().put("key",key).put("owner",node.id).put("token",UUID.randomUUID().toString());val votes=ArrayList<JSONObject>();var count=if(vote(request).getBoolean("granted"))1 else 0
 try{for(peer in node.peers.values.filter{it.optBoolean("trusted")&&it.optString("id") in members&&System.currentTimeMillis()-it.optLong("seenAt")<30000}.distinctBy{it.optString("id")})try{val r=node.http(peer.getString("url")+"/lease",request,node.key());if(r.optBoolean("granted")){count++;votes.add(peer)}}catch(_:Exception){};require(count>=node.meshMajority(members.size)){"没有取得家庭多数节点执行租约；当前仅可查询，避免重复操作"};require(node.running){"管家已停止"};return action()}finally{request.put("release",true);vote(request);for(peer in votes)try{node.http(peer.getString("url")+"/lease",request,node.key())}catch(_:Exception){}}}
}
