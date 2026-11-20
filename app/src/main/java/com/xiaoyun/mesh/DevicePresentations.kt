package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject

internal class DevicePresentations(private val node: MeshNode) {
 private val source by lazy {node.app.assets.open("core/device-presentation.js").bufferedReader().use { it.readText() }}
 private val recent=mutableMapOf<String,Long>()
 private var busy=false

 fun policy(operation:String,vararg args:Any):String =
  node.meshKernel.devicePresentation(source,operation,JSONArray(args.toList()).toString())

 fun adapt(body:JSONObject):JSONObject {
  val key=body.getString("key")
  require(key.matches(Regex("v1-[0-9a-f]{1,8}"))){"设备展示配置标识无效"}
  val input=JSONObject(policy("presentationInput",body.getJSONObject("input")))
  val saved=node.store.get("config/device_cards")?.optJSONObject("value")?.optJSONObject("profiles")?.optJSONObject(key)
  if(saved!=null)return JSONObject().put("profile",JSONObject(policy("validateProfile",saved,input))).put("cached",true)
  synchronized(this){
   val now=System.currentTimeMillis()
   recent.entries.removeAll {now-it.value>=600000}
   require(!busy&&key !in recent&&recent.size<8){"设备适配暂缓，请稍后重试"}
   recent[key]=now
   busy=true
  }
  try {
   val reply=node.route("model",JSONObject().put("_stage","task").put("request",JSONObject(policy("request",input))))
   val profile=JSONObject(policy("accept",reply,input))
   val value=JSONObject().put("profiles",JSONObject().put(key,profile))
   node.route("configure",JSONObject().put("key","device_cards").put("patch",true).put("value",value))
   node.publish(JSONObject().put("type","changed").put("key","config/device_cards"))
   return JSONObject().put("profile",profile)
  } finally {
   synchronized(this){busy=false}
  }
 }
}
