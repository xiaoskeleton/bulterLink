package com.xiaoyun.mesh
import android.webkit.CookieManager
import org.json.*

/** Exchanges an already authenticated account session; never requests a password. */
class XiaomiAuth(val node:MeshNode){
 private fun cookies(url:String)=CookieManager.getInstance().getCookie(url).orEmpty().split(';').mapNotNull{val p=it.trim().split('=',limit=2);if(p.size==2)p[0] to p[1]else null}.toMap()
 @Synchronized fun connect(agent:String=""):JSONObject{
  require(agent.length<=512&&!agent.contains('\r')&&!agent.contains('\n'))
  val manager=CookieManager.getInstance();val account="https://account.xiaomi.com/pass/serviceLogin"
  val before=cookies(account)
  if(!before.containsKey("deviceId")){val device=node.prefs.getString("xiaomiClientDevice",null)?:java.util.UUID.randomUUID().toString().replace("-","").also{node.prefs.edit().putString("xiaomiClientDevice",it).apply()};manager.setCookie(account,"deviceId=$device; Domain=.xiaomi.com; Path=/; Secure")}
  manager.setCookie(account,"sdkVersion=3.9; Domain=.xiaomi.com; Path=/; Secure");manager.flush()
  val headers=mapOf("User-Agent" to agent.ifBlank{node.prefs.getString("xiaomiApiAgent","APP/com.xiaoyun.mesh APPV/113 PassportSDK/3.9.0 Android/12 miHSTS")!!})
  val text=XiaomiCloud.fetch(account+"?sid=xiaomiio&_json=true",null,headers,true);val result=JSONObject(text.trim().removePrefix("&&&START&&&"))
  val probe=JSONObject().put("code",result.optInt("code",-1)).put("response_fields",JSONArray(result.keys().asSequence().toList())).put("account_cookie_names",JSONArray(cookies(account).keys.toList()))
  node.prefs.edit().putString("xiaomiLoginDiagnostic",probe.toString()).apply()
  val location=result.optString("location");if(location.isNotBlank()){require(XiaomiCloud.allowed(location));XiaomiCloud.fetch(location,null,headers,true)}
  val service=cookies("https://sts.api.io.mi.com/sts")+cookies("https://api.io.mi.com/app")
  val secret=result.optString("ssecurity").ifBlank{service["ssecurity"].orEmpty()};val token=service["serviceToken"].orEmpty();val uid=result.optString("userId").ifBlank{cookies(account)["userId"].orEmpty()}
  probe.put("service_cookie_names",JSONArray(service.keys.toList())).put("has_ssecurity",secret.isNotBlank()).put("has_service_token",token.isNotBlank());node.prefs.edit().putString("xiaomiLoginDiagnostic",probe.toString()).apply()
  require(secret.isNotBlank()&&token.isNotBlank()&&uid.isNotBlank()){ "账号网页已登录，但米家服务授权未完成（代码 ${result.optInt("code",-1)}）；正在检查会话交换，请勿反复输入密码" }
  node.prefs.edit().putString("xiaomiApiAgent",headers.getValue("User-Agent")).apply();node.xiaomi.session(JSONObject().put("userId",uid).put("ssecurity",secret).put("serviceToken",token));var syncError="";try{node.xiaomi.refresh()}catch(e:Exception){syncError=e.message?:"设备同步失败"};return node.xiaomi.status().put("sync_error",syncError)
 }
}
