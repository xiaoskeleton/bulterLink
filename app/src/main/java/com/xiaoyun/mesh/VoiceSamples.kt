package com.xiaoyun.mesh
import org.json.*
/** Samples are independent LWW records: concurrent enrollment must not replace another node's samples. */
class VoiceSamples(val node:MeshNode){
 fun profile(id:String):JSONObject{
  val legacy=node.store.get("people/$id/voiceprints")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
  val samples=LinkedHashMap<String,JSONObject>();val old=legacy?.optJSONArray("samples")?:JSONArray()
  for(i in 0 until old.length()){val sample=JSONObject(old.getJSONObject(i).toString());samples[node.memberAssets.voiceId(sample)]=sample}
  node.store.db.rawQuery("SELECT json FROM kv INDEXED BY kv_key_live WHERE k>=? AND k<? ORDER BY k",arrayOf("people/$id/voice-samples/","people/$id/voice-samples0")).use{c->while(c.moveToNext()){
   val op=JSONObject(c.getString(0));val sid=op.getString("key").substringAfterLast('/')
   if(op.optBoolean("deleted"))samples.remove(sid)else samples[sid]=op.getJSONObject("value")
  }}
  return JSONObject().put("member_id",id).put("name",node.store.get("people/$id/profile")?.optJSONObject("value")?.optString("name")?:legacy?.optString("name").orEmpty()).put("samples",JSONArray(samples.toSortedMap().values.toList()))
 }
 fun save(id:String,sample:JSONObject){val sid=node.memberAssets.voiceId(sample);require(sid.matches(Regex("[A-Za-z0-9_-]{1,100}")));val key="people/$id/voice-samples/$sid";val current=node.store.get(key);if(current!=null&&!current.optBoolean("deleted")&&current.optJSONObject("value")?.toString()==sample.toString())return;node.route("put",JSONObject().put("key",key).put("value",sample))}
 fun remove(id:String,sid:String){node.route("put",JSONObject().put("key","people/$id/voice-samples/$sid").put("deleted",true))}
}
