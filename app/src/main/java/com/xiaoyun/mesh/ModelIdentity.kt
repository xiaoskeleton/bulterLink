package com.xiaoyun.mesh
import org.json.*
object ModelIdentity{
 fun cloud(route:JSONObject):Boolean=route.optString("kind")=="cloud"&&route.optString("vendor")!="local"&&runCatching{java.net.URI(route.optString("url")).host?.lowercase()?.let{it !in listOf("localhost","127.0.0.1","::1","[::1]")}?:false}.getOrDefault(false)
 fun key(route:JSONObject)=if(route.optString("model").isBlank()&&route.optString("id").isBlank()&&route.optString("kind").isNotBlank())"automatic:"+route.optString("kind")+"|"+route.optString("node") else if(cloud(route))"cloud:"+route.optString("url").trimEnd('/')+"|"+route.optString("model")else"terminal:"+route.optString("node")+"|"+route.optString("id")+"|"+route.optString("model")
 fun route(input:JSONObject):JSONObject=JSONObject(input.toString()).also{if(cloud(it)){it.remove("node");it.put("scope","cloud")}}
 fun unique(input:JSONArray):JSONArray{val out=JSONArray();val seen=HashSet<String>();for(i in 0 until input.length()){val route=route(input.getJSONObject(i));if(seen.add(key(route)))out.put(route)};return out}
 fun pipeline(input:JSONObject):JSONObject{val output=JSONObject(input.toString())
 fun stages(value:JSONObject?){if(value!=null)for(stage in value.keys())value.optJSONArray(stage)?.let{value.put(stage,unique(it))}};stages(output.optJSONObject("stages"));output.optJSONObject("stagesByNode")?.let{nodes->for(id in nodes.keys())stages(nodes.optJSONObject(id))};return output}
}
