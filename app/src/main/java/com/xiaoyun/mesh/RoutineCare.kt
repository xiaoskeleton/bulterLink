package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset
import java.security.MessageDigest

class RoutineCare(private val node:MeshNode,private val clock:()->Long=System::currentTimeMillis){
 private val dayMs=86400000L
 private val tz=ZoneOffset.ofHours(8)
 private fun day(at:Long)=Instant.ofEpochMilli(at).atOffset(tz).toLocalDate().toString()
 private fun midnight(date:String)=HouseholdTime.utc(date+"T00:00:00+08:00")
 private fun value(key:String)=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
 private fun put(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
 private fun hash(text:String)=MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString(""){"%02x".format(it)}
 private fun profile(id:String)=if(id.matches(Regex("[A-Za-z0-9_-]{1,80}")))value("people/$id/profile")?.takeUnless{it.optString("status") in setOf("observed","merged","removed")}else null
 private fun level(id:String)=value("people/$id/care")?.optString("level")?:"necessary"
 fun observe(current:JSONObject,previous:JSONObject){
  val id=current.optString("member_id");val at=current.optLong("observed_ms");val now=clock()
  val profile=profile(id)
  val room=current.optString("room_id");val previousRoom=previous.optString("room_id")
  if(profile?.optString("kind")!="person"||profile.optString("name")!=current.optString("name")||room.isBlank()||previousRoom.isBlank()||at>now+60000||now-at>dayMs)return
  val bucket=Instant.ofEpochMilli(at).atOffset(tz).hour/3
  val today=day(at);val cutoff=day(at-20*dayMs)
  val key="life/routines/$id/"+hash("$previousRoom:$bucket").take(20)
  val list=value(key)?.optJSONArray("days")?:JSONArray()
  val history=(0 until list.length()).mapNotNull{list.optJSONObject(it)}.filter{it.optString("day") in cutoff..day(now+60000)}.takeLast(126)
  val todayRows=history.filter{it.optString("day")==today}
  if(todayRows.size>=6||todayRows.any{it.optString("room_id")==room})return
  val priorByDayRoom=history.filter{it.optString("day")<today}.associateByTo(linkedMapOf()){it.optString("day") to it.optString("room_id")}
  val synced=node.store.eventDb.journeyHistory(id,midnight(cutoff),midnight(today))
  for(row in synced){
   val seenAt=runCatching{HouseholdTime.instant(row.getString("at"))}.getOrNull()?:continue
   val destination=row.optString("room_id")
   if(row.optString("previous_room_id")!=previousRoom||destination.isBlank()||seenAt.atOffset(tz).hour/3!=bucket)continue
   val endEvidence=row.optJSONObject("evidence");val startEvidence=row.optJSONObject("first_evidence")
   if(endEvidence?.optString("event_key").isNullOrBlank()||startEvidence?.optString("event_key").isNullOrBlank())continue
   val date=day(seenAt.toEpochMilli())
   priorByDayRoom.putIfAbsent(date to destination,JSONObject().put("day",date).put("room_id",destination).put("evidence",endEvidence).put("start_evidence",startEvidence))
  }
  val prior=priorByDayRoom.values.sortedBy{it.optString("day")}
  val distinctDays=prior.map{it.optString("day")}.toSet().size
  val counts=prior.groupBy{it.optString("room_id")}.mapValues{(_,rows)->rows.map{it.optString("day")}.toSet().size}
  val usual=counts.maxByOrNull{it.value}
  val other=prior.lastOrNull{it.optString("room_id")==room&&it.optString("day")>=day(at-7*dayMs)}
  val evidence=current.optJSONObject("evidence")
  val days=(history+JSONObject().put("day",today).put("room_id",room).put("evidence",evidence).put("start_evidence",previous.optJSONObject("evidence"))).takeLast(126)
  put(key,JSONObject().put("days",JSONArray(days)))
  val level=level(id)
  if(level=="necessary"||usual==null||usual.key==room||usual.value<5||usual.value.toDouble()/distinctDays<.75||other==null||(counts[room]?:0).toDouble()/distinctDays>=.75)return
  val pattern=hash("$previousRoom:$bucket:$room").take(20)
  val feedback=value("life/care-feedback/$id/$pattern")
  if(feedback!=null&&now-feedback.optLong("at")<30*dayMs)return
  val pendingKey="life/care-question/$id";val old=value(pendingKey)
  val cadence=(if(level=="frequent")1 else 3)*dayMs
  if(old!=null&&((old.optString("status")=="pending"&&old.optLong("expires_ms")>now)||now-old.optLong("asked_ms",old.optLong("created_ms")).let{if(it==0L)old.optLong("created_ms")else it}<cadence))return
  val from=previous.optString("room");val to=current.optString("room")
  if(from.isBlank()||to.isBlank())return
  put(pendingKey,JSONObject().put("id",hash("$id:$key:$today:$room").take(24)).put("member_id",id).put("pattern",pattern).put("text","最近有两天，我先在"+from+"见到你，后来又在"+to+"见到你。你最近常这样走吗？")
   .put("status","pending").put("created_ms",now).put("expires_ms",now+3*dayMs).put("evidence",evidence).put("previous_evidence",other.optJSONObject("evidence")).put("route_start_evidence",previous.optJSONObject("evidence")).put("previous_route_start_evidence",other.optJSONObject("start_evidence")).put("from_room",from).put("to_room",to))
 }
 fun pending(id:String):JSONObject?{
  if(profile(id)?.optString("kind")!="person"||level(id)=="necessary")return null
  return value("life/care-question/$id")?.takeIf{it.optString("status")=="pending"&&it.optLong("expires_ms")>clock()}
 }
 private fun currentSpeaker(speaker:JSONObject):JSONObject?{
  val utterances=speaker.optJSONArray("utterances")?:return speaker
  if(utterances.length()!=1)return null
  val row=utterances.optJSONObject(0)?:return null
  val actual=row.optJSONObject("speaker")?:return null
  if(row.optBoolean("overlap")||actual.optString("identity_basis").contains("非重新确认身份"))return null
  return actual
 }
 fun speak(group:JSONObject,input:String,session:String="",arrival:Boolean=false):String{
  val speaker=currentSpeaker(group)?:return ""
  val id=speaker.optString("member_id");val profile=profile(id)
  if(profile?.optString("kind")!="person"||speaker.optString("name")!=profile.optString("name")||(speaker.optJSONArray("utterances")?.length()?:0)>1||!arrival&&session.isBlank())return ""
  val candidate=pending(id)?:return ""
  val key="life/care-question/$id"
  val members=node.prefs.getStringSet("members",setOf(node.id)).orEmpty()+node.id
  val live=node.peers.values.filter{it.optBoolean("trusted")&&it.optString("id") in members&&System.currentTimeMillis()-it.optLong("seenAt")<8000}.map{it.optString("id")}.toSet()+node.id
  if(live.size<members.size/2+1)return ""
  val questionId=candidate.getString("id")
  var local:JSONObject?=null
  val receipt=node.ledger.execute("care-question:$questionId",JSONObject().put("kind","routine_care").put("question_id",questionId)){
   val row=pending(id)?.takeIf{it.optString("id")==questionId}?:return@execute JSONObject().put("claimed",false)
   local=JSONObject(row.toString()).put("status","asked").put("asked_ms",clock()).put("channel",if(arrival)"arrival"else "conversation").put("session",session)
   put(key,local!!)
   JSONObject().put("claimed",true)
  }
  if(receipt.optBoolean("deduplicated"))return ""
  val claimed=local?:return ""
  try{
   val body=JSONObject().put("text",(if(arrival)"欢迎回来。"else "对了，")+claimed.getString("text")+(if(arrival)"想确认时，叫我一声，说这条路线是常走的，或者这条路线只是偶尔。"else "")).put("_input_device",input).put("_conversation",session)
    .put("_reason","根据不同日期的机位观察，请本人确认路线变化").put("_task",JSONObject().put("type","care_question").put("id",claimed.optString("id")))
   val job=node.route("speak",body).optString("job_id")
   require(job.isNotBlank()){"关怀播报未入队"}
   return job
  }catch(error:Exception){
   if(value(key)?.optString("status")=="asked")put(key,claimed.put("status","delivery_failed").put("session",""))
   throw error
  }
 }
 fun answer(id:String,response:String,question:String="",session:String="",channel:String="screen"):JSONObject{
  val profile=profile(id)?:error("找不到家庭成员")
  val key="life/care-question/$id";val row=value(key);val now=clock()
  val denied=JSONObject().put("accepted",false)
  if(row==null||row.optLong("expires_ms")<=now||row.optString("status") !in setOf("pending","asked")||question.isNotBlank()&&row.optString("id")!=question)return denied
  if(channel=="voice"&&(row.optString("status")!="asked"||row.optString("session")!=session||session.isBlank()||now-row.optLong("asked_ms")>90000))return denied
  if(channel=="arrival"&&(row.optString("status")!="asked"||row.optString("channel")!="arrival"||now-row.optLong("asked_ms")>120000))return denied
  if(channel=="screen"&&row.optString("status")=="asked")return denied
  require(response in setOf("confirmed","denied","dismissed")){"无效的确认选项"}
  put(key,JSONObject(row.toString()).put("status",response).put("answered_ms",now).put("answered_via",channel))
  row.optString("pattern").takeIf{it.isNotBlank()}?.let{put("life/care-feedback/$id/$it",JSONObject().put("status",response).put("at",now))}
  if(response!="dismissed")node.record("resident_note",JSONObject().put("speaker",JSONObject().put("member_id",id).put("name",profile.optString("name")))
   .put("note",(if(channel!="screen")"本人语音确认："else "终端资料确认：")+"近期从"+row.optString("from_room")+"到"+row.optString("to_room")+(if(response=="confirmed")"是常见路线。"else "的观察不能归纳为近期常走路线。"))
   .put("evidence",row.optJSONObject("evidence")).put("previous_evidence",row.optJSONObject("previous_evidence")).put("route_start_evidence",row.optJSONObject("route_start_evidence")).put("previous_route_start_evidence",row.optJSONObject("previous_route_start_evidence")))
  return JSONObject().put("accepted",true)
 }
 fun voiceAnswer(group:JSONObject,text:String,session:String):Boolean{
  val speaker=currentSpeaker(group)?:return false
  val id=speaker.optString("member_id")
  if((speaker.optJSONArray("utterances")?.length()?:0)>1||id.isBlank()||profile(id)?.optString("name")!=speaker.optString("name"))return false
  var normalized=(group.optJSONArray("utterances")?.optJSONObject(0)?.optString("text")?:text).trim().replace(Regex("[。！!，,？?、\\s]"),"")
  val keyword=node.wakeKeyword()
  val addressed=normalized.startsWith(keyword)||normalized.endsWith(keyword)
  normalized=if(normalized.startsWith(keyword))normalized.removePrefix(keyword)else normalized.removeSuffix(keyword)
  val arrival=when(normalized){"这条路线是常走的"->"confirmed";"这条路线只是偶尔"->"denied";else->""}
  if(addressed&&arrival.isNotBlank()&&answer(id,arrival,channel="arrival").optBoolean("accepted"))return true
  val response=when(normalized){
   "是","是的","对","对的","没错","这条路线是常走的"->"confirmed"
   "不是","不对","只是偶尔","偶尔","这条路线只是偶尔"->"denied"
   else->return false
  }
  return answer(id,response,session=session,channel="voice").optBoolean("accepted")
 }
}
