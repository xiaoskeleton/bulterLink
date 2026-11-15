package com.xiaoyun.mesh
import org.json.*
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
/** A successful MIoT receipt is shown immediately, separately from later device readback. */
class ReceiptOverlay{
 data class Patch(val value:Any,val until:Long,val stamp:Long)
 private val pending=ConcurrentHashMap<String,MutableMap<String,Patch>>()
 @Synchronized fun accept(did:String,params:JSONArray,reply:JSONObject,now:Long=System.currentTimeMillis()):JSONArray{
  val values=reply.optJSONArray("result")?:return JSONArray();val accepted=JSONArray()
  for(i in 0 until params.length()){val p=params.getJSONObject(i);if(!p.has("value")||p.optString("did")!=did)continue;val ack=(0 until values.length()).mapNotNull{values.optJSONObject(it)}.firstOrNull{it.optInt("siid",-1)==p.optInt("siid")&&it.optInt("piid",-1)==p.optInt("piid")&&(it.optString("did").isBlank()||it.optString("did")==did)&&it.optInt("code",-1)==0}?:continue
   pending.getOrPut(did){LinkedHashMap()}["${ack.getInt("siid")}:${ack.getInt("piid")}"]=Patch(p.get("value"),now+20000,now);accepted.put(JSONObject(p.toString()))
  };return accepted
 }
 @Synchronized fun apply(did:String,fields:JSONArray,readback:Boolean,requestStarted:Long=Long.MAX_VALUE,now:Long=System.currentTimeMillis()):Boolean{
  val patches=pending[did]?:return false
  for(i in 0 until fields.length()){val f=fields.getJSONObject(i);val key="${f.optInt("siid")}:${f.optInt("piid")}";val p=patches[key]?:continue
   if(now>=p.until){patches.remove(key);continue};if(readback&&requestStarted>=p.stamp&&f.optInt("code",-1)==0&&f.opt("value")==p.value){patches.remove(key);continue}
   f.put("value",p.value).put("code",0).put("awaiting_readback",true)
  };if(patches.isEmpty())pending.remove(did);return patches.isNotEmpty()
 }
 @Synchronized fun active(did:String,now:Long=System.currentTimeMillis()):Boolean{val values=pending[did]?:return false;values.entries.removeAll{now>=it.value.until};if(values.isEmpty())pending.remove(did);return values.isNotEmpty()}
}
class DeviceSignals(val node:MeshNode):AutoCloseable{
 val revision=java.util.concurrent.atomic.AtomicLong();private val seen=java.util.Collections.synchronizedMap(object:LinkedHashMap<String,Boolean>(){override fun removeEldestEntry(e:MutableMap.MutableEntry<String,Boolean>?)=size>256})
 private val timer=Executors.newSingleThreadScheduledExecutor()
 fun scheduleRead(did:String,delay:Long=700){if(node.running)runCatching{timer.schedule({if(node.running)node.deviceStates.refresh(did)},delay,TimeUnit.MILLISECONDS)}}
 fun changed(did:String,params:JSONArray=JSONArray(),reply:JSONObject=JSONObject()){
  val accepted=ReceiptOverlay().accept(did,params,reply);val event=JSONObject().put("id",java.util.UUID.randomUUID().toString()).put("device",did).put("at",System.currentTimeMillis()).put("properties",accepted);receive(event);if(accepted.length()==0&&(node.xiaomi.has(did)||node.miio.has(did)))scheduleRead(did)
  for(peer in node.peers.values.filter{it.optBoolean("trusted")&&it.optJSONObject("resources")?.optBoolean("device_events")==true&&System.currentTimeMillis()-it.optLong("seenAt")<8000})node.pool.submit{runCatching{node.http(peer.getString("url")+"/resource",JSONObject().put("capability","device.changed").put("payload",event),node.key())}}
 }
 fun receive(event:JSONObject):JSONObject{val id=event.getString("id");require(id.length<=100&&event.optString("device").length<=160);synchronized(seen){if(seen.put(id,true)!=null)return JSONObject().put("duplicate",true)};if(!node.running)return JSONObject().put("stopped",true);val properties=event.optJSONArray("properties")?:JSONArray();require(properties.length()<=50);if(properties.length()>0&&kotlin.math.abs(System.currentTimeMillis()-event.optLong("at"))<10000){val response=JSONArray();for(i in 0 until properties.length())response.put(JSONObject(properties.getJSONObject(i).toString()).put("code",0));node.deviceStates.acceptWrite(event.getString("device"),properties,JSONObject().put("result",response))};revision.incrementAndGet();node.publish(JSONObject().put("type","device_state_changed").put("device",event.getString("device")).put("revision",revision.get()).put("at",event.optLong("at")));return JSONObject().put("ok",true)}
 override fun close(){timer.shutdownNow();seen.clear()}
}
