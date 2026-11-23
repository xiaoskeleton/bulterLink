package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

class VideoAssociation(private val node: MeshNode) {
 data class Entry(val row: JSONObject, val keys: List<String>)
 private val active=AtomicBoolean(false)
 private val instructions by lazy{node.app.assets.open("video-association-prompt.txt").bufferedReader().use{it.readText()}}
 private fun value(key:String)=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
 private fun put(key:String,row:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",row))

 fun enqueue(prefix:String,entries:List<Entry>,sightings:JSONArray,candidates:JSONArray,audit:JSONObject){
  if(entries.isEmpty()||!active.compareAndSet(false,true))return
  node.pool.submit{
   try {
    val selected=entries.filter{entry->node.meshKernel.call("videoAssociationNeeded",JSONArray().put(entry.row)
      .put(sightings).put(value("runtime/video-association/"+entry.row.getString("id"))?:JSONObject.NULL).toString())=="true"}
    val raw=node.meshKernel.call("videoAssociationInput",JSONArray().put(JSONArray(selected.map{it.row})).put(sightings).put(candidates).toString())
    if(raw=="null")return@submit
    val input=JSONObject(raw)
    val request=JSONObject(node.meshKernel.call("videoAssociationRequest",JSONArray().put(prefix).put(input).put(instructions).toString()))
    val route=audit.optJSONObject("route")?:return@submit
    val trace=readOriginal(audit.optString("call_id"),route.optString("provider"))?:return@submit
    val messages=trace.optJSONObject("request")?.optJSONArray("messages")?:return@submit
    val answer=trace.optJSONObject("response")?.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")?.optString("content")
    if(answer.isNullOrBlank())return@submit
    messages.put(JSONObject().put("role","assistant").put("content",answer))
    messages.put(request.getJSONArray("messages").getJSONObject(1))
    val review=node.route("vision",JSONObject().put("_stage","vision").put("_route_stage","vision").put("_vision_route",route)
     .put("request",JSONObject().put("messages",messages).put("max_tokens",request.getInt("max_tokens"))))
    val text=review.getJSONArray("choices").getJSONObject(0).getJSONObject("message").getString("content").trim()
    val fence=Char(96).toString().repeat(3)
    val response=JSONObject(text.removePrefix(fence+"json").removePrefix(fence+"JSON").removePrefix(fence).removeSuffix(fence).trim())
    require(response.optJSONArray("links")!=null){"事件关联输出格式异常"}
    val edits=JSONArray(node.meshKernel.call("videoAssociationEdits",JSONArray().put(response).put(input).toString()))
    for(i in 0 until edits.length()){
     val edit=edits.getJSONObject(i)
     val entry=selected.getOrNull(edit.getInt("index"))?:continue
     for(key in entry.keys){
      val live=value(key)?:continue
      val event=entry.row.getJSONObject("evidence").getString("event_key")
      if(live.optJSONObject("evidence")?.optString("event_key")!=event)continue
      val merged=node.meshKernel.call("mergeVideoAssociation",JSONArray().put(live).put(edit).toString())
      if(merged!="null")put(key,JSONObject(merged))
     }
    }
    val identities=JSONArray(node.meshKernel.call("videoAssociationSignature",JSONArray().put(sightings).toString()))
    for(entry in selected.filter{entry->entry.keys.all{key->value(key)?.optJSONObject("evidence")?.optString("event_key")==entry.row.optJSONObject("evidence")?.optString("event_key")}})put("runtime/video-association/"+entry.row.getString("id"),JSONObject()
     .put("at",entry.row.getLong("observed_ms")).put("identities",identities))
   }catch(error:Exception){android.util.Log.w("VideoAssociation","事件关联未完成",error)}
   finally{active.set(false)}
  }
 }

 private fun readOriginal(callId:String,provider:String):JSONObject?=runCatching {
  val peer=if(provider.isNotBlank()&&provider!=node.id){
   node.peers.values.firstOrNull{it.optString("id")==provider&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}
    ?:return@runCatching null
  }else null
  fun read(offset:Int):JSONObject{
   val query=JSONObject().put("call_id",callId).put("offset",offset)
   return if(peer==null)node.modelTraces.read(query) else node.http(peer.getString("url")+"/resource",
    JSONObject().put("capability","model.trace.read").put("payload",query),node.key())
  }
  var chunk=read(0)
  val total=chunk.getInt("total")
  if(total>10000000)return@runCatching null
  val data=java.io.ByteArrayOutputStream(total)
  while(true){
   data.write(android.util.Base64.decode(chunk.getString("data"),android.util.Base64.NO_WRAP))
   val offset=chunk.getInt("next_offset")
   if(offset>=total)break
   val next=read(offset)
   if(next.getInt("next_offset")<=offset)return@runCatching null
   chunk=next
  }
  JSONObject(data.toByteArray().toString(Charsets.UTF_8))
 }.getOrNull()
}
