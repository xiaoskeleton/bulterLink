package com.xiaoyun.mesh
object VoiceSimilarity{
 fun normalize(text:String,keyword:String="小云")=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFKC).lowercase().replace(keyword.lowercase(),"").replace(Regex("[\\p{P}\\p{Z}\\s]"),"").replace(Regex("帮我|麻烦|请|给我|一下|吧$"),"").take(2000)
 data class Anchor(val text:String,val started:Long)
 fun anchor(rows:org.json.JSONArray?,keyword:String,fallback:String,started:Long):Anchor{if(rows==null||rows.length()==0)return Anchor(fallback,started);val all=(0 until rows.length()).map{rows.getJSONObject(it)};val wake=all.firstOrNull{it.optString("text").contains(keyword)};val selected=if(wake!=null){val voice=wake.optJSONObject("speaker")?.optString("conversation_voice_id").orEmpty();all.filter{it===wake||(voice.isNotBlank()&&it.optJSONObject("speaker")?.optString("conversation_voice_id")==voice)}}else listOf(all.maxByOrNull{normalize(it.optString("text"),keyword).length}!!);var text=selected.joinToString(" "){it.optString("text")};if(normalize(text,keyword).isBlank()){val next=all.drop(all.indexOf(wake)+1).firstOrNull{normalize(it.optString("text"),keyword).isNotBlank()};if(next!=null)text+=" "+next.optString("text")};return Anchor(text,(wake?:selected.first()).optLong("start_ms",started))}
 fun matches(a:String,b:String,threshold:Double=.86):Boolean{
  if(a==b)return true;if(minOf(a.length,b.length)<6)return false
  fun rooms(s:String)=Regex("客厅|餐厅|书房|厨房|卧室|主卧|次卧|卫生间|浴室|阳台").findAll(s).map{it.value}.toList()
  if(rooms(a)!=rooms(b))return false
  fun polarity(s:String)=Regex("不要|别|不|打开|开启|关闭|关掉|停止|调高|调低|增加|减少").findAll(s).joinToString("|"){when(it.value){"打开","开启"->"开";"关闭","关掉"->"关";else->it.value}}
  if(polarity(a)!=polarity(b)||Regex("\\d+").findAll(a).map{it.value}.toList()!=Regex("\\d+").findAll(b).map{it.value}.toList())return false
  val limit=kotlin.math.floor(maxOf(a.length,b.length)*(1-threshold)).toInt();if(kotlin.math.abs(a.length-b.length)>limit)return false
  var row=IntArray(b.length+1){it};for(i in 1..a.length){val next=IntArray(b.length+1);next[0]=i;for(j in 1..b.length)next[j]=minOf(next[j-1]+1,row[j]+1,row[j-1]+if(a[i-1]==b[j-1])0 else 1);row=next};return row[b.length]<=limit
 }
}
