package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.net.HttpURLConnection
import java.net.URI
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.KeyAgreement
import java.util.concurrent.TimeUnit

private const val REQUESTS="mesh/join-requests/"
private const val OUTGOING="lanEnrollmentRequest"
private const val TTL=15*60*1000L
private val tokenPattern=Regex("[a-f0-9]{64}")
private val idPattern=Regex("[A-Za-z0-9_-]{1,100}")
private fun hex(bytes:ByteArray)=bytes.joinToString(""){"%02x".format(it)}
private fun digest(value:String)=hex(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()))
private fun encode(value:ByteArray)=Base64.encodeToString(value,Base64.NO_WRAP)
private fun decode(value:String)=Base64.decode(value,Base64.NO_WRAP)
private fun keyPair()=KeyPairGenerator.getInstance("EC").apply{initialize(ECGenParameterSpec("secp256r1"))}.generateKeyPair()
private fun publicKey(value:String):ECPublicKey{
 require(value.length<=180){"申请公钥无效"}
 val key=KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(decode(value))) as ECPublicKey
 require(key.params.curve.field.fieldSize==256){"申请公钥无效"}
 return key
}
private fun transport(privateKey:PrivateKey,peer:String,request:String):MeshCrypto{
 val agreement=KeyAgreement.getInstance("ECDH")
 agreement.init(privateKey);agreement.doPhase(publicKey(peer),true)
 val secret=digest(hex(agreement.generateSecret())+":"+request)
 return MeshCrypto{secret}
}
private fun code(entry:JSONObject)=digest(entry.getString("public_key")).take(6).uppercase()

