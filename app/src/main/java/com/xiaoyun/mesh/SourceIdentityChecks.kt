package com.xiaoyun.mesh
import org.json.JSONObject
/** Isolated emulator check: two cameras sharing a room must never share history. */
class SourceIdentityChecks(val node:MeshNode){
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val a="source-a-"+java.util.UUID.randomUUID();val b="source-b-"+java.util.UUID.randomUUID()
  val previousLabel=node.store.get("terminal-labels/"+node.id)
  fun feed(id:String)=object:VideoFeed{override val sourceId=id;override val running=false;override val motionAt=0L;override val motionScore=0.0;override fun window(start:Long,end:Long)=emptyList<ContinuousCamera.Frame>();override fun frame(persist:Boolean)=JSONObject()}
  fun put(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
  try{
   put("observations/latest/$a",JSONObject().put("camera",a).put("at",java.time.Instant.now().toString()).put("room","书房").put("observation","只属于A的结果"))
   require(VideoObserver(node,feed(a)).previous?.optString("camera")==a)
   require(VideoObserver(node,feed(b)).previous==null)
   put("observations/latest/$b",JSONObject().put("camera",a).put("at",java.time.Instant.now().toString()).put("room","书房"))
   require(VideoObserver(node,feed(b)).previous==null)
   node.terminals.rename(JSONObject().put("device",node.id).put("name","测试终端"))
   require(node.state(true,"总览").getString("name")=="测试终端")
   require(node.terminals.list().getJSONObject(0).getString("name")=="测试终端")
   val devices=node.route("devices",JSONObject()).getJSONArray("devices");require((0 until devices.length()).map{devices.getJSONObject(it)}.any{it.optString("id")==node.id&&it.optString("name")=="测试终端"})
   return JSONObject().put("passed",true).put("syntheticOnly",true).put("deviceScopedPreviousObservation",true).put("mismatchedSourceRejected",true).put("stableTerminalRename",true).put("physicalDeviceWrites",0)
  }finally{
   for(key in listOf("observations/latest/$a","observations/latest/$b"))node.route("put",JSONObject().put("key",key).put("deleted",true))
   val restore=JSONObject().put("key","terminal-labels/"+node.id)
   if(previousLabel==null||previousLabel.optBoolean("deleted"))restore.put("deleted",true)else restore.put("value",previousLabel.get("value"))
   node.route("put",restore)
  }
 }
}
