package com.xiaoyun.mesh
import org.json.*
class ArchiveBatches(val events:EventDatabase,val through:Long,val config:JSONObject){
 companion object{fun view(e:JSONObject):JSONObject{val out=JSONObject();for(k in listOf("at","kind","person","person_id","room","room_id"))out.put(k,e.opt(k));val detail=when(e.optString("kind")){
  "life_journey"->e.optString("previous_at").takeIf{it.isNotBlank()}?.let{"；前一次观察时间=$it"}.orEmpty()
  "life_activity"->if(e.optString("phase")=="end"&&e.optLong("started_ms")>0)"；首次观察时间="+java.time.Instant.ofEpochMilli(e.optLong("started_ms"))else ""
  else->""
 };val sourceText=e.getString("text");val original=(if(e.optString("kind")=="transcript")sourceText.removePrefix("环境转写（不等同于给管家的指令）：")else sourceText)+detail;val text=original.take(if(e.optString("kind")=="scene")500 else 800);out.put("device",e.getString("input_device")).put("text",text).put("ref",e.getString("source_key"));if(text.length<original.length||e.optBoolean("excerpt_truncated"))out.put("excerpt_truncated",true);return out}}
 val window=config.optInt("contextWindowTokens",128000).coerceIn(4096,1000000)
 val budget=minOf(config.optInt("batchInputTokens",96000),config.optInt("targetBatchInputTokens",24000),window-maxOf(2048,config.optInt("reserveTokens",8192))).coerceAtLeast(512)
 private val commitSourceLimit=1024
 private fun packedTokens(events:List<JSONObject>)=(ArchivePack.pack(JSONArray(events)).toString().toByteArray(Charsets.UTF_8).size+1)/2
 private fun fits(events:List<JSONObject>):Boolean{
  val reserve=if(events.any{it.optString("kind")=="life_activity"&&it.optBoolean("verified_member")&&it.optDouble("confidence")>=.9})
   minOf(4000,budget*15/100) else 0
  return packedTokens(events)<=budget-reserve
 }

 private fun fittingPrefix(batch:List<JSONObject>,rows:List<JSONObject>):Int{
  var low=0
  var high=minOf(rows.size,commitSourceLimit-batch.size)
  if(high>0&&fits(batch+rows.take(high)))return high
  if(high>0)high--
  while(low<high){
   val middle=(low+high+1)/2
   if(fits(batch+rows.take(middle)))low=middle else high=middle-1
  }
  return low
 }

 private fun boundedEvent(original:JSONObject):JSONObject{
  val event=JSONObject(original.toString())
  while(!fits(listOf(event))&&event.getString("text").isNotEmpty()){
   val text=event.getString("text")
   event.put("text",text.take(text.length/2)).put("excerpt_truncated",true)
  }
  require(fits(listOf(event))){"单条事件索引超过归档预算，请增大batchInputTokens，原文仍保留"}
  return event
 }

 fun each(limit:Int=Int.MAX_VALUE,consume:(JSONArray,Int)->Unit){
  require(events.ready){"家庭事件索引正在整理，请稍后归档"}
  if(limit<=0)return
  var sent=0
  val batch=mutableListOf<JSONObject>()
  fun emit():Boolean{
   consume(JSONArray(batch),packedTokens(batch))
   sent++
   batch.clear()
   return sent>=limit
  }
  for(scope in listOf("interactions","structured","transcript")){
   var after=""
   while(true){
    var rows=events.pending(through,after,limit=if(scope=="interactions")12 else 128,scope=scope)
    if(rows.isEmpty())break
    after=rows.last().getString("source_key")
    while(rows.isNotEmpty()){
     val count=fittingPrefix(batch,rows)
     if(count==0&&batch.isNotEmpty()){
      if(emit())return
      continue
     }
     if(count==0){
      batch.add(boundedEvent(rows.first()))
      rows=rows.drop(1)
     }else{
      batch.addAll(rows.take(count))
      rows=rows.drop(count)
     }
     if((rows.isNotEmpty()||batch.size==commitSourceLimit)&&emit())return
    }
    if(scope=="interactions"&&batch.isNotEmpty()&&emit())return
   }
   if(scope=="interactions"&&batch.isNotEmpty()&&emit())return
  }
  if(batch.isNotEmpty())emit()
 }
}
