package com.xiaoyun.mesh
import org.json.*
import java.time.Instant
import java.util.UUID
// Archive batches can exceed the bind parameter limit on older Android SQLite builds.
internal fun archiveKeyCondition(keys:List<String>):String =
 if(keys.isEmpty())"0" else keys.joinToString(",", "k IN (", ")"){android.database.DatabaseUtils.sqlEscapeString(it)}

class HouseholdTools(val node:MeshNode){
 fun initializeRegion():JSONObject {
  fun current()=node.store.get("config/household")?.optJSONObject("value")?.optJSONObject("weather_location")?.takeIf{it.optString("name").isNotBlank()}
  current()?.let{return JSONObject().put("location",it)}
  val endpoint=JSONArray("["+node.meshKernel.call("publicIPRegionEndpoint","[]")+"]").getString(0)
  val response=java.net.URL(endpoint).openConnection(java.net.Proxy.NO_PROXY) as java.net.HttpURLConnection
  val result=try {
   response.connectTimeout=4000;response.readTimeout=4500;response.instanceFollowRedirects=false
   if(response.responseCode!=200)return JSONObject()
   val payload=JSONObject(response.inputStream.bufferedReader().use{it.readText()})
   node.meshKernel.call("publicIPRegion",JSONArray().put(payload).toString())
  } finally {response.disconnect()}
  if(result=="null")return JSONObject()
  return synchronized(this){
   current()?.let{return@synchronized JSONObject().put("location",it)}
   val location=JSONObject(result)
   config(JSONObject().put("key","household").put("patch",true)
    .put("value",JSONObject().put("weather_location",location)))
   JSONObject().put("location",location)
  }
 }
 fun entityFilters(b:JSONObject):JSONObject {
  val filters=b.optJSONArray("entities")?:return b
  val clean=JSONArray()
  for(i in 0 until minOf(filters.length(),8)){
   val entity=JSONObject(filters.getJSONObject(i).toString()).apply{remove("_aliases")}
   val id=entity.optString("id")
   if(entity.optString("kind")=="object"&&id.isNotBlank())
    entity.put("_aliases",JSONArray(node.timeline.sceneKnowledge.objectIdentity(id).second))
   clean.put(entity)
  }
  return JSONObject(b.toString()).put("entities",clean)
 }
 fun queryEvents(b:JSONObject,archiveKeys:List<String>?=null):JSONObject{
 val args=entityFilters(JSONObject(b.toString()));if(archiveKeys==null&&args.optString("from").isBlank())args.put("from",Instant.now().minusSeconds(86400).toString());val local=node.store.eventDb.query(args,archiveKeys).put("queried_node",node.id);if(archiveKeys!=null)return local.put("scope","仅本批事件和本轮入选的历史观察");if(b.optBoolean("local_only"))return local
 val records=HashMap<String,JSONObject>();val sources=JSONArray().put(JSONObject().put("node",node.id).put("ok",true).put("index_ready",local.optBoolean("index_ready")).put("has_more",local.optBoolean("has_more")));val own=local.getJSONArray("records");for(i in 0 until own.length()){val e=own.getJSONObject(i);records[e.getString("event_id")]=e}
 val peers=node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}.take(8)
 val jobs=peers.map{p->node.pool.submit<JSONObject>{try{node.http(p.getString("url")+"/command",JSONObject().put("operation","events.query").put("data",JSONObject(args.toString()).put("local_only",true)),node.key()).put("queried_peer",p.getString("id"))}catch(e:Exception){JSONObject().put("queried_peer",p.optString("id")).put("error",e.message)}}}
 for(job in jobs){val result=try{job.get(5,java.util.concurrent.TimeUnit.SECONDS)}catch(e:Exception){job.cancel(true);JSONObject().put("error","在线终端查询暂未返回")};sources.put(JSONObject().put("node",result.optString("queried_peer")).put("ok",!result.has("error")).put("has_more",result.optBoolean("has_more")).put("index_ready",result.optBoolean("index_ready")));if((args.optJSONArray("entities")?.length()?:0)>0&&!result.has("entity_index_ready"))continue;val a=result.optJSONArray("records")?:continue;for(i in 0 until a.length()){val e=a.getJSONObject(i);val old=records[e.getString("event_id")];if(old==null||e.getString("source_clock")>old.getString("source_clock"))records[e.getString("event_id")]=e}}
 val limit=b.optInt("limit",30).coerceIn(1,100);val sorted=records.values.sortedWith(compareByDescending<JSONObject>{it.getString("at")}.thenByDescending{it.getString("source_key")});val selected=sorted.take(limit);val last=selected.lastOrNull();val cursor=if(last==null)""else android.util.Base64.encodeToString(JSONObject().put("at",last.getString("at")).put("key",last.getString("source_key")).toString().toByteArray(),android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING)
 return local.put("records",JSONArray(selected)).put("before",cursor).put("has_more",sorted.size>limit||(0 until sources.length()).any{sources.getJSONObject(it).optBoolean("has_more")}).put("sources",sources).put("scope","本机已同步事件与在线认证终端最新事件；离线终端以最后同步资料为准")
 }
 private fun archiveEventExcerpt(op:JSONObject):JSONObject{
  val compact=node.store.eventDb.compact(op)?:JSONObject()
  val raw=op.optJSONObject("value")?:JSONObject()
  val analysis=raw.optJSONObject("analysis")?:JSONObject()
  val speaker=raw.optJSONObject("speaker")?:JSONObject()
  fun clean(value:String,limit:Int)=value.replace(Regex("[\r\n\t]+")," ").take(limit)
  fun pick(vararg values:String)=values.firstOrNull{it.isNotBlank()}.orEmpty()
  return JSONObject().put("key",op.optString("key")).put("clock",op.optString("clock")).put("value",JSONObject()
   .put("kind",clean(pick(compact.optString("kind"),raw.optString("kind")),60))
   .put("at",clean(pick(compact.optString("at"),raw.optString("at"),raw.optString("timestamp")),40))
   .put("input_device",clean(pick(compact.optString("input_device"),raw.optString("input_device"),raw.optString("camera")),100))
   .put("room",clean(pick(compact.optString("room"),raw.optString("room")),80))
   .put("person",clean(pick(compact.optString("person"),speaker.optString("name")),80))
   .put("text",clean(pick(compact.optString("text"),raw.optString("text"),raw.optString("summary"),analysis.optString("summary"),analysis.optString("caption"),raw.optString("error")),450)))
 }
 fun events(b:JSONObject,archiveKeys:List<String>?=null):JSONObject{
 val prefix=b.optString("prefix","events/");require(prefix in listOf("events/","dialogue/","wiki/","people/"))
 val from=b.optString("from").let{if(it.isBlank())it else HouseholdTime.utc(it)};val to=b.optString("to").let{if(it.isBlank())it else HouseholdTime.utc(it)};val query=b.optString("query");val excerpt=b.optBoolean("_archive_evidence");val limit=b.optInt("limit",40).coerceIn(1,if(excerpt)6 else 100);val out=JSONArray();var cursor=b.optLong("cursor");var bytes=0;var more=false
 val filter=archiveKeys?.let{" AND "+archiveKeyCondition(it)}.orEmpty()
 node.store.db.rawQuery("SELECT seq,json FROM ops WHERE seq>?"+filter+" ORDER BY seq LIMIT 129",arrayOf(cursor.toString())).use{c->var scanned=0;while(c.moveToNext()){if(scanned++>=128){more=true;break};val op=JSONObject(c.getString(1));val key=op.getString("key");val v=op.opt("value");val stamp=if(v is JSONObject)v.optString("timestamp").ifBlank{v.optString("at")}else key.substringAfter('/').substringBefore('/');val raw=v.toString();if(key.startsWith(prefix)&&(from.isBlank()||stamp>=from)&&(to.isBlank()||stamp<=to)&&(query.isBlank()||raw.contains(query,true))){val row=if(excerpt)archiveEventExcerpt(op)else op;val size=if(excerpt)row.toString().length else raw.length;if(out.length()>=limit||bytes+size>50000){more=true;break};out.put(row);bytes+=size};cursor=c.getLong(0)}}
 return JSONObject().put("records",out).put("cursor",cursor).put("has_more",more).apply{if(excerpt)put("view","evidence_excerpt")}
 }
 fun remember(b:JSONObject):JSONObject{
  val member=b.optString("memberId")
  return node.knowledge.confirm(JSONObject().put("kind",if(member.isBlank())"household"else"person").put("id",member.ifBlank{"family"}).put("quote",b.getString("quote")).put("body",b.getString("note")))
 }
 fun correction(b:JSONObject):JSONObject=node.knowledge.confirm(JSONObject().put("title","感知纠错").put("source","perception").put("quote",b.getString("quote"))
  .put("body","适用条件："+b.getString("condition")+"\n修正："+b.getString("correction")))
 fun readConfig(b:JSONObject):JSONObject{val key=b.getString("key");require(key in listOf("voice","video","tts","archive","standby","mesh","pipeline","appearance","inputs","agents","terminal_capture","household","model_runtime","wiki_merge","model_limits","night_mode","wiki","device_cards"));val op=node.store.get("config/$key");return JSONObject().put("key",key).put("value",op?.optJSONObject("value")?:JSONObject()).put("clock",op?.optString("clock").orEmpty())}
 private fun overlay(base:JSONObject,patch:JSONObject):JSONObject{val out=JSONObject(base.toString());for(key in patch.keys()){val value=patch.get(key);if(value==JSONObject.NULL)out.remove(key)else if(value is JSONObject)out.put(key,overlay(out.optJSONObject(key)?:JSONObject(),value))else out.put(key,value)};return out}
 @Synchronized fun config(b:JSONObject):JSONObject{val key=b.getString("key");require(key in listOf("voice","video","tts","archive","standby","mesh","pipeline","appearance","inputs","agents","terminal_capture","household","model_runtime","wiki_merge","model_limits","night_mode","wiki","device_cards"));val base=b.optJSONObject("base")?:node.store.get("config/$key")?.optJSONObject("value")?:JSONObject();var v=if(b.optBoolean("patch"))overlay(base,b.getJSONObject("value"))else b.getJSONObject("value");if(key=="pipeline")v=ModelIdentity.pipeline(v);if(key=="inputs"){val sources=v.getJSONArray("sources");require(sources.length()<=8);val ids=HashSet<String>();for(i in 0 until sources.length()){val source=sources.getJSONObject(i);require(source.getString("id").matches(Regex("[A-Za-z0-9_-]{1,80}"))&&ids.add(source.getString("id"))&&source.getString("id") !in node.prefs.getStringSet("members",setOf(node.id))!!);require(source.optString("videoUrl").isNotBlank()||source.optString("audioUrl").isNotBlank());for(k in listOf("videoUrl","audioUrl")){val value=source.optString(k);if(value.isBlank())continue;val url=java.net.URL(value);require(url.protocol in listOf("http","https")&&url.userInfo==null&&url.query.isNullOrBlank()){ "流地址需为HTTP(S)，账号和令牌请放在私有授权中，不写URL或同步配置" }}}};if(key=="appearance")require(v.optString("palette") in listOf("blue","forest","ivory","stone","espresso")){"不支持的主题配色"};if(key=="pipeline")require(!Regex("[\"](?:apiKey|token|password|modelKey|visionKey)[\"]\\s*:",RegexOption.IGNORE_CASE).containsMatchIn(v.toString())){"模型凭据应在本机私有配置录入，不能同步明文密钥"};if(key=="night_mode"){val nodes=v.getJSONObject("nodes");require(nodes.length()<=128);for(id in nodes.keys()){require(id.matches(Regex("[A-Za-z0-9_-]{1,100}")));node.nightSignals.validate(nodes.getJSONObject(id))}};if(key=="voice"){if(v.has("assistantName"))require(v.getString("assistantName").matches(Regex("[\\p{L}\\p{N}]{1,12}"))){"助手名称请使用1至12个文字或数字"};if(v.has("wakeKeyword"))require(v.getString("wakeKeyword").isNotBlank()&&v.getString("wakeKeyword").length<=32){"唤醒词不能为空，最长32个字符"};require(v.optDouble("maxSeconds",10.0) in 2.0..30.0&&v.optDouble("silenceSeconds",1.0) in .3..3.0&&v.optDouble("silenceSeconds",1.0)<v.optDouble("maxSeconds",10.0));require(v.optDouble("continuationSimilarity",.55) in .35.. .95);require(v.optString("vadEngine","silero") in listOf("silero","rms"));require(v.optDouble("vadThreshold",.5) in .1.. .95)};if(key=="video"){val entries=mutableListOf(v);v.optJSONObject("cameras")?.let{c->for(id in c.keys())c.optJSONObject(id)?.let{entries.add(it)}};for(c in entries){require(c.optDouble("clipSeconds",4.0) in .333..4.0&&c.optDouble("settleSeconds",1.0) in .333..4.0&&c.optDouble("changeThreshold",.02) in .001..1.0){"片段最长4秒，静止断片应在0.333–4秒，变化阈值应在0.001–1"}};require(v.optDouble("storageGB",10.0) in .1..1000.0&&v.optInt("retentionDays",7) in 1..30&&v.optInt("holdSeconds",90) in 0..300);require(v.optInt("intervalSeconds",60) in 4..600);require(v.optDouble("changeThreshold",.02) in .001..1.0)};if(key=="wiki")require(v.optInt("stabilizeSeconds",300) in 10..600){"组网稳定等待需在10至600秒之间"};if(key=="tts")require(v.optDouble("speed",1.0) in .5..2.0&&v.optInt("speaker",0) in 0..173);if(key=="archive")require(v.optInt("intervalMinutes",120) in 30..1440&&v.optInt("contextWindowTokens",128000) in 4096..1000000&&v.optInt("batchInputTokens",96000) in 512..(v.optInt("contextWindowTokens",128000)-v.optInt("reserveTokens",8192))){"归档周期或上下文预算无效，需保留系统工具和输出空间"};return node.configFields.write(key,v,base)}
}
