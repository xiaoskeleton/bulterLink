package com.xiaoyun.mesh
import org.json.*
import java.io.File
class EventDatabaseChecks(val node:MeshNode){
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val runId=java.util.UUID.randomUUID().toString();fun context(tag:String)=object:android.content.ContextWrapper(node.app){override fun getDatabasePath(name:String)=File(node.app.filesDir,"events-check172/$runId/$tag/$name").apply{parentFile?.mkdirs()}}
  val a=MeshStore(context("a"));val b=MeshStore(context("b"));var batchCount=0;var count=0
  try{fun put(key:String,value:JSONObject):JSONObject{val o=JSONObject().put("id",java.util.UUID.randomUUID().toString()).put("node","fixture-origin").put("key",key).put("clock",a.clock("fixture-origin")).put("value",value);a.merge(JSONArray().put(o));return o}
   for(i in 0 until 6){put("events/fixture172/$i",JSONObject().put("kind","transcript").put("text","测试家庭资料$i").put("at","2026-11-10T01:00:0${i}Z").put("speaker",JSONObject().put("name","测试人物").put("member_id","fixture-person")));for(j in 0 until 100)put("runtime/noise172/$i/$j",JSONObject().put("technical",true))}
   var cursor=0L;do{val p=a.page(cursor,128);b.merge(p.getJSONArray("ops"));b.merge(p.getJSONArray("ops"));cursor=p.getLong("cursor")}while(p.getBoolean("has_more"))
   val until=System.currentTimeMillis()+15000;while((!a.eventDb.ready||!b.eventDb.ready)&&System.currentTimeMillis()<until)Thread.sleep(20);require(a.eventDb.ready&&b.eventDb.ready)
   val first=b.eventDb.query(JSONObject().put("person","fixture-person").put("limit",2));require(first.getJSONArray("records").length()==2&&first.getBoolean("has_more"));val next=b.eventDb.query(JSONObject().put("person","fixture-person").put("before",first.getString("before")).put("limit",100));require(next.getJSONArray("records").length()==4)
   put("events/zz-structured",JSONObject().put("kind","command_received").put("text","测试明确指令").put("at","2026-11-10T01:01:00Z"))
   ArchiveBatches(a.eventDb,Long.MAX_VALUE,JSONObject()).each{events,tokens->
    batchCount++;count+=events.length();require(tokens<=32000)
    require(events.getJSONObject(0).getString("kind")=="command"&&events.getJSONObject(1).getString("kind")=="transcript")
   };require(batchCount==1&&count==7)
   val key="events/scene-time-upgrade"
   val capture="2026-11-11T15:40:22.511Z";val analyzed="2026-11-11T15:40:26.795Z"
   val op=put(key,JSONObject().put("kind","video_observation").put("timestamp",analyzed).put("at",analyzed)
    .put("ended_ms",java.time.Instant.parse(capture).toEpochMilli())
    .put("analysis",JSONObject().put("changes",JSONArray().put("模拟物品移动"))))
   val row=a.eventDb.query(JSONObject().put("event_id",key)).getJSONArray("records").getJSONObject(0)
   require(row.getString("at")==capture)
   a.db.execSQL("UPDATE family_events SET at=?,payload=? WHERE k=?",arrayOf(analyzed,row.put("at",analyzed).toString(),key))
   a.db.execSQL("DELETE FROM family_event_meta WHERE version=3")
   val upgraded=EventDatabase(a)
   try{
    upgraded.start()
    val deadline=System.currentTimeMillis()+5000
    while(!upgraded.ready&&System.currentTimeMillis()<deadline)Thread.sleep(20)
    val fixed=upgraded.query(JSONObject().put("event_id",key)).getJSONArray("records").getJSONObject(0)
    require(upgraded.ready&&fixed.getString("at")==capture&&fixed.getString("id")==op.getString("id"))
   }finally{upgraded.close()}
  }finally{a.close();b.close()}
  val pipeline=node.store.get("config/pipeline")?.optJSONObject("value")?:JSONObject();val old=mapOf("modelUrl" to node.prefs.getString("modelUrl",null),"modelKey" to node.prefs.getString("modelKey",null),"model" to node.prefs.getString("model",null));val wikiBefore=node.store.db.rawQuery("SELECT COALESCE(MAX(clock),'') FROM kv WHERE k>='wiki/' AND k<'wiki0'",null).use{it.moveToFirst();it.getString(0)}
  try{node.prefs.edit().putString("modelUrl","http://127.0.0.1:18936/v1").putString("modelKey","synthetic-only-172").putString("model","fixture-events-archive").commit();val next=JSONObject(pipeline.toString());val stages=next.optJSONObject("stages")?:JSONObject();stages.put("archive",JSONArray().put(JSONObject().put("kind","self")));next.put("stages",stages);node.household.config(JSONObject().put("key","pipeline").put("value",next));val result=node.agent.run("合成测试，本批没有新增家庭信息，请finish_archive(no_changes=true)，不要写Wiki。","archive");require(result.optBoolean("archive_completed")&&result.optBoolean("ignored")){result.toString()};val wikiAfter=node.store.db.rawQuery("SELECT COALESCE(MAX(clock),'') FROM kv WHERE k>='wiki/' AND k<'wiki0'",null).use{it.moveToFirst();it.getString(0)};require(wikiBefore==wikiAfter)
  }finally{val edit=node.prefs.edit();for((k,v)in old)if(v==null)edit.remove(k)else edit.putString(k,v);edit.commit();node.household.config(JSONObject().put("key","pipeline").put("value",pipeline))}
  return JSONObject().put("passed",true).put("idempotentDatabaseSync",true).put("indexedPersonPagination",true).put("systemPagesDoNotSplitArchive",true).put("structuredEventsFirst",true).put("legacySceneCaptureTimeCorrected",true).put("archiveBatches",batchCount).put("events",count).put("nativeNoChangeReceipt",true).put("noWikiWriteOnNoChange",true).put("cloudCalls",0)
 }
}
