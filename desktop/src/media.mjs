import videoRules from '../../app/src/main/assets/core/mesh-rules.js';
import {VideoAssociation} from './video-association.mjs';
import {reviewVideoObjects} from './video-identity-review.mjs';
import {NightSignals} from './night-signals.mjs';
import {desktopPython} from './desktop-platform.mjs';
import {monitorRules,rulePath,StillnessWatches} from './stillness-watch.mjs';
import {activeVideoEvents,applyVideoEvents,dueVideoEventReviews,markVideoEventReview} from './video-event-lifecycle.mjs';
import {hasTranscriptText} from './event-database.mjs';
import {selectKeyframes} from './keyframes.mjs';
import {SceneBaseline} from './scene-baseline.mjs';
import{matchesEcho,playingDuring,relevantPlayback}from'./speech-echo.mjs';
import{voiceAnchor}from'./voice-similarity.mjs';
import {ConversationVoices} from './conversation-voices.mjs';
import{exportVideoWindow}from'./video-window.mjs';
import{visionMode}from'./model-policy.mjs';
import{VideoClipGate,OngoingExerciseGate,ReviewedFrameGate,CameraMotionZones,measureMotionZones}from'./video-gate.mjs';
import {cameraInventory,inventoryDue,inventoryVersion} from './camera-inventory.mjs';
import {VideoPersonTrack} from './video-person-track.mjs';
import {PendingPeople} from './pending-people.mjs';
import {observeNewMembers,acceptVideoPeople} from './observed-members.mjs';
import{routineVideoPrompt,videoPrompt,videoPromptContext,parseAnalysis,briefPreviousAnalysis,resolveVideoMemberReferences,isUnchangedObservation}from'./video-analysis.mjs';
import {AudioWindow} from './audio-window.mjs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdirSync,writeFileSync,appendFileSync,readFileSync,existsSync,statSync,readdirSync,unlinkSync,truncateSync} from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {ffmpeg,videoFrame,recordingEvidenceFrame} from './video-tools.mjs';
import {screenMask} from './screen-mask.mjs';
import {cosine} from './models.mjs';
import {safePath} from './store.mjs';
const iso=t=>new Date(t).toISOString(),stamp=t=>iso(t).replaceAll(':','-');
function wav(pcm,rate=16000){const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(pcm.length+36,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm])}
export class Media {
 constructor(node,sourceId=node.id){this.n=node;this.sourceId=sourceId;this.ring=[];this.audioWindow=new AudioWindow();this.sessions=new Map();this.pending=new Map();this.voiceTestUntil=0;this.followup=null;this.group=new ConversationVoices();this.fragments=[];this.audioQueue=Promise.resolve();this.analysisBusy=false;this.clipGate=new VideoClipGate();this.reviewedFrameGate=new ReviewedFrameGate();this.motionZones=new CameraMotionZones();this.videoAssociation=new VideoAssociation(node);this.exerciseGate=new OngoingExerciseGate();this.clipQueue=[];this.lastAnalysis=0;this.lastObservation=null;this.personTrack=new VideoPersonTrack();this.pendingPeople=new PendingPeople(node,sourceId);this.stillness=new StillnessWatches(result=>this.n.record('stillness_watch_closed',{camera:this.sourceId,...result}));this.jobs=new Map();this.echo=node.echoReferences||=([]);this.mic=false;this.camera=false;this.lastCapture=0;this.enrollment=null;mkdirSync(path.join(node.root,'recordings'),{recursive:true});mkdirSync(path.join(node.root,'audio'),{recursive:true});mkdirSync(path.join(node.root,'frames'),{recursive:true})}
 captureStatus(){const active=Date.now()-this.lastCapture<6000;return{state:this.error?'异常':active?'正常':'未连接',error:this.error||'',recording:active&&this.camera,microphone_active:active&&this.mic,camera:active&&this.camera,format:'WebM · 摄像头原帧率，含可用音轨',bytes:this.recordingBytes()}}
 heartbeat(b){
  const now=Date.now(),same=this.captureOwner===b.client_id&&(!this.capturePage||this.capturePage===b.page_id);
  if(b.release){if(same){this.captureOwner=null;this.capturePage=null;this.leaseAt=0;this.mic=false;this.camera=false;this.lastCapture=0;this.n.emit({type:'changed'})}return{released:same}}
  const busy=this.captureOwner&&now-(this.leaseAt||0)<6000;
  if(busy&&this.captureOwner!==b.client_id){const e=Error('本机采集正在另一个页面运行，本页面仍可查看与操作');e.code='capture_busy';throw e}
  if(!b.claim&&this.capturePage&&this.capturePage!==b.page_id){const e=Error('采集连接已由刷新后的页面接管');e.code='capture_stale';throw e}
  if(b.client_id)this.captureOwner=b.client_id;
  if(b.claim||!this.capturePage)this.capturePage=b.page_id;
  this.leaseAt=now;this.error='';return{ok:true}
 }

