package com.xiaoyun.mesh
import org.json.*
internal object NightModeChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val source=node.app.assets.open("core/night-mode.js").bufferedReader().use{it.readText()}
  fun call(method:String,vararg values:Any)=JSONObject(node.meshKernel.night(source,method,JSONArray(values.toList()).toString()))
  val config=JSONObject().put("enabled",true).put("idleSeconds",5)
  require(call("step",config,JSONObject(),100000,6000,0).getString("screen")=="black")
  val schedule=JSONObject().put("enabled",true).put("when","time").put("target","audio").put("action","off").put("start","22:00").put("end","07:00")
  config.put("captureRules",JSONArray().put(schedule))
  val manual=JSONObject().put("audio",true).put("video",true)
  require(!call("capture",config,true,manual,0).getBoolean("audio"))
  require(call("capture",config,true,manual,0).getBoolean("video"))
  require(call("capture",config,false,manual,12*60).getBoolean("audio"))
  require(runCatching{call("validate",JSONObject().put("holdSeconds",-1))}.isFailure)
  val light=JSONObject().put("enabled",true).put("lighting",true).put("lightMode","sound").put("idleSeconds",5)
  val audio=JSONObject().put("audio",JSONArray().put(JSONObject().put("at",101000).put("dbfs",-10)))
  require(call("step",light,audio,101000,6000,0).getString("screen")=="white")
  val previous=node.store.get("config/night_mode")
  val oldAudio=node.prefs.getBoolean("microphoneDesired",false);val oldVideo=node.prefs.getBoolean("cameraDesired",false)
  try{
   val now=java.time.LocalTime.now()
   val start=now.minusMinutes(1).format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
   val end=now.plusMinutes(1).format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
   val off=JSONObject().put("enabled",true).put("when","time").put("target","all").put("action","off").put("start",start).put("end",end)
   node.prefs.edit().putBoolean("microphoneDesired",true).putBoolean("cameraDesired",true).commit()
   node.household.config(JSONObject().put("key","night_mode").put("value",JSONObject().put("nodes",JSONObject().put(node.id,JSONObject().put("captureRules",JSONArray().put(off))))))
   require(!node.terminals.captureDesired().getBoolean("audio"))
   require(!node.capture.enabled())
   off.put("enabled",false)
   node.household.config(JSONObject().put("key","night_mode").put("value",JSONObject().put("nodes",JSONObject().put(node.id,JSONObject().put("captureRules",JSONArray().put(off))))))
   require(node.terminals.captureDesired().getBoolean("audio"))
   require(node.capture.enabled())
  }finally{
   node.household.config(JSONObject().put("key","night_mode").put("value",previous?.optJSONObject("value")?:JSONObject().put("nodes",JSONObject())))
   node.prefs.edit().putBoolean("microphoneDesired",oldAudio).putBoolean("cameraDesired",oldVideo).commit()
  }
  return JSONObject().put("passed",true).put("native_rhino",true).put("capture_restore",true).put("model_calls",0).put("physical_controls",0)
 }
}
