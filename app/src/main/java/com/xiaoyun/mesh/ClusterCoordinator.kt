package com.xiaoyun.mesh
import android.app.ActivityManager
import android.content.*
import android.os.BatteryManager
import org.json.*
/** Soft coordination only. Capture/inference stay node-local and never require this role's lease. */
class ClusterCoordinator(val node:MeshNode){
 @Volatile private var leader=node.id;private var contender="";private var contenderSince=0L
 fun capacity():JSONObject{val memory=ActivityManager.MemoryInfo();node.app.getSystemService(ActivityManager::class.java).getMemoryInfo(memory);val battery=node.app.registerReceiver(null,IntentFilter(Intent.ACTION_BATTERY_CHANGED));val plugged=(battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED,0)?:0)>0;val priorities=node.store.get("config/mesh")?.optJSONObject("value")?.optJSONObject("priorities");val score=(priorities?.optInt(node.id)?:0)*1000000L+memory.totalMem/100000000+Runtime.getRuntime().availableProcessors()*5+(if(plugged)100 else 0);return JSONObject().put("score",score).put("total_memory",memory.totalMem).put("available_memory",memory.availMem).put("cpu_cores",Runtime.getRuntime().availableProcessors()).put("plugged",plugged)}
 fun candidates():List<Pair<String,Long>>{val now=System.currentTimeMillis();return listOf(node.id to capacity().getLong("score"))+node.peers.values.filter{it.optBoolean("trusted")&&now-it.optLong("seenAt")<8000}.map{it.optString("id") to (it.optJSONObject("resources")?.optJSONObject("capacity")?.optLong("score")?:0)}.filter{it.first.isNotBlank()}}
 @Synchronized fun tick(){
  val remembered=node.wikiWrites.rememberedLeader()
  if(remembered.isNotBlank()){
   contender="";contenderSince=0
   if(leader!=remembered){val previous=leader;leader=remembered;node.record("coordinator_changed",JSONObject().put("previous",previous).put("leader",leader).put("reason","remembered_topology"));node.publish(JSONObject().put("type","changed"))}
   return
  }
  val all=candidates();val preferred=all.sortedWith(compareByDescending<Pair<String,Long>>{it.second}.thenBy{it.first}).first().first;val now=System.currentTimeMillis();if(preferred==leader){contender="";return};val missing=all.none{it.first==leader};if(preferred!=contender){contender=preferred;contenderSince=now};if(missing||now-contenderSince>=30000){val previous=leader;leader=preferred;node.record("coordinator_changed",JSONObject().put("previous",previous).put("leader",leader).put("reason",if(missing)"heartbeat_expired"else"stable_higher_capacity"));node.publish(JSONObject().put("type","changed"))}}
 fun isLeader()=leader==node.id
 fun status()=JSONObject().put("leader",leader).put("self_is_leader",isLeader()).put("candidate_count",candidates().size).put("heartbeat_timeout_ms",8000).put("higher_capacity_stable_ms",30000)
 fun assigned(source:String):String{val all=candidates().sortedBy{it.first};return all[((source.hashCode().toLong()and 0x7fffffff)%all.size).toInt()].first}
}
