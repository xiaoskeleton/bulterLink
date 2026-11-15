package com.xiaoyun.mesh
import org.json.*
class ModelPolicyChecks(val node:MeshNode){
 private fun route(model:String,url:String="http://127.0.0.1:18939/v1",vendor:String="fixture"):JSONObject=JSONObject().put("node",node.id).put("kind","cloud").put("model",model).put("url",url).put("credential","fixture175").put("vendor",vendor)
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val previous=node.store.get("config/pipeline")?.optJSONObject("value")?:JSONObject()
  val old=node.prefs.getString("modelCredential.fixture175",null)
  try{
   node.prefs.edit().putString("modelCredential.fixture175","synthetic-not-a-secret").commit()
   val stages=JSONObject().put("fast",JSONArray().put(route("fixture-bad")).put(route("fixture-good"))).put("tts",JSONArray().put(route("fixture-tts","http://127.0.0.1:18939/tts","qwen")))
   node.household.config(JSONObject().put("key","pipeline").put("value",JSONObject().put("stages",stages)))
   val request=JSONObject().put("messages",JSONArray().put(JSONObject().put("role","user").put("content","synthetic")))
   val result=node.modelScheduler.run("model",JSONObject().put("request",request))
   require(result.getString("model")=="fixture-good")
   require(node.modelScheduler.selected["fast"]?.getString("model")=="fixture-good")
   val speech=JSONObject().put("text","稍等，我来查查")
   val a=node.modelScheduler.run("tts",speech);val b=node.modelScheduler.run("tts",speech)
   require(a.getString("samples")==b.getString("samples")&&b.getBoolean("cache_hit"))
   return JSONObject().put("passed",true).put("concrete_model_fallback",true).put("fixed_tts_cached",true).put("paid_calls",0)
  }finally{
   node.household.config(JSONObject().put("key","pipeline").put("value",previous))
   if(old==null)node.prefs.edit().remove("modelCredential.fixture175").commit()else node.prefs.edit().putString("modelCredential.fixture175",old).commit()
  }
 }
}
