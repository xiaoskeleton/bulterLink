package com.xiaoyun.mesh
import android.net.*
import org.json.JSONObject
import java.net.*
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/** Discovery-only miIO handshake in the background; device requests never wait for a probe. */
class LanReachability(val node:MeshNode){
 data class Entry(val reachable:Boolean,val checkedAt:Long,val network:String)
 private val records=ConcurrentHashMap<String,Entry>()
 private val busy=AtomicBoolean(false)
 private val manager=node.app.getSystemService(ConnectivityManager::class.java)
 @Volatile private var network=""
 private fun fingerprint():String{val active=manager.activeNetwork?:return "offline";val links=manager.getLinkProperties(active);return active.toString()+":"+links?.linkAddresses?.joinToString{it.toString()}}
 private fun changed(){val next=fingerprint();if(next==network)return;network=next;records.clear();node.pool.submit{probe()}}
 private val callback=object:ConnectivityManager.NetworkCallback(){override fun onAvailable(n:Network){changed()};override fun onLost(n:Network){changed()};override fun onLinkPropertiesChanged(n:Network,p:LinkProperties){changed()}}
 fun start(){network=fingerprint();manager.registerDefaultNetworkCallback(callback);node.updateScheduler.scheduleWithFixedDelay({probe()},1,60,java.util.concurrent.TimeUnit.SECONDS)}
 fun close(){runCatching{manager.unregisterNetworkCallback(callback)};records.clear()}
 fun usable(did:String):Boolean{val e=records[did]?:return false;return e.reachable&&e.network==network&&System.currentTimeMillis()-e.checkedAt<90000}
 fun failed(did:String){records[did]=Entry(false,System.currentTimeMillis(),network)}
 fun status(did:String):JSONObject{val e=records[did];return JSONObject().put("reachable",e?.let{usable(did)}?:false).put("checked_at",e?.checkedAt?:0).put("status",if(e==null)"unprobed"else if(usable(did))"reachable"else"unreachable")}
 private fun probe(){if(!node.running||!node.xiaomi.configured()||!busy.compareAndSet(false,true))return;val generation=network
  try{val devices=node.xiaomi.listInventory();for(i in 0 until devices.length()){if(!node.running||generation!=network)break;val d=devices.getJSONObject(i);val did=d.getString("did");val local=node.xiaomi.localRecord(did)?:continue
   val ok=runCatching{val address=InetAddress.getByName(local.getString("ip"));require(address.isSiteLocalAddress);DatagramSocket().use{s->s.connect(address,54321);s.soTimeout=500;val hello=ByteArray(32){0xff.toByte()};ByteBuffer.wrap(hello).putShort(0x2131).putShort(32);s.send(DatagramPacket(hello,hello.size));val p=DatagramPacket(ByteArray(128),128);s.receive(p);require(p.length>=32);val b=ByteBuffer.wrap(p.data);require((b.short.toInt()and 65535)==0x2131);val expected=did.toLongOrNull();if(expected!=null)require((b.getInt(8).toLong()and 0xffffffffL)==(expected and 0xffffffffL));true}}.getOrDefault(false)
   if(generation==network)records[did]=Entry(ok,System.currentTimeMillis(),generation)
  }}finally{busy.set(false)}
 }
}
