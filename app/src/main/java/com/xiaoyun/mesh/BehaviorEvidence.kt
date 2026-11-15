package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset

object BehaviorEvidence {
 private val zone=ZoneOffset.ofHours(8)
 private data class Row(val event:JSONObject,val time:Long,val label:String){
  val phase get()=event.optString("phase")
  val id get()=event.optString("activity_id")
  val key get()=event.optString("source_key")
  val day get()=Instant.ofEpochMilli(time).atOffset(zone).toLocalDate().toString()
  val minute get()=Instant.ofEpochMilli(time).atOffset(zone).toLocalTime().toSecondOfDay()/60
  fun reference()=JSONObject().put("ref",key).put("at",event.optString("at")).put("room",event.optString("room"))
 }
 private data class Interval(val start:Row,val end:Row)
 private data class Window(val count:Int,val start:Int,val end:Int,val rows:List<Row>)
 private data class PairEvidence(val activities:List<String>,val days:MutableMap<String,JSONObject> = linkedMapOf(),var pending:Boolean=false)
 private fun hhmm(value:Int)="%02d:%02d".format(java.util.Locale.ROOT,(value%1440)/60,value%60)
 private fun samples(rows:List<Row>)=JSONArray(rows.associateBy{it.day}.values.sortedByDescending{it.time}.take(3).map{it.reference()})
 fun contextSamples(rows:List<JSONObject>,seed:Set<String>):JSONArray{
  val valid=rows.mapNotNull{e->
   val label=BehaviorSequences.label(e)
   if(!e.optBoolean("verified_member")||!(e.optDouble("confidence")>=.9)||label.isBlank())null
   else runCatching{Row(e,Instant.parse(e.getString("at")).toEpochMilli(),label)}.getOrNull()
  }
  fun partners(row:Row):List<JSONObject>{
   val list=row.event.optJSONArray("co_participants")?:return emptyList()
   return (0 until minOf(4,list.length())).mapNotNull{list.optJSONObject(it)}
  }
  val current=valid.filter{it.key in seed}
  val labels=current.map{it.label}.toSet()
  val people=current.flatMap(::partners).map{it.optString("member_id")}.toSet()
  fun relevance(row:Row)=(if(row.label in labels)1 else 0)+(if(partners(row).any{it.optString("member_id") in people})1 else 0)
  val out=JSONArray();val distinct=HashSet<String>();val groups=LinkedHashMap<String,MutableList<JSONObject>>()
  for(row in valid.filter{it.event.optString("activity_context").isNotBlank()||partners(it).isNotEmpty()}
   .sortedWith(compareByDescending<Row>{it.key in seed}.thenByDescending{relevance(it)}.thenByDescending{it.time})){
   val companions=partners(row)
   val group=JSONArray().put(row.day).put(row.label).put(JSONArray(companions.map{it.optString("member_id")}.sorted())).toString()
   val signature=JSONArray().put(group).put(row.event.optString("room")).put(row.event.optString("activity_context")).toString()
   if(!distinct.add(signature))continue
   groups.getOrPut(group){mutableListOf()}.add(row.reference().put("activity",row.label).put("phase",row.phase).put("context",row.event.optString("activity_context")).put("co_participants",JSONArray(companions)))
  }
  // Give observations from different dates and groups space before including same-day variants.
  var round=0
  while(out.length()<6){
   val before=out.length()
   for(samples in groups.values){
    samples.getOrNull(round)?.let{out.put(it)}
    if(out.length()==6)break
   }
   if(out.length()==before)break
   round++
  }
  return out
 }
 fun summarize(rows:List<JSONObject>,seed:Set<String>):JSONObject {
  val valid=rows.mapNotNull{e->
   val label=BehaviorSequences.label(e)
   if(!e.optBoolean("verified_member")||!(e.optDouble("confidence")>=.9)||label.isBlank())null
   else runCatching{Row(e,Instant.parse(e.getString("at")).toEpochMilli(),label)}.getOrNull()
  }.sortedBy{it.time}
  val starts=valid.filter{it.phase=="start"}
  val ends=valid.filter{it.phase=="end"&&it.id.isNotBlank()}.associateBy{it.id}
  val observed=starts.map{it.day}.toSet().size
  val groups=LinkedHashMap<String,MutableList<Row>>()
  val intervals=ArrayList<Interval>()
  for(row in starts){
   val group=groups.getOrPut(row.label){mutableListOf()}
   if(group.lastOrNull()?.let{row.time-it.time<180000}==true)continue
   group.add(row)
   val end=ends[row.id]
   if(end!=null&&end.label==row.label&&end.time-row.time in 1..14400000)intervals.add(Interval(row,end))
  }
  val frequency=ArrayList<JSONObject>()
  val timing=ArrayList<JSONObject>()
  for((label,group) in groups){
   if(group.none{it.key in seed})continue
   val days=group.map{it.day}.toSet().size
   if(days<3)continue
   frequency.add(JSONObject().put("activity",label).put("observed_days",days).put("person_observed_days",observed)
    .put("observed_episodes",group.size).put("samples",samples(group)))
   val sorted=group.sortedBy{it.minute}.map{it.minute to it}
   val ring=sorted+sorted.map{(minute,row)->minute+1440 to row}
   var best:Window?=null
   for(i in sorted.indices){
    val start=ring[i].first
    val selected=ring.subList(i,i+sorted.size).takeWhile{it.first-start<=90}
    val end=selected.last().first
    val selectedRows=selected.map{it.second}
    val count=selectedRows.map{it.day}.toSet().size
    val old=best
    if(old==null||count>old.count||count==old.count&&end-start<old.end-old.start)best=Window(count,start,end,selectedRows)
   }
   best?.takeIf{it.count>=3&&it.count.toDouble()/days>=.6}?.let{
    timing.add(JSONObject().put("activity",label).put("window_local",JSONArray(listOf(hhmm(it.start),hhmm(it.end)))).put("wraps_midnight",it.end>=1440)
     .put("observed_days",it.count).put("activity_observed_days",days).put("samples",samples(it.rows)))
   }
  }
  val pairs=LinkedHashMap<List<String>,PairEvidence>()
  for(i in intervals.indices)for(j in i+1 until intervals.size){
   val a=intervals[i];val b=intervals[j]
   if(b.start.time>=a.end.time)break
   if(a.start.label==b.start.label||minOf(a.end.time,b.end.time)-b.start.time<20000)continue
   val activities=listOf(a.start.label,b.start.label).sorted()
   val pair=pairs.getOrPut(activities){PairEvidence(activities)}
   val evidence=listOf(a.start,a.end,b.start,b.end)
   val seeded=evidence.any{it.key in seed}
   if(b.start.day !in pair.days||seeded)pair.days[b.start.day]=JSONObject().put("date",b.start.day).put("events",JSONArray(evidence.map{it.reference()}))
   if(seeded)pair.pending=true
  }
  val overlap=pairs.values.filter{it.pending&&it.days.size>=3}.map{
   JSONObject().put("activities",JSONArray(it.activities)).put("observed_days",it.days.size).put("samples",JSONArray(it.days.toSortedMap(reverseOrder()).values.take(3)))
  }
  fun top(items:List<JSONObject>)=JSONArray(items.sortedByDescending{it.optInt("observed_days")}.take(2))
  return JSONObject().put("frequency",top(frequency)).put("timing",top(timing)).put("overlap",top(overlap))
 }
}
