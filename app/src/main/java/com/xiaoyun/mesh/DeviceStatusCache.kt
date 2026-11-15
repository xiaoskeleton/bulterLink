package com.xiaoyun.mesh
import org.json.*
import java.util.concurrent.ConcurrentHashMap

/** Bounded, read-only refresh of normal household attributes; never infer power from online. */
class DeviceStatusCache(val node:MeshNode){
 private val cache=ConcurrentHashMap<String,JSONObject>()
 private val receipts=ReceiptOverlay()
 private val pending=ConcurrentHashMap.newKeySet<String>()
 private val slots=java.util.concurrent.Semaphore(2)
 private val labels=mapOf("on" to "电源","mode" to "模式","fan-level" to "风速","brightness" to "亮度","color-temperature" to "色温","temperature" to "温度","target-temperature" to "设定温度","relative-humidity" to "湿度","pm2.5-density" to "PM2.5","pm10-density" to "PM10","battery-level" to "电量","filter-life-level" to "滤芯余量","volume" to "音量","mute" to "静音","status" to "运行状态")
 private fun kind(urn:String)=urn.split(':').getOrNull(3).orEmpty()
 fun descriptors(spec:JSONObject):JSONArray{
  val out=JSONArray();val services=spec.optJSONArray("services")?:return out;val main=kind(spec.optString("type"));val primary=setOf(main,"air-purifier","light","fan","heater","washer","television","projector","outlet","switch","speaker","vacuum")
  for(i in 0 until services.length()){val service=services.getJSONObject(i);val serviceKind=kind(service.optString("type"));val properties=service.optJSONArray("properties")?:continue
   for(j in 0 until properties.length()){val p=properties.getJSONObject(j);val key=kind(p.optString("type"));if(key !in labels)continue
    if(key in setOf("on","mode","status","fan-level","target-temperature")&&serviceKind !in primary)continue
    if(serviceKind in setOf("filter-debug","custom-service","filter-tag"))continue
    val access=p.optJSONArray("access")?:JSONArray();if(!(0 until access.length()).any{access.optString(it)=="read"})continue
    if((0 until out.length()).any{out.getJSONObject(it).optString("key")==key})continue
    out.put(JSONObject().put("key",key).put("label",labels[key]).put("siid",service.getInt("iid")).put("piid",p.getInt("iid")).put("format",p.optString("format")).put("unit",p.optString("unit")).put("access",access).put("value_list",p.optJSONArray("value-list")?:JSONArray()).put("range",p.optJSONArray("value-range")?:JSONArray()))
   }
  };return out
 }
 fun decorate(device:JSONObject):JSONObject{
  val did=device.getString("did");val item=cache[did];val offline=device.optString("connectivity")=="offline"
  device.put("power_state","unknown").put("state_status",if(offline)"offline"else item?.optString("status")?:"loading").put("state_at",item?.optLong("at")?:0)
  if(offline){device.put("state","离线");return device}
  val fields=JSONArray((item?.optJSONArray("fields")?:JSONArray()).toString());val awaiting=receipts.apply(did,fields,false);device.put("awaiting_readback",awaiting);device.put("common_fields",fields)
  val power=(0 until fields.length()).map{fields.getJSONObject(it)}.firstOrNull{it.optString("key")=="on"&&it.optInt("code",-1)==0&&it.opt("value") is Boolean}
  val status=item?.optString("status").orEmpty()
  if(status=="ok"){if(power!=null){device.put("power_state",if(power.getBoolean("value"))"on"else"off").put("state",if(power.getBoolean("value"))"已开启"else"已关闭")}else device.put("state","在线")}
  else device.put("state",when(status){"unsupported"->"在线 · 不提供状态查询";"failed"->"在线 · 状态查询失败";else->"在线 · 正在查询"})
  device.put("state_source",item?.optString("transport").orEmpty())
  if(item==null||System.currentTimeMillis()-item.optLong("at")>30000)schedule(did)
  return device
 }
 private fun schedule(did:String){if(!node.running||!pending.add(did))return;node.pool.submit{
  var acquired=false
  try{slots.acquire();acquired=true;if(!node.running)return@submit
   val requestStarted=System.currentTimeMillis();val spec=if(node.xiaomi.has(did))node.xiaomi.spec(did)else node.miio.spec(did);val fields=descriptors(spec);if(fields.length()==0){cache[did]=JSONObject().put("status","unsupported").put("at",System.currentTimeMillis());return@submit}
   val params=JSONArray();for(i in 0 until fields.length()){val f=fields.getJSONObject(i);params.put(JSONObject().put("did",did).put("siid",f.getInt("siid")).put("piid",f.getInt("piid")))}
   val response=node.route("miio",JSONObject().put("did",did).put("method","get_properties").put("params",params));val values=response.optJSONArray("result")?:JSONArray();var good=0
   for(i in 0 until fields.length()){val f=fields.getJSONObject(i);val value=(0 until values.length()).map{values.getJSONObject(it)}.firstOrNull{it.optInt("siid")==f.getInt("siid")&&it.optInt("piid")==f.getInt("piid")};if(value!=null){f.put("code",value.optInt("code",-1));if(value.optInt("code",-1)==0&&value.has("value")){f.put("value",value.get("value")).put("reported_at",value.optLong("updateTime"));good++}}else f.put("code",-1)}
   val awaiting=receipts.apply(did,fields,true,requestStarted);if(awaiting)node.deviceSignals.scheduleRead(did,1500)
   cache[did]=JSONObject().put("status",if(good>0)"ok"else"failed").put("fields",fields).put("transport",response.optString("transport")).put("at",System.currentTimeMillis())
  }catch(e:Exception){if(node.running)cache[did]=JSONObject().put("status",if(e.message?.contains("尚无可用 MIoT 规格")==true)"unsupported"else"failed").put("at",System.currentTimeMillis())}
  finally{if(acquired)slots.release();pending.remove(did);if(node.running)node.publish(JSONObject().put("type","changed"))}
 }}
 fun acceptWrite(did:String,params:JSONArray,reply:JSONObject):JSONArray{val accepted=receipts.accept(did,params,reply);if(accepted.length()>0){node.deviceSignals.scheduleRead(did);node.publish(JSONObject().put("type","changed"))};return accepted}
 fun refresh(did:String){schedule(did)}
 fun invalidate(did:String){schedule(did)}
 fun clear(){cache.clear()}
}
