package com.xiaoyun.mesh
import org.json.*
/** Whole-agent routing, distinct from raw chat-completion model pooling. */
class RemoteAgents(val node:MeshNode){
 fun run(text:String,mode:String,speaker:JSONObject?,conversation:String,continuation:Boolean,inputDevice:String,scopePath:String="",scopeClock:String="",contextMessages:JSONArray?=null):JSONObject?{
  val stage=if(mode=="archive")"archive"else"deep";val route=node.store.get("config/agents")?.optJSONObject("value")?.optJSONObject(stage)?:return null
  val owner=route.optString("node");if(owner.isBlank()||owner==node.id)return null
  val peer=node.peers.values.firstOrNull{it.optString("id")==owner&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?:return null
  if(peer.optJSONObject("resources")?.optBoolean(if(stage=="archive")"archive_agent"else"deep_agent")!=true)return null
  if(mode=="deep"&&conversation.isNotBlank())runCatching{node.route("speak",JSONObject().put("text","稍等，我思考一下").put("kind","progress").put("_conversation",conversation).put("_input_device",inputDevice))}
  val request=JSONObject().put("text",text).put("mode",mode).put("speaker",speaker?:JSONObject.NULL).put("conversation_id",conversation).put("continuation",continuation).put("inputDevice",inputDevice).put("scope_path",scopePath).put("scope_clock",scopeClock).put("context_messages",contextMessages?:JSONArray())
  val began=System.currentTimeMillis()
  // Once sent, a lost reply is uncertain: never rerun the same possible hardware action locally.
  val response=node.http(peer.getString("url")+"/resource",JSONObject().put("capability","agent.run").put("payload",request),node.key())
  response.optJSONArray("sync_ops")?.let{node.merge(it)};response.remove("sync_ops");response.optJSONArray("_context_messages")?.let{node.agent.conversations.import(conversation,it)};response.remove("_context_messages")
  node.record("remote_agent_result",JSONObject().put("mode",mode).put("provider",owner).put("conversation_id",conversation).put("elapsed_ms",System.currentTimeMillis()-began).put("input_device",inputDevice))
  return response.put("mode",mode).put("agent_provider",owner)
 }
}