internal class LanEnrollment(private val node:MeshNode){
 private val guard=Any()
 private val rate=linkedMapOf<String,Pair<Int,Long>>()
 private var polling=false
 private var requesting=false
 private fun tag(key:String=node.key())=digest("enrollment-public-id:"+key).take(24)
 private fun inviteToken(id:String)=digest("enrollment-invitation:"+node.key()+":"+id)
 private fun ready()=node.running&&!node.onboarding.required()&&!node.membership.status().optBoolean("removed")
 private fun local(address:InetAddress)=address.isLoopbackAddress||address.isSiteLocalAddress||
  address.isLinkLocalAddress||address.address.let{it.size==16&&(it[0].toInt() and 254)==252}
 private fun localUrl(value:String)=runCatching{
  val uri=URI(value);val host=uri.host.orEmpty().removeSurrounding("[","]")
  require(uri.scheme=="http"&&uri.userInfo==null&&uri.port in 1..65535&&uri.rawPath in listOf("","/")&&uri.rawQuery==null&&uri.rawFragment==null)
  require(host.matches(Regex("[0-9.]+"))||host.contains(':'))
  require(local(InetAddress.getByName(host)))
  value.trimEnd('/')
 }.getOrNull()
 private fun urls()=node.peers.values.mapNotNull{localUrl(it.optString("url"))}.distinct().take(16)
 private fun call(url:String,path:String,body:JSONObject=JSONObject()):JSONObject{
  val connection=(URI(url+"/enrollment/"+path).toURL().openConnection() as HttpURLConnection)
  try{
   connection.instanceFollowRedirects=false;connection.connectTimeout=2200;connection.readTimeout=2200
   connection.requestMethod="POST";connection.doOutput=true;connection.setRequestProperty("Content-Type","application/json")
   connection.outputStream.use{it.write(body.toString().toByteArray())}
   require(connection.responseCode==200){"家庭终端暂不可连接"}
   val text=connection.inputStream.bufferedReader().use{reader->
    val chars=CharArray(16385);var size=0
    while(size<chars.size){val n=reader.read(chars,size,chars.size-size);if(n<0)break;size+=n}
    require(size<chars.size){"家庭终端响应无效"};String(chars,0,size)
   }
   return JSONObject(text).also{require(!it.has("error")){it.optString("error")}}
  }finally{connection.disconnect()}
 }
 private fun value(key:String)=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
 private fun put(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
 private fun rows():List<JSONObject>{
  val result=mutableListOf<JSONObject>()
  node.store.db.rawQuery("SELECT json FROM kv WHERE k>=? AND k<? AND deleted=0 ORDER BY clock DESC LIMIT 128",arrayOf(REQUESTS,"mesh/join-requests0")).use{
   while(it.moveToNext())JSONObject(it.getString(0)).optJSONObject("value")?.let(result::add)
  }
  return result
 }
 private fun pendingRows()=rows().filter{it.optString("status")=="pending"&&it.optLong("expires_at")>System.currentTimeMillis()}
 fun pending():JSONArray=if(!ready())JSONArray()else JSONArray(pendingRows().map{row->
  JSONObject().put("id",row.getString("id")).put("name",row.getString("name")).put("issuer",row.getString("issuer"))
   .put("at",row.optLong("at")).put("expires_at",row.optLong("expires_at")).put("code",code(row)).put("access",row.optString("access"))
 })
 fun internetTerminals():JSONArray {
  val members=node.store.prefix("mesh/members/",500)
  return JSONArray(members.keys().asSequence().mapNotNull{members.optJSONObject(it)}
   .filter{it.optString("access")=="internet"&&it.optString("status")=="active"}
   .map{
    val id=it.getString("id")
    JSONObject().put("id",id).put("name",node.terminals.name(id,it.optString("name")))
     .put("room_id",node.rooms.roomId(id)).put("room",node.rooms.location(id,""))
   }.toList())
 }
 fun discover():JSONObject{
  require(node.onboarding.required()){"此终端已加入家庭"}
  val jobs=urls().map{url->node.pool.submit<JSONObject>{call(url,"info").put("url",url)}}
  val found=jobs.mapNotNull{job->runCatching{job.get(3,TimeUnit.SECONDS)}.getOrNull()}.filter{
   val id=it.optString("family_id");id.matches(Regex("[a-f0-9]{24}"))&&id!=tag()
  }.distinctBy{it.getString("family_id")}
  return JSONObject().put("families",JSONArray(found))
 }
 private fun entry()=node.prefs.getString(OUTGOING,null)?.let{JSONObject(it)}
 private fun save(entry:JSONObject?)=node.prefs.edit().putString(OUTGOING,entry?.toString()).commit()
 fun outgoing():JSONObject{
  val entry=entry()
  return if(node.onboarding.required()&&entry!=null&&entry.optLong("expires_at")>System.currentTimeMillis())
   JSONObject().put("status","pending").put("code",code(entry))else JSONObject()
 }
 fun request(b:JSONObject):JSONObject{
  synchronized(guard){
   require(node.onboarding.required()&&!requesting){"此终端无法提交新的入网申请"};requesting=true
  }
  try{
   val name=b.optString("name").trim();val url=localUrl(b.optString("url"))
   require(name.isNotBlank()&&name.length<=40&&url!=null&&url in urls()){"请选择已探测的家庭并填写终端名称"}
   val info=call(url,"info")
   require(info.optString("family_id")==b.optString("family_id")){"家庭标识已变化，请重新探测"}
   val pair=keyPair();val proof=hex(ByteArray(32).also{SecureRandom().nextBytes(it)})
   val entry=JSONObject().put("id",digest("enrollment-request:"+proof)).put("proof",proof).put("family_id",info.getString("family_id"))
    .put("url",url).put("name",name).put("public_key",encode(pair.public.encoded)).put("private_key",encode(pair.private.encoded))
    .put("expires_at",System.currentTimeMillis()+TTL)
   save(entry)
   call(url,"request",JSONObject().put("device",node.id).put("name",name).put("public_key",entry.getString("public_key"))
     .put("request_id",entry.getString("id")).put("family_id",entry.getString("family_id")))
   return JSONObject().put("status","pending").put("code",code(entry))
  }finally{synchronized(guard){requesting=false}}
 }
 fun poll():JSONObject{
  val entry=entry()
  if(!node.onboarding.required())return JSONObject().put("status","joined")
  if(entry==null||entry.optLong("expires_at")<=System.currentTimeMillis())return JSONObject().put("status","expired")
  synchronized(guard){
   if(polling)return JSONObject().put("status","pending").put("code",code(entry))
   polling=true
  }
  try{
   val response=call(entry.getString("url"),"status",JSONObject().put("proof",entry.getString("proof")).put("family_id",entry.getString("family_id")))
   if(response.optString("status")!="approved"){
    if(response.optString("status") in listOf("rejected","expired"))save(null)
    return response.put("code",code(entry))
   }
   val id=entry.getString("id")
   val privateKey=KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(decode(entry.getString("private_key"))))
   val grant=transport(privateKey,response.getString("public_key"),id).open(response.getJSONObject("grant"),"enrollment:"+id)
   require(tag(grant.getString("familyKey"))==entry.getString("family_id")){"家庭授权校验失败"}
   node.onboarding.finish(JSONObject().put("mode","join").put("name",entry.getString("name")).put("invitation",grant.toString()),entry.getString("url"))
   save(null);return JSONObject().put("status","joined")
  }finally{synchronized(guard){polling=false}}
 }
 fun accepts(path:String)=path in setOf("/enrollment/info","/enrollment/request","/enrollment/status")
 fun acceptHttp(path:String,address:InetAddress,b:JSONObject):JSONObject{
  require(ready()&&local(address)){"没有可申请的局域网家庭"}
  if(path=="/enrollment/info")return JSONObject().put("family_id",tag())
   .put("name",value("config/household")?.optString("name","我的家")?:"我的家").put("terminal",node.terminals.name(node.id))
  require(b.optString("family_id")==tag()){"家庭标识无效"}
  if(path=="/enrollment/status"){
   val proof=b.optString("proof");require(tokenPattern.matches(proof)){"申请校验无效"}
   val id=digest("enrollment-request:"+proof);val row=value(REQUESTS+id)
   if(row==null||row.optLong("expires_at")<=System.currentTimeMillis())return JSONObject().put("status","expired")
   if(row.optString("status")!="approved")return JSONObject().put("status",row.getString("status"))
   val token=inviteToken(id);val invitation=value("mesh/invitations/"+digest(token))
   val device=row.getString("device")
   if(invitation==null||invitation.optString("approved_device")!=device||
    invitation.has("used_by")&&(invitation.optString("used_by")!=device||node.membership.removed(device)))return JSONObject().put("status","expired")
   val pair=keyPair()
   return JSONObject().put("status","approved").put("public_key",encode(pair.public.encoded))
    .put("grant",transport(pair.private,row.getString("public_key"),id).seal(JSONObject().put("familyKey",node.key()).put("token",token),"enrollment:"+id))
  }
  val id=b.optString("request_id");val name=b.optString("name").trim();val device=b.optString("device");val key=b.optString("public_key")
  require(tokenPattern.matches(id)&&idPattern.matches(device)&&name.isNotBlank()&&name.length<=40&&device!=node.id){"入网申请无效"}
  publicKey(key)
  synchronized(guard){
   val existing=value(REQUESTS+id)
   if(existing!=null){
    require(existing.optString("device")==device&&existing.optString("public_key")==key){"入网申请无效"}
    return JSONObject().put("status",existing.getString("status"))
   }
   require(device !in node.prefs.getStringSet("members",setOf(node.id))!!||node.membership.removed(device)){"该终端已属于本家庭"}
   val pending=pendingRows();val now=System.currentTimeMillis();val ip=address.hostAddress.orEmpty()
   rate.entries.removeAll{it.value.second<=now}
   val budget=rate[ip]?: (0 to now+60000)
   require(pending.size<24&&budget.first<4&&(rate.size<128||ip in rate)){"申请过多，请稍后重试"}
   rate[ip]=(budget.first+1) to budget.second
   require(pending.none{it.optString("device")==device}){"该终端已有待处理的申请"}
   put(REQUESTS+id,JSONObject().put("id",id).put("device",device).put("name",name).put("public_key",key)
    .put("issuer",node.id).put("status","pending").put("at",now).put("expires_at",now+TTL))
   return JSONObject().put("status","pending")
  }
 }
 fun decide(b:JSONObject,forwarded:Boolean=false):JSONObject{
  val id=b.optString("id");val decision=b.optString("decision")
  require(ready()&&tokenPattern.matches(id)&&decision in listOf("approve","reject")){"入网审批无效"}
  fun pending():JSONObject=value(REQUESTS+id)?.takeIf{it.optString("status")=="pending"&&it.optLong("expires_at")>System.currentTimeMillis()}
   ?:throw IllegalStateException("申请已处理或过期")
  val issuer=pending().getString("issuer")
  if(issuer!=node.id){
   require(!forwarded){"审批来源终端不符"}
   val peer=node.peers.values.firstOrNull{it.optString("id")==issuer&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}
    ?:throw IllegalStateException("接收申请的终端已离线，请在它上线后处理")
   return node.http(peer.getString("url")+"/command",JSONObject().put("operation","enrollment.decide.forward").put("data",b),node.key())
  }
  return synchronized(guard){
   val row=pending();val status=if(decision=="approve")"approved" else "rejected"
   if(status=="approved"&&row.optString("access")!="internet")put("mesh/invitations/"+digest(inviteToken(id)),JSONObject().put("expires_at",row.getLong("expires_at"))
    .put("issued_by",node.id).put("approved_device",row.getString("device")))
   put(REQUESTS+id,JSONObject(row.toString()).put("status",status).put("decided_at",System.currentTimeMillis()))
   JSONObject().put("status",status)
  }
 }
}
