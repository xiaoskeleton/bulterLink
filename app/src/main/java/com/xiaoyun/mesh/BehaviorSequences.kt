package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset

object BehaviorSequences {
 private const val dayMs=86400000L
 private val local=ZoneOffset.ofHours(8)
 private val boundaries=setOf("return_home","exit_home","go_to_bed")
 private fun observedDay(at:Long)=Instant.ofEpochMilli(at).atOffset(local).toLocalDate().toString()
 internal val activityLabels=mapOf("return_home" to "回家","exit_home" to "出门","drink_water" to "喝水","drink" to "喝饮品","bathroom_visit" to "进出卫生间",
  "listen_music" to "听音乐","go_to_bed" to "准备睡觉","leave_bed" to "起床","brush_teeth" to "刷牙",
  "eat_meal" to "吃饭","exercise" to "运动","study" to "学习","watch_tv" to "看电视")
 private data class Action(val type:String,val label:String,val time:Long,val event:JSONObject)
 private data class Occurrence(val json:JSONObject,val seeded:Boolean,val elapsed:Long)
 private data class Pattern(val key:String,val types:List<String>,val labels:List<String>,val days:MutableMap<String,Occurrence> = linkedMapOf(),var pending:Boolean=false)
 private data class Member(val name:String,val refs:MutableSet<String> = HashSet())
 internal fun label(row:JSONObject):String{
  val type=row.optString("activity")
  return activityLabels[type]?:if(type=="other")row.optString("activity_label").trim().take(60)else ""
 }
 private fun qualifies(row:JSONObject)=row.optString("phase") in setOf("start","end","context")&&label(row).isNotBlank()&&row.optBoolean("verified_member")&&row.optDouble("confidence")>=.9

 fun sequences(rows:List<JSONObject>,seed:Set<String>):List<JSONObject>{
  val starts=rows.filter{it.optString("phase")=="start"&&qualifies(it)}.mapNotNull{row->runCatching{
   val activity=row.getString("activity");val name=label(row)
   Action(if(activity=="other")"other:"+name.lowercase(java.util.Locale.ROOT)else activity,name,Instant.parse(row.getString("at")).toEpochMilli(),row)
  }.getOrNull()}.sortedBy{it.time}
  val actions=ArrayList<Action>()
  for(action in starts){
   val last=actions.lastOrNull()
   if(last!=null&&last.type==action.type&&action.time-last.time<180000)continue
   actions.add(action)
  }
  val anchorDays=actions.groupBy{it.type}.mapValues{(_,list)->list.map{observedDay(it.time)}.toSet().size}
  val patterns=LinkedHashMap<String,Pattern>()
  fun add(sequence:List<Action>){
   val types=sequence.map{it.type}
   val elapsed=sequence.last().time-sequence.first().time
   if(elapsed>3600000||types.toSet().size!=types.size||sequence.zipWithNext().any{(a,b)->b.time<=a.time})return
   val key=types.joinToString(">")
   val date=observedDay(sequence.first().time)
   val pattern=patterns.getOrPut(key){Pattern(key,types,sequence.map{it.label})}
   val seeded=sequence.any{it.event.optString("source_key") in seed}
   val old=pattern.days[date]
   if(old==null||seeded&&!old.seeded||seeded==old.seeded&&elapsed<old.elapsed){
    val events=JSONArray(sequence.map{JSONObject().put("ref",it.event.optString("source_key")).put("at",it.event.optString("at")).put("room",it.event.optString("room"))})
    pattern.days[date]=Occurrence(JSONObject().put("date",date).put("minutes",kotlin.math.round(elapsed/60000.0).toInt()).put("events",events),seeded,elapsed)
   }
   if(seeded)pattern.pending=true
  }
  for(i in actions.indices)for(j in i+1..minOf(i+2,actions.lastIndex)){
   if(j==i+2&&actions[i+1].type in boundaries)break
   add(listOf(actions[i],actions[j]))
   if(actions[j].type in boundaries)continue
   val k=j+1
   if(k<actions.size)add(listOf(actions[i],actions[j],actions[k]))
   if(j==i+1&&k+1<actions.size&&actions[k].type !in boundaries)add(listOf(actions[i],actions[j],actions[k+1]))
  }
  val eligible=patterns.values.filter{it.pending&&it.days.size>=3&&it.days.size*2>=anchorDays.getValue(it.types.first())}
  return eligible.filter{p->eligible.none{other->other.types.size>p.types.size&&other.types.first()==p.types.first()&&
   p.days.keys.all{it in other.days}&&p.types.indices.all{it==0||other.types.indexOf(p.types[it])>other.types.indexOf(p.types[it-1])}}}
   .sortedWith(compareByDescending<Pattern>{it.days.size}.thenByDescending{it.types.size}.thenBy{it.key}).take(4)
   .map{JSONObject().put("steps",JSONArray(it.labels)).put("observed_days",it.days.size)
    .put("anchor_observed_days",anchorDays.getValue(it.types.first())).put("samples",JSONArray(it.days.toSortedMap(reverseOrder()).values.take(3).map{sample->sample.json}))}
 }

 fun archive(events:JSONArray,db:EventDatabase,now:Long=System.currentTimeMillis()):JSONObject {
  val members=LinkedHashMap<String,Member>()
  for(i in 0 until events.length()){
   val event=events.getJSONObject(i);val person=event.optString("person_id")
   if(event.optString("kind")!="life_activity"||person.isBlank()||!qualifies(event))continue
   members.getOrPut(person){Member(event.optString("person"))}.refs.add(event.getString("source_key"))
  }
  val sequences=JSONArray();val observations=JSONArray()
  val from=HouseholdTime.utc(Instant.ofEpochMilli(now-21*dayMs).toString())
  for((id,member) in members.entries.take(8)){
   val rows=db.activityHistory(id,from)
   if(sequences.length()<4)for(sequence in sequences(rows,member.refs)){
    sequences.put(sequence.put("person_id",id).put("person",member.name))
    if(sequences.length()>=4)break
   }
   if(observations.length()<2){
    val evidence=BehaviorEvidence.summarize(rows,member.refs).put("context_samples",BehaviorEvidence.contextSamples(rows,member.refs))
    if(listOf("frequency","timing","overlap","context_samples").any{evidence.getJSONArray(it).length()>0})
     observations.put(evidence.put("person_id",id).put("person",member.name))
   }
   if(sequences.length()>=4&&observations.length()>=2)break
  }
  return JSONObject().put("sequences",sequences).put("observations",observations)
 }
}
