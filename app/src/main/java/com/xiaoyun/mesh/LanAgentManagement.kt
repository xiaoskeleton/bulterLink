package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.net.NetworkInterface
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

class LanAgentManagement(private val node:MeshNode) {
 private data class Grant(val key:String,val crypto:MeshCrypto)
 private val sessions=ConcurrentHashMap<String,Grant>()
 private val manifest by lazy {
  JSONObject(node.app.assets.open("agent-lan-api.json").bufferedReader().use{it.readText()})
 }
 private val operations by lazy {
  val rows=manifest.getJSONArray("operations")
  (0 until rows.length()).map{rows.getString(it)}.toSet()
 }

 private fun key(id:String):String? {
  val route=node.modelGateways.definitions().firstOrNull{
   it.optString("id")==id&&it.optString("protocol")==CloudAgent.LAN_PROTOCOL
  }?:return null
  val binding=node.modelGateways.binding(id,route.getString("url"))?:return null
  return ScheduledTasks.hash("xiaoyun-lan-management-v1:$id:"+binding.getString("key"))
 }

 fun access(id:String,address:String):JSONObject? {
  val key=key(id)?:return null
  val host=if(address.contains(':'))"[$address]"else address
  val url="http://$host:${node.listenPort}/agent-gateway/v1/manage/$id"
  return JSONObject().put("id",id).put("key",key).put("url",url).put("manifest_url","$url/manifest")
 }

 fun bootstrap(id:String):JSONArray {
  val addresses=NetworkInterface.getNetworkInterfaces()?.toList().orEmpty().flatMap{it.inetAddresses.toList()}
  return JSONArray(addresses.filter{!it.isLoopbackAddress&&allowed(it)}
   .mapNotNull{access(id,it.hostAddress.orEmpty())})
 }

 private fun allowed(source:InetAddress):Boolean {
  val bytes=source.address.map{it.toInt() and 255}
  return source.isLoopbackAddress||source.isSiteLocalAddress||bytes.size==16&&bytes[0] in 252..253
 }

 fun respond(path:String, source:InetAddress, authorization:String, bytes:ByteArray):JSONObject? {
  val match=Regex("^/agent-gateway/v1/manage/(gateway-[A-Za-z0-9_-]{1,80})(/manifest)?$")
   .matchEntire(path)?:return null
  if(!node.running||!allowed(source))return null
  val id=match.groupValues[1]
  val key=key(id)?:run{sessions.remove(id);return null}
  val grant=sessions[id]?.takeIf{it.key==key}?:synchronized(sessions){
   if(sessions.size>=64)sessions.keys.firstOrNull()?.let{sessions.remove(it)}
   Grant(key,MeshCrypto{key}).also{sessions[id]=it}
  }
  if(!MessageDigest.isEqual(authorization.toByteArray(),("Bearer "+grant.crypto.token()).toByteArray()))return null
  val request=synchronized(grant){grant.crypto.open(JSONObject(String(bytes,Charsets.UTF_8)),path,true)}
  if(key(id)!=key)return null
  val operation=if(match.groupValues[2].isNotEmpty())"manifest"else request.getString("operation")
  val result=try{JSONObject().put("result",route(operation,request.optJSONObject("data")?:JSONObject(),id))}
   catch(error:Exception){JSONObject().put("error",error.message)}
  return grant.crypto.seal(result,path)
 }

 private fun route(operation:String, data:JSONObject,id:String):JSONObject {
  require(operation in operations){"该接口不在家庭管理范围内"}
  if(operation=="manifest"){
   val alternatives=node.peers.values.filter{it.optBoolean("trusted")&&
    System.currentTimeMillis()-it.optLong("seenAt")<8000&&it.optJSONObject("resources")?.optBoolean("agent_gateway")==true}
   return JSONObject(manifest.toString()).put("alternates",JSONArray(alternatives.map{
    it.getString("url")+"/agent-gateway/v1/manage/$id/manifest"
   }))
  }
  if(operation=="file.list")return node.route(operation,JSONObject(data.toString()).put("include_raw",data.optBoolean("include_raw",true)))
  if(operation=="file.read"){
   val path=node.wikiStorage.canonical(data.getString("path"))
   val file=node.safeFile(path)
   val offset=data.optInt("offset").coerceIn(0,500000)
   val limit=data.optInt("limit",30000).coerceIn(1,30000)
   val chars=CharArray(limit+1)
   val count=if(file.isFile)file.reader().use{reader->
    var remaining=offset.toLong()
    while(remaining>0){
     val skipped=reader.skip(remaining)
     if(skipped<=0)return@use 0
     remaining-=skipped
    }
    var read=0
    while(read<chars.size){
     val n=reader.read(chars,read,chars.size-read)
     if(n<0)break
     read+=n
    }
    read
   }else 0
   val size=minOf(count,limit)
   return JSONObject().put("path",path).put("text",String(chars,0,size)).put("exists",file.isFile)
    .put("clock",node.store.get("wiki/$path")?.optString("clock").orEmpty())
    .put("has_more",count>limit).put("next_offset",offset+size)
  }
  if(operation=="file.write")require(data.opt("expected_clock") is String){"Wiki 写入需要版本"}
  val write=operation=="ha"&&data.optString("path").startsWith("services/")||
   operation=="miio"&&data.optString("method") in setOf("set_properties","action")
  if(write)require(data.optString("operationId").matches(Regex("[A-Za-z0-9_:-]{1,120}"))){"设备写入需要稳定的 operationId"}
  if(operation=="configure")require(data.optString("key") !in setOf("model_limits","model_runtime")){"模型保护设置由家庭管理台维护"}
  return node.route(operation,data)
 }
}
