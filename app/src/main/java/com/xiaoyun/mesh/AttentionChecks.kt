package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import android.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** Native capture/model/storage adapter; plan validation, sampling and decisions live in MeshRules. */
class AttentionChecks(private val node:MeshNode) {
 private data class Buffer(val revision:String,val camera:String,var start:Long,var next:Long,val frames:MutableList<ContinuousCamera.Frame> = mutableListOf(),var latest:ContinuousCamera.Frame?=null)
 private val buffers=ConcurrentHashMap<String,Buffer>()
 private val busy=ConcurrentHashMap.newKeySet<String>()
 private val saving=ConcurrentHashMap<String,String>()
 @Volatile private var foreground=true
 private val retry=ConcurrentHashMap<String,Long>()
 private fun value(k:String)=node.store.get(k)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
 private fun put(k:String,v:JSONObject)=node.route("put",JSONObject().put("key",k).put("value",v))
 private fun core(name:String,vararg args:Any?):String=node.meshKernel.call(name,JSONArray(args.toList()).toString())
 internal fun addUsage(id:String,usage:JSONObject?):JSONObject {val key="runtime/attention/$id";val old=value(key)?:JSONObject();val total=JSONObject(core("attentionUsage",old.optJSONObject("usage"),usage));if(usage!=null)put(key,old.put("usage",total));return total}
 private fun plan(text:String):JSONObject {
  val prompt=org.json.JSONTokener(core("attentionPlanPrompt",text)).nextValue() as String
  val request=JSONObject().put("messages",JSONArray().put(JSONObject().put("role","user").put("content",prompt))).put("max_tokens",1800).put("temperature",0)
  val response=node.modelScheduler.run("model",JSONObject().put("_stage","fast").put("request",request));val raw=response.getJSONArray("choices").getJSONObject(0).getJSONObject("message").getString("content")
  return JSONObject(core("attentionPlan",raw)).put("_usage",response.optJSONObject("usage"))
 }
 private fun capacity(camera:String,id:String){
  val all=node.store.prefix("config/attention/",100)
  val targets=all.keys().asSequence().filter{it!="config/attention/$id"}.mapNotNull{all.optJSONObject(it)}.filter{it.optBoolean("enabled",true)&&it.optLong("expiresAt")>System.currentTimeMillis()}.map{it.optString("camera")}.toSet()+camera
  require(targets.size<=2){"同时最多关注2个机位"}
 }
 fun setForeground(active:Boolean):JSONObject {foreground=active;put("runtime/attention-foreground/"+node.id,JSONObject().put("foreground",active).put("at",System.currentTimeMillis()));return if(active)JSONObject().put("changed",0)else lifecycle(JSONObject().put("action","pause"))}
 fun view(b:JSONObject):JSONObject {
  val row=JSONObject(core("monitorViewer",b.getString("session"),b.getJSONArray("cameras"),node.id,System.currentTimeMillis()))
  put("runtime/monitor-viewers/"+node.id+"/"+b.getString("session"),row);return JSONObject().put("saved",true)
 }
 fun configure(b:JSONObject):JSONObject {
  val id=b.getString("attentionId");val old=value("config/attention/$id")?:throw IllegalArgumentException("关注不存在")
  require(!old.optBoolean("paused")&&old.optBoolean("enabled",true)&&old.optLong("expiresAt")>System.currentTimeMillis()){"关注已结束或暂停"}
  require(b.optString("expected_revision")==old.optString("revision")){"关注已更新，请重新打开高级设置"}
  val p=JSONObject(core("attentionPlan",b.getJSONObject("plan")))
  val creator=b.optString("creator_member_id",old.optString("creator_member_id"))
  if(creator.isNotBlank()){val person=value("people/$creator/profile");require(person?.optString("kind")=="person"&&person.optString("status") !in setOf("observed","removed","merged")){"发起人必须是已建档的家人"}}
  val now=System.currentTimeMillis();val revision=UUID.randomUUID().toString()
  if(p.getInt("durationMinutes")!=old.optJSONObject("plan")?.optInt("durationMinutes"))old.put("expiresAt",now+p.getLong("durationMinutes")*60000)
  old.put("plan",p).put("creator_member_id",creator).put("revision",revision);put("config/attention/$id",old);buffers.remove(id)
  put("runtime/attention/$id",JSONObject().put("revision",revision).put("status","watching").put("usage",value("runtime/attention/$id")?.optJSONObject("usage")).put("next_at",now+p.getLong("intervalSeconds")*1000))
  return JSONObject().put("saved",true).put("configuration",old)
 }
 fun focus():JSONObject {
  val now=System.currentTimeMillis();val all=node.store.prefix("config/attention/",100)
  val tasks=all.keys().asSequence().mapNotNull{k->all.optJSONObject(k)?.let{k.substringAfterLast('/') to it}}.filter{(_,t)->t.optString("camera_terminal",t.optString("camera"))==node.id&&t.optBoolean("enabled",true)&&(t.optBoolean("paused")||t.optLong("expiresAt")>now)}
   .map{(id,t)->JSONObject(t.toString()).put("id",id).put("runtime",value("runtime/attention/$id")?:JSONObject())}.toList()
  return JSONObject().put("terminal",node.id).put("now",now).put("tasks",JSONArray(tasks))
 }
 @Synchronized fun lifecycle(b:JSONObject):JSONObject {
  val now=System.currentTimeMillis();if(b.optString("action")=="resume"){foreground=true;put("runtime/attention-foreground/"+node.id,JSONObject().put("foreground",true).put("at",now))};val tasks=focus().getJSONArray("tasks");var changed=0
  for(i in 0 until tasks.length()){
   val task=tasks.getJSONObject(i);val id=task.getString("id");if(b.optString("attentionId").isNotBlank()&&b.getString("attentionId")!=id)continue
   val raw=core("attentionLifecycle",task,b.getString("action"),now);if(raw=="null")continue
   val next=JSONObject(raw);next.remove("runtime");next.remove("id");val revision=UUID.randomUUID().toString();next.put("revision",revision);put("config/attention/$id",next);buffers.remove(id)
   val runtime=value("runtime/attention/$id")?:JSONObject();runtime.put("revision",revision).put("status",if(next.optBoolean("paused"))"paused" else  if(!next.optBoolean("enabled",true))"stopped" else "watching").put("label","").put("count",0).put("next_at",if(next.optBoolean("paused"))0 else now+next.getJSONObject("plan").getLong("intervalSeconds")*1000)
   put("runtime/attention/$id",runtime);changed++
  }
  return JSONObject().put("changed",changed)
 }
 fun inbox(b:JSONObject,ack:Boolean=false):JSONObject {
  if(ack){val key="attention-delivery/"+b.getString("delivery_id");value(key)?.takeIf{it.optString("target")==node.id}?.let{put(key,it.put("seen",true))};return JSONObject().put("saved",true)}
  val all=node.store.prefix("attention-delivery/",300);val items=all.keys().asSequence().mapNotNull{all.optJSONObject(it)}.filter{it.optString("target")==node.id&&it.has("notification")&&!it.optBoolean("seen")&&System.currentTimeMillis()-it.optLong("at")<3600000}.map{it.getJSONObject("notification")}.take(8).toList()
  return JSONObject().put("notifications",JSONArray(items))
 }
 fun deliver(b:JSONObject):JSONObject {
  val token=b.getString("delivery_id");val text=b.getString("text");val label=b.getString("label");val jpeg=b.getString("jpeg")
  require(token.length in 1..160&&text.length in 1..700&&label.length in 1..12&&jpeg.length<=800000&&jpeg.startsWith("/9j/")&&b.get("speak") is Boolean){"关注通知参数无效"}
  if(b.optString("monitor_terminal")==node.id&&!b.optBoolean("localReminder"))return JSONObject().put("accepted",false).put("excluded",true)
  val key="attention-delivery/$token";value(key)?.let{return JSONObject(it.toString()).put("deduplicated",true)}
  put(key,JSONObject().put("accepted",true).put("status","reserved").put("target",node.id).put("notification",b).put("seen",false).put("at",System.currentTimeMillis()))
  node.publish(JSONObject(b.toString()).put("type","attention_notification"))
  val receipt=JSONObject().put("accepted",true).put("status","delivered").put("at",System.currentTimeMillis()).put("target",node.id)
  if(b.getBoolean("speak"))try{val result=node.route("speak",JSONObject().put("text",text).put("_scheduled_reminder",true).put("_reason","短期关注检查结果通知"));receipt.put("job_id",result.optString("job_id"))}catch(e:Exception){receipt.put("audio_error",e.message)}
  receipt.put("notification",b).put("seen",value(key)?.optBoolean("seen")==true);put(key,receipt);return receipt
 }
 fun save(b:JSONObject):JSONObject {
  val id=b.optString("attentionId").ifBlank{b.optString("id").ifBlank{UUID.randomUUID().toString()}}
  val text=b.optString("text").trim();val camera=b.optString("camera").ifBlank{node.id}
  require(id.matches(Regex("[A-Za-z0-9_-]{1,100}"))&&text.length in 1..2000){"关注要求或ID无效"}
  if(b.has("durationMinutes"))require(b.optDouble("durationMinutes").let{it.isFinite()&&it==it.toInt().toDouble()&&it in 1.0..120.0}){"关注任务最多120分钟"}
  require(camera==node.id||node.externalInputs.source(camera)!=null||node.peers.values.any{it.optString("id")==camera}){"机位不存在"}
  if(camera==node.id)require(node.app.checkSelfPermission(android.Manifest.permission.CAMERA)==android.content.pm.PackageManager.PERMISSION_GRANTED){"当前机位尚无摄像头权限"}
  capacity(camera,id)
  val token=UUID.randomUUID().toString();saving[id]=token
  try {
   val generated=plan(text);val p=JSONObject(core("attentionPlan",generated));require(saving[id]==token){"关注任务已停止或已被更新"};capacity(camera,id)
   val now=System.currentTimeMillis()
   val task=JSONObject().put("camera",camera).put("text",text).put("triggerMode","quick_check").put("plan",p).put("revision",token).put("camera_terminal",node.externalInputs.source(camera)?.let{node.externalInputs.owner(it)}?:camera).put("creator_member_id",b.optString("_creator_member_id")).put("creator_device",b.optString("_creator_device",node.id)).put("createdAt",now).put("active_since",now).put("active_ms",0)
    .put("expiresAt",now+(if(b.has("durationMinutes"))b.getInt("durationMinutes")else p.getInt("durationMinutes"))*60000L).put("enabled",true)
   put("config/attention/$id",task);put("runtime/attention/$id",JSONObject().put("revision",token).put("status","watching").put("usage",addUsage(id,generated.optJSONObject("_usage"))).put("next_at",now+p.getLong("intervalSeconds")*1000));buffers.remove(id)
   if(!foreground&&task.optString("camera_terminal",camera)==node.id)lifecycle(JSONObject().put("action","pause").put("attentionId",id))
   return JSONObject().put("id",id).put("configuration",value("config/attention/$id"))
  } finally {saving.remove(id,token)}
 }
 fun stop(id:String):JSONObject {
  require(id.matches(Regex("[A-Za-z0-9_-]{1,100}")));saving.remove(id);buffers.remove(id)
  value("config/attention/$id")?.let{put("config/attention/$id",it.put("enabled",false).put("expiresAt",System.currentTimeMillis()))}
  return JSONObject().put("stopped",true)
 }
 private fun current(id:String,task:JSONObject):Boolean {
  val live=value("config/attention/$id")?:return false
  return node.running&&value("config/model_runtime")?.optBoolean("paused")!=true&&live.optBoolean("enabled",true)&&!live.optBoolean("paused")&&live.optLong("expiresAt")>System.currentTimeMillis()&&value("runtime/attention-foreground/"+live.optString("camera_terminal",live.optString("camera")))?.optBoolean("foreground",true)!=false&&live.optString("revision")==task.optString("revision")&&live.optString("text")==task.optString("text")
 }
 fun tick(){for(camera in buffers.values.map{it.camera}.distinct())sample(camera,null)}
 @Synchronized fun sample(camera:String,frame:ContinuousCamera.Frame?) {
  if(!node.running||value("config/model_runtime")?.optBoolean("paused")==true)return
  if(!foreground)lifecycle(JSONObject().put("action","pause"))
  val now=System.currentTimeMillis();val all=node.store.prefix("config/attention/",100)
  val active=all.keys().asSequence().mapNotNull{k->all.optJSONObject(k)?.let{k.substringAfterLast('/') to it}}.filter{it.second.optString("camera")==camera&&it.second.optBoolean("enabled",true)&&!it.second.optBoolean("paused")&&it.second.optLong("expiresAt")>now}.toList()
  val ids=active.map{it.first}.toSet();buffers.entries.removeIf{it.value.camera==camera&&it.key !in ids}
  for((id,task)in active){
   if(id in busy)continue
   if(!task.has("plan")){
    if(now<(retry[id]?:0)||!busy.add(id))continue
    val before=node.store.get("config/attention/$id")?.optString("clock")
    node.pool.submit{try{val p=plan(task.getString("text"));if(current(id,task)&&node.store.get("config/attention/$id")?.optString("clock")==before)put("config/attention/$id",task.put("plan",p).put("revision",UUID.randomUUID().toString()).put("triggerMode","quick_check").put("createdAt",System.currentTimeMillis()))}catch(e:Exception){retry[id]=System.currentTimeMillis()+30000;android.util.Log.w("Attention","Plan unavailable",e)}finally{busy.remove(id)}}
    continue
   }
   val p=try{JSONObject(core("attentionPlan",task.getJSONObject("plan")))}catch(e:Exception){continue}
   val revision=task.optString("revision");val old=value("runtime/attention/$id")?:JSONObject()
   var buffer=buffers[id]
   if(buffer==null||buffer.revision!=revision){buffer=Buffer(revision,camera,now,if(old.optString("revision")==revision&&old.optLong("next_at")>now)old.getLong("next_at")else now+p.getLong("intervalSeconds")*1000);buffers[id]=buffer}
   if(frame!=null&&(buffer.latest==null||frame.time>(buffer.latest?.time?:0)))buffer.latest=frame
   val spacing=p.getLong("intervalSeconds")*1000/maxOf(1,p.getInt("frameCount")-1)
   if(frame!=null&&(buffer.frames.isEmpty()||frame.time-buffer.frames.last().time>=spacing))buffer.frames.add(frame)
   while(buffer.frames.size>p.getInt("frameCount"))buffer.frames.removeAt(0)
   if(now<buffer.next)continue
   val candidates=buffer.frames.toList()+listOfNotNull(buffer.latest)
   val selected=JSONArray(core("attentionFrames",JSONArray(candidates.map{JSONObject().put("time",it.time)}),p,now,buffer.start-1))
   val frames=(0 until selected.length()).mapNotNull{i->candidates.find{it.time==selected.getJSONObject(i).getLong("time")}}
   buffer.frames.clear();buffer.start=now;buffer.next=now+p.getLong("intervalSeconds")*1000
   if(frames.size!=p.getInt("frameCount")){put("runtime/attention/$id",JSONObject(old.toString()).put("revision",revision).put("status","no_frames").put("label","").put("count",0).put("next_at",buffer.next).put("error","画面不足或采集中断，未判断为正常"));continue}
   if(!busy.add(id))continue
   val next=buffer.next
   node.pool.submit{try{check(id,task,p,frames,next)}catch(e:Exception){if(current(id,task))put("runtime/attention/$id",JSONObject(old.toString()).put("revision",revision).put("status","error").put("usage",value("runtime/attention/$id")?.optJSONObject("usage")).put("label","").put("count",0).put("error",e.message).put("next_at",next))}finally{busy.remove(id)}}
  }
 }
 private fun check(id:String,task:JSONObject,p:JSONObject,frames:List<ContinuousCamera.Frame>,next:Long){
  val start=frames.first().time
  val images=JSONArray(frames.map{JSONObject().put("jpeg",Base64.encodeToString(it.jpeg,Base64.NO_WRAP)).put("offset_ms",it.time-start)})
  val sheet=if(frames.size>1)requireNotNull(VideoKeyframes.sheet(images)){"关注截图拼接失败"}else images.getJSONObject(0).getString("jpeg")
  if(!current(id,task))return
  val began=System.currentTimeMillis()
  val prompt=org.json.JSONTokener(core("attentionCheckPrompt",p)).nextValue() as String
  val audit=JSONObject();val raw=node.describeFrames(listOf(ContinuousCamera.Frame(start,Base64.decode(sheet,Base64.NO_WRAP),0.0)),prompt,attachMembers=false,maxTokens=32,audit=audit)
  addUsage(id,audit.optJSONObject("usage"))
  if(!current(id,task))return
  val old=value("runtime/attention/$id")?.takeIf{it.optString("revision")==task.optString("revision")}?:JSONObject()
  val state=JSONObject(core("attentionDecision",p,old,raw,System.currentTimeMillis()))
  val steps=state.getJSONArray("steps");state.remove("steps")
  state.put("usage",old.optJSONObject("usage")?:JSONObject(core("attentionUsage",JSONObject(),JSONObject.NULL))).put("revision",task.getString("revision")).put("status","watching").put("next_at",next).put("elapsed_ms",System.currentTimeMillis()-began).put("error","").put("frame_times",JSONArray(frames.map{it.time}))
  put("runtime/attention/$id",state)
  val noticeId=java.security.MessageDigest.getInstance("SHA-256").digest(("attention:"+id).toByteArray()).joinToString(""){"%02x".format(it)}.take(24);val noticeKey="assist/followups/$noticeId";value(noticeKey)?.takeIf{it.optString("attention_id")==id&&it.optString("attention_label")!=state.getString("label")&&it.optString("status")=="watching"}?.let{put(noticeKey,it.put("status","completed"))}
  var evidence=""
  for(i in 0 until steps.length()){
   if(!current(id,task))break
   val step=steps.getJSONObject(i)
   if(evidence.isEmpty())evidence=node.record("attention_check",JSONObject().put("attention_id",id).put("camera",task.getString("camera")).put("label",state.getString("label")).put("uncertain",state.optBoolean("uncertain")).put("frame_times",state.getJSONArray("frame_times")))
   when(step.getString("type")){
    "record"->node.record("attention_step",JSONObject().put("attention_id",id).put("text",step.getString("text")).put("evidence",evidence))
    "review"->{val answer=node.agent.run("短期关注待复核，禁止播报或控制设备；只查证，最终reply必须严格为确认、未确认、无法判断之一。确认是直接证据支持当前检查标签。"+JSONObject().put("requirement",task.getString("text")).put("label",state.getString("label")).put("instruction",step.getString("text")).put("camera",task.getString("camera")).put("evidence",evidence),speaker=JSONObject().put("background_task",true).put("attention_review",true).put("attention_id",id),inputDevice=task.getString("camera"));node.record("attention_review",JSONObject().put("attention_id",id).put("evidence",evidence).put("reply",answer.optString("reply")));if(answer.optString("reply").trim()!="确认")break}
    "notify"->put(noticeKey,JSONObject(core("attentionNotice",id,task,state.getString("label"),step.getString("text"),System.currentTimeMillis(),evidence)).put("id",noticeId).put("jpeg",Base64.encodeToString(frames.last().jpeg,Base64.NO_WRAP)))
    "stop"->stop(id)
   }
  }
 }
}
