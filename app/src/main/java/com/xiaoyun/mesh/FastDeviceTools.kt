package com.xiaoyun.mesh
import org.json.*
class FastDeviceTools(val node:MeshNode){
 fun call(name:String,b:JSONObject,op:String):JSONObject{
  val did=b.getString("did");val list=node.route("devices",JSONObject()).getJSONArray("devices");val device=(0 until list.length()).map{list.getJSONObject(it)}.firstOrNull{it.optString("id")==did}?:throw Exception("设备ID不在本家庭设备列表中")
  require(device.optString("source")!="mesh-terminal"){"这是智能终端，请使用来源音视频或终端管理功能，不支持家电电源接口"}
  if(device.optString("source")=="ha")return if(name=="set_device_power")node.route("ha",JSONObject().put("path","services/homeassistant/"+if(b.getBoolean("enabled"))"turn_on"else"turn_off").put("operationId",op).put("body",JSONObject().put("entity_id",did)))else node.route("ha",JSONObject().put("path","states/$did"))
  val spec=node.route("miio",JSONObject().put("did",did).put("operation","spec"));val fields=node.deviceStates.descriptors(spec)
  if(name=="set_device_power"){
   val power=(0 until fields.length()).map{fields.getJSONObject(it)}.firstOrNull{it.optString("key")=="on"&&(0 until it.getJSONArray("access").length()).any{j->it.getJSONArray("access").optString(j)=="write"}}
   if(power!=null)return AssistantDeviceTools(node).call("set_device_property",JSONObject().put("did",did).put("siid",power.getInt("siid")).put("piid",power.getInt("piid")).put("value",b.getBoolean("enabled")),op)
   val target=if(b.getBoolean("enabled"))"turn-on"else"turn-off";val services=spec.getJSONArray("services");for(i in 0 until services.length()){val service=services.getJSONObject(i);val actions=service.optJSONArray("actions")?:continue;for(j in 0 until actions.length()){val a=actions.getJSONObject(j);if(a.optString("type").split(':').getOrNull(3)==target&&(a.optJSONArray("in")?.length()?:0)==0)return AssistantDeviceTools(node).call("run_device_action",JSONObject().put("did",did).put("siid",service.getInt("iid")).put("aiid",a.getInt("iid")),op)}};throw Exception("这台设备没有可用的电源接口")
  }
  val params=JSONArray();for(i in 0 until fields.length()){val f=fields.getJSONObject(i);if(name=="read_indoor_air"&&f.optString("key") !in listOf("pm2.5-density","pm10-density","temperature","relative-humidity","on"))continue;params.put(JSONObject().put("did",did).put("siid",f.getInt("siid")).put("piid",f.getInt("piid")))}
  require(params.length()>0){"这台设备没有提供所需的实测属性"};val r=node.route("miio",JSONObject().put("did",did).put("method","get_properties").put("params",params));val values=r.getJSONArray("result");val out=JSONArray()
  for(i in 0 until values.length()){val value=values.getJSONObject(i);val field=(0 until fields.length()).map{fields.getJSONObject(it)}.firstOrNull{it.optInt("siid")==value.optInt("siid")&&it.optInt("piid")==value.optInt("piid")};if(field!=null)out.put(JSONObject(field.toString()).put("code",value.optInt("code",-1)).put("value",value.opt("value")?:JSONObject.NULL).put("reported_at",value.optLong("updateTime")))}
  return JSONObject().put("did",did).put("name",device.optString("name")).put("fields",out).put("transport",r.optString("transport")).put("queried_at",java.time.Instant.now().toString())
 }
}
