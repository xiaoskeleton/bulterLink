package com.xiaoyun.mesh
import android.app.AlertDialog
import android.content.Intent
import android.util.Base64
import android.widget.Toast
import org.json.JSONObject
class ProvisionImport(val activity:MainActivity){
 fun handle(intent:Intent){if(intent.action!="com.xiaoyun.mesh.PROVISION")return;val encoded=intent.getStringExtra("provisionB64")?:return;intent.removeExtra("provisionB64")
 try{require(encoded.length<=90000);val input=JSONObject(String(Base64.decode(encoded,Base64.DEFAULT),Charsets.UTF_8));val fields=listOf("modelUrl","modelKey","model","visionUrl","visionKey","visionModel","haUrl","haToken","searchUrl","familyKey");val private=JSONObject();for(k in fields)if(input.has(k)){val value=input.getString(k);require(value.length<=4000);private.put(k,value)};val room=input.optString("room");require(room.length<=80)
 fun endpoint(key:String):String{val value=private.optString(key);return if(value.isBlank())"不修改"else java.net.URI(value).host?:"无效地址"}
 val message="房间："+room.ifBlank{"不修改"}+"\n文字模型："+private.optString("model","不修改")+"\n模型接口："+endpoint("modelUrl")+"\n视觉接口："+endpoint("visionUrl")+"\nHome Assistant："+endpoint("haUrl")+(if(private.has("familyKey"))"\n家庭组网：设置本家庭认证密钥，其他终端使用相同密钥加入。"else"")+"\n\n密钥只保存在这台终端。请确认配置来自你信任的管家维护端。"
 AlertDialog.Builder(activity).setTitle("导入管家配置").setMessage(message).setNegativeButton("取消",null).setPositiveButton("导入"){_,_->val node=MeshService.node?:activity.node;node.pool.submit{try{node.route("private",private);node.prefs.edit().putBoolean("familySetupComplete",true).putString("familySetupStep","done").commit();if(room.isNotBlank())node.route("put",JSONObject().put("key","config/location/"+node.id).put("value",room));val alias=input.optString("legacyInputDevice");if(alias.matches(Regex("[A-Za-z0-9_-]{1,100}")))node.route("put",JSONObject().put("key","devices/aliases/"+alias).put("value",JSONObject().put("node_id",node.id).put("room",room)));node.record("configuration_import",JSONObject().put("fields",org.json.JSONArray(private.keys().asSequence().toList())).put("room",room));activity.runOnUiThread{Toast.makeText(activity,"配置已导入",Toast.LENGTH_LONG).show()}}catch(e:Exception){activity.runOnUiThread{Toast.makeText(activity,"导入失败："+e.message,Toast.LENGTH_LONG).show()}}}}.show()
 }catch(_:Exception){Toast.makeText(activity,"配置格式无效，未导入",Toast.LENGTH_LONG).show()}
 }
}
