package com.xiaoyun.mesh
import org.json.*
import java.util.UUID
class HouseholdRules(val node:MeshNode){
 fun key(id:String,stillness:Boolean)=(if(stillness)"stillness-rules/" else "rules/")+id
 fun operation(id:String,stillness:Boolean)=node.store.get(key(id,stillness))?.takeUnless{it.optBoolean("deleted")}
 fun list():JSONObject=node.store.prefix("rules/").apply{
  val watches=node.store.prefix("stillness-rules/")
  for(k in watches.keys())put(k,watches.get(k))
 }
 fun save(b:JSONObject):JSONObject{
  val id=b.optString("id").ifBlank{UUID.randomUUID().toString()};require(id.matches(Regex("[a-zA-Z0-9_-]{1,100}")));require(b.getString("condition").length in 1..2000);require(b.optInt("resetHour",0) in 0..23)
  if(b.has("stillness")&&!b.isNull("stillness"))require(StillnessWatches.validPolicy(b.getJSONObject("stillness"))){"静止追踪时长应为10至1800秒，累计变化阈值应为0.01至10"}
  val action=b.getJSONObject("action");when(action.getString("type")){
   "speak"->require(action.getString("text").length in 1..500)
   "play_audio"->{require(action.getString("intro").length in 1..180);node.timeline.evidence(action)}
   "power"->{require(action.getString("did").isNotBlank());require(action.opt("enabled") is Boolean)}
   "property"->{require(action.getString("did").isNotBlank());require(action.getInt("siid")>0&&action.getInt("piid")>0);require(action.opt("value") is Boolean||action.opt("value") is Number||action.opt("value") is String)}
   "ha"->{require(action.getString("domain").matches(Regex("[a-z_]+")));require(action.getString("service").matches(Regex("[a-z_]+")));require(action.getString("entity_id").contains('.'))}
   else->throw Exception("规则只支持明确的播报、电源、属性或HA动作")
  }
  val rule=JSONObject(b.toString()).put("id",id).put("cooldownSeconds",b.optInt("cooldownSeconds",300).coerceIn(15,86400));val stillness=rule.optJSONObject("stillness")!=null
  if(operation(id,!stillness)!=null)node.route("put",JSONObject().put("key",key(id,!stillness)).put("deleted",true))
  node.route("put",JSONObject().put("key",key(id,stillness)).put("value",rule));return JSONObject().put("saved",true).put("rule",rule)
 }
 private fun bucket(rule:JSONObject)=java.time.LocalDateTime.now(java.time.ZoneId.of("Asia/Shanghai")).minusHours(rule.optInt("resetHour",0).toLong()).toLocalDate().toString()
 fun prompts(camera:String):JSONArray{
  val out=JSONArray();val all=list()
  for(k in all.keys()){
   val rule=all.getJSONObject(k)
   if(!rule.optBoolean("enabled",true)||(rule.optString("camera").isNotBlank()&&rule.optString("camera")!=camera))continue
   val id=rule.getString("id");val daily=rule.optBoolean("oncePerDay");val perPerson=rule.optBoolean("perPerson")
   val prompt=JSONObject().put("id",id).put("condition",rule.getString("condition")).put("per_person",perPerson)
   rule.optJSONObject("stillness")?.let{prompt.put("stillness",it)}
   if(daily){
    val today=bucket(rule)
    if(!perPerson&&node.store.get("rule-runs/$id")?.optJSONObject("value")?.optString("bucket")==today)continue
    if(perPerson){
     val people=node.store.prefix("people/%/profile",200)
     val eligible=people.keys().asSequence().filter{people.optJSONObject(it)?.let{p->p.optString("kind")=="person"&&p.optString("status") !in setOf("observed","merged","removed")}==true}.map{it.split('/')[1]}
      .filter{node.store.get("rule-runs/$id/$it")?.optJSONObject("value")?.optString("bucket")!=today}.toList()
     if(eligible.isEmpty())continue
     prompt.put("eligible_member_ids",JSONArray(eligible))
    }
    prompt.put("once_per_day",true)
   }
   out.put(prompt)
  }
  val tasks=node.scheduled.prompts(camera);for(i in 0 until tasks.length())out.put(tasks.get(i));return out
 }
 private fun execute(action:JSONObject,operation:String):JSONObject=when(action.getString("type")){
  "speak"->node.route("speak",JSONObject().put("text",action.getString("text")))
  "play_audio"->{val media=node.taskMedia.read(JSONObject(action.toString()).put("kind","audio"));node.taskMedia.play(JSONObject(action.toString()).put("media_id",media.getString("media_id")),operation,node.id);JSONObject().put("played",true)}
  "power"->FastDeviceTools(node).call("set_device_power",action,operation)
  "property"->AssistantDeviceTools(node).call("set_device_property",action,operation)
  else->node.route("ha",JSONObject().put("operationId",operation).put("path","services/"+action.getString("domain")+"/"+action.getString("service")).put("body",(action.optJSONObject("data")?:JSONObject()).put("entity_id",action.getString("entity_id"))))
 }
 fun observe(parsed:JSONObject,camera:String,event:String){
  val decisions=parsed.optJSONArray("rule_matches")?:return
  for(i in 0 until decisions.length()){
   val match=decisions.optJSONObject(i)?:continue;if(match.optDouble("confidence") !in .92..1.0)continue
   val id=match.optString("rule_id").ifBlank{match.optString("id")};val ruleOp=operation(id,true)?:operation(id,false)?:continue;val rule=ruleOp.optJSONObject("value")?:continue
   if(!rule.optBoolean("enabled",true)||(rule.optString("camera").isNotBlank()&&rule.optString("camera")!=camera))continue
   val identity=match.optString("member_id")
   if(rule.optJSONObject("stillness")!=null){
    val reviews=parsed.optJSONArray("stillness_review")?:continue
    if(!(0 until reviews.length()).any{reviews.optJSONObject(it)?.let{w->w.optString("rule_id")==id&&
     (w.optString("member_id").isBlank()||w.optString("member_id")==identity)&&
     (w.optString("event_id").isBlank()||node.store.get("life/event-ended/"+w.optString("event_id"))?.takeUnless{it.optBoolean("deleted")}==null)}==true})continue
   }
   val identityProfile=node.store.get("people/$identity/profile")?.optJSONObject("value")
   if(identityProfile?.optString("status") in setOf("observed","merged","removed"))continue
   val member=if(rule.optBoolean("perPerson"))identity else ""
   if(rule.optBoolean("perPerson")&&(member.isBlank()||!member.matches(Regex("[a-zA-Z0-9_-]{1,80}"))||node.store.get("people/$member/profile")==null))continue
   val runKey="rule-runs/$id"+if(member.isBlank())""else"/$member";val localKey="$id:$member"
   val previousMatch=node.prefs.getBoolean("rule.match.$localKey",false);node.prefs.edit().putBoolean("rule.match.$localKey",match.optBoolean("matches")).apply();if(!match.optBoolean("matches"))continue
   val bucket=bucket(rule);if(rule.optJSONObject("stillness")==null&&!rule.optBoolean("oncePerDay")&&rule.optBoolean("edgeTriggered",true)&&previousMatch)continue
   val old=node.store.get(runKey)?.optJSONObject("value");if(rule.optBoolean("oncePerDay")&&old?.optString("bucket")==bucket)continue
   val now=System.currentTimeMillis();if(now-(old?.optLong("at_ms")?:0)<rule.optInt("cooldownSeconds",300)*1000L)continue
   val action=rule.getJSONObject("action")
   val direct=action.optString("type") in setOf("power","property","ha")
   val run=applyRule@{
    val current=operation(id,rule.optJSONObject("stillness")!=null)?:return@applyRule
    if(current.optBoolean("deleted")||current.optString("clock")!=ruleOp.optString("clock")||current.optJSONObject("value")?.optBoolean("enabled",true)!=true)return@applyRule
    val previous=node.store.get(runKey)?.optJSONObject("value");if(now-(previous?.optLong("at_ms")?:0)<rule.optInt("cooldownSeconds",300)*1000L)return@applyRule
    if(rule.optBoolean("oncePerDay")&&previous?.optString("bucket")==bucket)return@applyRule
    val operation="rule:"+java.security.MessageDigest.getInstance("SHA-256").digest("$id:$member:$event".toByteArray()).joinToString(""){"%02x".format(it)}
    val receipt=node.ledger.execute(operation,JSONObject().put("rule_id",id).put("member_id",member).put("event",event),local=direct){
     if(direct)execute(action,"api:$operation") else
      node.deferConversationTask(JSONObject().put("text","已授权家庭规则触发："+rule.optString("name")+"。动作："+action.toString()).put("_input_device",camera).put("_task",JSONObject().put("rule_id",id).put("operation_id",operation).put("action",action).put("evidence",match.optString("evidence"))))?:execute(action,"api:$operation")
    }
    node.route("put",JSONObject().put("key",runKey).put("value",JSONObject().put("at_ms",now).put("bucket",bucket).put("member_id",member).put("event",event).put("receipt",receipt)));node.record("rule_execution",JSONObject().put("rule_name",rule.optString("name","自动监控")).put("action",rule.getJSONObject("action")).put("camera",camera).put("rule_id",id).put("member_id",member).put("evidence",match.optString("evidence")).put("receipt",receipt))
   }
   try{if(direct)run() else node.leases.withLease("rule:$localKey"){run()}}
   catch(e:Exception){node.record("rule_error",JSONObject().put("camera",camera).put("rule_id",id).put("error",e.message))}
  }
 }
}
