package com.xiaoyun.mesh
import org.json.*
object ReferenceChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));val id="reference-fixture200";fun put(k:String,v:JSONObject){node.route("put",JSONObject().put("key",k).put("value",v))};put("people/$id/profile",JSONObject().put("id",id).put("name","参考图模拟成员"));var primary:JSONObject?=null
  for(i in 0..4){val image=android.graphics.Bitmap.createBitmap(120,180,android.graphics.Bitmap.Config.ARGB_8888);image.eraseColor(android.graphics.Color.rgb(30+i*30,60+i*20,180-i*20));val bytes=java.io.ByteArrayOutputStream();image.compress(android.graphics.Bitmap.CompressFormat.JPEG,90,bytes);image.recycle();val meta=node.memberAssets.saveMedia(id,JSONObject().put("type","image/jpeg").put("data",android.util.Base64.encodeToString(bytes.toByteArray(),android.util.Base64.NO_WRAP)).put("media_id","fixture200-$i").put("captured_at","2026-11-10T14:00:0${i}Z"));if(i==2)primary=meta};put("people/$id/appearance",primary!!)
  val photo=node.memberAssets.reference(id);require(photo.getInt("photo_count")==5&&photo.getJSONArray("photo_ids").length()==5&&photo.getJSONArray("photo_ids").getString(0)=="fixture200-2");require(photo.getInt("width")==900&&photo.getInt("height")==600)
  val refs=JSONArray().put(JSONObject().put("type","text").put("text","member_id=$id")).put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,"+photo.getString("data"))));val media=JSONObject().put("prompt","模拟请求组装").put("video",JSONObject().put("data","synthetic-video")).put("references",refs);val request=node.modelPolicy.vision(JSONObject(),media,JSONObject().put("inputs",JSONArray().put("video").put("image")));val content=request.getJSONArray("messages").getJSONObject(0).getJSONArray("content");require((0 until content.length()).count{content.getJSONObject(it).optString("type")=="video_url"}==1&&(0 until content.length()).count{content.getJSONObject(it).optString("type")=="image_url"}==1)
  val actualRefs=JSONArray()
  val ids=node.appendMemberReferences(actualRefs,true)
  val position=(0 until ids.length()).first{ids.getString(it)==id}
  val alias="P"+(position+1)
  require(actualRefs.getJSONObject(position*2).getString("text").contains("member_id=$alias；"))
  val raw=JSONObject().put("activities",JSONArray().put(JSONObject().put("member_id",alias)
   .put("co_participants",JSONArray().put(JSONObject().put("member_id","P9")))))
   .put("sightings",JSONArray().put(JSONObject().put("member_id","unattached-member")))
  val resolved=VideoAnalysis.resolveMemberReferences(raw,ids)
  val activity=resolved.getJSONArray("activities").getJSONObject(0)
  require(activity.getString("member_id")==id&&activity.getJSONArray("co_participants").getJSONObject(0).getString("member_id").isBlank())
  require(resolved.getJSONArray("sightings").getJSONObject(0).getString("member_id").isBlank())
  return JSONObject().put("passed",true).put("photo_count",5).put("reference_images",1).put("primary_first",true).put("video_and_reference",true).put("clip_local_ids",true).put("paid_calls",0)
 }
}
