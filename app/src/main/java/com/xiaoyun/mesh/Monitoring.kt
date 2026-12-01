package com.xiaoyun.mesh
import org.json.*
import java.time.Instant
/** Paginated observation history and task management; reading a record never invokes a model. */
class Monitoring(val node:MeshNode){
 fun records(b:JSONObject):JSONObject{
  if(!node.store.history.ready)return legacyRecords(b)
  val limit=b.optInt("limit",20).coerceIn(1,50)
  val clauses=ArrayList<String>();val args=ArrayList<String>()
  for((field,sql) in listOf("camera" to "camera=?","before" to "clock<?","from" to "at>=?","to" to "at<=?","query" to "instr(json,?)>0")){
   val value=b.optString(field)
   if(value.isNotBlank()){clauses.add(sql);args.add(value)}
  }
  args.add((limit+1).toString())
  val where=if(clauses.isEmpty())"" else " WHERE "+clauses.joinToString(" AND ")
  val out=JSONArray();var cursor=b.optString("before");var more=false
  node.store.db.rawQuery("SELECT json,clock FROM history_monitor$where ORDER BY clock DESC LIMIT ?",args.toTypedArray()).use{rows->
   while(rows.moveToNext()){
    if(out.length()==limit){more=true;break}
    out.put(JSONObject(rows.getString(0)));cursor=rows.getString(1)
   }
  }
  return JSONObject().put("records",out).put("before",cursor).put("has_more",more)
 }
 private fun legacyRecords(b:JSONObject):JSONObject{
  val limit=b.optInt("limit",20).coerceIn(1,50);val before=b.optString("before");val camera=b.optString("camera");val query=b.optString("query");val out=JSONArray();var cursor=before;var more=false;var scanned=0
  val sql="SELECT json,clock FROM kv WHERE deleted=0 AND k LIKE 'events/%'"+(if(before.isNotBlank())" AND clock<?"else"")+" ORDER BY clock DESC LIMIT 1501"
  node.store.db.rawQuery(sql,if(before.isBlank())null else arrayOf(before)).use{rows->while(rows.moveToNext()){
   if(scanned++>=1500){more=true;break};val op=JSONObject(rows.getString(0));cursor=rows.getString(1);val v=op.optJSONObject("value")?:continue
   if(v.optString("kind") !in listOf("video_observation","rule_execution"))continue
   if(camera.isNotBlank()&&v.optString("camera")!=camera)continue
   val at=v.optString("at").ifBlank{v.optString("timestamp")};if(b.optString("from").isNotBlank()&&at<b.getString("from")||b.optString("to").isNotBlank()&&at>b.getString("to"))continue
   if(query.isNotBlank()&&!v.toString().contains(query,true))continue
   val entry=JSONObject(v.toString()).put("event_key",op.getString("key")).put("owner_node_id",op.getString("node"));val raw=v.optString("observation");if(entry.optJSONObject("analysis")==null)runCatching{JSONObject(raw.trim().removePrefix("```json").removePrefix("```").removeSuffix("```").trim())}.getOrNull()?.let{entry.put("analysis",it)};if(v.optString("kind")=="video_observation"&&VideoAnalysis.isUnchangedObservation(entry.optJSONObject("analysis")))continue;out.put(entry)
   if(out.length()>=limit){more=rows.moveToNext();break}
  }}
  return JSONObject().put("records",out).put("before",cursor).put("has_more",more)
 }
 fun frame(b:JSONObject):JSONObject{
  val owner=b.optString("owner_node_id",node.id);if(owner!=node.id){val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==owner&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?:throw Exception("截图来源终端离线");return node.http(peer.getString("url")+"/resource",JSONObject().put("capability","monitor.frame").put("payload",JSONObject(b.toString()).put("owner_node_id",owner)),node.key())}
  val key=b.getString("event_key");require(key.startsWith("events/")&&key.length<300);val event=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")?:throw Exception("分析记录不存在");require(event.optString("kind")=="video_observation");val index=b.optInt("index",0);val frames=event.optJSONArray("frames");val name=if(frames!=null&&frames.length()>0){require(index in 0 until frames.length());frames.getJSONObject(index).getString("file")}else event.getString("image")
  return node.evidence.frame(JSONObject().put("file",name).put("source_device_id",event.getString("camera"))).put("event_key",key)
 }
 fun tasks()=JSONObject().put("rules",node.rules.list()).put("attention",node.store.prefix("config/attention/")).put("attentionRuntime",node.store.prefix("runtime/attention/")).put("video",node.store.get("config/video")?.optJSONObject("value")?:JSONObject()).put("sources",node.terminals.list()).put("now",System.currentTimeMillis())
 fun removeRule(b:JSONObject):JSONObject{val id=b.getString("id");require(id.matches(Regex("[A-Za-z0-9_-]{1,100}")));for(still in listOf(false,true))if(node.rules.operation(id,still)!=null)node.route("put",JSONObject().put("key",node.rules.key(id,still)).put("deleted",true));return JSONObject().put("removed",true)}
}
