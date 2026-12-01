package com.xiaoyun.mesh
import org.json.*
import java.time.Instant
class VideoObserver(val node:MeshNode,val feed:VideoFeed=node.capture){
 private fun anchorEventActors(analysis:JSONObject,events:List<JSONObject>):JSONObject{
  val names=JSONObject()
  for(event in events){
   val id=event.optString("member_id")
   if(id.isBlank())continue
   val person=node.store.get("people/$id/profile")?.optJSONObject("value")?:continue
   if(person.optString("kind")=="person"&&person.optString("status") !in setOf("removed","merged")){
    names.put(id,person.optString("name"))
   }
  }
  val anchored=JSONObject(node.meshKernel.call("videoEventActorAnchors",
   JSONArray().put(analysis).put(JSONArray(events)).put(feed.sourceId).put(names).toString()))
  anchored.getJSONObject("analysis").optJSONArray("event_operations")?.let{analysis.put("event_operations",it)}
  return anchored.getJSONObject("anchors")
 }
 private fun restoreEventActors(analysis:JSONObject,anchors:JSONObject){
  if(anchors.length()==0)return
  val updated=JSONObject(node.meshKernel.call("restoreVideoEventActors",JSONArray().put(analysis).put(anchors).toString()))
  updated.optJSONArray("event_operations")?.let{analysis.put("event_operations",it)}
 }

 var previous:JSONObject?=node.store.get("observations/latest/"+feed.sourceId)?.optJSONObject("value")?.takeIf{it.optString("camera")==feed.sourceId}
 var previousAt=runCatching{Instant.parse(previous?.optString("at")).toEpochMilli()}.getOrDefault(0L)
 private val eventLifecycle=VideoEventLifecycle(node)
 private val exerciseGate=OngoingExerciseGate()
 private val personTrack=VideoPersonTrack()
 private val pendingPeople=PendingPeople(node,feed.sourceId)
 private val objectReview=VideoObjectReview(node)
 private val videoAssociation=VideoAssociation(node)
 private val stillness=StillnessWatches{result->node.record("stillness_watch_closed",result.put("camera",feed.sourceId))}
 private val gate=VideoClipGate(node.meshKernel);private val baseline=SceneBaseline(node,feed.sourceId);private var cursor=0L;private var busy=false
 private data class Job(val clip:VideoClipGate.Clip,val focuses:List<JSONObject>,val audio:JSONObject,val video:java.util.concurrent.Future<JSONObject>?)
 private val queue=java.util.ArrayDeque<Job>()
 
