package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject

internal class VideoObjectReview(private val node:MeshNode){
 private val instructions by lazy{node.app.assets.open("video-identity-review-prompt.txt").bufferedReader().use{it.readText()}}
 private fun items(rows:JSONArray?)=(0 until (rows?.length()?:0)).mapNotNull{rows?.optJSONObject(it)}
 fun run(analysis:JSONObject,frames:List<ContinuousCamera.Frame>,camera:String,ongoing:List<JSONObject>,hints:JSONObject,references:JSONArray){
  val updated=JSONObject(node.meshKernel.call("applyVideoEventContinuity",
   JSONArray().put(analysis).put(JSONArray(ongoing)).put(camera).toString()))
  val rows=updated.optJSONArray("sightings")?:return
  analysis.put("sightings",rows)
  val todo=JSONArray(node.meshKernel.call("videoObjectReviewItems",JSONArray().put(rows).toString()))
  if(todo.length()==0||frames.isEmpty())return
  val catalog=(items(hints.optJSONArray("candidates"))+items(hints.optJSONArray("nearby_catalog"))).mapNotNull{row->
   val id=row.optString("object_id").ifBlank{row.optString("track_id")}.ifBlank{row.optString("id")}.ifBlank{return@mapNotNull null}
   JSONObject().put("id",id).put("name",row.optString("name")).put("position",row.optString("position")).put("label",row.optString("label"))
  }.distinctBy{it.getString("id")}.take(18)
  val answer=if(catalog.isEmpty())"" else runCatching{
   val indexes=JSONArray(node.meshKernel.call("portraitFrameIndices",JSONArray().put(frames.size).toString()))
   val sample=(0 until indexes.length()).map{frames[indexes.getInt(it)]}
   node.describeFrames(sample,instructions+"\n"+JSONObject().put("items",todo).put("object_candidates",JSONArray(catalog)),
    sceneReference=references,attachMembers=false,maxTokens=340,referenceCamera=camera)
  }.getOrDefault("")
  val revised=JSONArray(node.meshKernel.call("applyVideoObjectReview",JSONArray().put(answer).put(rows).put(todo)
    .put(JSONArray(catalog.map{it.getString("id")})).toString()))
  analysis.put("sightings",revised)
 }
}