 releaseVad(){const worker=this.vad;if(!worker)return;this.vad=null;if(worker.stdin.writable)worker.stdin.end(JSON.stringify({op:"flush"})+"\n");}
 startVad(session,started){if(this.vadSession===session&&this.vad)return;this.vad?.stdin.end();this.vadSession=session;const p=spawn(desktopPython(this.n.project),['-u',path.join(this.n.project,'desktop/src/vad-worker.py'),path.join(this.n.project,'model-bundle')],{cwd:this.n.root,windowsHide:true,env:{...process.env,PYTHONUTF8:'1'},stdio:['pipe','pipe','pipe']});this.vad=p;p.stderr.on('data',b=>this.n.log('vad',b.toString().slice(0,1000)));createInterface({input:p.stdout}).on('line',line=>{try{const b=JSON.parse(line);if(b.type==='ready')p.ready=true;if(b.type==='segment')this.audioQueue=this.audioQueue.then(()=>this.segment(b)).catch(e=>this.n.record('asr_error',{error:e.message}));if(b.type==='flushed')this.audioQueue=this.audioQueue.then(()=>{const e=this.enrollment;if(e?.finishReject){const reject=e.finishReject;delete e.finishReject;delete e.finishResolve;reject(Error('请至少朗读3秒有效语音，再点击录制结束'))}});if(b.type==='error'){this.error=b.error;this.n.emit({type:'alert',persistent:true,source:'vad',text:b.error})}}catch{}});p.on('exit',()=>{if(this.vad===p)this.vad=null});const config=this.n.store.value('config/voice',{});p.stdin.write(JSON.stringify({op:'configure',session,started_ms:started,...config})+'\n')}
 audio(b){if(!Number.isSafeInteger(b.seq)||!b.session||!b.started_ms)throw Error('音频顺序或时间戳缺失');const bytes=Buffer.from(b.pcm||'','base64');if(bytes.length>64000||bytes.length%2)throw Error('音频块应为PCM16单声道16kHz');let session=this.sessions.get(b.session)||this.n.store.meta('audio-session:'+b.session,null);if(!session){if(b.seq!==0)throw Error('音频会话缺少首块，请重连');session={next:0,file:stamp(b.started_ms)+'-'+this.sourceId.replace(/[^A-Za-z0-9]/g,'').slice(0,8)+'.pcm',started:b.started_ms};this.sessions.set(b.session,session)}if(b.seq<session.next)return{duplicate:true,seq:b.seq};if(b.seq!==session.next)throw Error('音频块缺失，等待前一块');this.n.nightSignals??=new NightSignals(this.n);this.n.nightSignals.audio(this.sourceId,bytes,b.started_ms,playingDuring(this.echo,b.started_ms,b.started_ms+1000));this.audioWindow.add(bytes,b.started_ms,b.session);appendFileSync(safePath(path.join(this.n.root,'audio'),session.file),bytes);session.next++;this.n.store.setMeta('audio-session:'+b.session,session);if(!this.enrollment&&this.voiceTestUntil<=Date.now()&&(this.n.inputs.source(this.sourceId)?.transcribe===false||this.n.store.value('config/terminal_capture',{}).nodes?.[this.sourceId]?.audio===false)){this.lastCapture=Date.now();return{received:true,seq:b.seq,transcribe:false}}if(this.n.localModels?.released.has('vad-builtin')){this.lastCapture=Date.now();this.mic=true;return{received:true,seq:b.seq,transcribe:false}}this.startVad(b.session,b.started_ms);this.vad.stdin.write(JSON.stringify(b)+'\n');this.lastCapture=Date.now();this.mic=true;return{received:true,seq:b.seq}}
 async segment(b){if(!this.n.running)return;const config=this.n.store.value('config/voice',{}),pcm=Buffer.from(b.pcm,'base64'),file=stamp(b.started_ms)+'-'+this.sourceId.replace(/[^A-Za-z0-9]/g,'').slice(0,8)+'.wav';writeFileSync(safePath(path.join(this.n.root,'audio'),file),wav(pcm));if(this.enrollment?.expires_at<Date.now())this.finishEnrollment();if(this.enrollment?.type==='voice'&&b.started_ms<this.enrollment.started_ms)return;if(this.enrollment?.type==='voice'&&pcm.length<96000)return;if(this.enrollment?.type==='voice'&&pcm.length>=96000){const request=this.enrollment;try{const r=await this.n.models.workerRequest('embedding',{pcm:b.pcm});if(!r.embedding)throw Error('没有获得有效声纹');const id=randomUUID(),dir=path.join(this.n.root,'members',request.memberId,'voiceprints');mkdirSync(dir,{recursive:true});writeFileSync(path.join(dir,id+'.wav'),wav(pcm));this.n.store.put('people/'+request.memberId+'/voice-samples/'+id,{sample_id:id,model:'eres2netv2-common',embedding:r.embedding,input_device_id:this.sourceId,recorded_at:iso(b.started_ms),audio_file:id+'.wav',audio_owner_id:this.n.id,duration_ms:pcm.length/32});this.n.emit({type:'changed'});request.finishResolve?.({saved:true});delete request.finishReject;delete request.finishResolve;return}catch(e){request.finishReject?.(e);delete request.finishReject;delete request.finishResolve;throw e}finally{this.finishEnrollment()}}
 const guards=Object.values(this.n.store.prefix('runtime/voice-enrollment/'));if(guards.some(g=>(g.active&&g.expires_at>Date.now())||(g.started_ms&&b.started_ms<=g.ended_ms&&b.started_ms+pcm.length/32>=g.started_ms))){this.pending.clear();this.fragments=[];return}
 if(this.taskReplay&&b.started_ms<this.taskReplay.end&&b.started_ms+pcm.length/32>this.taskReplay.start)return;
 const result=await this.n.models.run('asr',{pcm:b.pcm,_continuous_asr:true}),testing=this.voiceTestUntil>Date.now();if(Object.values(this.n.store.prefix('runtime/voice-enrollment/')).some(g=>(g.active&&g.expires_at>Date.now())||(g.started_ms&&b.started_ms<=g.ended_ms&&b.started_ms+pcm.length/32>=g.started_ms))){this.pending.clear();this.fragments=[];return}for(const row of result.speakers||[]){const text=row.text?.trim();if(!hasTranscriptText(text))continue;const start=Math.round(b.started_ms+row.start*1000),end=Math.round(b.started_ms+row.end*1000);if(matchesEcho(this.echo,text,start,end)||(row.raw_text&&matchesEcho(this.echo,row.raw_text,start,end))){this.n.record('transcript_filtered_echo',{text,start_ms:start,end_ms:end,source_audio:file});continue}let person=row.speaker||{name:'未知用户'};const room=this.n.domain.roomId(this.sourceId)||this.n.domain.roomId(this.n.id);
const tailMs=end-start<=900&&!text.includes(config.wakeKeyword||config.assistantName||"小云")&&!person.member_id?900:0;
const playback=relevantPlayback(this.echo,start-tailMs,end,this.group.session,source=>!!room&&this.n.domain.roomId(source)===room);if(playback.length){if(playback.some(reference=>!reference.local&&reference.session!==this.group.session)||row.overlap||!this.group.isInitiator(person,row.voice_reference?.embedding,config.continuationSimilarity??.55)){this.n.record('transcript_filtered_playback',{text,speaker:person,input_device:this.sourceId,source_audio:file,start_ms:start,end_ms:end,reason:'播报期间仅对话发起人可打断'});continue}if(playingDuring(this.echo,Date.now(),Date.now()+1))this.n.conversationTasks.interrupt(this.sourceId,this.group.session)}if(!testing&&!row.overlap&&!playback.length&&this.n.assist&&Date.now()-end<45000){
 const frames=this.ring.filter(frame=>frame.time>=start-100&&frame.time<=end+100).slice(-12);
 const offset=Math.max(0,Math.round(row.start*16000)*2),limit=Math.min(pcm.length,Math.round(row.end*16000)*2);
 const fusion=await this.n.assist.speech({source:this.sourceId,start,end,text,audio:person,voice:row.voice_reference,frames,
  pcm:offset<limit&&limit-offset<=448000?pcm.subarray(offset,limit).toString('base64'):null});
 if(!this.n.running)return;
 if(fusion.speaker)person=fusion.speaker;
 if(!playback.length&&person.member_id){
  const answer=await this.n.assist.voiceAnswer(text,person.member_id,this.sourceId).catch(error=>({handled:true,reply:error.message}));
  if(answer?.handled){await this.n.speech({text:answer.reply,_input_device:this.sourceId});continue;}
 }
 if(fusion.grounded){row.grounded=fusion.grounded;}
}const key=person.member_id||person.voice_session_id||row.local_speaker||'unknown';this.n.record(testing?'voice_test_segment':'transcript',{text,raw_text:row.raw_text,speaker:person,local_speaker:row.local_speaker,overlap:!!row.overlap,input_device:this.sourceId,source_audio:file,start_ms:start,end_ms:end,processing_ms:result.processing_ms,asr_model:result.asr_model});if(testing||Date.now()-b.started_ms>120000)continue;const commandText=row.grounded?text+'（手势确认目标：'+row.grounded.name+'；设备 ID '+row.grounded.target_id+'）':text;
this.fragments.push({text:commandText,speaker:structuredClone(person),start,end,source:file,vector:row.voice_reference?.embedding,overlap:!!row.overlap});let chosen=key;if(!this.pending.has(chosen)&&(result.speakers||[]).length===1&&this.pending.size===1){const [oldKey,old]=[...this.pending][0],conflict=old.speaker.member_id&&person.member_id&&old.speaker.member_id!==person.member_id;if(!conflict&&cosine(old.vector,row.voice_reference?.embedding)>=(config.continuationSimilarity||.55))chosen=oldKey}const previous=this.pending.get(chosen)||{text:'',speaker:person,started:start,sources:[],vector:row.voice_reference?.embedding,overlap:false};previous.text+=text;previous.sources.push(file);previous.overlap||=row.overlap;if(person.member_id)previous.speaker=person;this.pending.set(chosen,previous)}if(testing||Date.now()-b.started_ms>120000){this.pending.clear();this.fragments=[];return}if(!b.silence)return;this.pending.clear();const fragments=this.fragments;this.fragments=[];const batch=this.group.collect(fragments,config.wakeKeyword||config.assistantName||'小云',{busy:this.n.conversationTasks.occupied(this.sourceId),seconds:config.continuationSeconds??10,threshold:config.continuationSimilarity??.55,allowPrompt:!!this.promptIncident&&Date.now()<=this.promptUntil});if(!batch)return;this.followup={person:batch.speaker.conversation_voice_id,member:batch.speaker.member_id,vector:batch.vector,session:batch.session,after:this.group.after,until:this.group.until};const prompted=!!this.promptIncident&&batch.started<=this.promptUntil;const claim=voiceAnchor(batch.speaker.utterances,config.wakeKeyword||config.assistantName||'小云',batch.text,batch.started);if(!prompted&&!await this.n.mesh.claimVoice(claim.text,claim.started,this.sourceId,(batch.continuation?4:0)+(batch.speaker.member_id?2:0)+(batch.vector?.length&&!batch.speaker.utterances?.some(u=>u.overlap)?1:0))){this.group.close();this.followup=null;this.n.record('voice_duplicate_suppressed',{dedup_anchor:claim.text,conversation_id:batch.session,input_device:this.sourceId,started_ms:batch.started});return}this.n.record('voice_request_queued',{conversation_id:batch.session,continuation:batch.continuation,input_device:this.sourceId,text:batch.text,utterances:batch.speaker.utterances,batch_per_silence:true});this.n.conversationTasks.enqueueVoice({text:batch.text,speaker:batch.speaker,conversation_id:batch.session,continuation:batch.continuation,inputDevice:this.sourceId,source_audio:batch.sources,mode:prompted?'incident':'fast',incident_id:prompted?this.promptIncident:undefined,is_human_response:prompted}).catch(e=>this.n.record('agent_error',{error:e.message,conversation_id:batch.session}))}

