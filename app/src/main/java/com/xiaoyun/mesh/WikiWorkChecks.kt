package com.xiaoyun.mesh
import org.json.*
object WikiWorkChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  fun wait(index:WikiWorkIndex){val until=System.currentTimeMillis()+5000;while(!index.ready&&System.currentTimeMillis()<until)Thread.sleep(10);require(index.ready){"Wiki typed index rebuild timed out"}}
  wait(node.store.wikiWork);val key="wiki-write-requests/synthetic-compat196";val merge="runtime/wiki-merge/attempts/synthetic-compat196";val day="2099-01-01"
  val before=node.store.wikiWork.pending();val budget=node.store.wikiWork.attempts(day)
  try{
   node.route("put",JSONObject().put("key",key).put("value",JSONObject().put("status","pending")));val pending=node.store.get(key)!!
   require(node.store.wikiWork.pending()==before+1)
   node.route("put",JSONObject().put("key",merge).put("value",JSONObject().put("day",day)))
   require(node.store.wikiWork.attempts(day)==budget+1)
   node.store.db.execSQL("DELETE FROM wiki_work_index");node.store.db.execSQL("DELETE FROM wiki_work_version")
   val rebuilt=WikiWorkIndex(node.store);rebuilt.start();wait(rebuilt)
   require(rebuilt.pending()==before+1&&rebuilt.attempts(day)==budget+1)
   node.route("put",JSONObject().put("key",key).put("value",JSONObject().put("status","done")))
   require(rebuilt.pending()==before)
   rebuilt.accept(pending);require(rebuilt.pending()==before)
   node.route("put",JSONObject().put("key",merge).put("deleted",true));require(rebuilt.attempts(day)==budget)
   val plan=node.store.db.rawQuery("EXPLAIN QUERY PLAN SELECT k FROM wiki_work_index WHERE kind='write' AND status='pending' ORDER BY clock LIMIT 4",null).use{val rows=ArrayList<String>();while(it.moveToNext())rows.add(it.getString(3));rows.joinToString()};require(plan.contains("wiki_work_status"))
   rebuilt.close();return JSONObject().put("typed_queue_index",true).put("incremental_sync",true).put("rebuild_preserves_pending",true).put("stale_replay_ignored",true).put("daily_budget_index",true).put("indexed_query",true).put("model_calls",0)
  }finally{node.route("put",JSONObject().put("key",key).put("deleted",true));node.route("put",JSONObject().put("key",merge).put("deleted",true))}
 }
}
