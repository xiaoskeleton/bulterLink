package com.xiaoyun.mesh
import org.json.*
class HouseholdOnboarding(val node:MeshNode){
 @Volatile private var finishing=false
 fun required():Boolean=!node.prefs.getBoolean("familySetupComplete",false)&&node.prefs.getStringSet("members",setOf(node.id))!!.size<=1&&node.prefs.getString("modelKey","").isNullOrBlank()
 fun inProgress():Boolean=finishing||required()||node.prefs.getString("familySetupStep","") in setOf("room","models","home")
 fun status()=JSONObject().put("required",required()).put("step",node.prefs.getString("familySetupStep","choice")).put("preferredMode",node.prefs.getString("setupPreferredMode",""))
 @Synchronized fun finish(b:JSONObject,issuerUrl:String?=null):JSONObject{
  finishing=true
  try{return finishSetup(b,issuerUrl)}finally{finishing=false}
 }
 private fun finishSetup(b:JSONObject,issuerUrl:String?):JSONObject{require(required()){"这台终端已经加入家庭，请在设置中管理"};val mode=b.getString("mode");require(mode in listOf("create","join"));val name=b.getString("name").trim();require(name.isNotBlank()&&name.length<=40)
 if(mode=="join"){
  val raw=b.getString("invitation").trim();val invitation=runCatching{JSONObject(raw)}.getOrNull();val key=invitation?.optString("familyKey")?.ifBlank{raw}?:raw;require(key.length in 32..4000){"请粘贴已有终端提供的家庭邀请"};val previous=node.key();node.prefs.edit().putBoolean("joiningFamily",true).commit()
  try{node.route("private",JSONObject().put("familyKey",key));val token=invitation?.optString("token").orEmpty();var granted=token.isBlank();val until=System.currentTimeMillis()+12000
   while(System.currentTimeMillis()<until){if(!granted)for(url in issuerUrl?.let{listOf(it)}?:node.peers.values.map{it.getString("url")})try{val result=node.http(url+"/join",JSONObject().put("id",node.id).put("token",token),key);if(result.optBoolean("joined")){val ops=result.optJSONArray("setup_ops")?:JSONArray();ops.put(result.getJSONObject("op"));node.merge(ops);granted=true;break}}catch(_:Exception){}
    if(granted&&node.peers.values.any{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000})break;Thread.sleep(200)
   };require(granted&&node.peers.values.any{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}){"未能通过家庭认证，请获取新的家庭邀请并确认已有终端在线"};node.prefs.edit().putBoolean("familyRemoved",false).commit()
  }catch(e:Exception){node.route("private",JSONObject().put("familyKey",previous));throw e}finally{node.prefs.edit().putBoolean("joiningFamily",false).commit()}
 }else{val family=b.optString("familyName","我的家").trim();require(family.isNotBlank()&&family.length<=40);val assistant=b.optString("assistantName","小云").trim();require(assistant.matches(Regex("[\\p{L}\\p{N}]{1,12}"))){"请输入1–12个文字或数字"};if(b.optBoolean("guided"))node.household.config(JSONObject().put("key","voice").put("patch",true).put("value",JSONObject().put("assistantName",assistant).put("wakeKeyword",assistant)));node.household.config(JSONObject().put("key","household").put("patch",true).put("value",JSONObject().put("name",family)))}
 val step=if(mode=="create"&&b.optBoolean("guided"))"models" else "room";node.terminals.rename(JSONObject().put("device",node.id).put("name",name));node.prefs.edit().putBoolean("familySetupComplete",true).putString("familySetupStep",step).putBoolean("microphoneDesired",false).commit();node.terminals.capture(JSONObject().put("device",node.id).put("audio",false).put("video",false));return JSONObject().put("saved",true).put("mode",mode).put("next",step)}
}
