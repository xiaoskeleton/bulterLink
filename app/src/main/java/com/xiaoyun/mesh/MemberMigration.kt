package com.xiaoyun.mesh
import org.json.*
import java.security.MessageDigest
/** Explicit authenticated import; preserves original identity, provenance, and missing dates. */
class MemberMigration(val node:MeshNode){
 private fun sha(bytes:ByteArray)=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(""){"%02x".format(it)}
 fun importAsset(b:JSONObject):JSONObject=synchronized(node.speakers){
  val member=b.getString("memberId");node.memberAssets.member(member);val legacy=b.getString("legacy_member_id");require(legacy.matches(Regex("[A-Za-z0-9_-]{1,100}")));require(b.optString("origin")=="legacy-pc-v1")
  if(b.getString("kind")=="voice"){
   val vector=b.getJSONArray("embedding");require(vector.length() in 16..2048);val incoming=FloatArray(vector.length()){vector.getDouble(it).toFloat()};require(incoming.all{it.isFinite()});require(b.getString("model")=="eres2netv2-common")
   val samples=node.voiceSamples.profile(member).getJSONArray("samples");val existing=(0 until samples.length()).map{samples.getJSONObject(it)}.firstOrNull{s->val old=s.optJSONArray("embedding");old!=null&&old.length()==incoming.size&&(0 until old.length()).all{kotlin.math.abs(old.getDouble(it)-incoming[it])<.000001}}
   val sample=existing?.let{JSONObject(it.toString())}?:JSONObject().put("sample_id","legacy-"+sha(incoming.joinToString(",").toByteArray()).take(24)).put("model","eres2netv2-common").put("embedding",vector).put("recorded_at",b.opt("recorded_at")?:JSONObject.NULL).put("input_device_id",b.optString("input_device_id","unknown")).put("enabled",true)
   val sid=node.memberAssets.voiceId(sample);val op=node.store.get("people/$member/voice-samples/$sid");if(op?.optBoolean("deleted")==true)return JSONObject().put("skipped_deleted",true).put("id",sid)
   sample.put("legacy_member_id",legacy).put("legacy_source","PC ERes2NetV2 录入档案").put("imported_at",op?.optJSONObject("value")?.opt("imported_at")?:java.time.Instant.now().toString());node.voiceSamples.save(member,sample);return JSONObject().put("id",sid).put("deduplicated",existing!=null).put("has_audio",sample.has("audio_file"))
  }
  require(b.getString("kind")=="image");val bytes=android.util.Base64.decode(b.getString("data"),android.util.Base64.DEFAULT);require(bytes.size in 32..900000);require(sha(bytes)==b.getString("sha256")){"导入图片校验失败"};val sid="legacy-"+sha(bytes).take(24);node.store.get("people/$member/media/$sid")?.let{return JSONObject().put("id",sid).put("deduplicated",true).put("skipped_deleted",it.optBoolean("deleted"))}
  val dimensions=android.graphics.BitmapFactory.Options().apply{inJustDecodeBounds=true};android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size,dimensions);require(dimensions.outWidth in 1..4096&&dimensions.outHeight in 1..4096&&dimensions.outWidth.toLong()*dimensions.outHeight<=12000000)
  val bitmap=android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size)?:throw Exception("图片无法解码");val encoded=java.io.ByteArrayOutputStream();try{bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG,90,encoded)}finally{bitmap.recycle()};require(encoded.size()<=700000)
  val captured=b.getString("captured_at");java.time.Instant.parse(captured);val value=JSONObject().put("media_id",sid).put("type","image/jpeg").put("data",android.util.Base64.encodeToString(encoded.toByteArray(),android.util.Base64.NO_WRAP)).put("captured_at",captured).put("input_device_id",b.optString("input_device_id","unknown"))
  val meta=node.memberAssets.saveMedia(member,value).put("legacy_member_id",legacy).put("legacy_tier",b.optString("tier")).put("legacy_kind",b.optString("image_kind")).put("legacy_sha256",b.getString("sha256")).put("origin",b.getString("origin")).put("legacy_source",b.optString("source")).put("imported_at",java.time.Instant.now().toString())
  node.route("put",JSONObject().put("key","people/$member/media/$sid").put("value",meta));node.route("put",JSONObject().put("key","people/$member/legacy-alias").put("value",JSONObject().put("legacy_member_id",legacy).put("origin","legacy-pc-v1")))
  return JSONObject().put("id",sid).put("imported",true).put("bytes",encoded.size())
 }
}