 openFollowup(session){if(!session||this.followup?.session!==session)return;const seconds=this.n.store.value('config/voice',{}).continuationSeconds??10;this.group.open(session,Date.now(),seconds);this.followup.after=this.group.after;this.followup.until=this.group.until;this.n.emit({type:'listening',until:this.followup.until})}

 finishEnrollment(){this.enrollment?.finishReject?.(Error('录制已结束或已取消'));const started_ms=this.enrollment?.started_ms||0;this.enrollment=null;clearTimeout(this.enrollmentTimer);this.n.store.put('runtime/voice-enrollment/'+this.sourceId,{active:false,expires_at:0,started_ms,ended_ms:Date.now()})}
 async enroll(op,b){if(op==='member.enroll.voice'){if(b.finish){if(!this.enrollment)return{status:'finished'};if(!this.vad?.stdin?.writable)throw Error('尚未收到有效音频，请先朗读文案');if(this.enrollment.finishResolve)throw Error('正在保存声纹');return new Promise((resolve,reject)=>{this.enrollment.finishResolve=resolve;this.enrollment.finishReject=reject;this.vad.stdin.write(JSON.stringify({op:'flush'})+'\n')})}if(b.cancel){this.finishEnrollment();return{cancelled:true}}if(this.enrollment)throw Error('该设备正在录制声纹');if(this.n.localModels?.released.has('vad-builtin')||this.n.localModels?.released.has('speakers-builtin'))throw Error('录入声纹需要加载声纹和语音检测模型');await this.n.models.load('speaker');this.enrollment={type:'voice',memberId:b.memberId,started_ms:Date.now(),expires_at:Date.now()+60000};this.pending.clear();this.fragments=[];this.group.close();this.n.store.put('runtime/voice-enrollment/'+this.sourceId,{active:true,started_ms:this.enrollment.started_ms,expires_at:this.enrollment.expires_at});clearTimeout(this.enrollmentTimer);this.enrollmentTimer=setTimeout(()=>this.finishEnrollment(),60000);try{if(this.sourceId===this.n.id)await this.n.capture.temporary({audio:true,seconds:60})}catch(e){this.finishEnrollment();throw e}return{recording:true,minimum_seconds:3,input_device_id:this.sourceId}}if(b.video){if(this.sourceId===this.n.id)this.n.capture.enrollVideo(b.memberId).catch(e=>this.n.emit({type:'alert',text:e.message}));else throw Error('请在来源终端录入形象视频');return{recording:true,seconds:5,input_device_id:this.sourceId}}const photo=b.photo??this.preview().jpeg;const bytes=Buffer.from(typeof photo==='string'?photo:'','base64');if(bytes.length<4||bytes.length>600000||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255)throw Error('照片不是有效的 JPEG');const id=stamp(Date.now())+'-'+randomUUID().slice(0,8)+'-photo',dir=path.join(this.n.root,'members',b.memberId,'images');mkdirSync(dir,{recursive:true});writeFileSync(path.join(dir,id+'.jpg'),bytes);const meta={id,member_id:b.memberId,type:'image/jpeg',file:id+'.jpg',asset_owner_id:this.n.id,input_device_id:b.capture_device||this.sourceId,captured_at:iso(Date.now())};this.n.store.put('people/'+b.memberId+'/media/'+id,meta);if(!this.n.store.value('people/'+b.memberId+'/appearance'))this.n.store.put('people/'+b.memberId+'/appearance',{...meta,media_id:id});return{saved:true,id}}
 frame(b){const jpeg=Buffer.from(b.jpeg||'','base64');if(jpeg.length>600000||jpeg.length<4||jpeg[0]!==255||jpeg[1]!==216)throw Error('JPEG画面无效');const time=Number(b.time_ms);if(!Number.isFinite(time)||Math.abs(time-Date.now())>60000)throw Error('画面时间无效');this.n.nightSignals??=new NightSignals(this.n);this.n.nightSignals.frame(this.sourceId,b.luma,Number(b.score)||0,time);this.lastCapture=Date.now();this.camera=true;this.lastFrame={time,jpeg:b.jpeg,score:Math.max(0,Math.min(1,Number(b.score)||0)),luma:b.luma?.length===2304?Buffer.from(b.luma):undefined};if(b.analysis===false)return{received:true,analysis:false};this.n.attention?.sample(this.sourceId,this.lastFrame);this.ring.push(this.lastFrame);while(this.ring.length&&this.ring[0].time<time-15000)this.ring.shift();const base=this.n.store.value('config/video',{}),cfg={...base,...base.cameras?.[this.sourceId]},scene=this.n.timeline.sceneKnowledge,manualSince=scene.manualSince(this.sourceId),analysisEnabled=cfg.enabled&&this.n.inputs.source(this.sourceId)?.analyse!==false;if(!analysisEnabled&&!manualSince){this.clipGate.reset();this.exerciseGate.reset();this.stillness.reset();this.clipQueue=[];return{received:true,analysis:false}}const attentions=videoRules.activeVideoAttention(Object.values(this.n.store.prefix('config/attention/')),this.sourceId,Date.now()).filter(a=>a.triggerMode!=='quick_check'&& !a.plan);const attentionScale=videoRules.videoAttentionScale(attentions),normalScale=Math.min(this.exerciseGate.thresholdScale(time),attentionScale),baseThreshold=cfg.changeThreshold??.02;const gateConfig={...cfg,changeThreshold:baseThreshold*normalScale};this.baseline??=new SceneBaseline(this.n,this.sourceId);const cameraConfig=base.cameras?.[this.sourceId];const moved=cameraConfig?.screenRegion?this.n.store.value('life/screen-suggestion/'+this.sourceId)?.moved_at||0:0;const screenRegion=moved>(cameraConfig?.screenRegionSavedAt||0)?null:cameraConfig?.screenRegion;try{const saved=this.baseline.sample(this.lastFrame,b.luma,screenRegion,manualSince);if(manualSince?saved:this.lastFrame.time-(this.baseline.quietSince||this.lastFrame.time)>=60000)scene.settlePose(this.sourceId,this.lastFrame.time,!!saved)}catch(e){this.n.log('scene_baseline',e.message)}if(!analysisEnabled)return{received:true,analysis:false};const wholeHome=this.n.harnessVideo?.enabled();if(!wholeHome)this.initialInventory(this.lastFrame);if(!wholeHome&&!this.analysisBusy&&this.baseline.quietSince&&this.lastFrame.time-this.baseline.quietSince>=180000&&this.lastFrame.time-(this.lastQuietCheck||0)>=5000){this.lastQuietCheck=this.lastFrame.time;this.n.timeline.sceneKnowledge.quietReview(this.sourceId,this.lastFrame,this.baseline,this.previousObservation()).catch(error=>this.n.log('scene_quiet',error.message));}const layout=this.motionZones.layout(this.n.store,this.sourceId,time);
 const previous=this.ring.at(-2),earlier=this.ring.at(-3);
 const input=this.lastFrame;
 const mask=layout?screenMask(64,36,screenRegion):null;
 let motionPolicy=gateConfig;
 if(layout&&previous?.luma&&input.luma&&time-previous.time<=2000){
  const thresholds=videoRules.motionZoneThresholds(baseThreshold,false,normalScale);
  const measured=measureMotionZones(previous.luma,input.luma,layout,thresholds,mask,earlier?.luma);
  input.rawScore=input.score;
  input.score=measured.score;
  motionPolicy={...gateConfig,changeThreshold:thresholds.global};
 }
 if(wholeHome){
  this.n.harnessVideo.observeMotion(this.sourceId,input,motionPolicy.changeThreshold??.02);
  const change=this.clipGate.push(input,{...motionPolicy,quickCheck:true});
  const review=this.stillnessClip(time)||(!change&&!this.clipGate.frames.length&&
   this.openEventReviewClip(time,!!attentions.length));
  if(review&&change)this.n.harnessVideo.collect(review,this,attentions);
  const clip=change||(review?.reason==='open_event_review'?{...review,quickCheck:true}:review);
  if(clip)this.n.harnessVideo.collect(clip,this,attentions);
  return {received:true,analysis:!!clip,batch:true};
 }
 const watch=this.stillnessClip(time);const clip=watch||this.reviewedFrameClip(input,baseThreshold,screenRegion,layout,attentionScale)||this.openEventReviewClip(time,!!attentions.length)||this.clipGate.push(input,motionPolicy,!!attentions.length)||(!this.reviewedFrameGate.reference?this.activitySettledClip(time):null);if(clip){if(this.clipQueue.length>=2){const skipped=this.clipQueue.shift();this.n.record('video_gate_deferred',{camera:this.sourceId,started_ms:skipped.clip.start,ended_ms:skipped.clip.end,reason:'analysis_backpressure',original_recording_retained:true})}const audio=cfg.audioAnalysis===false?{meta:{audio_present:false,reason:"disabled"}}:this.audioWindow.slice(clip.start,clip.end);if(watch)this.clipQueue.unshift({clip,attentions,audio});else this.clipQueue.push({clip,attentions,audio});this.drainAnalysis()}return{received:true,analysis:!!clip}}
 reviewedFrameClip(frame,threshold,region,layout,sensitivityScale=1){
  if(!frame.luma)return null;
  const gate=this.reviewedFrameGate;
  if(!gate.reference&&!this.restoredReviewedFrame){
   this.restoredReviewedFrame=true;
   const stored=this.n.store.meta('review-tail:'+this.sourceId,null);
   if(stored?.luma){gate.remember({time:stored.time,luma:Buffer.from(stored.luma,'base64')});this.reviewedTailImage=stored.jpeg;}
   const saved=this.n.store.value('observations/latest/'+this.sourceId);
   const tail=saved?.frames?.at(-1);
   if(tail?.file&&tail.time_ms&&(!gate.reference||gate.reference.time===tail.time_ms)){
    try{this.reviewedTailImage=readFileSync(safePath(path.join(this.n.root,'frames'),tail.file)).toString('base64')}catch{}
   }
   if(!gate.reference&&tail?.file&&tail.time_ms){
    const child=spawn(ffmpeg(this.n.project),['-v','error','-i',safePath(path.join(this.n.root,'frames'),tail.file),'-vf','scale=64:36,format=gray','-frames:v','1','-f','rawvideo','pipe:1'],{windowsHide:true,stdio:['ignore','pipe','ignore']});
    const chunks=[];
    child.stdout.on('data',chunk=>chunks.push(chunk));
    child.on('error',()=>{});
    child.on('close',code=>{if(code===0)gate.remember({time:tail.time_ms,luma:Buffer.concat(chunks)})});
   }
  }
  const key=JSON.stringify(region);
  if(key!==this.reviewMaskKey){this.reviewMaskKey=key;this.reviewMask=screenMask(64,36,region);gate.candidate=null}
  // Network snapshots may arrive seconds apart. Confirm the change across real samples,
  // but keep the submitted window capped at four seconds.
  const previousFrame=this.ring.at(-2);
  const gap=previousFrame?frame.time-previousFrame.time:0;
  const sparseInput=!!this.n.inputs?.source(this.sourceId)&&gap>1500&&gap<=8000;
  const thresholds=videoRules.motionZoneThresholds(threshold,true,sensitivityScale);
  let measured;
  const score=(a,b)=>{
   const result=measureMotionZones(a,b,layout,thresholds,this.reviewMask);
   measured??=result;
   return result;
  };
  const change=gate.score(frame,thresholds?.global??threshold,this.reviewMask,
   {maxSampleGap:sparseInput?8000:1500,zoneMeasure:layout?score:undefined,settleThreshold:.035});
  if(!change||this.analysisBusy||this.clipQueue.length||frame.time-(this.lastStableChangeReview||0)<12000)return null;
  const frames=this.ring.filter(row=>row.time>=frame.time-4000);
  if(frames.length<2&&!sparseInput)return null;
  this.clipGate.reset();
  this.lastStableChangeReview=frame.time;
  const start=frames.length<2?frame.time-4000:frames[0].time;
  return {frames,start,end:frame.time,reason:'stable_change_since_review',threshold:thresholds?.global??threshold,reference_change:change,zone_scores:measured,reference_at_ms:gate.reference.time,reference_jpeg:this.reviewedTailImage};
 }
 openEventReviewClip(end,temporary){
  if(this.analysisBusy||this.clipQueue.length||end-(this.openReviewCheckedAt||0)<(temporary?1000:15000))return null;
  this.openReviewCheckedAt=end;
  const due=dueVideoEventReviews(this.n.store,this.sourceId,end,temporary);
  if(!due.length)return null;
  const frames=this.ring.filter(frame=>frame.time>=end-4000);
  if(!frames.length||(frames.length<2&&!this.n.inputs?.source(this.sourceId)))return null;
  markVideoEventReview(this.n.store,this.sourceId,end);
  this.clipGate.reset();
  return {frames,start:frames.length===1?end-4000:frames[0].time,end,reason:'open_event_review',openEvents:due};
 }
 stillnessClip(end){
  if(!this.stillness.active.size||this.n.store.value('config/model_runtime',{}).paused)return null;
  const pose=this.n.store.value('scene/pose/'+this.sourceId,{}).revision||0;
  const reviews=this.stillness.sample(end,this.lastFrame.luma,pose,id=>!!this.n.store.value('life/event-ended/'+id)).filter(w=>{
   if(!w.rule_id)return true;
   const rule=this.n.store.value(rulePath(w.rule_id,true));
   return rule?.enabled!==false&&rule?.stillness;
  });
  if(!reviews.length)return null;
  const frames=this.ring.filter(frame=>frame.time>=end-4000);
  return {frames,start:frames[0].time,end,reason:'stillness_review',stillness:reviews};
 }
 activitySettledClip(end){
  const quiet=this.baseline.quietSince;
  if(!quiet||end-quiet<3000||this.analysisBusy||this.clipQueue.length||
   quiet<=this.reviewedQuietPeriod||end-(this.lastSettledReview||0)<30000)return null;
  this.reviewedQuietPeriod=quiet;
  const observed=this.previousObservation();
  if(observed?.analysis?.occupancy==='empty'||end-(observed?.time_ms||0)>180000)return null;
  if(!activeVideoEvents(this.n.store,this.sourceId,end).some(event=>event.camera===this.sourceId&&end-event.last_seen_ms<=180000))return null;
  const frames=this.ring.filter(frame=>frame.time>=end-4000);
  if(frames.length<2)return null;
  this.lastSettledReview=end;
  return {frames,start:frames[0].time,end,reason:'activity_settled'};
 }
 drainAnalysis(){if(this.analysisBusy||!this.n.running)return;const job=this.clipQueue.shift();if(!job)return;this.analyze(job.attentions,job.clip,job.audio).catch(e=>{if(e.code==='SERVICE_STOPPED'||!this.n.running)return;this.exerciseGate.analyzed(null,job.clip.end);this.n.record('video_error',{camera:this.sourceId,error:e.message})}).finally(()=>this.drainAnalysis())}