 private fun rawClip(c:VideoClipGate.Clip):JSONObject{var error:Exception?=null;repeat(5){try{return feed.videoClip(c.start,c.end)}catch(e:Exception){error=e;Thread.sleep(100)}};throw error?:Exception("视频片段不可用")}
 private val routinePrompt by lazy{node.app.assets.open("video-routine-prompt.txt").bufferedReader().use{it.readText()}}
 private val prompt by lazy{node.app.assets.open("video-analysis-prompt.txt").bufferedReader().use{it.readText()}}
 private val inventoryVersion=3
 private var inventoryRetryAt=0L
 private var inventoryBusy=false
 private var reviewedQuietPeriod=0L
 private var lastSettledReview=0L
 private val reviewedFrameGate=ReviewedFrameGate()
 private val motionZones=CameraMotionZones(node,feed.sourceId)
 private var motionFrame:Pair<Long,ByteArray>?=null
 private var motionEarlier:ByteArray?=null
 private val reviewedFrameMask=ScreenMask()
 private var reviewedFrameLoaded=false
 private var lastStableChangeReview=0L
 private var reviewedTailImage:ByteArray?=null
 private var reviewedMaskKey=""
 private val reviewedFrameFile by lazy{
  java.io.File(node.app.filesDir,"review-tail-"+feed.sourceId.hashCode().toUInt().toString(16)+".bin")
 }
 private val inventoryPrompt by lazy{node.app.assets.open("camera-inventory-prompt.txt").bufferedReader().use{it.readText()}+
  node.app.assets.open("camera-inventory-live-prompt.txt").bufferedReader().use{it.readText()}}
 private fun initialInventory(frame:ContinuousCamera.Frame){
  val camera=feed.sourceId
  val legacy=node.externalInputs.source(camera)?.optString("room").orEmpty()
  val room=node.rooms.roomId(camera,legacy)
  if(room.isBlank()||inventoryBusy||busy||frame.time<inventoryRetryAt||node.store.get("config/model_runtime")?.optJSONObject("value")?.optBoolean("paused")==true)return
  if(!baseline.inventoryReady(frame.time))return
  val scene=node.timeline.sceneKnowledge
  val key="scene/inventory/$camera"
  val previous=node.store.get(key)?.optJSONObject("value")?:JSONObject()
  val pose=node.store.get("scene/pose/$camera")?.optJSONObject("value")?:JSONObject()
  val revision=scene.summary(camera).optLong("revision")
  val sameBaseline=previous.optString("room_id")==room&&previous.optInt("version")==inventoryVersion&&previous.optInt("pose")==pose.optInt("revision")
  val elapsed=frame.time-previous.optLong("at")
  val retryIncomplete=previous.optBoolean("incomplete")&&previous.optInt("attempts",1)<3&&elapsed>=21600000
  val updatedRegions=previous.optLong("region_revision")!=revision&&elapsed>=86400000
  if(pose.optBoolean("pending")||sameBaseline&&!retryIncomplete&&!updatedRegions){inventoryRetryAt=frame.time+60000;return}
  val attempts=if(sameBaseline)previous.optInt("attempts")+1 else 1
  inventoryBusy=true;inventoryRetryAt=frame.time+900000
  node.pool.submit{
   try{
    val objects=scene.objectAnalysis(camera,frame.time,frame.jpeg,inventory=true)
    val context=JSONObject().put("room",node.rooms.location(camera,legacy)).put("frame_offsets_ms",JSONArray(listOf(0)))
     .put("candidates",objects.hints.optJSONArray("candidates")).put("nearby_catalog",objects.hints.optJSONArray("nearby_catalog"))
    val audit=JSONObject()
    val raw=node.describeFrames(listOf(frame),inventoryPrompt+"\n"+context,audit=audit,sceneReference=objects.references,maxTokens=8192,keyframeStart=frame.time,referenceCamera=camera)
    require(audit.optString("finish_reason")!="length"){"物品盘点结果超过输出窗口，等待重新盘点"}
    val payload=raw.trim().replace(Regex("(?i)^```(?:json)?\\s*|\\s*```$"),"")
    val normalized=if(payload.startsWith("["))JSONObject().put("sightings",JSONArray(payload)).toString() else raw
    val analysis=VideoAnalysis.resolveMemberReferences(VideoAnalysis.parse(normalized),audit.optJSONArray("member_reference_ids"))
    require(!analysis.optBoolean("invalid_frame")){"当前画面为加载、离线或报错界面，等待有效画面"}
    require(analysis.optJSONArray("sightings")!=null){"物品盘点未返回 sightings 数组"}
    analysis.optJSONArray("sightings")?.let{for(i in 0 until it.length())it.optJSONObject(i)?.remove("motion")}
    node.observedMembers.acceptVideoPeople(analysis,listOf(frame),audit.optJSONArray("member_reference_ids"))
    node.observedMembers.observe(analysis,listOf(frame),camera,frame.time)
    val inventory=JSONObject().put("camera",camera).put("room_id",room).put("at",Instant.ofEpochMilli(frame.time)).put("analysis",analysis)
    val event=node.record("camera_inventory",inventory)
    if(event.isNotBlank())node.householdAssist.observe(inventory,event)
    val evidence=JSONObject().put("event_key",event).put("source_device_id",camera).put("owner_node_id",node.id).put("from_ms",frame.time).put("to_ms",frame.time)
    val saved=scene.archive(camera,analysis,listOf(frame),evidence,objects.anchors,objects.hints,inventory=true)
    val state=JSONObject().put("room_id",room).put("at",frame.time).put("saved",saved).put("version",inventoryVersion)
     .put("pose",pose.optInt("revision")).put("region_revision",revision).put("attempts",attempts).put("incomplete",analysis.optBoolean("inventory_incomplete"))
    node.route("put",JSONObject().put("key",key).put("value",state))
   }catch(e:Exception){android.util.Log.w("CameraInventory","Inventory failed",e)}
   finally{synchronized(this){inventoryBusy=false}}
  }
 }
 private fun activeAttention(now:Long)=node.store.prefix("config/attention/",100).let{data->data.keys().asSequence().filter{it.startsWith("config/attention/")}.mapNotNull{data.optJSONObject(it)}.filter{(it.optString("camera").isBlank()||it.optString("camera")==feed.sourceId)&&it.optLong("expiresAt")>now&&it.optBoolean("enabled",true)&&!it.optBoolean("paused")&&it.optString("triggerMode")!="quick_check"&&!it.has("plan")}.toList()}
 @Synchronized fun tick(){
  if(!node.running||!feed.running){if(node.running)node.attentionChecks.sample(feed.sourceId,null);stillness.reset();personTrack.clear();gate.reset();exerciseGate.reset();queue.forEach{it.video?.cancel(true)};queue.clear();return}
  val global=node.store.get("config/video")?.optJSONObject("value")?:JSONObject();val settings=JSONObject(global.toString());global.optJSONObject("cameras")?.optJSONObject(feed.sourceId)?.let{local->for(k in local.keys())settings.put(k,local.get(k))}
  val now=System.currentTimeMillis();val focuses=activeAttention(now).filter{it.optString("triggerMode")!="quick_check"&&!it.has("plan")}
  for(frame in feed.window(now-1500,now))node.attentionChecks.sample(feed.sourceId,frame)
  node.attentionChecks.sample(feed.sourceId,null)
  val scene=node.timeline.sceneKnowledge;val manualSince=scene.manualSince(feed.sourceId);val analysisEnabled=settings.optBoolean("enabled")||focuses.isNotEmpty()
  if(!analysisEnabled&&manualSince==0L){stillness.reset();personTrack.clear();gate.reset();exerciseGate.reset();queue.forEach{it.video?.cancel(true)};queue.clear();cursor=now;return}
  val harnessHost=node.peers.values.filter{it.optBoolean("trusted")&&now-it.optLong("seenAt")<8000&&
   it.optJSONObject("resources")?.optBoolean("harness_video_coordinator")==true}.minByOrNull{it.optString("id")}
  val quickHost=harnessHost?.optJSONObject("resources")?.optInt("harness_video_event_check")==1
  if(harnessHost==null&&node.modelScheduler.awaitingInitialVision()){
   node.health["vision"]="启动中"
   return
  }
  val baseThreshold=settings.optDouble("changeThreshold",.02)
  val attentionScale=node.meshKernel.call("videoAttentionScale",JSONArray().put(JSONArray(focuses)).toString()).toDouble()
  val normalScale=minOf(exerciseGate.thresholdScale(now),attentionScale)
  val policy=JSONObject(settings.toString()).put("changeThreshold",baseThreshold*normalScale)
  val screenRegion=node.timeline.effectiveScreenRegion(feed.sourceId,global.optJSONObject("cameras")?.optJSONObject(feed.sourceId))
  for(f in feed.window(maxOf(cursor+1,now-15000),now)){cursor=f.time;runCatching{baseline.sample(f,screenRegion,manualSince);if(if(manualSince>0)baseline.lastSavedAt==f.time else baseline.stableAt(f.time))scene.settlePose(feed.sourceId,f.time,manualSince>0)}.onFailure{android.util.Log.w("SceneBaseline","Local calibration failed",it)};if(!analysisEnabled)continue;if(harnessHost==null)initialInventory(f);if(harnessHost==null&&!busy&&f.time%1000<350)node.timeline.sceneKnowledge.quietReview(feed.sourceId,f,baseline,previous,previousAt);val layout=motionZones.layout(f.time)
   val luma=if(layout!=null)ReviewedFrameGate.luma(f.jpeg) else null
   val previous=motionFrame
   val mask=if(layout!=null)reviewedFrameMask.forFrame(screenRegion,0,64,36)else null
   val thresholds=if(layout!=null&&luma!=null&&previous!=null&&f.time-previous.first<=2000)motionZones.thresholds(baseThreshold,false,normalScale)else null
   val scored=if(thresholds!=null&&layout!=null&&luma!=null&&previous!=null)f.copy(score=motionZones.score(previous.second,luma,layout,thresholds,mask,motionEarlier))else f
   val gatePolicy=if(thresholds!=null)JSONObject(policy.toString()).put("changeThreshold",thresholds.global)else policy
   motionEarlier=previous?.second
   motionFrame=luma?.let{f.time to it}
   if(harnessHost!=null){
    val change=if(quickHost)gate.push(scored,gatePolicy.put("quickCheck",true))else null
    val selected=change?:stillnessClip(f)?:openEventReviewClip(f.time,focuses.isNotEmpty(),markReview=!quickHost)
     ?:(if(quickHost)null else gate.push(scored,gatePolicy,focuses.isNotEmpty()))?:continue
    val quick=quickHost&&selected.reason in setOf("event_change_check","open_event_review")
    val candidates=selected.frames.takeLast(if(quick)4 else 1)
    val frames=JSONArray(candidates.map{frame->JSONObject().put("time",frame.time).put("score",frame.score.coerceIn(0.0,1.0))
     .put("jpeg",android.util.Base64.encodeToString(frame.jpeg,android.util.Base64.NO_WRAP))})
    val payload=JSONObject().put("camera",feed.sourceId).put("frames",frames).put("reason",selected.reason)
    if(quick)payload.put("quick_check",true).put("start_ms",selected.start).put("end_ms",selected.end)
    node.pool.submit{runCatching{node.http(harnessHost.getString("url")+"/resource",
     JSONObject().put("capability","capture.harness.candidates").put("payload",payload),node.key())}
     .onFailure{android.util.Log.w("HarnessVideo","Unable to forward frame candidate",it)}}
    continue
   }
   val watch=stillnessClip(f)
   val clip=watch?:reviewedFrameClip(f,baseThreshold,screenRegion,layout,luma,attentionScale)?:openEventReviewClip(f.time,focuses.isNotEmpty())?:gate.push(scored,gatePolicy,focuses.isNotEmpty())?:(if(!reviewedFrameGate.hasReference)activitySettledClip(f.time)else null)?:continue
   if(queue.size>=2){val discarded=queue.removeFirst();discarded.video?.cancel(true);val skipped=discarded.clip;node.record("video_gate_deferred",JSONObject().put("camera",feed.sourceId).put("started_ms",skipped.start).put("ended_ms",skipped.end).put("reason","analysis_backpressure").put("original_recording_retained",true))};val audio=if(settings.optBoolean("audioAnalysis",true))node.audioWindows.window(feed.sourceId,clip.start,clip.end)else JSONObject().put("audio_present",false).put("reason","disabled");val video=if(node.modelPolicy.needsVideo())node.pool.submit<JSONObject>{rawClip(clip)}else null;if(watch!=null)queue.addFirst(Job(clip,focuses,audio,video))else queue.add(Job(clip,focuses,audio,video))
  };stillness.expire(now);drain()
 }
 private var openReviewCheckedAt=0L
 private fun openEventReviewClip(end:Long,temporary:Boolean,markReview:Boolean=true):VideoClipGate.Clip?{
  if(busy||queue.isNotEmpty()||end-openReviewCheckedAt<(if(temporary)1000L else 15000L))return null
  openReviewCheckedAt=end
  val due=eventLifecycle.dueReviews(feed.sourceId,end,temporary)
  if(due.length()==0)return null
  val frames=feed.window(end-4000,end)
  if(frames.isEmpty())return null
  val start=if(frames.first().time==end)end-4000 else frames.first().time
  if(markReview){
   eventLifecycle.markReview(feed.sourceId,end)
   gate.reset()
  }
  return VideoClipGate.Clip(frames,start,end,"open_event_review",openEvents=due)
 }
 private fun stillnessClip(frame:ContinuousCamera.Frame):VideoClipGate.Clip?{
  if(!stillness.hasActive()||node.store.get("config/model_runtime")?.optJSONObject("value")?.optBoolean("paused")==true)return null
  val pose=node.store.get("scene/pose/"+feed.sourceId)?.optJSONObject("value")?.optLong("revision")?:0L
  val due=stillness.sample(frame,pose){id->node.store.get("life/event-ended/$id")?.takeUnless{it.optBoolean("deleted")}!=null}?:return null
  val reviews=JSONArray()
  for(i in 0 until due.length()){
   val watch=due.getJSONObject(i)
   val id=watch.optString("rule_id")
   val rule=if(id.isBlank())null else node.rules.operation(id,true)?.optJSONObject("value")
   if(id.isBlank()||rule?.optBoolean("enabled",true)==true&&rule.optJSONObject("stillness")!=null)reviews.put(watch)
  }
  if(reviews.length()==0)return null
  val frames=feed.window(frame.time-4000,frame.time).ifEmpty{listOf(frame)}
  return VideoClipGate.Clip(frames,frames.first().time,frame.time,"stillness_review",stillness=reviews)
 }
 private fun reviewedFrameClip(frame:ContinuousCamera.Frame,threshold:Double,region:JSONArray?,layout:CameraMotionZones.Layout?,sample:ByteArray?,sensitivityScale:Double):VideoClipGate.Clip?{
  if(!reviewedFrameLoaded){
   reviewedFrameLoaded=true
   val saved=android.util.AtomicFile(reviewedFrameFile)
   runCatching{java.io.DataInputStream(saved.openRead()).use{input->
    val time=input.readLong()
    val luma=ByteArray(2304)
    input.readFully(luma)
    reviewedFrameGate.remember(time,luma)
    val size=runCatching{input.readInt()}.getOrDefault(0)
    if(size in 1..600000)reviewedTailImage=ByteArray(size).also{input.readFully(it)}
   }}
   if(!reviewedFrameGate.hasReference){
    val latest=node.store.get("observations/latest/"+feed.sourceId)?.optJSONObject("value")
    val frames=latest?.optJSONArray("frames")
    val tail=frames?.optJSONObject(frames.length()-1)
    val name=tail?.optString("file").orEmpty()
    if(name.endsWith(".jpg")&&name==java.io.File(name).name){
     val time=runCatching{Instant.parse(tail?.optString("captured_at")).toEpochMilli()}.getOrDefault(0)
     runCatching{java.io.File(node.frameStore.dir,name).readBytes()}.getOrNull()?.let{jpeg->
      val luma=ReviewedFrameGate.luma(jpeg)
      if(luma!=null&&reviewedFrameGate.remember(time,luma))reviewedTailImage=jpeg
     }
    }
   }
  }
  val maskKey=region.toString()
  if(maskKey!=reviewedMaskKey){reviewedMaskKey=maskKey;reviewedFrameGate.clearCandidate()}
  if(!reviewedFrameGate.hasReference)return null
  val luma=sample?:ReviewedFrameGate.luma(frame.jpeg)?:return null
  val mask=reviewedFrameMask.forFrame(region,0,64,36)
  val zone=motionZones.thresholds(threshold,true,sensitivityScale)
  val global=zone.global
  val measure:((ByteArray,ByteArray)->Double)?=if(layout!=null) { a,b->motionZones.score(a,b,layout,zone,mask) } else null
  val change=reviewedFrameGate.score(frame.time,luma,frame.score,global,mask,measure,settleThreshold=.035)
  if(change<=0||busy||queue.isNotEmpty()||frame.time-lastStableChangeReview<12000)return null
  val frames=feed.window(frame.time-4000,frame.time)
  if(frames.size<2)return null
  gate.reset()
  lastStableChangeReview=frame.time
  return VideoClipGate.Clip(frames,frames.first().time,frame.time,"stable_change_since_review",global,referenceChange=change,referenceAt=reviewedFrameGate.referenceAt,referenceJpeg=reviewedTailImage)
 }
 private fun rememberReviewedFrame(frame:ContinuousCamera.Frame){
  val luma=ReviewedFrameGate.luma(frame.jpeg)?:return
  synchronized(this){
   if(!reviewedFrameGate.remember(frame.time,luma))return
   reviewedTailImage=frame.jpeg
   val file=android.util.AtomicFile(reviewedFrameFile)
   var stream:java.io.FileOutputStream?=null
   try{
    val output=file.startWrite()
    stream=output
    val data=java.io.DataOutputStream(output)
    data.writeLong(frame.time)
    data.write(luma)
    data.writeInt(frame.jpeg.size)
    data.write(frame.jpeg)
    file.finishWrite(output)
   }catch(e:java.io.IOException){stream?.let(file::failWrite)}
  }
 }
 private fun activitySettledClip(end:Long):VideoClipGate.Clip?{
  val quiet=baseline.quietStartedAt()
  if(quiet==0L||end-quiet<3000||busy||queue.isNotEmpty()||quiet<=reviewedQuietPeriod||end-lastSettledReview<30000)return null
  reviewedQuietPeriod=quiet
  val latest=node.store.get("observations/latest/"+feed.sourceId)?.optJSONObject("value")
  val at=runCatching{Instant.parse(latest?.optString("at")).toEpochMilli()}.getOrDefault(previousAt)
  if(latest?.optJSONObject("analysis")?.optString("occupancy")=="empty"||end-at>180000)return null
  if(eventLifecycle.context(feed.sourceId,end).none{it.optString("camera")==feed.sourceId&&end-it.optLong("last_seen_ms")<=180000})return null
  val frames=feed.window(end-4000,end)
  if(frames.size<2)return null
  lastSettledReview=end
  return VideoClipGate.Clip(frames,frames.first().time,end,"activity_settled")
 }
 @Synchronized fun processingRemote()=busy
 @Synchronized fun receiveRemote(clip:VideoClipGate.Clip):Boolean{
  if(!node.running||busy||queue.isNotEmpty()||node.store.get("config/model_runtime")?.optJSONObject("value")?.optBoolean("paused")==true)return false
  val global=node.store.get("config/video")?.optJSONObject("value")?:JSONObject()
  val enabled=global.optJSONObject("cameras")?.optJSONObject(feed.sourceId)?.optBoolean("enabled",global.optBoolean("enabled"))?:global.optBoolean("enabled")
  val focuses=activeAttention(System.currentTimeMillis())
  if(!enabled&&focuses.isEmpty())return false
  val audio=JSONObject().put("audio_present",false).put("reason","not_attached")
  val reviewed=if(clip.reason=="open_event_review"){
   val due=eventLifecycle.dueReviews(feed.sourceId,clip.end,focuses.isNotEmpty())
   if(due.length()==0)return false
   eventLifecycle.markReview(feed.sourceId,clip.end)
   clip.copy(openEvents=due)
  }else clip
  queue.add(Job(reviewed,focuses,audio,null))
  drain()
  return true
 }
 @Synchronized private fun drain(){if(busy||queue.isEmpty()||!node.running)return;val job=queue.removeFirst();busy=true;node.pool.submit{try{analyze(job.clip,job.focuses,job.audio,job.video)}catch(e:Exception){exerciseGate.analyzed(null,job.clip.end);node.record("video_error",JSONObject().put("camera",feed.sourceId).put("error",e.message))}finally{synchronized(this){busy=false;drain()}}}}
 private fun updateMotionZones(analysis:JSONObject,events:JSONArray,clip:VideoClipGate.Clip,offered:List<JSONObject>,pose:Long){
  val tracks=motionZones.update(analysis,events,clip.start,clip.end,offered)
  if(clip.reason.startsWith("ios_"))node.route("put",JSONObject().put("key","runtime/video-motion/"+feed.sourceId)
   .put("value",JSONObject().put("pose",pose).put("at",clip.end).put("tracks",tracks)))
 }
 private fun parseScheduledAnalysis(text:String,temporary:Boolean):JSONObject{
  val analysis=VideoAnalysis.parse(text)
  val problem=JSONArray("["+node.meshKernel.call("videoReviewIntervalProblem",JSONArray().put(analysis).put(temporary).toString())+"]").getString(0)
  require(problem.isEmpty()){problem}
  return analysis
 }
 private fun analyze(clip:VideoClipGate.Clip,focuses:List<JSONObject>,capturedAudio:JSONObject,capturedVideo:java.util.concurrent.Future<JSONObject>?){
  val selected=VideoKeyframes.select(clip.frames);if(selected.isEmpty())return
  val global=node.store.get("config/video")?.optJSONObject("value")?:JSONObject();val settings=JSONObject(global.toString());global.optJSONObject("cameras")?.optJSONObject(feed.sourceId)?.let{local->for(k in local.keys())settings.put(k,local.get(k))}
  val peak=clip.frames.maxOfOrNull{it.score}?:0.0
  val rules=node.rules.prompts(feed.sourceId)
  val orientationAt=node.camera.orientationChangedAt
  val reoriented=feed.sourceId==node.id&&orientationAt>0&&clip.end-orientationAt in -1000..15000
  val screenProbe=node.timeline.requestScreen(feed.sourceId,clip.end)
  val currentAttention=focuses.isEmpty()&&activeAttention(System.currentTimeMillis()).isNotEmpty()
  if(clip.stillness!=null&&System.currentTimeMillis()-clip.end>90000){capturedVideo?.cancel(false);return}
  val needsEveryClip=clip.reason in listOf("stillness_review","activity_settled","stable_change_since_review","ios_tail_review","open_event_review")||screenProbe||focuses.isNotEmpty()||currentAttention||reoriented||
   node.timeline.sceneKnowledge.manualSince(feed.sourceId)>0
  if(!exerciseGate.shouldAnalyze(clip.start,clip.end,peak,needsEveryClip)){
   capturedVideo?.cancel(false)
   node.record("video_gate_deferred",JSONObject().put("camera",feed.sourceId).put("started_ms",clip.start).put("ended_ms",clip.end).put("reason","ongoing_exercise").put("original_recording_retained",true))
   return
  }
  node.record("video_gate",JSONObject().put("camera",feed.sourceId).put("started_ms",clip.start).put("ended_ms",clip.end).put("reason",clip.reason).put("frames",selected.size).put("peak_change",peak).put("reference_change",clip.referenceChange).put("reference_at_ms",clip.referenceAt).put("change_threshold",clip.threshold).put("required_motion_frames",2))
  val synced=node.store.get("observations/latest/"+feed.sourceId)?.optJSONObject("value")?.takeIf{it.optString("camera")==feed.sourceId};val syncedAt=runCatching{Instant.parse(synced?.optString("at")).toEpochMilli()}.getOrDefault(0L);if(syncedAt>previousAt){previous=synced;previousAt=syncedAt}
  val audio=capturedAudio;val audioMeta=JSONObject(audio.toString()).apply{remove("wav")}
  val compact=exerciseGate.compactReview&&!needsEveryClip
  val pose=node.store.get("scene/pose/"+feed.sourceId)?.optJSONObject("value")?.optLong("revision")?:0L
  if(reoriented)personTrack.clear()
  val personAnchors=personTrack.candidates(clip.start,pose){id->
   val p=node.store.get("people/$id/profile")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
   p?.optString("kind")=="person"&&p.optString("status") !in setOf("merged","removed")
  }
  val ongoingEvents=eventLifecycle.context(feed.sourceId,clip.end,clip.openEvents)
  val commonPrefix=JSONArray("["+node.meshKernel.call("videoSharedPrefix",JSONArray().put(feed.sourceId)
   .put(node.rooms.location(feed.sourceId,node.inputContext(feed.sourceId).optString("room")))
   .put(node.timeline.sceneKnowledge.summary(feed.sourceId).optJSONArray("coverage")?:JSONArray()).toString())+"]").getString(0)
  val context=JSONObject().put("ongoing_events",JSONArray(ongoingEvents)).put("screen_calibration_requested",screenProbe).put("camera_revision",pose).put("camera",feed.sourceId).put("device_name",node.terminals.name(feed.sourceId)).put("room_id",node.store.get("room-assignments/"+feed.sourceId)?.optJSONObject("value")?.optString("room_id")).put("started_at",Instant.ofEpochMilli(clip.start)).put("ended_at",Instant.ofEpochMilli(clip.end)).put("previous",VideoAnalysis.briefPrevious(previous,node.meshKernel)?:JSONObject.NULL).put("elapsed_seconds",if(previousAt>0)(clip.end-previousAt)/1000 else JSONObject.NULL).put("guidance",settings.optString("guidance")).put("regional_baseline",node.timeline.sceneKnowledge.context(feed.sourceId,compact)).put("temporary",JSONArray(focuses)).put("rules",rules).put("audio",audioMeta).apply{if(!compact){put("ongoing",node.timeline.context(feed.sourceId));put("corrections",node.knowledge.corrections())}}
  val recent=node.store.eventDb.query(JSONObject().put("kind","life_activity").put("device",feed.sourceId)
   .put("from",Instant.ofEpochMilli(clip.end-900000).toString()).put("to",Instant.ofEpochMilli(clip.end).toString())
   .put("limit",12)).optJSONArray("records")?:JSONArray()
  val history=JSONArray(node.meshKernel.call("recentVideoPersonEvents",JSONArray().put(recent).toString()))
  if(history.length()>0)context.put("recent_person_events",history)
  if(personAnchors.isNotEmpty())context.put("confirmed_person_tracks",JSONArray(personAnchors.map{anchor->JSONObject().put("member_id",anchor.memberId).put("at",Instant.ofEpochMilli(anchor.at).toString()).put("bbox_2d",JSONArray(anchor.box)).put("name",node.store.get("people/${anchor.memberId}/profile")?.optJSONObject("value")?.optString("name"))}))
  val pendingContext=pendingPeople.context(clip.end,pose)
  if(pendingContext.tracks.length()>0)context.put("pending_person_tracks",pendingContext.tracks)
  val objectAnalysis=node.timeline.sceneKnowledge.objectAnalysis(feed.sourceId,selected.first().time,selected.first().jpeg,compact,ongoingEvents=ongoingEvents)
  context.put("first_frame_objects",objectAnalysis.hints)
  node.householdAssist.context(feed.sourceId).takeIf{it.length()>0}?.let{context.put("household_followups",it)}
  node.householdAssist.lightContext(feed.sourceId).takeIf{it.length()>0}?.let{context.put("controllable_lights",it)}
  clip.openEvents?.let{context.put("open_event_review",it)}
  if(clip.reason in listOf("activity_settled","stable_change_since_review","ios_tail_review"))context.put("activity_settled_check",true)
  clip.stillness?.let{context.put("stillness_review",it)}
  stillness.context().takeIf{it.length()>0}?.let{context.put("active_stillness",it)}
  if(reoriented)context.put("orientation_changed_at_ms",orientationAt)
  val scene=baseline.referenceForAnalysis(clip.end){node.capture.recordings.detailFrame(feed.sourceId,it,null).getString("jpeg")};val sceneItems=objectAnalysis.references;for(i in 0 until pendingContext.images.length())sceneItems.put(pendingContext.images.get(i));if(clip.referenceJpeg==null)personAnchors.maxByOrNull{it.at}?.let{anchor->sceneItems.put(JSONObject().put("type","text").put("text","下一张是同机位上一张人物追踪现场帧，拍摄于 "+Instant.ofEpochMilli(anchor.at)+"，仅用于核对位置及动作连续性。")).put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,"+android.util.Base64.encodeToString(anchor.jpeg,android.util.Base64.NO_WRAP))))};clip.referenceJpeg?.let{jpeg->val at=clip.referenceAt?:clip.start;context.put("review_tail_reference",JSONObject().put("captured_at",Instant.ofEpochMilli(at)).put("change_score",clip.referenceChange));sceneItems.put(JSONObject().put("type","text").put("text","下一张是上次送审的现场尾帧。请和本次视频对比，核对原位置的人、宠物和物品是否仍在；证据不足时说明不确定。")).put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,"+android.util.Base64.encodeToString(jpeg,android.util.Base64.NO_WRAP))))};if(scene!=null){context.put("scene_reference",scene.first.put("image_attached",scene.second!=null));scene.second?.let{sceneItems.put(JSONObject().put("type","text").put("text","下一张是同机位以前的清晰画面（"+scene.first.optString("captured_at")+"），仅用于比较遮挡和场景变化。禁止当作当前画面或作为身份、位置证据。")).put(it)}};val support=if(clip.end-previousAt in 0..30000)node.timeline.sceneKnowledge.companion(feed.sourceId,previous?.optJSONObject("analysis")?.optJSONObject("related_view_request"),clip.start,clip.end,sceneItems)else null;val audit=JSONObject();context.put("night_lighting_rooms",node.nightSignals.destinations());val question=if(compact)routinePrompt else prompt;val video=capturedVideo?.get();fun describe(request:String,montage:Boolean)=node.describeFrames(selected,request,audio,video,audit,sceneItems,maxTokens=if(compact)1600 else 2200,keyframeStart=clip.start,referenceCamera=feed.sourceId,keyframeMontage=montage,structuredVideo=true,validateReply={parseScheduledAnalysis(it,focuses.isNotEmpty())},commonPrefix=commonPrefix,videoContext=VideoAnalysis.promptContext(context))
  val text=describe(question,settings.optBoolean("keyframeMontage",true)&&focuses.none{it.optString("object_name").isNotBlank()})
  for(k in audit.keys())audioMeta.put(k,audit.get(k));if(audioMeta.optBoolean("audio_present"))audioMeta.remove("reason");val parsed=try{val raw=VideoAnalysis.resolveMemberReferences(parseScheduledAnalysis(text,focuses.isNotEmpty()),audit.optJSONArray("member_reference_ids"),personAnchors.map{it.memberId}.toSet());JSONObject(node.meshKernel.call("normalizeVideoPublicText",JSONArray().put(raw).toString()))}catch(error:IllegalArgumentException){exerciseGate.inconclusive(clip.end);node.record("video_structured_error",JSONObject().put("camera",feed.sourceId).put("error",error.message).put("call_id",audit.optString("call_id")).put("model",audit.optString("model")).put("finish_reason",audit.optString("finish_reason")).put("first_attempt",audit.optJSONObject("first_attempt")).put("started_ms",clip.start).put("ended_ms",clip.end));return};rememberReviewedFrame(selected.last());val normalized=JSONObject(node.meshKernel.call("validateVideoGeometry",JSONArray().put(parsed).put(JSONArray(selected.map{it.time-clip.start})).put(pendingContext.tracks).toString()));normalized.optJSONArray("sightings")?.let{parsed.put("sightings",it)};val pendingLabels=parsed.optJSONArray("sightings")?.let{rows->(0 until rows.length()).map{rows.optJSONObject(it)?.optString("name").orEmpty()}}.orEmpty();node.observedMembers.acceptVideoPeople(parsed,selected,audit.optJSONArray("member_reference_ids"),personTrack,pose,personAnchors)
  val actorAnchors=anchorEventActors(parsed,ongoingEvents)
  objectReview.run(parsed,selected,feed.sourceId,ongoingEvents,objectAnalysis.hints,objectAnalysis.references);runCatching{node.observedMembers.observe(parsed,selected,feed.sourceId,clip.start,personTrack,pose,clip.frames)}.onFailure{android.util.Log.w("ObservedMembers","Could not save photo",it)};restoreEventActors(parsed,actorAnchors);pendingPeople.advance(parsed,clip.end,pose,pendingLabels,pendingContext.imageIds,ongoingEvents);runCatching{node.personAppearance.save(parsed,selected,clip.start,feed.sourceId)}.onFailure{android.util.Log.w("PersonAppearance","Could not save sample",it)};if(scene?.second!=null&&baseline.classify(parsed.optJSONObject("scene_comparison"),clip.end))node.timeline.sceneKnowledge.observePose(feed.sourceId,parsed.optJSONObject("scene_comparison"),clip.end)
  node.publish(JSONObject().put("type","alert").put("persistent",true).put("source","video_error").put("text",""))
  parsed.remove("stillness_review")
  clip.stillness?.let{parsed.put("stillness_review",it)}
  stillness.resolve(parsed,clip.end)
  val view=parsed.optJSONObject("scene_comparison")?.optString("type")
  if(reoriented||parsed.optString("occupancy")=="empty"||parsed.optBoolean("invalid_frame")||
   (parsed.optJSONObject("lens_obstruction")?.optDouble("coverage")?:0.0)>=.5||view in listOf("camera_repositioned","camera_rotated"))stillness.reset("evidence_interrupted")
  else if(System.currentTimeMillis()-clip.end<=90000)
   stillness.arm(parsed,node.rules.prompts(feed.sourceId),System.currentTimeMillis(),pose,clip.stillness,ongoingEvents.map{it.optString("id")}.toSet())
  if(VideoAnalysis.isUnchangedObservation(parsed)){
   updateMotionZones(parsed,JSONArray(),clip,ongoingEvents,pose)
   pendingPeople.flush(selected,clip.start)
   exerciseGate.analyzed(parsed,clip.end,false,false)
   return
  }
  val sightings=parsed.optJSONArray("sightings")?:JSONArray()
  val portraitTimes=(0 until sightings.length()).mapNotNull{sightings.optJSONObject(it)?.optLong("portrait_frame_ms",-1)?.takeIf{time->time>0}}.toSet()
  val evidenceFrames=(selected+clip.frames.filter{it.time in portraitTimes}).distinctBy{it.time}.sortedBy{it.time}
  val saved=JSONArray();for(f in evidenceFrames)saved.put(JSONObject().put("file",node.frameStore.save(f.time,f.jpeg,feed.sourceId).name).put("captured_at",Instant.ofEpochMilli(f.time).toString()))
  val event=JSONObject().put("schema_version",2).put("screen_probe",screenProbe).put("scene_reference_attached",scene?.second!=null).put("scene_reference_source",scene?.first?.optString("image_source").orEmpty()).put("supporting_view",support).put("camera",feed.sourceId).put("at",Instant.ofEpochMilli(clip.end).toString()).put("image",saved.getJSONObject(0).getString("file")).put("frames",saved).put("frame_selection","motion_keyframes").put("window_seconds",(clip.end-clip.start)/1000.0).put("started_ms",clip.start).put("ended_ms",clip.end).put("observation",text).put("analysis",parsed).put("audio",audioMeta).put("media",audit).put("gap_seconds",if(previousAt>0)(clip.end-previousAt)/1000 else JSONObject.NULL)
  val eventKey=node.record("video_observation",event);if(eventKey.isNotBlank()){
   pendingPeople.rememberObservation(eventKey)
   val lifecycle=eventLifecycle.apply(parsed,clip,feed.sourceId,eventKey,ongoingEvents,objectAnalysis.hints,pendingPeople)
   updateMotionZones(parsed,lifecycle.motionEvents,clip,ongoingEvents,pose)
   val associationObjects=JSONArray()
   for(field in listOf("nearby_catalog","candidates"))objectAnalysis.hints.optJSONArray(field)?.let{items->
    for(index in 0 until items.length())associationObjects.put(items.get(index))
   }
   videoAssociation.enqueue(commonPrefix,lifecycle.associationEvents,sightings,associationObjects,audit)
   exerciseGate.analyzed(parsed,clip.end,lifecycle.routineUpdatesOnly,lifecycle.highPriority)
   node.timeline.observe(event,eventKey,pendingPeople)
   pendingPeople.flush(selected,clip.start)
   node.householdAssist.observe(event,eventKey)
   val evidence=JSONObject().put("event_key",eventKey).put("source_device_id",feed.sourceId).put("owner_node_id",node.id).put("from_ms",clip.start).put("to_ms",clip.end)
   node.timeline.sceneKnowledge.recordRegions(feed.sourceId,parsed,evidence)
   node.pool.submit{runCatching{node.timeline.sceneKnowledge.archive(feed.sourceId,parsed,clip.frames,evidence,objectAnalysis.anchors,objectAnalysis.hints)}
    .onFailure{android.util.Log.w("SceneKnowledge","Object archive failed",it)}}
  };if(clip.end>=previousAt){previous=event;previousAt=clip.end;node.route("put",JSONObject().put("key","observations/latest/"+feed.sourceId).put("value",event))};node.evidence.index(parsed,event);node.rules.observe(parsed,feed.sourceId,event.getString("at"));node.incidents.observe(parsed,event)
 }
}
