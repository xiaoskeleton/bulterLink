package com.xiaoyun.mesh
import org.json.*
import java.time.Instant
import java.util.UUID

/** Readable views retain the original evidence and never interpret model promises as execution. */
class HouseholdRecords(val node:MeshNode){
 private fun write(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
 fun audit(path:String,b:JSONObject,receipt:JSONObject){if(!(path=="miio"&&b.optString("method") in listOf("set_properties","action")||path=="ha"&&b.optString("path").startsWith("services/")))return;write("operations/"+Instant.now()+"/"+UUID.randomUUID(),JSONObject().put("kind","ui_operation").put("at",Instant.now().toString()).put("actor","终端用户").put("input_device",node.id).put("tool",if(path=="ha")"device_service"else"miio_request").put("arguments",JSONObject(b.toString())).put("receipt",receipt))}
 private fun target(args:JSONObject):String=args.optString("did").ifBlank{args.optString("entity_id")}.ifBlank{args.optJSONObject("body")?.optString("entity_id").orEmpty()}.ifBlank{args.optString("device")}.ifBlank{args.optString("target")}
 private fun describe(tool:String,args:JSONObject):String{val enabled=when{args.has("enabled")->args.optBoolean("enabled");args.has("value")&&args.opt("value") is Boolean->args.optBoolean("value");else->null};return when(tool){"set_device_power"->if(enabled==true)"打开设备"else if(enabled==false)"关闭设备"else"设置电源";"device_service"->{val s=args.optString("service").ifBlank{args.optString("path").substringAfterLast('/')};mapOf("turn_on" to "打开设备","turn_off" to "关闭设备","volume_set" to "调整音量","set_temperature" to "调整温度","open_cover" to "打开窗帘","close_cover" to "关闭窗帘")[s]?:"执行设备操作"};"miio_request"->{val p=args.optJSONArray("params")?.optJSONObject(0);if(args.optString("method")=="action")"执行设备动作"else if(p?.opt("value") is Boolean)if(p.optBoolean("value"))"开启设备功能"else"关闭设备功能"else"调整设备设置"};"set_device_property"->if(enabled!=null)if(enabled)"开启设备功能"else"关闭设备功能"else"调整设备设置为 "+args.opt("value");"run_device_action"->"执行设备动作";else->"执行监控规则"}}
 private fun outcome(r:JSONObject):String{if(r.has("error"))return "失败："+r.optString("error");if(r.optString("status") in listOf("rejected","failed"))return "未执行："+r.optString("reason");val result=r.optJSONArray("result");if(result!=null){for(i in 0 until result.length()){val item=result.optJSONObject(i)?:continue;if(item.has("code")&&item.optInt("code")!=0)return "设备拒绝："+item.optInt("code")};return if(result.length()>0)"设备已受理"else"无执行回执"};if(r.has("code")&&r.optInt("code")!=0)return "设备拒绝："+r.optInt("code");return if(r.length()==0)"结果待确认"else"操作已返回"}
 fun operations(b:JSONObject):JSONObject{val offset=b.optInt("offset").coerceAtLeast(0);val limit=b.optInt("limit",40).coerceIn(1,100);val filters=b.optJSONObject("filters")?:JSONObject();val names=HashMap<String,String>();val inventory=node.xiaomi.listInventory();for(i in 0 until inventory.length()){val d=inventory.getJSONObject(i);names[d.optString("did")]=d.optString("name")};val local=node.miio.list();for(i in 0 until local.length()){val d=local.getJSONObject(i);names[d.optString("did")]=d.optString("name")};val terminals=node.terminals.list();for(i in 0 until terminals.length()){val t=terminals.getJSONObject(i);names[t.optString("id")]=listOf(t.optString("room"),t.optString("name")).filter{it.isNotBlank()}.joinToString(" · ").ifBlank{"家庭终端"}};val out=JSONArray();var scanned=0;var exhausted=true
  node.store.db.rawQuery("SELECT json FROM history_operations ORDER BY clock DESC LIMIT 2000 OFFSET ?",arrayOf(offset.toString())).use{c->while(c.moveToNext()){scanned++;val op=JSONObject(c.getString(0));val v=op.optJSONObject("value")?:continue;val tool=v.optString("tool");if(v.optString("kind")!="rule_execution"&&!(tool in listOf("set_device_power","set_device_property","run_device_action","device_service")||tool=="miio_request"&&v.optJSONObject("arguments")?.optString("method") in listOf("set_properties","action")))continue
   val turn=v.optString("turn_id");var dialogue:JSONObject?=null;if(!v.has("speaker")&&turn.isNotBlank())node.store.db.rawQuery("SELECT json FROM history_dialogues WHERE turn=? LIMIT 1",arrayOf(turn)).use{c->if(c.moveToFirst())dialogue=JSONObject(c.getString(0)).optJSONObject("value")};val args=v.optJSONObject("arguments")?:v.optJSONObject("action")?:JSONObject();val receipt=v.optJSONObject("receipt")?:JSONObject();val device=target(args);val input=v.optString("input_device").ifBlank{v.optString("camera")}.ifBlank{dialogue?.optString("input_device").orEmpty()}.ifBlank{op.optString("node")};val actor=v.optString("actor").ifBlank{v.optJSONObject("speaker")?.optString("name").orEmpty()}.ifBlank{dialogue?.optJSONObject("speaker")?.optString("name").orEmpty()}.ifBlank{if(v.optString("kind")=="rule_execution")"监控规则"else"未知用户"};val row=JSONObject().put("id",op.getString("key")).put("at",v.optString("at").ifBlank{v.optString("timestamp")}.ifBlank{Instant.now().toString()}).put("actor",actor).put("input",names[input]?:input.ifBlank{"来源未知"}).put("device_id",device).put("device",names[device]?:device.ifBlank{"规则目标"}).put("event",if(v.optString("kind")=="rule_execution")v.optString("rule_name","自动监控")else if(v.optString("kind")=="ui_operation")"界面操作"else"助手执行").put("content",describe(tool,args)).put("result",outcome(receipt)).put("request",v.optString("request").ifBlank{dialogue?.optString("user").orEmpty()}).put("evidence",op.getString("key"));if(filters.keys().asSequence().any{if(it=="device_id")row.optString(it)!=filters.optString(it) else !row.optString(it).contains(filters.optString(it),true)})continue;out.put(row);if(out.length()>=limit){exhausted=false;break}}};if(scanned==2000)exhausted=false;return JSONObject().put("records",out).put("history_index",node.store.history.status()).put("next_offset",offset+scanned).put("has_more",!exhausted)
 }
 fun publish(b:JSONObject):JSONObject{val title=b.getString("title").trim();val summary=b.getString("summary").trim();require(title.length in 1..100&&summary.length in 1..2000);val sources=b.getJSONArray("sources");require(sources.length() in 1..30);for(i in 0 until sources.length()){val k=sources.getString(i);require((k.startsWith("events/")||k.startsWith("dialogue/")||k.startsWith("operations/"))&&node.store.get(k)?.optBoolean("deleted")==false){"生活事件必须关联已有原始证据"}};val at=java.time.OffsetDateTime.parse(b.getString("at")).toInstant().toString();val id=b.optString("id").ifBlank{UUID.nameUUIDFromBytes((sources.toString()+title).toByteArray()).toString()};require(id.matches(Regex("[a-zA-Z0-9_-]{1,100}")));val record=JSONObject().put("id",id).put("title",title).put("summary",summary).put("at",at).put("people",b.optJSONArray("people")?:JSONArray()).put("room",b.optString("room")).put("sources",sources).put("curated_by","archive-agent");write("life-events/$id",record);return JSONObject().put("saved",true).put("id",id)}
 @Synchronized fun errorUnread(markRead:Boolean):JSONObject{
  val epoch=node.store.get("records/error-reset")?.optJSONObject("value")?.optString("epoch").orEmpty()
  val stem="records/error-read/"
  var through=""
  node.store.db.rawQuery("SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<?",arrayOf(stem,"records/error-read0")).use{cursor->
   while(cursor.moveToNext()){
    val record=JSONObject(cursor.getString(0)).optJSONObject("value")?:continue
    if(record.optString("epoch")!=epoch)continue
    val seen=record.optString("through")
    if(seen>through)through=seen
   }
  }
  val index=node.store.history
  if(markRead&&index.ready){
   val latest=index.newestErrorClock()
   if(latest>through){write(stem+node.id,JSONObject().put("through",latest).put("epoch",epoch));through=latest}
  }
  return JSONObject().put("unread",index.unreadErrors(through)).put("index_ready",index.ready)
 }
 fun life(b:JSONObject):JSONObject{
  val limit=b.optInt("limit",40).coerceIn(1,100)
  val offset=b.optInt("offset").coerceAtLeast(0)
  val importance=b.optString("importance")
  val out=JSONArray()
  val sql="SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>='life-events/' AND k<'life-events0' ORDER BY clock DESC,k DESC"
  val unfiltered=importance.isBlank()
  val args=if(unfiltered)arrayOf((limit+1).toString(),offset.toString())else emptyArray()
  var skipped=0
  node.store.db.rawQuery(sql+(if(unfiltered)" LIMIT ? OFFSET ?"else ""),args).use{cursor->
   while(out.length()<=limit&&cursor.moveToNext()){
    val row=JSONObject(cursor.getString(0)).getJSONObject("value")
    if(!unfiltered){
     val rating=row.optString("importance").takeIf{it in setOf("low","normal","high")}?: "unrated"
     if(rating!=importance||skipped++<offset)continue
    }
    out.put(row)
   }
  }
  val more=out.length()>limit
  if(more)out.remove(out.length()-1)
  return JSONObject().put("records",out).put("has_more",more).put("next_offset",offset+out.length())
 }
}
