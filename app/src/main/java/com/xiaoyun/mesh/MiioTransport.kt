package com.xiaoyun.mesh
import org.json.JSONObject

object MiioTransport{
 fun choose(method:String,lan:((()->Unit)->JSONObject)?,cloud:()->JSONObject):JSONObject{
  var sent=false
  if(lan!=null)try{return lan{sent=true}.put("transport","lan")}catch(e:Exception){
   if(method=="action"&&sent)throw Exception("局域网动作已发出但回执未确认，未重复下发云端；请先查询设备实际状态")
  }
  return cloud().put("transport","cloud").put("lan_attempted",lan!=null)
 }
 fun checks():JSONObject{
  var clouds=0
  val cloud={clouds++;JSONObject().put("ok",true)}
  require(choose("get_properties",{JSONObject()},cloud).getString("transport")=="lan"&&clouds==0)
  require(choose("get_properties",{throw java.net.SocketTimeoutException()},cloud).getString("transport")=="cloud"&&clouds==1)
  choose("set_properties",{sent->sent();throw java.net.SocketTimeoutException()},cloud);require(clouds==2)
  var rejected=false;try{choose("action",{sent->sent();throw java.net.SocketTimeoutException()},cloud)}catch(_:Exception){rejected=true};require(rejected&&clouds==2)
  choose("action",{throw java.net.SocketTimeoutException()},cloud);require(clouds==3)
  val hex=XiaomiCloud.rc4(byteArrayOf(0,17,34,51,68,85,102,119,-120,-103,-86,-69,-52,-35,-18,-1),"xiaoyun-miot-fixture".toByteArray()).joinToString(""){"%02x".format(it)}
  require(hex=="a48af13e7ad4dc12633ed3b0a5e01534b82425d6")
  require(XiaomiCloud.signature("/home/device_list","fixture-signed-nonce",linkedMapOf("data" to "{}"))=="pvTN2bNx4xLCcUl9PN5y68CKLt0=")
  require(XiaomiCloud.allowed("https://account.xiaomi.com/pass/serviceLogin"))
  require(!XiaomiCloud.allowed("https://account.xiaomi.com.evil.example/pass/serviceLogin")&&!XiaomiCloud.allowed("http://account.xiaomi.com"))
  return JSONObject().put("synthetic",true).put("physical_controls",0).put("lan_priority",true).put("cloud_fallback",true).put("idempotent_set_retry",true).put("ambiguous_action_not_repeated",true).put("rc4_reference_vector",true).put("signature_reference_vector",true).put("untrusted_login_hosts_rejected",true)
 }
}
