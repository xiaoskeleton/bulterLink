package com.xiaoyun.mesh
import org.json.*
class AssistantDeviceTools(val node:MeshNode){
 fun call(name:String,args:JSONObject,operationId:String):JSONObject{
  val did=args.getString("did");require(did.isNotBlank()){"缺少设备 did"}
  fun integer(key:String):Int{val v=args.opt(key);require(v is Number&&v.toDouble()==v.toInt().toDouble()&&v.toInt()>0){"$key 必须是正整数"};return v.toInt()}
  val siid=integer("siid");val b=JSONObject().put("did",did).put("operationId",operationId)
  if(name=="run_device_action")b.put("method","action").put("params",JSONObject().put("did",did).put("siid",siid).put("aiid",integer("aiid")).put("in",args.optJSONArray("input")?:JSONArray()))
  else{val p=JSONObject().put("did",did).put("siid",siid).put("piid",integer("piid"));if(name=="set_device_property"){val value=args.opt("value");require(value is Boolean||value is Number||value is String){"value 必须是布尔值、数字或文字"};p.put("value",value)};b.put("method",if(name=="set_device_property")"set_properties"else"get_properties").put("params",JSONArray().put(p))}
  return node.route("miio",b)
 }
}
