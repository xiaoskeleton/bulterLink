package com.xiaoyun.mesh
import org.json.JSONObject
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicBoolean

/** Interruptible asynchronous delivery, with explicit actual completion for follow-up listening. */
class SpeechTasks(val node:MeshNode){
 data class Job(val id:String,val body:JSONObject,@Volatile var result:JSONObject=JSONObject().put("status","queued"))
 private val jobs=ConcurrentHashMap<String,Job>();private val queue=LinkedBlockingDeque<Job>();private val worker=AtomicBoolean(false)
 @Volatile private var latest=""
 fun deferTask(b:JSONObject):JSONObject?{val incident=b.optString("_incident");if(incident.isNotBlank())jobs.values.firstOrNull{it.result.optString("status")=="deferred"&&it.body.optString("_incident")==incident}?.let{return JSONObject().put("accepted",true).put("deferred",true).put("job_id",it.id).put("deduplicated",true)};if(jobs.size>64)jobs.entries.filter{it.value.result.optString("status") in listOf("done","error","cancelled")}.take(jobs.size-48).forEach{jobs.remove(it.key)};val job=Job(java.util.UUID.randomUUID().toString(),JSONObject(b.toString()));jobs[job.id]=job;job.result=JSONObject().put("status","deferred");val source=b.optString("_input_device",node.id);val dialogues=node.voiceDialogues().sortedBy{if(it.inputId==source)0 else 1};if(try{dialogues.any{it.enqueueTask(b,job.id)}}catch(e:Exception){jobs.remove(job.id);throw e})return JSONObject().put("accepted",true).put("deferred",true).put("job_id",job.id);jobs.remove(job.id);return null}
 fun completeDeferred(id:String,result:JSONObject){jobs[id]?.result=JSONObject().put("status",if(result.has("error"))"error"else"done").put("delivery",result).apply{if(result.has("error"))put("error",result.optString("error"))};node.record("background_task_finished",JSONObject().put("job_id",id).put("result",result))}
 private val blocked=ConcurrentHashMap<String,Long>()
 fun resumeConversation(conversation:String){blocked.remove(conversation)}
 fun interruptConversation(conversation:String){if(conversation.isBlank())return;blocked[conversation]=System.currentTimeMillis();if(blocked.size>32)blocked.entries.sortedBy{it.value}.take(blocked.size-32).forEach{blocked.remove(it.key)};for(job in jobs.values)if(job.body.optString("_conversation")==conversation&&job.result.optString("status") in listOf("queued","playing")){job.result=JSONObject().put("status","cancelled");if(job.id==latest){latest="";node.speech.cancelSpeech()}}}
 fun submit(b:JSONObject):JSONObject{
  val text=b.getString("text");require(AgentOutput.speechText(text)==text.trim()){"播报入口只接受自然语言正文"};require(text.isNotBlank()&&text.length<=4000);if(b.optString("_conversation").isBlank()&&PlaybackRouting(node).sink(b)==node.id)deferTask(b)?.let{return it};val id=java.util.UUID.randomUUID().toString();val job=Job(id,JSONObject(b.toString()).put("text",SpeechReadable.text(text)));jobs[id]=job;if(blocked.containsKey(b.optString("_conversation"))){job.result=JSONObject().put("status","cancelled");return JSONObject().put("accepted",true).put("job_id",id).put("cancelled",true)};latest=id
  node.speech.cancelSpeech();while(true){val old=queue.poll()?:break;old.result=JSONObject().put("status","cancelled")};queue.offer(job)
  if(jobs.size>64)jobs.entries.filter{it.value.result.optString("status") in listOf("done","error","cancelled")}.take(jobs.size-48).forEach{jobs.remove(it.key)}
  start();return JSONObject().put("accepted",true).put("job_id",id)
 }
 fun isCurrent(id:String)=id==latest&&node.running
 fun cancel(id:String):JSONObject{if(jobs[id]?.result?.optString("status")=="deferred")jobs[id]?.result=JSONObject().put("status","cancelled");if(id==latest){latest="";node.speech.cancelSpeech()};return JSONObject().put("cancelled",true)}
 fun status(id:String)=JSONObject((jobs[id]?.result?:JSONObject().put("status","missing")).toString()).put("job_id",id)
 fun await(id:String):JSONObject{while(node.running){val r=status(id);when(r.optString("status")){"done"->return r;"cancelled"->return r;"error","missing"->throw Exception(r.optString("error","语音播报未完成"))};Thread.sleep(30)};throw Exception("管家已停止")}
 private fun start(){if(!worker.compareAndSet(false,true))return;node.pool.submit{try{while(node.running){val job=queue.poll(1,TimeUnit.SECONDS)?:continue;if(job.id!=latest){job.result=JSONObject().put("status","cancelled");continue};job.result=JSONObject().put("status","playing")
  try{val delivery=node.route("speech.deliver",JSONObject(job.body.toString()).put("_delivery_job",job.id));job.result=JSONObject().put("status",if(job.id==latest&&!delivery.optBoolean("cancelled"))"done"else"cancelled").put("delivery",delivery);if(job.id==latest&&!delivery.optBoolean("cancelled")){node.publish(JSONObject().put("type","alert").put("persistent",true).put("source","tts").put("text",""));if(job.body.optString("kind","answer")=="answer")node.voiceDialogues().forEach{it.openAfterSpeech(job.body.optString("_conversation"))};if(job.body.optString("kind")=="question")node.voiceDialogues().forEach{it.openPrompt(job.body.optString("_incident"))}}}
  catch(e:Exception){if(job.id!=latest){job.result=JSONObject().put("status","cancelled")}else{job.result=JSONObject().put("status","error").put("error",e.message);node.record("tts_error",JSONObject().put("error",e.message));node.publish(JSONObject().put("type","alert").put("source","tts").put("persistent",true).put("text","语音播报异常："+e.message))}}
 }}finally{worker.set(false)}}}
 fun close(){latest="";queue.clear();for(job in jobs.values)if(job.result.optString("status") in listOf("queued","playing","deferred"))job.result=JSONObject().put("status","cancelled");node.speech.cancelSpeech()}
}
