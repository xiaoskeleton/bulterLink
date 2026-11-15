package com.xiaoyun.mesh
import org.json.*
import java.time.Instant
/** Debug instrumentation only, isolated synthetic identities; never a quality evaluation. */
class MemoryChecks(val node:MeshNode){
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val person="memory-check-"+java.util.UUID.randomUUID();val hash=java.security.MessageDigest.getInstance("SHA-256").digest(person.toByteArray()).joinToString(""){"%02x".format(it)}.take(24)
  val now=System.currentTimeMillis();val rows=ArrayList<JSONObject>()
  for((i,age)in listOf(120000L,1200000L,7500000L,7600000L).withIndex()){
   val at=Instant.ofEpochMilli(now-age).toString();val r=JSONObject().put("at",at).put("turn_id","synthetic-$i").put("speaker",JSONObject().put("member_id",person)).put("conversation_id","old-$i").put("user","模拟请求$i").put("reply","模拟结果$i").put("receipts",JSONArray());rows.add(r)
   node.route("put",JSONObject().put("key","dialogue/$at/"+node.id+"-$i").put("value",r))
   if(i>0)node.route("put",JSONObject().put("key","memory/dialogue-summary/$hash/synthetic-$i").put("value",JSONObject().put("summary","模拟逐轮摘要$i").put("at",at)))
  }
  val first=node.dialogueMemory.context(person,"");require((0 until first.length()).any{first.getJSONObject(it).optString("compression")=="pending_full"});require((0 until first.length()).any{first.getJSONObject(it).optString("summary")=="模拟逐轮摘要1"})
  val deadline=now+12000;var compressed=false
  while(node.running&&System.currentTimeMillis()<deadline){val context=node.dialogueMemory.context(person,"");if((0 until context.length()).any{context.getJSONObject(it).optString("compression")=="hourly_summary"}){compressed=true;break};Thread.sleep(100)}
  require(compressed){"小时摘要未生成"}
  val reference=JSONObject().put("model","eres2netv2-common").put("embedding",JSONArray(List(256){if(it==0)1.0 else 0.0}));node.speakers.acceptReference("remote-synthetic",reference);val vector=node.speakers.sessionVector("remote-synthetic");require(vector!=null&&vector.size==256)
  return JSONObject().put("passed",true).put("synthetic",true).put("recent_full",true).put("middle_turn_summary",true).put("older_hour_summary",true).put("remote_voice_reference_retained_locally",true)
 }
}
