package com.xiaoyun.mesh
import org.json.*
object ModelLimitChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val old=node.store.get("config/model_runtime")?.takeIf{it.has("value")&&!it.optBoolean("deleted")};val settings=node.modelLimits.limits("fast")
  try{
   node.route("put",JSONObject().put("key","config/model_runtime").put("value",JSONObject().put("paused",false)))
   val limits=node.modelLimits;limits.reset(JSONObject().put("stage","fast"));limits.configure(JSONObject(settings.toString()).put("stage","fast").put("qph",1).put("tph",1000))
   limits.configure(JSONObject().put("stage","fast").put("qph",2));require(limits.limits("fast").getInt("tph")==1000)
   limits.configure(JSONObject().put("stage","fast").put("tph",2000));require(limits.limits("fast").getInt("qph")==2)
   limits.configure(JSONObject().put("stage","fast").put("qph",1).put("tph",1000))
   val ticket=limits.reserve("fast",500);require(limits.counts("fast").getInt("qph")==1)
   require(runCatching{limits.reserve("fast",500)}.exceptionOrNull() is ModelLimitException)
   node.store.db.execSQL("UPDATE model_limit_reservations SET started=0")
   require(runCatching{limits.reserve("fast",1)}.exceptionOrNull() is ModelLimitException)
   limits.reset(JSONObject().put("stage","fast"));val second=limits.reserve("fast",500)
   limits.finish(second,JSONObject().put("total_tokens",1500));require(limits.trip("fast")!=null)
   limits.reset(JSONObject().put("stage","fast"));require(limits.trip("fast")==null)
   limits.configure(JSONObject().put("stage","fast").put("qph",10).put("tph",2000));val partial=limits.reserve("fast",800)
   limits.reset(JSONObject().put("stage","fast").put("metric","qph"));require(limits.counts("fast").getInt("qph")==0&&limits.counts("fast").getLong("tph")==800L)
   limits.finish(partial,JSONObject().put("total_tokens",1000));require(limits.counts("fast").getLong("tph")==1000L)
   limits.reserve("fast",300);limits.reset(JSONObject().put("stage","fast").put("metric","tph"));require(limits.counts("fast").getInt("qph")==1&&limits.counts("fast").getLong("tph")==0L)
   limits.reset(JSONObject().put("stage","fast"))
   val estimate=ModelLimits.estimate(JSONObject().put("messages",JSONArray().put(JSONObject().put("url","data:image/jpeg;base64,"+"a".repeat(200000)))).put("max_tokens",1200),"vision");require(estimate in 2400..3000)
   return JSONObject().put("qph_latched",true).put("window_expiry_does_not_unlock",true).put("actual_tph_latched",true).put("manual_reset",true).put("independent_hourly_resets",true).put("partial_limit_saves",true).put("media_not_text",true).put("model_calls",0)
  }finally{
   node.modelLimits.reset(JSONObject().put("stage","fast"));node.modelLimits.configure(JSONObject(settings.toString()).put("stage","fast"))
   node.route("put",JSONObject().put("key","config/model_runtime").apply{if(old==null)put("deleted",true)else put("value",old.get("value"))})
  }
 }
}
