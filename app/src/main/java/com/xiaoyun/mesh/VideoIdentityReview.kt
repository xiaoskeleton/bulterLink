package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject

internal class VideoIdentityReview(private val node:MeshNode){
 private val probeAt=java.util.concurrent.ConcurrentHashMap<String,Long>()
 private val instructions by lazy{node.app.assets.open("video-identity-review-prompt.txt").bufferedReader().use{it.readText()}}
 private fun items(rows:JSONArray?)=(0 until (rows?.length()?:0)).mapNotNull{rows?.optJSONObject(it)}
 fun run(analysis:JSONObject,frames:List<ContinuousCamera.Frame>,camera:String,ongoing:List<JSONObject>,hints:JSONObject,references:JSONArray):Set<String>{
  val rows=analysis.optJSONArray("sightings")?:JSONArray()
  val people=JSONObject()
  for(event in ongoing){
   val id=event.optString("member_id")
   if(id.isBlank())continue
   val p=node.store.get("people/$id/profile")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")?:continue
   if(p.optString("kind")=="person"&&p.optString("status") !in setOf("removed","merged"))people.put(id,p.optString("name"))
  }
  val at=frames.firstOrNull()?.time?:System.currentTimeMillis()
  val probe=at-(probeAt[camera]?:0L)>=60000
  val prepared=JSONObject(node.meshKernel.call("prepareVideoIdentityReview",JSONArray().put(analysis).put(JSONArray(ongoing)).put(camera).put(people).put(probe).toString()))
  val inherited=prepared.getJSONArray("confirmed")
  val updated=prepared.getJSONObject("analysis")
  val revised=updated.optJSONArray("sightings")?:rows
  analysis.put("sightings",revised)
  updated.optJSONArray("event_operations")?.let{analysis.put("event_operations",it)}
  val todo=items(prepared.optJSONArray("items"))
  if(todo.any{it.optBoolean("probe")})probeAt[camera]=at
  val confirmed=(0 until inherited.length()).map(inherited::getString).toMutableSet()
  if(todo.isEmpty()||frames.isEmpty())return confirmed
  val peopleNeeded=todo.any{it.optString("kind")=="person"}
  val objectsNeeded=todo.any{it.optString("kind")=="object"}
  val catalog=if(objectsNeeded)(items(hints.optJSONArray("candidates"))+items(hints.optJSONArray("nearby_catalog"))).mapNotNull{row->
   val id=row.optString("object_id").ifBlank{row.optString("track_id")}.ifBlank{row.optString("id")}.ifBlank{return@mapNotNull null}
   JSONObject().put("id",id).put("name",row.optString("name")).put("position",row.optString("position")).put("label",row.optString("label"))
  }.distinctBy{it.getString("id")}.take(18) else emptyList()
  val audit=JSONObject()
  val answer=runCatching{
   val indexes=JSONArray(node.meshKernel.call("portraitFrameIndices",JSONArray().put(frames.size).toString()))
   val sample=(0 until indexes.length()).map{frames[indexes.getInt(it)]}
   val extra=JSONArray()
   for(item in todo.filter{it.optString("kind")=="person"}.take(2)){
    val number=item.optInt("frame_no")
    val frame=frames.getOrNull(number-1)?:continue
    val region=node.timeline.sceneKnowledge.box(item.optJSONArray("box"))?:continue
    val jpeg=node.timeline.sceneKnowledge.crop(frame.jpeg,region)?:continue
    extra.put(JSONObject().put("type","text").put("text","当前片段原图 $number 的身份条目 index="+item.optInt("index")+"。用于核对所框人物。"))
    extra.put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,$jpeg")))
   }
   if(objectsNeeded)for(i in 0 until references.length())extra.put(references.get(i))
   node.describeFrames(sample,instructions+"\n"+JSONObject().put("items",JSONArray(todo)).put("object_candidates",JSONArray(catalog)),
    audit=audit,sceneReference=extra,attachMembers=peopleNeeded,maxTokens=340,referenceCamera=camera,appearanceAt=at)
  }.getOrDefault("")
  val result=JSONObject(node.meshKernel.call("finishVideoIdentityReview",JSONArray().put(answer).put(revised).put(JSONArray(todo))
   .put(audit.optJSONArray("member_reference_ids")?:JSONArray()).put(JSONArray(catalog.map{it.getString("id")})).toString()))
  analysis.put("sightings",result.getJSONArray("rows"))
  val named=result.getJSONArray("confirmed")
  for(i in 0 until named.length())confirmed.add(named.getString(i))
  return confirmed
 }
}
