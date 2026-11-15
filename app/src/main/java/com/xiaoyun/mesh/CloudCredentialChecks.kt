package com.xiaoyun.mesh
import org.json.JSONObject
class CloudCredentialChecks(val node:MeshNode){fun run():JSONObject{
 require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
 val old=node.prefs.getString("modelCredential.qwen",null);val id="synthetic-cloud-check";val previous=node.peers[id]
 try{
  require(runCatching{node.cloudCredentials.export(JSONObject().put("requester",id))}.isFailure)
  node.prefs.edit().putString("modelCredential.qwen","synthetic-grant").commit()
  node.peers[id]=JSONObject().put("id",id).put("trusted",true).put("seenAt",System.currentTimeMillis())
  val grant=node.cloudCredentials.export(JSONObject().put("requester",id)).getJSONObject("credentials");require(grant.getString("qwen")=="synthetic-grant")
  require(node.cloudCredentials.local(JSONObject().put("kind","cloud").put("credential","qwen").put("node","other-device")))
  require(!node.cloudCredentials.local(JSONObject().put("kind","local").put("credential","qwen")))
  return JSONObject().put("passed",true).put("private_resource_only",true).put("paired_requester_required",true).put("cloud_runs_locally",true).put("paid_calls",0)
 }finally{if(old==null)node.prefs.edit().remove("modelCredential.qwen").commit()else node.prefs.edit().putString("modelCredential.qwen",old).commit();if(previous==null)node.peers.remove(id)else node.peers[id]=previous}
}}
