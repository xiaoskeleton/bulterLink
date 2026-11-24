package com.xiaoyun.mesh
import org.json.*
class ArchiveEfficiencyFixture(private val current:String,private val older:String){
 var steps=0
 fun model(request:JSONObject):JSONObject{
  steps++
  val tools=request.optJSONArray("tools")?:JSONArray()
  require((0 until tools.length()).none{tools.optJSONObject(it)?.optJSONObject("function")?.optString("name") in setOf("wiki_shell","write_file","read_files")})
  val finish=(0 until tools.length()).map{tools.getJSONObject(it).getJSONObject("function")}.first{it.getString("name")=="finish_archive"}
  require(finish.getJSONObject("parameters").getJSONObject("properties").keys().asSequence().toSet()==setOf("no_changes","summary","records","relationships"))
  val messages=request.getJSONArray("messages")
  val last=messages.optJSONObject(messages.length()-1)
  if(steps in 2..3){
   val rows=JSONObject(last!!.getString("content")).getJSONArray("records")
   val key=if(steps==2)"source_key" else "key"
   require(rows.length()==1&&rows.getJSONObject(0).getString(key)==current&&!rows.toString().contains(older))
  }
  val name=when(steps){1->"query_household_events";2->"read_events";else->"finish_archive"}
  val args=if(steps<=2)JSONObject().put("query","范围测试").put("limit",6) else if(steps==3)JSONObject().put("no_changes",false).put("updates",JSONArray().put(JSONObject().put("path","old.md")))else{
   require((0 until messages.length()).any{messages.getJSONObject(it).optString("role")=="tool"&&messages.getJSONObject(it).optString("content").contains("空批次")})
   fun observation(body:String,key:String)=JSONObject().put("kind","household").put("entity_id","family").put("type","habit")
    .put("title","合成归档重复主题").put("body",body).put("evidence",JSONArray().put(key))
   JSONObject().put("no_changes",true).put("object_merges",JSONArray()).put("updates",JSONArray().put(JSONObject().put("path","old.md")))
    .put("records",JSONArray().put(observation("第一条合成观察","events/synthetic")).put(observation("第二条合成观察","events/synthetic-2")))
  }
  return JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("role","assistant").put("tool_calls",JSONArray().put(JSONObject().put("id","archive199-$steps").put("type","function").put("function",JSONObject().put("name",name).put("arguments",args.toString())))))))
 }
}
object ArchiveEfficiencyChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));var reads=0;val docs=WikiReadMany.read(JSONArray().put("甲").put("乙").put("丙")){p->reads++;JSONObject().put("path",p).put("text","字".repeat(20000)).put("clock","version")}.getJSONArray("documents");require(reads==2&&docs.getJSONObject(1).getString("text").length==16000&&docs.getJSONObject(1).getBoolean("truncated")&&docs.getJSONObject(2).getBoolean("not_loaded"))
  val saved=node.store.get("config/pipeline")?.optJSONObject("value")?:JSONObject();val running=node.running
  try{node.running=true;node.route("configure",JSONObject().put("key","pipeline").put("value",JSONObject().put("stages",JSONObject().put("archive",JSONArray().put(JSONObject().put("kind","self"))))));fun observation(phase:String)=node.record("transcript",JSONObject().put("text","范围测试 $phase"))
  val older=observation("older")
  val current=observation("current")
  val f=ArchiveEfficiencyFixture(current,older);node.testProvider=NativeFixture().also{it.archiveEfficiencyFixture=f};val synthetic=java.util.UUID.randomUUID().toString();val batch=JSONObject().put("batch",synthetic).put("sources",JSONArray().put(JSONObject().put("id",synthetic).put("source_key","events/synthetic").put("source_clock","synthetic")).put(JSONObject().put("id",synthetic+"-2").put("source_key","events/synthetic-2").put("source_clock","synthetic")).put(JSONObject().put("id",synthetic+"-current").put("source_key",current).put("source_clock","synthetic")));val result=node.agent.run("合成归档效率验证，无新资料","archive",archiveBatch=batch);require(result.optBoolean("archive_completed")&&!result.optBoolean("ignored")&&f.steps==4);require(node.store.get("archive/processed/"+synthetic)!=null);val records=node.knowledge.read(JSONObject().put("origin","archive")).getJSONArray("records");require((0 until records.length()).any{val row=records.getJSONObject(it);row.optString("title")=="合成归档重复主题"&&row.optString("body").contains("第一条合成观察")&&row.optString("body").contains("第二条合成观察")&&row.optJSONArray("evidence")?.length()==2});require(node.store.get("runtime/archive-commit")?.optBoolean("deleted")==true);return JSONObject().put("passed",true).put("batch_read",true).put("bounded_bodies",true).put("legacy_payload_rejected",true).put("only_citable_events_supplied",true).put("duplicate_topic_merged",true).put("mock_model_calls",f.steps).put("paid_calls",0).put("archive_completed",true).put("versioned_batch_write",true)}finally{node.testProvider=null;node.running=running;node.route("configure",JSONObject().put("key","pipeline").put("value",saved))}
 }
}
