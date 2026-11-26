package com.xiaoyun.mesh
import org.json.*
class PlaybackRouting(val node:MeshNode){
 fun sink(b:JSONObject):String{if(b.optBoolean("_sink_local"))return node.id;val explicit=b.optString("device");if(explicit.isNotBlank())return explicit;val source=b.optString("_input_device").ifBlank{b.optString("input_device")}.ifBlank{node.id};if(source==node.id)return node.id
  node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==source&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?.let{return source}
  val room=node.inputContext(source).optString("room");if(room.isNotBlank()&&room!="未知位置"){if(node.location()==room)return node.id;node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000&&it.optJSONObject("resources")?.optString("room")==room}.sortedBy{it.optString("id")}.firstOrNull()?.let{return it.getString("id")}}
  return node.id
 }
 private fun peer(id:String)=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==id&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?:throw Exception("指定播放终端离线")
 fun cue(b:JSONObject):JSONObject{val target=sink(b);if(target==node.id){val enabled=node.terminals.soundEnabled();if(enabled)node.speech.chime();return JSONObject().put("played",enabled).put("device",node.id)};return node.http(peer(target).getString("url")+"/command",JSONObject().put("operation","speech.cue").put("data",JSONObject(b.toString()).put("_sink_local",true)),node.key())}
 fun deliver(target:String,b:JSONObject):JSONObject{val selected=peer(target);val response=node.http(selected.getString("url")+"/command",JSONObject().put("operation","speak").put("data",JSONObject(b.toString()).put("_sink_local",true)),node.key());val job=response.getString("job_id");val parent=b.getString("_delivery_job")
  try{while(node.running&&node.speechTasks.isCurrent(parent)){val status=node.http(selected.getString("url")+"/command",JSONObject().put("operation","speech.status").put("data",JSONObject().put("job_id",job)),node.key());when(status.optString("status")){"done"->return JSONObject().put("device",target).put("remote_job",job).put("receipt",status);"cancelled"->return JSONObject().put("cancelled",true);"error","missing"->throw Exception(status.optString("error","远程播报未完成"))};Thread.sleep(150)};return JSONObject().put("cancelled",true)}finally{if(!node.speechTasks.isCurrent(parent))runCatching{node.http(selected.getString("url")+"/command",JSONObject().put("operation","speech.cancel").put("data",JSONObject().put("job_id",job)),node.key())}}
 }
}
