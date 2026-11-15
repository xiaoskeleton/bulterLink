package com.xiaoyun.mesh
import org.json.*
/** Debug emulator setup for generated-source reassignment tests, never an external camera URL. */
class SourceFixtureChecks(val node:MeshNode){
 fun configure(stop:Boolean):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish")&&(node.app.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)!=0)
  if(stop){val previous=node.store.get("debug/source-fixture-previous")?.optJSONObject("value")?:JSONObject().put("sources",JSONArray());node.route("put",JSONObject().put("key","config/inputs").put("value",previous));node.externalInputs.tick();return JSONObject().put("stopped",true)}
  if(MeshService.service==null)node.app.startActivity(android.content.Intent(node.app,MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
  val readyBy=System.currentTimeMillis()+25000;while(node.peers.values.none{it.optBoolean("trusted")}&&System.currentTimeMillis()<readyBy)Thread.sleep(100)
  val existing=node.store.get("config/inputs")?.optJSONObject("value")?:JSONObject().put("sources",JSONArray());node.route("put",JSONObject().put("key","debug/source-fixture-previous").put("value",existing));val destination=node.peers.values.filter{it.optBoolean("trusted")}.sortedBy{it.optString("id")}.firstOrNull()?.optString("id")?:throw Exception("需要至少一个已认证的模拟器测试节点")
  val source=JSONObject().put("id","fixture-shared-source").put("name","隔离生成媒体源").put("room","模拟房间").put("videoUrl","fixture://video").put("audioUrl","fixture://audio").put("transcribe",false).put("analyse",true).put("segmentSeconds",6).put("processorNode",node.id).put("storageNode",destination).put("enabled",true).put("synthetic",true)
  node.route("put",JSONObject().put("key","config/inputs").put("value",JSONObject().put("sources",JSONArray().put(source))));node.externalInputs.tick();return JSONObject().put("generatedOnly",true).put("physicalDevices",0).put("credentials",false).put("processor",node.id).put("storage",destination).put("source",source.getString("id"))
 }
}
