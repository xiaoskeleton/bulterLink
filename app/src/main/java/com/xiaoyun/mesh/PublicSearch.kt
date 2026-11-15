package com.xiaoyun.mesh
import java.net.URLEncoder
import org.json.*
/** One generic web search includes source text; no domain-specific weather handler. */
class PublicSearch(private val reader:(String,Int)->JSONObject={url,time->PublicWeb().read(url,time)},private val cooldowns:MutableMap<String,Long> = unavailable){
 companion object{private val unavailable=java.util.concurrent.ConcurrentHashMap<String,Long>()
  fun blocked(page:JSONObject):Boolean{val text=page.optString("text");val url=page.optString("url");return text.contains("SourceVerifyCode",true)||Regex("(antispider|/captcha|/sorry/)",RegexOption.IGNORE_CASE).containsMatchIn(url)||text.length<4000&&Regex("(百度安全验证|此验证码用于确认|请输入验证码|验证您是真人|verify you are human|unusual traffic|automated (?:queries|requests)|robot check)",RegexOption.IGNORE_CASE).containsMatchIn(text)}
 }
 fun search(query:String,preferred:String?=null,enrich:Boolean=true):JSONObject{
  val q=query.trim();require(q.length in 1..240){"搜索词需为1～240字"};val primary=preferred?:MeshService.node?.store?.get("config/search")?.optJSONObject("value")?.optString("provider","sogou")?:"sogou";val attempts=JSONArray();val deadline=System.currentTimeMillis()+12000;var chosen:JSONObject?=null;var provider="";var url=""
  for(candidate in (listOf(primary,"baidu","bing","brave","sogou")).distinct().filter{it in listOf("sogou","baidu","bing","brave")}){
   val now=System.currentTimeMillis();if((cooldowns[candidate]?:0)>now){attempts.put(JSONObject().put("provider",candidate).put("status","cooldown"));continue};val remaining=(deadline-now).coerceAtMost(6000).toInt();if(remaining<500)break
   val requestUrl=when(candidate){"baidu"->"https://www.baidu.com/s?wd=";"brave"->"https://search.brave.com/search?q=";"bing"->"https://www.bing.com/search?q=";else->"https://www.sogou.com/web?query="}+URLEncoder.encode(q,"UTF-8")
   try{val page=reader(requestUrl,remaining);if(blocked(page)){cooldowns[candidate]=System.currentTimeMillis()+600000;attempts.put(JSONObject().put("provider",candidate).put("status","blocked").put("elapsed_ms",System.currentTimeMillis()-now));continue};cooldowns.remove(candidate);attempts.put(JSONObject().put("provider",candidate).put("status","ok").put("elapsed_ms",System.currentTimeMillis()-now));chosen=page;provider=candidate;url=requestUrl;break}catch(e:Exception){cooldowns[candidate]=System.currentTimeMillis()+30000;attempts.put(JSONObject().put("provider",candidate).put("status","error").put("elapsed_ms",System.currentTimeMillis()-now).put("error",e.message?.take(200)))}
  }
  val page=chosen?:return JSONObject().put("query",q).put("error","公开搜索暂不可用：搜索源被验证拦截或连接失败，未获取可核实资料").put("attempts",attempts).put("results",JSONArray()).put("queried_at",java.time.Instant.now().toString())
  val results=page.optJSONArray("links")?:JSONArray();val enrichDeadline=minOf(deadline,System.currentTimeMillis()+4000);val futures=ArrayList<Pair<JSONObject,java.util.concurrent.Future<JSONObject>>>()
  if(enrich)for(i in 0 until minOf(2,results.length())){val result=results.getJSONObject(i);MeshService.node?.let{node->futures.add(result to node.pool.submit<JSONObject>{reader(result.getString("url"),4000)})}}
  for((result,future)in futures)try{val source=future.get(maxOf(1,enrichDeadline-System.currentTimeMillis()),java.util.concurrent.TimeUnit.MILLISECONDS);if(blocked(source))result.put("page_error","来源正文要求验证，不能作为证据")else result.put("page_text",source.optString("text").take(6500)).put("resolved_url",source.optString("url")).put("retrieved_at",source.optString("retrieved_at"))}catch(e:Exception){future.cancel(true);result.put("page_error",e.cause?.message?:e.message?:"来源正文暂不可读，保留搜索摘要")}
  return JSONObject().put("query",q).put("provider",provider).put("attempts",attempts).put("results",results).put("search_page_text",page.optString("text").take(7000)).put("search_url",url).put("queried_at",java.time.Instant.now().toString()).put("instruction","已附来源正文；核对地点日期，证据足够即回答。结果跑题、正文为空或日期不符时可改写一次关键词；最多两次不同关键词，已有可靠证据立即回答。仍无资料则说明无法核实，不重复相同搜索或虚构数值。验证页已剔除，不是正常资料。")
 }
}
