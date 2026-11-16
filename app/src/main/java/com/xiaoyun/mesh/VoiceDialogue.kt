package com.xiaoyun.mesh
import org.json.*
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean

class VoiceDialogue(val node:MeshNode,val inputId:String=node.id,val isListening:()->Boolean={node.microphone.running}){
 data class Pending(val text:StringBuilder,var speaker:JSONObject,val sources:MutableList<String>,val started:Long,var overlap:Boolean=false)
 data class Request(val text:String,val speaker:JSONObject,val sources:List<String>,val started:Long,val session:String,val continuation:Boolean,val mode:String="fast",val vector:FloatArray?=null,val queued:Long=System.currentTimeMillis(),val background:JSONObject?=null,@Volatile var interrupted:Boolean=false)
 private val pending=LinkedHashMap<String,Pending>();private val queue=LinkedBlockingQueue<Request>();private val worker=AtomicBoolean(false)
 private val group=ConversationVoices()
 private val fragments=ArrayList<ConversationVoices.Fragment>()
 private var followupVector:FloatArray?=null
 private var followupMember=""
 private val person get()=lastRequest?.speaker?.optString("conversation_voice_id")
 val until get()=group.until
 private val session get()=group.session
 @Volatile private var active:Request?=null
 @Volatile private var lastRequest:Request?=null
 @Synchronized fun enqueueTask(body:JSONObject,job:String):Boolean{val previous=active?:lastRequest?.takeIf{until>System.currentTimeMillis()}?:return false;require(queue.size<16){"当前终端对话任务队列已满，任务未执行"};val task=JSONObject(body.toString()).put("job_id",job);if(!task.has("_reason"))task.put("_reason",body.optJSONObject("_task")?.optString("kind")?.ifBlank{"来源未提供具体原因"}?:"来源未提供具体原因");val text="系统任务到达（不是住户的新发言，不要重新执行历史命令）。请在当前对话上下文继续处理，可将后台提醒自然融入下一句。规则动作仅按已授权规则范围执行；视觉风险仅为待复核资料，不自动控制家电或联系外部。任务详情："+task.toString();val mode=if(body.has("_incident"))"incident"else if(body.optBoolean("_requires_deep"))"deep"else"fast";queue.offer(Request(text,JSONObject(previous.speaker.toString()).apply{remove("utterances")}.put("background_task",true).put("is_human_response",false),emptyList(),System.currentTimeMillis(),previous.session,true,mode,previous.vector,background=task));node.record("background_task_queued",JSONObject().put("input_device",inputId).put("conversation_id",previous.session).put("job_id",job).put("task",task));startWorker();return true}
 private var continuingMode="fast";private var modeSession=""
 @Volatile private var lastCue=0L
 @Volatile private var promptUntil=0L
 @Volatile private var promptIncident=""
 fun enqueueForChecks(text:String,conversation:String){require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));queue.offer(Request(text,JSONObject().put("name","模拟发言人").put("voice_session_id","fixture-voice"),emptyList(),System.currentTimeMillis(),conversation,false));startWorker()}
 fun openPrompt(incident:String){promptIncident=incident;promptUntil=System.currentTimeMillis()+30000;node.publish(JSONObject().put("type","listening").put("until",promptUntil))}
 fun identity(s:JSONObject):String?=s.optString("conversation_voice_id").ifBlank{s.optString("member_id")}.ifBlank{s.optString("voice_session_id")}.ifBlank{null}
 fun status()=JSONObject().put("listening_until",maxOf(until,promptUntil)).put("processing",active!=null).put("queue_depth",queue.size).put("last_cue",lastCue)
 @Synchronized fun openAfterSpeech(conversation:String){
  val request=active?:return;if(request.session!=conversation||!isListening())return
  val id=identity(request.speaker)?:return;val now=System.currentTimeMillis();val seconds=node.store.get("config/voice")?.optJSONObject("value")?.optInt("continuationSeconds",10)?:10
  group.open(conversation,now,seconds);node.publish(JSONObject().put("type","listening").put("until",until))
 }
 @Synchronized private fun closeWindow(){group.close();promptUntil=0;node.publish(JSONObject().put("type","listening").put("until",0))}
 @Synchronized fun add(result:JSONObject,file:String,start:Long,silence:Boolean,rawPcm:ByteArray?=null){
  val groups=result.optJSONArray("speakers");val rows=if(groups==null||groups.length()==0)JSONArray().put(JSONObject().put("text",result.optString("text")).put("speaker",JSONObject().put("name","未知用户")).put("start",0).put("end",result.optDouble("audio_seconds")))else groups
  if(node.echo.isReplay(start,start+(result.optDouble("audio_seconds",10.0)*1000).toLong())){pending.clear();node.record("reference_playback_transcript",JSONObject().put("test",true).put("text",result.optString("text")).put("source_audio",file).put("start_ms",start));return}
  val enrollmentGuards=node.store.prefix("runtime/voice-enrollment/");val enrolling=enrollmentGuards.keys().asSequence().any{val v=enrollmentGuards.optJSONObject(it);v!=null&&((v.optBoolean("active")&&v.optLong("expires_at")>System.currentTimeMillis())||(v.optLong("started_ms")>0&&start<=v.optLong("ended_ms")&&start+(result.optDouble("audio_seconds",10.0)*1000).toLong()>=v.optLong("started_ms")))};if(enrolling){pending.clear();fragments.clear();return}
  val testing=node.voiceTest.until>System.currentTimeMillis()||result.optBoolean("enrollment_capture")
  for(i in 0 until rows.length()){
   val row=rows.getJSONObject(i);val text=row.optString("text").trim();val raw=row.optString("raw_text");if(!EventDatabase.hasTranscriptText(text))continue
   val began=start+(row.optDouble("start",0.0)*1000).toLong();val ended=start+(row.optDouble("end",result.optDouble("audio_seconds",10.0))*1000).toLong()
   var speaker=row.optJSONObject("speaker")?:JSONObject().put("name","未知用户");node.speakers.acceptReference(identity(speaker),row.optJSONObject("voice_reference"))
   val voice=node.speakers.sessionVector(identity(speaker))
   if(node.echo.matches(text,began,ended)||(raw.isNotEmpty()&&node.echo.matches(raw,began,ended))){node.record("transcript_filtered_echo",JSONObject().put("text",text).put("speaker",speaker).put("source_audio",file).put("input_device",inputId).put("start_ms",began).put("end_ms",ended).put("reason","播报文本匹配"));continue}
   val tailMs=if(ended-began<=900&&!text.contains(node.wakeKeyword())&&speaker.optString("member_id").isBlank())900L else 0L
   val playing=node.playbackReferences(inputId,group.session,began-tailMs,ended);if(playing.isNotEmpty()){val threshold=node.store.get("config/voice")?.optJSONObject("value")?.optDouble("continuationSimilarity",.55)?:.55;if(playing.any{!it.local&&it.session!=group.session}||row.optBoolean("overlap")||!group.isInitiator(speaker,voice,threshold)){node.record("transcript_filtered_playback",JSONObject().put("text",text).put("speaker",speaker).put("input_device",inputId).put("source_audio",file).put("start_ms",began).put("end_ms",ended).put("reason","播报期间仅对话发起人可打断"));continue};val request=active;if(request!=null&&request.session==group.session&&node.playbackReferences(inputId,request.session,System.currentTimeMillis(),System.currentTimeMillis()+1).any{it.local||it.session==request.session}){request.interrupted=true;node.speechTasks.interruptConversation(request.session);node.record("voice_playback_interrupted",JSONObject().put("conversation_id",request.session).put("input_device",inputId).put("speaker",speaker))}}
   val fused=if(!enrolling&&!testing&&!result.optBoolean("archive_only")&&!row.optBoolean("overlap")&&playing.isEmpty())
    node.householdAssist.speech(inputId,began,ended,text,speaker,row,rawPcm,start) else null
   fused?.optJSONObject("speaker")?.let{speaker=it}
   if(fused?.optBoolean("handled")==true){
    val reply=fused.optString("reply")
    if(reply.isNotBlank())node.route("speak",JSONObject().put("text",reply).put("_input_device",inputId))
    continue
   }
   val grounding=fused?.optJSONObject("grounded")
   val commandText=if(grounding==null)text else text+"（手势确认目标："+grounding.optString("name")+"；设备 ID "+grounding.optString("target_id")+"）"
   node.record(if(testing)"voice_test_segment"else"transcript",JSONObject().put("test",testing).put("archive_only",result.optBoolean("archive_only")).put("text",text).put("raw_text",raw.ifBlank{null}).put("speaker",speaker).put("local_speaker",row.optString("local_speaker")).put("overlap",row.optBoolean("overlap")).put("input_device",inputId).put("source_audio",file).put("processing_ms",result.optLong("processing_ms")).put("asr_model",result.optString("asr_model")).put("trace_call_id",result.optString("trace_call_id").ifBlank{null}).put("start_ms",began).put("end_ms",ended))
   if(result.optBoolean("archive_only"))continue;
   if(testing){node.publish(JSONObject().put("type","caption").put("speaker",SpeakerMatch.displayName(speaker)).put("text",text).put("duration_ms",6500));continue}
   fragments.add(ConversationVoices.Fragment(commandText,JSONObject(speaker.toString()),began,ended,file,voice,row.optBoolean("overlap")))
  }
  if(testing||result.optBoolean("archive_only")){pending.clear();fragments.clear();return};if(!silence)return
  val collected=fragments.toList();fragments.clear();val config=node.store.get("config/voice")?.optJSONObject("value")?:JSONObject();val batch=group.collect(collected,node.wakeKeyword(),active!=null||queue.isNotEmpty(),System.currentTimeMillis(),config.optInt("continuationSeconds",10),config.optDouble("continuationSimilarity",.55).coerceIn(.35,.95),promptUntil>System.currentTimeMillis())?:return
  val request=Request(batch.text,batch.speaker,batch.sources,batch.start,batch.session,batch.continuation,if(promptUntil>System.currentTimeMillis())"incident"else"fast",vector=batch.vector)
  queue.offer(request);node.record("voice_request_queued",JSONObject().put("conversation_id",batch.session).put("continuation",batch.continuation).put("text",batch.text).put("speaker",batch.speaker).put("utterances",batch.speaker.getJSONArray("utterances")).put("started_ms",batch.start).put("queue_depth",queue.size).put("batch_per_silence",true));startWorker()
 }

 @Synchronized fun pause(){for(request in queue)request.background?.optString("job_id")?.let{node.speechTasks.completeDeferred(it,JSONObject().put("error","对话暂停，排队任务未执行"))};queue.clear();pending.clear();fragments.clear();closeWindow()}
 private fun startWorker(){if(!worker.compareAndSet(false,true))return;node.pool.submit{
  try{while(node.running){val request=queue.poll(1,java.util.concurrent.TimeUnit.SECONDS)?:continue
   if(request.background!=null&&node.speechTasks.status(request.background.getString("job_id")).optString("status")!="deferred")continue

   val claim=VoiceSimilarity.anchor(request.speaker.optJSONArray("utterances"),node.wakeKeyword(),request.text,request.started);if(request.background==null&&request.mode!="incident"&&!node.voiceArbiter.claim(claim.text,claim.started,inputId,(if(request.continuation)4 else 0)+(if(request.speaker.optString("member_id").isNotBlank())2 else 0)+(if(request.vector!=null&&(request.speaker.optJSONArray("utterances")?.let{rows->(0 until rows.length()).none{rows.optJSONObject(it)?.optBoolean("overlap")==true}}!=false))1 else 0))){closeWindow();queue.removeIf{it.session==request.session&&it.background==null};node.record("voice_duplicate_suppressed",JSONObject().put("dedup_anchor",claim.text).put("conversation_id",request.session).put("started_ms",request.started));continue}
   if(request.background==null&&!request.continuation&&node.store.get("config/voice")?.optJSONObject("value")?.optBoolean("cueEnabled",true)!=false){lastCue=System.currentTimeMillis();node.pool.submit{runCatching{node.route("speech.cue",JSONObject().put("input_device",inputId))};node.publish(JSONObject().put("type","voice_cue").put("at",lastCue))}}
   active=request;node.speechTasks.resumeConversation(request.session);if(!request.continuation){followupVector=request.vector?.copyOf();followupMember=request.speaker.optString("member_id")};node.publish(JSONObject().put("type","voice_stage").put("stage","thinking").put("text",request.text));if(request.background==null){val rows=request.speaker.optJSONArray("utterances")?:JSONArray();val label=if(rows.length()>1)"多人对话"else SpeakerMatch.displayName(rows.optJSONObject(0)?.optJSONObject("speaker")?:request.speaker);val caption=if(rows.length()>0)(0 until rows.length()).joinToString("\n"){i->val row=rows.getJSONObject(i);(if(rows.length()>1)SpeakerMatch.displayName(row.getJSONObject("speaker"))+"："else"")+row.getString("text")}else request.text;node.publish(JSONObject().put("type","caption").put("speaker",label).put("text",caption).put("duration_ms",6500))}
   try{
    val care=node.timeline.routineCare
    val careResponse=request.background==null&&request.mode!="incident"&&care.voiceAnswer(request.speaker,request.text,request.session)
    val answer=if(careResponse)JSONObject().put("reply","好，我记下了。").put("mode",continuingMode) else node.agent.run(request.text,if(request.mode=="incident")"incident"else if(request.background!=null){if(request.mode in listOf("deep","incident"))request.mode else if(request.session==modeSession)continuingMode else request.mode}else if(request.continuation&&request.session==modeSession)continuingMode else request.mode,JSONObject(request.speaker.toString()).put("is_human_response",request.background==null&&request.mode=="incident").put("prompt_incident",promptIncident).put("utterance_started_ms",request.started).put("source_audio",JSONArray(request.sources)),request.session,request.continuation,inputDevice=inputId)
    if(request.interrupted){request.background?.optString("job_id")?.let{node.speechTasks.completeDeferred(it,JSONObject().put("interrupted",true))};node.record("voice_turn_interrupted",JSONObject().put("conversation_id",request.session).put("input_device",inputId));continue}
    if(answer.optBoolean("ignored")){request.background?.optString("job_id")?.let{node.speechTasks.completeDeferred(it,JSONObject().put("ignored",true))};if(request.background==null)group.ignore();continue};continuingMode=answer.optString("mode",request.mode);modeSession=request.session
    val reply=answer.optString("reply");var speechJob=answer.optString("speech_job");if(reply.isNotBlank()&&!answer.optBoolean("speech_used"))speechJob=node.route("speak",JSONObject().put("text",reply).put("_conversation",request.session).put("_input_device",inputId)).optString("job_id");val spoken=if(speechJob.isNotBlank())node.speechTasks.await(speechJob)else JSONObject();if(request.mode=="incident")promptUntil=0
    if(spoken.optString("status")=="done"&&!request.interrupted&&!careResponse&&request.background==null&&request.mode!="incident"&&(reply.isNotBlank()||answer.optBoolean("speech_used")))runCatching{
     val careJob=care.speak(request.speaker,inputId,request.session)
     if(careJob.isNotBlank())node.speechTasks.await(careJob)
    }.onFailure{android.util.Log.w("HouseholdCare","Conversation prompt failed",it)}
    if(spoken.optString("status")!="cancelled"&&!request.interrupted)openAfterSpeech(request.session);lastRequest=request;request.background?.optString("job_id")?.let{node.speechTasks.completeDeferred(it,JSONObject().put("mode",answer.optString("mode")).put("reply",reply))};node.record("voice_turn_finished",JSONObject().put("conversation_id",request.session).put("continuation",request.continuation).put("queue_ms",answer.optLong("queued_ms")).put("elapsed_ms",System.currentTimeMillis()-request.queued).put("listening_until",maxOf(until,promptUntil)))
   }catch(e:Exception){request.background?.optString("job_id")?.let{node.speechTasks.completeDeferred(it,JSONObject().put("error",e.message))};if(!request.interrupted)closeWindow();node.record("agent_error",JSONObject().put("error",e.message).put("conversation_id",request.session));if(node.running&&request.background==null&&!request.interrupted)runCatching{node.route("speak",JSONObject().put("text","这次没处理好，详情已经记下了。").put("_conversation",request.session).put("_input_device",inputId))}}
   finally{active=null;node.publish(JSONObject().put("type","voice_stage").put("stage","idle"))}
  }}finally{worker.set(false)}
 }}
}