 preview(){if(!this.lastFrame||Date.now()-this.lastFrame.time>6000)throw Error('摄像头尚未连接，或后台采集已停止');return{jpeg:this.lastFrame.jpeg,captured_at:iso(this.lastFrame.time),source_device_id:this.sourceId}}
 async frames(b){const end=Date.parse(b.to||iso(Date.now())),start=Date.parse(b.from||iso(end-4000)),count=Math.min(8,Math.max(1,b.max_frames||4)),frames=[];if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)throw Error('视频时间范围无效');const segments=this.n.store.recordingQuery(this.n.id,{camera:b.camera||this.sourceId,from:start,to:end,limit:100});for(let i=0;i<count;i++){const target=count===1?end:start+(end-start)*i/(count-1),f=(b.camera&&b.camera!==this.sourceId?[]:this.ring).reduce((best,row)=>!best||Math.abs(row.time-target)<Math.abs(best.time-target)?row:best,null);if(f&&Math.abs(f.time-target)<700&&b.frame_detail!=='point'){if(!frames.some(x=>x.time_ms===f.time))frames.push({time_ms:f.time,jpeg:f.jpeg});continue}const record=segments.find(r=>r.device===(b.camera||this.sourceId)&&target>=r.started_ms&&target<=r.ended_ms);if(b.frame_detail&&record){try{const item=await recordingEvidenceFrame(this.n.project,safePath(path.join(this.n.root,'recordings'),record.file),target-record.started_ms,b.frame_detail==='point');const captured=item.offset_ms===null?null:record.started_ms+item.offset_ms;if(captured===null||Math.abs(captured-target)<700){frames.push({time_ms:captured??target,captured_at_ms:captured,jpeg:item.jpeg,requested_frame_time:captured===null,original_detail:b.frame_detail==='point'});continue}}catch(e){this.n.log('historical_frame',e.message)}}if(b.frame_detail){if(f&&Math.abs(f.time-target)<700)frames.push({time_ms:f.time,jpeg:f.jpeg});continue}if(!record)continue;try{const jpeg=await videoFrame(this.n.project,safePath(path.join(this.n.root,'recordings'),record.file),(target-record.started_ms)/1000);frames.push({time_ms:target,jpeg,requested_frame_time:true})}catch(e){this.n.log('historical_frame',e.message)}}return{device:this.sourceId,frames}}

 initialInventory(frame){
  const room=this.n.domain.roomId(this.sourceId);
  if(!room||this.inventoryBusy||this.analysisBusy||frame.time<(this.inventoryRetryAt||0)||this.n.store.value('config/model_runtime',{}).paused)return;
  const quietSince=this.baseline.quietSince;
  if(!quietSince||frame.time-quietSince<12000||!this.baseline.shapeAt(frame.time)?.usable)return;
  const key='scene/inventory/'+this.sourceId,previous=this.n.store.value(key);
  const scene=this.n.timeline.sceneKnowledge.summary(this.sourceId);
  const pose=this.n.store.value('scene/pose/'+this.sourceId,{});
  if(pose.pending||!inventoryDue(previous,room,pose.revision||0,scene.revision,frame.time)){this.inventoryRetryAt=frame.time+60000;return}
  this.inventoryBusy=true;
  this.inventoryRetryAt=frame.time+15*60000;
  const attempts=previous?.version===inventoryVersion&&previous.room_id===room&&previous.pose===(pose.revision||0)?(previous.attempts||0)+1:1;
  cameraInventory(this.n,this.sourceId,{jpeg:frame.jpeg,time_ms:frame.time}).then(result=>{
   this.n.store.put(key,{room_id:room,at:frame.time,saved:result.saved,incomplete:result.incomplete,attempts,version:inventoryVersion,pose:pose.revision||0,region_revision:scene.revision});
  }).catch(error=>this.n.log('camera_inventory',error.message)).finally(()=>{this.inventoryBusy=false});
 }
 previousObservation(){const saved=this.n.store.value('observations/latest/'+this.sourceId);if(!saved||saved.camera!==this.sourceId)return null;const time=Number(saved.time_ms)||Date.parse(saved.at||saved.timestamp);if(!Number.isFinite(time))return null;return{camera:this.sourceId,at:iso(time),time_ms:time,analysis:saved.analysis||saved.observation||saved}}
 async analyze(attentions,clip,capturedAudio){if(clip?.stillness&&Date.now()-clip.end>90000)return;this.analysisBusy=true;try{const end=clip?.end??this.lastFrame.time,start=clip?.start??end-4000,available=clip?.frames??(await this.frames({from:iso(start),to:iso(end),max_frames:4})).frames.map(f=>({time:f.time_ms,jpeg:f.jpeg})),frames=selectKeyframes(available).map(f=>({time_ms:f.time,offset_ms:f.time-start,jpeg:f.jpeg})),previous=this.previousObservation(),base=this.n.store.value('config/video',{}),guidance={...base,...base.cameras?.[this.sourceId]},rules=[...monitorRules(this.n.store).filter(r=>r.enabled!==false&&(!r.camera||r.camera===this.sourceId)).flatMap(r=>this.n.agent?.pendingVideoRule?.(r)??[r]),...this.n.scheduled.prompts(this.sourceId)];const peak=Math.max(...(clip?.frames||[]).map(f=>f.score||0),0);
 const screenProbe=this.n.timeline.requestScreen(this.sourceId,end);
 const currentAttention=Object.values(this.n.store.prefix('config/attention/')).some(a=>a.triggerMode!=='quick_check'&&!a.plan&&a.enabled!==false&&a.expiresAt>Date.now()&&(!a.camera||a.camera===this.sourceId));
 const needsEveryClip=['stillness_review','activity_settled','stable_change_since_review','open_event_review'].includes(clip?.reason)||screenProbe||attentions.length>0||currentAttention||this.n.timeline.sceneKnowledge.manualSince(this.sourceId)>0;
 if(clip&&!this.exerciseGate.shouldAnalyze(start,end,peak,needsEveryClip)){
  this.n.record('video_gate_deferred',{camera:this.sourceId,started_ms:start,ended_ms:end,reason:'ongoing_exercise',original_recording_retained:true});
  return;
 }
 this.n.record('video_gate',{camera:this.sourceId,started_ms:start,ended_ms:end,reason:clip?.reason||'visual_change',frames:frames.length,peak_change:peak,reference_change:clip?.reference_change,zone_scores:clip?.zone_scores,reference_at_ms:clip?.reference_at_ms,change_threshold:clip?.threshold??.02,required_motion_frames:2,frame_selection:"motion_keyframes"});let scene=this.baseline?.reference(end);if(scene?.image)scene=await this.baseline.referenceForAnalysis(end,async at=>(await this.n.timeline.detailFrame({source_device_id:this.sourceId,at_ms:at})).jpeg);const pose=this.n.store.value('scene/pose/'+this.sourceId,{}).revision||0,personAnchors=this.personTrack.candidates(start,pose,id=>{const p=this.n.store.value('people/'+id+'/profile');return p?.kind==='person'&&!['merged','removed'].includes(p.status)});const ongoingEvents=activeVideoEvents(this.n.store,this.sourceId,end,clip?.openEvents);const compact=this.exerciseGate.compactReview&&!needsEveryClip;const objects=await this.n.timeline.sceneKnowledge.objectAnalysis(this.sourceId,frames[0]?.time_ms||start,frames[0]?.jpeg,compact,false,ongoingEvents);const pending=this.pendingPeople.context(end,pose);const commonPrefix=videoRules.videoSharedPrefix(this.sourceId,this.n.domain.room(this.sourceId),this.n.timeline.sceneKnowledge.summary(this.sourceId).coverage);const recent=videoRules.recentVideoPersonEvents(this.n.store.eventDb?.query?.({kind:'life_activity',device:this.sourceId,
  from:iso(end-900000),to:iso(end),limit:12})?.records);
 const context=videoPromptContext({camera:this.sourceId,camera_revision:pose,recent_person_events:recent.length?recent:undefined,device_name:this.n.domain.terminalName(this.sourceId),room:this.n.domain.room(this.sourceId),time:iso(end),pending_person_tracks:pending.tracks,confirmed_person_tracks:personAnchors.length?personAnchors.map(({member_id,at,bbox_2d})=>({member_id,at:iso(at),bbox_2d,name:this.n.store.value('people/'+member_id+'/profile')?.name})):undefined,previous:previous?{camera:previous.camera,at:previous.at,analysis:briefPreviousAnalysis(previous.analysis)}:null,elapsed_seconds:previous?(end-previous.time_ms)/1000:null,guidance:guidance.guidance,temporary:attentions,rules,household_followups:this.n.assist?.context(this.sourceId),controllable_lights:this.n.assist?.knownLights(this.sourceId),night_lighting_rooms:NightSignals.destinations(this.n),ongoing_events:ongoingEvents,open_event_review:clip?.openEvents,stillness_review:clip?.stillness,active_stillness:this.stillness.context(),activity_settled_check:['activity_settled','stable_change_since_review'].includes(clip?.reason)||undefined,review_tail_reference:clip?.reference_jpeg?{captured_at:iso(clip.reference_at_ms),change_score:clip.reference_change}:undefined,regional_baseline:this.n.timeline.sceneKnowledge.context(this.sourceId,compact),first_frame_objects:objects.hints,ongoing:compact?undefined:this.n.timeline.context(this.sourceId),corrections:compact?undefined:this.n.knowledge?.corrections()||"",screen_calibration_requested:screenProbe,scene_reference:scene?{captured_at:scene.captured_at,lighting:scene.lighting,image_attached:!!scene.image,image_source:scene.image_source}:null});const audio=capturedAudio??(guidance.audioAnalysis===false?{meta:{audio_present:false,reason:'disabled'}}:this.audioWindow.slice(start,end));const routes=this.n.store.value('config/pipeline',{}).stages?.vision||[{model:this.n.private.visionModel}];const needVideo=!!clip&&!clip.remoteKeyframes&&routes.some(r=>visionMode(r)==='video');let video=null;
 if(needVideo){
  try{video=await exportVideoWindow(this.n,this.sourceId,start,end)}
  catch(error){
   if(!this.n.inputs.source(this.sourceId)||!frames.length)throw error;
   this.n.log('video_keyframes_fallback',error.message);
  }
 }const personFrame=personAnchors.length&&!clip?.reference_jpeg?personAnchors.reduce((a,b)=>a.at>=b.at?a:b):null;let sentMedia;const companion=previous&&end-previous.time_ms<30000?await this.n.timeline.sceneKnowledge.companion(this.sourceId,previous.analysis?.related_view_request,start,end):[];const describeOptions={audio,video,structuredVideo:true,commonPrefix,videoContext:context,validateReply:reply=>parseAnalysis(reply,{eventReview:true,temporary:!!attentions.length}),maxTokens:compact?1600:2200,sceneReference:[...pending.media,...(clip?.reference_jpeg?[{type:'text',text:'下一张是上次送审的现场尾帧。请和本次视频对比，核对原位置的人、宠物和物品是否仍在；证据不足时说明不确定。'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+clip.reference_jpeg}}]:[]),...(personFrame?.jpeg?[{type:'text',text:'下一张是同一机位的上一张人物追踪现场帧，拍摄于 '+iso(personFrame.at)+'，仅用于核对身体位置及动作连续性。'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+personFrame.jpeg}}]:[]),...objects.references,...(companion.items||[]),...(scene?.image?[{type:'text',text:'下一张是该机位以前的清晰画面（'+scene.captured_at+'），仅用于比较遮挡和场景变化。禁止当作当前画面或作为身份、位置证据。'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+scene.image}}]:[])],keyframeMontage:guidance.keyframeMontage!==false&&!attentions.some(a=>a.object_name),referenceCamera:this.sourceId,onMedia:m=>sentMedia=m};const observation=await this.n.models.describe(frames,compact?routineVideoPrompt:videoPrompt,describeOptions);let analysis;const sentAudio=sentMedia?{...audio.meta,...sentMedia,reason:sentMedia.audio_present?'':audio.meta?.reason||'no_audio_track'}:audio.meta;try{analysis=resolveVideoMemberReferences(parseAnalysis(observation,{eventReview:true,temporary:!!attentions.length}),sentMedia?.member_reference_ids,personAnchors.map(row=>row.member_id))}catch(error){this.exerciseGate.inconclusive(end);this.n.record('video_structured_error',{camera:this.sourceId,error:error.message,call_id:sentMedia?.call_id,model:sentMedia?.model,finish_reason:sentMedia?.finish_reason,first_attempt:sentMedia?.first_attempt,started_ms:start,ended_ms:end});return}const tail=available.find(f=>f.time===frames.at(-1)?.time_ms);if(this.reviewedFrameGate.remember(tail)){this.reviewedTailImage=tail.jpeg;this.n.store.setMeta('review-tail:'+this.sourceId,{time:tail.time,luma:tail.luma.toString('base64'),jpeg:tail.jpeg})}videoRules.normalizeVideoPublicText(analysis);videoRules.validateVideoGeometry(analysis,frames.map(f=>f.time_ms-start),pending.tracks);const pendingLabels=(analysis.sightings||[]).map(row=>row?.name);const actorNames=Object.fromEntries(ongoingEvents.flatMap(event=>{
  const person=event.member_id&&this.n.store.value('people/'+event.member_id+'/profile');
  return person?.kind==='person'&&!['removed','merged'].includes(person.status)?[[event.member_id,person.name]]:[];
 }));acceptVideoPeople(this.n,analysis,frames,sentMedia?.member_reference_ids||[],{track:this.personTrack,pose,prior:personAnchors});const {anchors:actorAnchors}=videoRules.videoEventActorAnchors(analysis,ongoingEvents,this.sourceId,actorNames);await reviewVideoObjects(this.n,analysis,frames,this.sourceId,ongoingEvents,objects);await observeNewMembers(this.n,analysis,frames,this.sourceId,start,{track:this.personTrack,pose},available.map(f=>({time_ms:f.time,jpeg:f.jpeg}))).catch(e=>this.n.log('observed_member',e.message));videoRules.restoreVideoEventActors(analysis,actorAnchors);this.pendingPeople.advance(analysis,end,pose,pendingLabels,pending.imageIds,ongoingEvents);await this.n.personAppearance.save(analysis,frames,start,this.sourceId).catch(error=>this.n.log('person_appearance_save',error.message));if(scene?.image&&this.baseline.classify(analysis.scene_comparison,end))this.n.timeline.sceneKnowledge.observePose(this.sourceId,analysis.scene_comparison,end);delete analysis.stillness_review;if(clip?.stillness)analysis.stillness_review=clip.stillness;
 this.stillness.resolve(analysis,end);
 if(analysis.occupancy==='empty'||analysis.invalid_frame===true||analysis.lens_obstruction?.coverage>=.5||['camera_repositioned','camera_rotated'].includes(analysis.scene_comparison?.type))this.stillness.reset('evidence_interrupted');
 else if(Date.now()-end<=90000)this.stillness.arm(analysis,rules,Date.now(),pose,clip?.stillness,ongoingEvents.map(event=>event.id));
 if(isUnchangedObservation(analysis)){this.updateMotionZones(analysis,[],start,end,ongoingEvents,pose,clip);await this.pendingPeople.flush(frames,start);if(clip)this.exerciseGate.analyzed(analysis,end,false,false);return}const portraitTimes=new Set((analysis.sightings||[]).map(row=>row?.portrait_frame_ms));const evidenceFrames=[...new Map([...frames,...available.filter(f=>portraitTimes.has(f.time)).map(f=>({time_ms:f.time,jpeg:f.jpeg}))].map(f=>[f.time_ms,f])).values()].sort((a,b)=>a.time_ms-b.time_ms);const savedFrames=evidenceFrames.map(f=>{const file=stamp(f.time_ms)+'-'+this.sourceId.replace(/[^A-Za-z0-9]/g,'').slice(0,8)+'.jpg';writeFileSync(path.join(this.n.root,'frames',file),Buffer.from(f.jpeg,'base64'));return{file,time_ms:f.time_ms}});const event=this.n.record('video_observation',{camera:this.sourceId,source_device_id:this.sourceId,at:iso(end),time_ms:end,observation,analysis,audio:sentAudio,media:sentMedia,frames:savedFrames,previous_at:previous?.at,started_ms:start,ended_ms:end,window_seconds:(end-start)/1000,screen_probe:screenProbe,scene_reference_attached:!!scene?.image,scene_reference_source:scene?.image_source,schema_version:2,supporting_view:companion.evidence});this.pendingPeople.rememberObservation(event.key);const {routineUpdatesOnly,highPriority,motionEvents,associationEvents}=applyVideoEvents(this.n,analysis,{start,end,camera:this.sourceId,room:this.n.domain.room(this.sourceId),room_id:this.n.domain.roomId(this.sourceId)},event.key,ongoingEvents,[...(objects.hints?.candidates||[]),...(objects.hints?.nearby_catalog||[])],this.pendingPeople);this.updateMotionZones(analysis,motionEvents,start,end,ongoingEvents,pose,clip);void this.videoAssociation.run(commonPrefix,associationEvents,analysis.sightings,[...(objects.hints?.nearby_catalog||[]),...(objects.hints?.candidates||[])],sentMedia);if(clip)this.exerciseGate.analyzed(analysis,end,routineUpdatesOnly,highPriority);this.n.timeline.observe(event.value,event.key,this.pendingPeople);await this.pendingPeople.flush(frames,start);const evidence={event_key:event.key,source_device_id:this.sourceId,owner_node_id:this.n.id,from_ms:start,to_ms:end};this.n.timeline.sceneKnowledge.recordRegions(this.sourceId,analysis,evidence);this.n.timeline.sceneKnowledge.archive(this.sourceId,analysis,(clip?.frames||[]).map(f=>({time_ms:f.time,jpeg:f.jpeg})).concat(frames),evidence,objects.anchors,objects.hints).catch(error=>this.n.log('object_archive',error.message));if(!previous||end>=previous.time_ms)this.n.store.put('observations/latest/'+this.sourceId,event.value);this.lastObservation=this.previousObservation();for(const match of analysis.rule_matches||[]){const rule=rules.find(r=>r.id===(match?.rule_id||match?.id));if(rule&&match.matches!==false&&(!rule.stillness||match.matches===true&&match.confidence>=.92&&match.confidence<=1&&clip?.stillness?.some(w=>w.rule_id===rule.id&&(!w.member_id||w.member_id===match.member_id)&&(!w.event_id||!this.n.store.value('life/event-ended/'+w.event_id)))))await this.n.agent.executeRule(rule,match,event.key)}this.n.incidents.offer(this.sourceId,analysis.risks,event.key)}finally{this.analysisBusy=false}}
 updateMotionZones(analysis,events,start,end,offered,pose,clip){
  this.motionZones.update(analysis,events,start,end,offered.filter(event=>event.camera===this.sourceId));
  if(clip?.remoteKeyframes)this.n.store.put('runtime/video-motion/'+this.sourceId,{pose,at:end,tracks:this.motionZones.tracks});
 }
 observationFrame(event,index){const frame=event.frames?.[index];if(!frame)throw Error('截图不存在');const file=safePath(path.join(this.n.root,'frames'),frame.file);return{jpeg:readFileSync(file).toString('base64'),captured_at:iso(frame.time_ms),source_device_id:event.camera||this.sourceId}}
 recordingBytes(){const stem='recordings/index/'+this.n.id+'/';return this.n.store.statement("SELECT COALESCE(SUM(CAST(json_extract(json,'$.value.bytes') AS INTEGER)),0) AS bytes FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<?").get(stem,stem.slice(0,-1)+'0').bytes}
 recordChunk(bytes,b){
  if(bytes.length>12000000||!b.session||!Number.isSafeInteger(b.seq)||b.seq<0||!Number.isFinite(b.started_ms)||(!bytes.length&&!b.final))throw Error('录像块无效');
  const sessionKey='recording-session:'+b.session,file=stamp(b.started_ms)+'-'+this.sourceId.replace(/[^A-Za-z0-9]/g,'').slice(0,8)+'.webm';
  let row=this.jobs.get(b.session)||this.n.store.meta(sessionKey,null);
  if(!row){const legacy=this.n.store.value('recordings/index/'+this.n.id+'/'+file);if(legacy?.started_ms===b.started_ms&&Number.isSafeInteger(legacy.next))row={...legacy,chunks:{}}}
  if(!row){if(b.seq!==0){const e=Error('录像缺少首块，请保留队列等待恢复');e.code='recording_need_first';throw e}if(!bytes.length&&b.final)return{received:true,empty:true};row={file,started_ms:b.started_ms,ended_ms:b.started_ms,bytes:0,next:0,device:this.sourceId,owner_node_id:this.n.id,complete:false,chunks:{}}}
  this.jobs.set(b.session,row);const hash=createHash('sha256').update(bytes).digest('hex');
  if(b.seq<row.next){const old=row.chunks?.[b.seq];if(old&&(old.hash!==hash||old.bytes!==bytes.length))throw Error('重复录像块内容不一致');return{duplicate:true,next:row.next}}
  if(b.seq!==row.next)throw Error('录像块缺失，请先续传');
  const full=safePath(path.join(this.n.root,'recordings'),row.file),size=existsSync(full)?statSync(full).size:0;if(size<row.bytes)throw Error('已接收的录像原件缺失，不能跳过数据');if(size>row.bytes)truncateSync(full,row.bytes);
  appendFileSync(full,bytes);row.chunks||={};row.chunks[b.seq]={hash,bytes:bytes.length,offset:row.bytes};row.bytes+=bytes.length;row.ended_ms=b.ended_ms||Date.now();row.next++;row.complete=!!b.final;
  this.n.store.setMeta(sessionKey,row);const {chunks,...index}=row;this.n.store.put('recordings/index/'+this.n.id+'/'+row.file,index);this.cleanup();return{received:true,next:row.next}
 }

 cleanup(reserve=0){const cfg=this.n.store.value('config/video',{}),budget=Math.max(0,(cfg.storageGB??10)*1e9-reserve),cutoff=Date.now()-(cfg.retentionDays??7)*86400000,rows=Object.entries(this.n.store.prefix('recordings/index/'+this.n.id+'/',50000)).sort((a,b)=>(a[1].protected===true)-(b[1].protected===true)||a[1].started_ms-b[1].started_ms);let bytes=rows.reduce((n,[,v])=>n+v.bytes,0);for(const[k,v]of rows){if(!v.complete&&Date.now()-(v.ended_ms||v.started_ms)<120000||v.started_ms>=cutoff&&bytes<=budget)continue;try{unlinkSync(safePath(path.join(this.n.root,'recordings'),v.file))}catch{}bytes-=v.bytes;this.n.store.put(k,null,{deleted:true})}if(bytes>budget)this.n.emit({type:'alert',persistent:true,source:'storage',text:'录像空间预算已达上限，请检查当前录像或导出重要片段'})}
 route(op,b){if(op==='recordings.list'){const rows=this.n.store.recordingQuery(this.n.id,{camera:b.camera,from:Number(b.from_ms)||undefined,to:Number(b.to_ms)||undefined,limit:Math.min(b.limit||100,1000),offset:b.offset||0}),cfg=this.n.store.value('config/video',{});return{segments:rows.slice(0,b.limit||100),bytes:this.recordingBytes(),storage_gb:cfg.storageGB??10,retention_days:cfg.retentionDays??7}}if(op==='recordings.open'){safePath(path.join(this.n.root,'recordings'),b.file);return{url:'/ui/recording?file='+encodeURIComponent(b.file)}}if(op==='recordings.protect'){const key='recordings/index/'+this.n.id+'/'+b.file,v=this.n.store.value(key);if(!v)throw Error('录像不存在');this.n.store.put(key,{...v,protected:!!b.protected});return{saved:true}}throw Error('录像操作无效')}
 stop(){this.personTrack.clear();this.stillness.reset();this.group.close();this.fragments=[];this.pending.clear();this.followup=null;this.clipGate.reset();this.exerciseGate.reset();this.reviewedFrameGate.reset();this.reviewedTailImage=undefined;this.restoredReviewedFrame=false;this.lastStableChangeReview=0;this.clipQueue=[];this.audioWindow.clear();this.vad?.stdin.write('{"op":"flush"}\n');this.vad?.stdin.end();this.vad=null;this.mic=false;this.camera=false;if(this.sourceId===this.n.id)this.n.emit({type:'capture_stop',audio:true,video:true,preserveDesired:true})}
}

