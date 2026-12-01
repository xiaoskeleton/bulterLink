import path from 'node:path';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import batches from '../../app/src/main/assets/core/home-video-batch.js';
import suppression from '../../app/src/main/assets/core/keyframe-suppression.js';
import visual from '../../app/src/main/assets/core/visual-gate.js';
import videoRules from '../../app/src/main/assets/core/mesh-rules.js';
import VideoClipGate from '../../app/src/main/assets/core/video-clip-gate.js';
import {createKeyframeSheet} from './keyframes.mjs';
import {reviewPreview,reviewSignature,windowPreview} from './video-tools.mjs';
import {MotionWindow,WINDOW_QUIET} from './motion-window.mjs';
import {monitorRules} from './stillness-watch.mjs';
import {activeVideoEvents,applyVideoEvents,dueVideoEventReviews,markVideoEventReview} from './video-event-lifecycle.mjs';
import {parseAnalysis,briefPreviousAnalysis,routineVideoPrompt,resolveVideoMemberReferences} from './video-analysis.mjs';
import {Media} from './media.mjs';
import {acceptVideoPeople} from './observed-members.mjs';
import {estimateModelTokens} from './model-limits.mjs';
import {VideoBatchEvidence} from './harness-video-evidence.mjs';

const stamp=ms=>new Date(ms).toISOString();
const key='harness-video-batch';
const windowsKey='harness-video-open-windows';
const readTools=new Set(['read_camera_frames','query_household_events','read_entity_profile','read_entity_relation',
 'query_entity_relations','read_event_evidence','read_context','read_events','read_scene_baseline']);
export const baselineReadTool={type:'function',function:{name:'read_scene_baseline',
 description:'按机位读取已保存的场景基准，包括区域、空间设置和证据引用。需要核对陈设时再查询。',
 parameters:{type:'object',properties:{camera:{type:'string'}},required:['camera'],additionalProperties:false}}};
const tilesOf=frame=>frame.tiles||[frame];
const windowId=frame=>frame.window?.id||"live:"+frame.camera;
function numberedTiles(batch){
 const tiles=batch.frames.flatMap(frame=>tilesOf(frame).map(tile=>({...tile,camera:frame.camera,window_id:windowId(frame)})));
 if(batch.localEvidence)tiles.sort((a,b)=>a.at-b.at||a.camera.localeCompare(b.camera)||a.window_id.localeCompare(b.window_id));
 return tiles.map((tile,index)=>({...tile,index:index+1}));
}
const frameName=(camera,at)=>createHash('sha256').update(camera+':'+at).digest('hex').slice(0,24)+'.jpg';

export function videoReviewWindows(batch){
 const windows=new Map();
 for(const frame of batch.frames){
  const window_id=windowId(frame),start=frame.window?.start_ms??frame.at,end=frame.window?.end_ms??frame.at;
  const prior=windows.get(window_id);
  windows.set(window_id,{window_id,camera:frame.camera,start_ms:Math.min(prior?.start_ms??start,start),end_ms:Math.max(prior?.end_ms??end,end)});
 }
 const covered=new Set([...windows.values()].map(window=>window.camera));
 for(const {camera} of batch.signals)if(camera&&!covered.has(camera)){
  const window_id="live:"+camera;
  windows.set(window_id,{window_id,camera,start_ms:batch.at,end_ms:batch.at});
 }
 return [...windows.values()];
}

export function parseHomeVideoReports(reply,windows){
 const body=JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));
 let reports=body?.reports;
 if(!Array.isArray(reports)&&windows.length===1){
  if(body?.no_change===true||body?.event_operations||body?.sightings||body?.caption)
   reports=[{camera:windows[0].camera,analysis:body}];
  else if(body?.analysis)
   reports=[{camera:body.camera||windows[0].camera,window_id:body.window_id,analysis:body.analysis}];
 }
 if(!Array.isArray(reports)||reports.length!==windows.length)throw Error('reports 必须逐个覆盖变化窗口，无变化也要返回 no_change');
 const seen=new Set();
 const result=reports.map(report=>{
  const candidates=windows.filter(window=>window.camera===report?.camera);
  const window=report?.window_id?candidates.find(window=>window.window_id===report.window_id):candidates.length===1?candidates[0]:null;
  if(!window||seen.has(window.window_id))throw Error('画面结果包含未知、缺失或重复的窗口标识');
  seen.add(window.window_id);
  parseAnalysis(JSON.stringify(report.analysis),{eventReview:true,temporary:true});
  return {...report,window_id:window.window_id};
 });
 return {reports:result};
}

export function prepareVideoReferences(lane,bundle,pictureBudget,content){
 const slots=lane.visualIds?.slice()||[];
 const active=new Set(bundle.members.map(member=>member.member_id));
 for(let i=0;i<slots.length;i++)if(!active.has(slots[i]))slots[i]=null;
 const references=[],ids=[];
 for(const [index,member] of bundle.members.entries()){
  if(ids.filter(Boolean).length>=pictureBudget)break;
  const id=member.member_id,label=bundle.references[index*2],url=bundle.references[index*2+1]?.image_url?.url;
  if(label?.type!=='text'||!url?.startsWith('data:image/jpeg;base64,'))continue;
  let slot=slots.indexOf(id);
  if(slot<0){
   slot=slots.indexOf(null);
   if(slot<0)slot=slots.length;
   slots[slot]=id;
  }
  const alias='P'+(slot+1);
  references[slot]=[{type:'text',text:label.text.replace(/member_id=P[1-8]/,'member_id='+alias)},
   {type:'image',mimeType:'image/jpeg',data:url.slice('data:image/jpeg;base64,'.length)}];
  ids[slot]=id;
 }
 lane.visualIds=slots;
 return {content,visualReferences:references.flat(),ids};
}

export function openReviewEventIds(signals,camera,events){
 const ids=new Set();
 for(const signal of signals){
  if(signal.camera!==camera||signal.reason!=='open_event_review')continue;
  const offered=Array.isArray(signal.openEvents)&&signal.openEvents.length?signal.openEvents:
   videoRules.openVideoEventReview(events,camera,signal.at,0);
  for(const id of offered)ids.add(id);
 }
 return [...ids].slice(0,8);
}

export class HarnessVideoReview {
 constructor(node) {
  this.n=node;
  const config=node.store.value('config/harness_video',{});
  this.queue=new batches.HomeVideoBatch(node.store.meta(key,undefined),{
   limit:Math.min(config.limit??batches.DEFAULT_LIMIT,batches.DEFAULT_LIMIT),
   interval:Math.min(config.interval_ms??batches.DEFAULT_INTERVAL,batches.DEFAULT_INTERVAL)
  });
  this.path=path.join(node.root,'frames');
  this.suppression=new suppression.KeyframeSuppression(visual.visualScore);
  this.reading=new Set();
  this.changeChecks=new Map();
  this.remoteMedia=new Map();
  this.windows=new Map(node.store.meta(windowsKey,[]).map(([camera,data])=>[camera,MotionWindow.restore(data)]));
  this.continuations=new Map();
  this.nextWindowSave=0;
  this.foreground=0;
 }

 enabled(){
  return this.n.private.harnessActive===true&&this.n.private.harnessVideo===true&&this.n.running&&
   this.n.householdHarness.available();
 }

 save(){this.n.store.setMeta(key,this.queue.snapshot());}

 critical({camera,id,reason}){
  if(!this.enabled())throw Error('全屋 Harness 画面处理尚未启用');
  if(!/^[\w-]{1,120}$/.test(id||'')||!camera||typeof reason!=='string'||reason.length>300||!reason.trim())
   throw Error('关键事件须指定有效 ID、机位和原因');
  if(camera!==this.n.id&&!this.n.inputs.source(camera)&&!this.n.mesh.members.has(camera))throw Error('机位不属于本家庭');
  this.queue.trigger({camera,id,reason:reason.trim(),kind:'critical',at:Date.now()});
  this.save();
  return {queued:true,id};
 }

 async ingest(body){
  if(!this.enabled())throw Error('全屋 Harness 画面处理尚未启用');
  const {camera,frames,reason,quick_check:quickCheck}=body;
  if(!/^[\w-]{1,100}$/.test(camera||'')||
     !this.n.inputs.source(camera)&&!this.n.mesh.members.has(camera)||
     !Array.isArray(frames)||frames.length<1||frames.length>(quickCheck===true?4:2))throw Error('候选帧来源或数量无效');
  const now=Date.now();
  for(const frame of frames){
   if(!Number.isSafeInteger(frame.time)||frame.time>now+5000||frame.time<now-1800000||
      typeof frame.jpeg!=='string'||frame.jpeg.length>800000||!frame.jpeg.startsWith('/9j/')||
      frame.score!=null&&(!Number.isFinite(frame.score)||frame.score<0||frame.score>1))
    throw Error('候选帧时间或图片无效');
  }
  if(quickCheck===true){
   const {start_ms:start,end_ms:end}=body;
   const metadata=frames.map(frame=>({time:frame.time,size:frame.jpeg.length}));
   if(videoRules.captureClipProblem(start,end,metadata,now)||
      !['event_change_check','open_event_review'].includes(reason))throw Error('事件初筛片段无效');
   const openEvents=reason==='open_event_review'?dueVideoEventReviews(this.n.store,camera,end):undefined;
   if(openEvents&&!openEvents.length)return {accepted:false};
   return {accepted:this.screenChange(camera,{frames,start,end,reason,openEvents})};
  }
  const media={sourceId:camera,ring:[]};
  const frame=frames.reduce((latest,item)=>item.time>=latest.time?item:latest);
  const forced=['open_event_review','stillness_review'].includes(reason);
  await this.add(media,frame,frameName(camera,frame.time),[],forced||reason==='attention_visual_change',{local:false});
  if(forced){
   const at=frame.time;
   this.queue.trigger({id:camera+':'+at,kind:'review',at,camera,reason});
   this.save();
  }
  return {accepted:true};
 }

 collect(clip,media,attentions){
  if(!this.enabled())return;
  const camera=media.sourceId;
  if(clip.reason==='event_change_check'||clip.quickCheck){
   this.screenChange(camera,clip);
   return;
  }
  const forced=clip.reason==='stillness_review'||clip.reason==='open_event_review';
  if(forced){
   this.queue.trigger({id:camera+':'+clip.end,kind:'review',at:clip.end,camera,reason:clip.reason,
    openEvents:clip.openEvents,stillness:clip.stillness});
   this.save();
  }
  const frame=clip.frames.findLast(frame=>frame.jpeg);
  if(!frame)return;
  const id=frameName(camera,frame.time);
  if(this.reading.has(id))return;
  this.reading.add(id);
  const local=media.ring.length>0;
  const start=(clip.frames.find(frame=>frame.score>=clip.threshold)?.time??clip.start)-3000;
  void this.add(media,frame,id,attentions,forced,{local,start,clip}).catch(error=>this.n.log('harness_video_frame',error.message))
   .finally(()=>this.reading.delete(id));
 }

 screenChange(camera,clip){
  if(!this.enabled()||this.n.store.value('config/model_runtime',{}).paused)return false;
  const id=frameName(camera+':'+clip.start,clip.end);
  let checks=this.changeChecks.get(camera);
  if(!checks){checks=new Map();this.changeChecks.set(camera,checks);}
  if(checks.has(id))return true;
  if(checks.size>=4){
   this.n.record('video_event_check',{camera,start_ms:clip.start,end_ms:clip.end,status:'deferred',reason:'analysis_backpressure'});
   return false;
  }
  const previous=[...checks.values()].at(-1);
  const job=Promise.resolve(previous).then(()=>this.checkChange(camera,clip,id)).catch(error=>{
   if(this.n.running)this.n.record('video_event_check',{camera,start_ms:clip.start,end_ms:clip.end,status:'error',error:error.message});
  }).finally(()=>{
   checks.delete(id);
   if(!checks.size)this.changeChecks.delete(camera);
  });
  checks.set(id,job);
  return true;
 }

 async checkChange(camera,clip,id){
  const poseKey='scene/pose/'+camera;
  const pose=this.n.store.value(poseKey,{})?.revision||0;
  const current=()=>{
   const video=this.n.store.value('config/video',{});
   const cameraPose=this.n.store.value(poseKey,{});
   return this.enabled()&&(video.cameras?.[camera]?.enabled??video.enabled)&&
    this.n.inputs.source(camera)?.analyse!==false&&!this.n.store.value('config/model_runtime',{}).paused&&
    !cameraPose?.pending&&(cameraPose?.revision||0)===pose;
  };
  if(!current())return;
  const baselineKey='video-event-check-baseline:'+camera;
  const prior=this.n.store.meta(baselineKey,null);
  if(prior?.pose===pose&&prior.end>=clip.end)return;
  const frames=VideoClipGate.selectChangeFrames(clip.frames);
  const tail=frames.at(-1);
  if(!tail)return;
  const sheet=await createKeyframeSheet(this.n.project,frames.map(f=>({
   jpeg:f.jpeg,offset_ms:f.time-clip.start
  })),{eventCheck:true});
  if(!sheet?.jpeg||!sheet?.tail)throw Error('事件初筛截图拼接失败');
  if(!current())return;
  const baseline=prior?.pose===pose&&prior.time<clip.start&&prior.jpeg?prior:null;
  const images=[{jpeg:sheet.jpeg,time_ms:tail.time,offset_ms:0}];
  if(baseline)images.unshift({jpeg:baseline.jpeg,time_ms:baseline.time,offset_ms:baseline.time-clip.start});
  const events=activeVideoEvents(this.n.store,camera,clip.end).filter(event=>event.camera===camera);
  const age=baseline?Math.round((clip.start-baseline.time)/1000):undefined;
  const started=Date.now();
  let media;
  const reply=await this.n.models.describe(images,videoRules.videoEventCheckPrompt(events,age),{
   references:[],maxTokens:8,directVision:true,onMedia:value=>{media=value;}
  });
  const changed=videoRules.videoEventCheckDecision(reply);
  if(!current())return;
  if(changed)this.enqueueChange(camera,clip,id,pose,frames);
  if(clip.reason==='open_event_review'&&(this.n.store.value('life/event-reviewed/'+camera)?.at||0)<clip.end)
   markVideoEventReview(this.n.store,camera,clip.end);
  this.n.store.setMeta(baselineKey,{time:tail.time,end:clip.end,pose,jpeg:sheet.tail});
  this.n.record('video_event_check',{camera,start_ms:clip.start,end_ms:clip.end,status:'ok',changed,
   call_id:media?.call_id,model:media?.model,usage:media?.usage,elapsed_ms:Date.now()-started});
 }

 enqueueChange(camera,clip,id,pose,frames){
  mkdirSync(this.path,{recursive:true});
  const tiles=frames.map(frame=>{
   const original=frameName(camera,frame.time);
   writeFileSync(path.join(this.path,original),Buffer.from(frame.jpeg,'base64'));
   return {id:original,original,at:frame.time};
  });
  const source=this.n.inputs.source(camera),tail=tiles.at(-1);
  const waiting_for_agent=Boolean(this.running||this.foreground||this.n.agent?.active);
  const accepted=this.queue.add({id,camera,pose,at:tail.at,original:tail.original,tiles,
   waiting_for_agent,
   room:source?.room||this.n.domain.room(camera),device:source?.name||this.n.domain.terminalName(camera),
   window:{id,flow_id:id,start_ms:clip.start,end_ms:clip.end,reason:'event_change_check'}},Date.now());
  if(!accepted)return;
  if(clip.reason==='open_event_review'){
   this.queue.trigger({id,camera,kind:'review',at:clip.end,reason:clip.reason,openEvents:clip.openEvents});
  }
  this.save();
 }

 async add(media,frame,id,attentions,forced=false,{local=false,start,clip}={}){
  const data=Buffer.from(frame.jpeg,'base64');
  const signature=frame.luma||await reviewSignature(this.n.project,data);
  if(!this.enabled())return;
  const camera=media.sourceId,pose=this.n.store.value('scene/pose/'+camera,{})?.revision||0;
  const source=this.n.inputs.source(camera);
  const before=media.ring.findLast(x=>x.time<frame.time);
  const after=media.ring.find(x=>x.time>frame.time);
  const video=this.n.store.value('config/video',{});
  const priority=forced||attentions.length>0;
  const ongoing=this.windows.get(camera);
  if(ongoing&&!priority){
   if(!ongoing.local){
    const previous=ongoing.buckets.get(Math.floor((ongoing.lastSeen-ongoing.start)/3000));
    const score=frame.score??visual.visualScore(previous?.signature,signature,64);
    ongoing.observe(frame.time,1,.03);
    this.windowsChanged=true;
    this.sampleWindow(ongoing,{...frame,score},signature);
   }
   return;
  }
  const continuation=this.continuations.get(camera);
  const carry=!priority&&continuation&&frame.time-continuation.end<WINDOW_QUIET;
  const decision=this.suppression.inspect(camera,{at:frame.time,pose,signature,before:before?.luma,
   threshold:video.cameras?.[camera]?.changeThreshold??video.changeThreshold??.02,
   priority});
  if(!decision.keep&&!carry)return;
  const seed={camera,id,at:frame.time,pose,room:source?.room||this.n.domain.room(camera),
   device:source?.name||this.n.domain.terminalName(camera),original:id,signature:[...signature],
   before:before?{camera,at_ms:before.time}:null,after:after?{camera,at_ms:after.time}:null,
   attention:attentions.length>0};
  mkdirSync(this.path,{recursive:true});
  writeFileSync(path.join(this.path,id),data);
  if(priority){
   if(this.queue.add(seed,Date.now()))this.save();
   return;
  }
  this.continuations.delete(camera);
  const window=new MotionWindow({id:randomUUID(),flowId:carry?continuation.flowId:undefined,seed,local,
   start:carry?continuation.end:start});
  this.windows.set(camera,window);
  this.windowsChanged=true;
  if(!carry)this.suppression.accept(decision);
  const pre=local?media.ring.filter(candidate=>candidate.time>=window.start&&candidate.time<=frame.time):[];
  for(const candidate of pre){
   if(candidate.luma)this.sampleWindow(window,candidate,candidate.luma);
   if(candidate.score>=clip?.threshold)window.lastMotion=Math.max(window.lastMotion,candidate.time);
  }
  this.sampleWindow(window,frame,signature);
 }

 sampleWindow(window,frame,signature){
  if(!frame.jpeg||signature?.length!==2304)return;
  const id=frameName(window.seed.camera,frame.time);
  if(window.sample({id,at:frame.time,original:id,score:frame.score??0,signature:[...signature]}))
   writeFileSync(path.join(this.path,id),Buffer.from(frame.jpeg,'base64'));
 }

 observeMotion(camera,frame,threshold){
  const window=this.windows.get(camera);
  if(!window?.local)return;
  window.observe(frame.time,frame.score,threshold);
  this.windowsChanged=true;
  if(frame.score>=threshold)this.sampleWindow(window,frame,frame.luma);
  this.finishWindow(camera,window,window.boundary(frame.time));
 }

 finishWindow(camera,window,boundary){
  if(!boundary||this.windows.get(camera)!==window)return;
  this.windows.delete(camera);
  this.windowsChanged=true;
  this.suppression.holdUntil(camera,boundary.end);
  if(boundary.reason==='duration')this.continuations.set(camera,{end:boundary.end,flowId:window.flowId});
  if(this.queue.add(window.result(boundary),Date.now()))this.save();
 }

 async beginUser(){
  if(!this.enabled())return;
  this.foreground++;
  this.queue.trigger({id:randomUUID(),kind:'user',at:Date.now()});
  this.save();
  if(this.running){
   this.preempt=true;
   await this.n.householdHarness.interrupt().catch(()=>false);
   await this.running.catch(()=>{});
  }
 }

 endUser(){if(this.foreground>0)this.foreground--;}

 tick(){
  if(!this.enabled())return;
  const now=Date.now();
  for(const [camera,window] of this.windows)this.finishWindow(camera,window,window.boundary(now));
  if(this.windowsChanged&&now>=this.nextWindowSave){
   this.n.store.setMeta(windowsKey,[...this.windows].map(([camera,window])=>[camera,window.snapshot()]));
   this.nextWindowSave=now+15000;
   this.windowsChanged=false;
  }
  if(this.running||this.foreground||this.n.agent.active||this.reading.size||
     this.n.store.value('config/model_runtime',{}).paused||this.n.modelLimits.trip('vision'))return;
  const batch=this.queue.pending||this.queue.claim(randomUUID(),Date.now());
  if(!batch||Date.now()<(this.retryAt||0))return;
  this.preempt=false;
  this.save();
  this.running=this.review(batch).catch(error=>{
   if(error.modelLimit)return;
   if(error.harnessInputRejected){
    this.n.store.setMeta('harness-video-rejected:'+batch.id,batch);
    this.queue.complete(batch.id);
    this.save();
   }
   this.retryAt=Date.now()+30000;
   this.n.record('video_error',{error:error.message,batch:batch.id});
  }).finally(()=>{this.running=null;});
 }

 mediaFor(camera){
  return camera===this.n.id?this.n.media:
   this.n.inputs.feeds.get(camera)?.media||this.n.iosCapture?.get(camera)?.media||this.remoteMedia.get(camera);
 }

 personAnchors(camera,start,pose){
  return this.mediaFor(camera)?.personTrack.candidates(start,pose,id=>{
   const profile=this.n.store.value('people/'+id+'/profile');
   return profile?.kind==='person'&&!['removed','merged'].includes(profile.status);
  }).filter(row=>row.at<=start)||[];
 }

 async review(batch){
  const windows=videoReviewWindows(batch);
  const cameras=[...new Set(windows.map(window=>window.camera))];
  const tiles=numberedTiles(batch);
  const evidence=batch.localEvidence?new VideoBatchEvidence(this.n.project,this.path,tiles):null;
  let nextTile=0;
  const descriptions=evidence?[]:batch.frames.map(frame=>{
   const {original,tiles,...metadata}=frame;
   return {...metadata,window_id:windowId(frame),frames:tilesOf(frame).map(tile=>({
    frame_no:++nextTile,at_ms:tile.at,original_ref:tile.id
   }))};
  });
  const pictureBudget=evidence?4:Math.max(0,20-batch.frames.length);
  const bundle=await this.n.models.memberReferences.build(undefined,{stable:true});
  let memberIds=[],referenceImages=0;
  const props=cameras.map(camera=>{
   const latest=this.n.store.value('observations/latest/'+camera);
   const rules=monitorRules(this.n.store).filter(rule=>rule.enabled!==false&&(!rule.camera||rule.camera===camera));
   const start=Math.min(...windows.filter(window=>window.camera===camera).map(window=>window.start_ms));
   const pose=this.n.store.value('scene/pose/'+camera,{})?.revision||0;
   const confirmed_person_tracks=this.personAnchors(camera,start,pose).map(({member_id,at,bbox_2d})=>({member_id,at:stamp(at),bbox_2d,name:this.n.store.value('people/'+member_id+'/profile')?.name}));
   const ongoing=activeVideoEvents(this.n.store,camera,batch.at);
   const open_event_review=openReviewEventIds(batch.signals,camera,ongoing);
   const ongoing_events=open_event_review.length?activeVideoEvents(this.n.store,camera,batch.at,open_event_review):ongoing;
   return {camera,confirmed_person_tracks,ongoing_events,open_event_review,rules,
    baseline_available:!!this.n.timeline.sceneKnowledge.context(camera,true),
    previous:latest&&{at:latest.at,result:briefPreviousAnalysis(latest.analysis)}};
  });
  const guide=evidence?'本批 '+tiles.length+' 张关键帧已按拍摄时间留在本地。先调用 read_video_batch_frames(start_frame=1)，按 next_frame 逐页读取至 null，再输出所有窗口的报告。用每页返回的 window_id 和 frame_no 对应事件。证据缺失时按证据不足处理。':
   '先用已有画面，只有缺关键证据且会改变处理结果时才补读一次；取不到就按证据不足处理。';
  const text=routineVideoPrompt+'\n全屋批次的外层结构是 {"reports":[{"camera":"机位ID","window_id":"变化窗口ID","analysis":{...}}]}。每个窗口单独输出一项，无变化也输出 no_change。'+
   '这类任务把事件写在返回 JSON 的 event_operations 中，由系统入库。'+guide+
   '各窗口都遵守上述事件规则。按实际发生时间排列事件，同一新活动在多个窗口持续时只创建一次。有对应的历史行为证据时，较新的复查画面也可按跨批收尾规则结束事件；没有对应历史证据的孤立空镜保持原状态。多人时 subject 与对应 sightings.name 一致。'+
   '成员参考图用于匹配身份，按其标签填写 P 编号；同机位的 confirmed_person_tracks 只在人物动作、位置、衣物或事件能连续时沿用。仅凭同房间、常见衣色或模糊轮廓不能确认。人物、宠物、物品优先沿用相同事件里的身份。框按选中画格内部的原摄像机坐标，frame_no 是每格标注的全局帧号。'+
   'offset_ms 从当前 report 对应的窗口起点起算，只引用本窗口的帧。格子按从左到右、自上到下排列。拼图是稀疏样本，不能把两格之间当作一直在做同一动作。可调用 read_camera_frames 按机位和时间复核。\n';
  const content=[{type:'text',text:text+JSON.stringify({frames:descriptions,windows,cameras:props,
   signals:batch.signals})}];
  for(const [index,description] of descriptions.entries()){
   const frame=batch.frames[index];
   const files=tilesOf(frame).map(tile=>readFileSync(path.join(this.path,tile.original)));
   const preview=frame.window?await windowPreview(this.n.project,files):await reviewPreview(this.n.project,files[0]);
   const labels=description.frames.map(tile=>'F'+tile.frame_no+' '+stamp(tile.at_ms)).join(' / ');
   content.push({type:'text',text:`${frame.room||'未分配'} · ${frame.device}｜${labels}`},
    {type:'image',mimeType:'image/jpeg',data:preview.toString('base64')});
  }
  if(this.preempt){this.queue.requeue(batch.id);this.save();return;}
  const reviewImages=[];
  for(const propsForCamera of props){
   for(const id of propsForCamera.open_event_review){
    if(reviewImages.length>=2)break;
    const event=propsForCamera.ongoing_events.find(row=>row.id===id);
    if(!event?.last_evidence_key)continue;
    const observation=this.n.store.value(event.last_evidence_key);
    const pose=this.n.store.value('scene/pose/'+event.camera,{})?.revision||0;
    if(observation?.camera!==event.camera||(observation.pose_revision??0)!==pose)continue;
    const original=(observation.frames||[]).filter(item=>typeof item.file==='string'&&/^[\w.-]+\.jpg$/i.test(item.file)&&Number.isFinite(item.time_ms))
     .sort((a,b)=>a.time_ms-b.time_ms);
    if(!original.length)continue;
    const nearest=original.reduce((best,frame,index)=>
     Math.abs(frame.time_ms-event.last_evidence_at_ms)<Math.abs(original[best].time_ms-event.last_evidence_at_ms)?index:best,0);
    const frames=[...new Set([nearest,Math.min(nearest+1,original.length-1),Math.max(0,original.length-2),original.length-1])]
     .sort((a,b)=>a-b).map(index=>original[index]);
    try{
     const input=frames.map(frame=>readFileSync(path.join(this.path,frame.file)));
     const bytes=input.length===1?await reviewPreview(this.n.project,input[0]):await windowPreview(this.n.project,input);
     reviewImages.push([{type:'text',text:'复查历史证据｜事件 '+id+'｜机位 '+event.camera+'｜'+frames.map(frame=>stamp(frame.time_ms)).join(' / ')+'，按画格顺序，仅用于核对早前的动作。'},
      {type:'image',mimeType:'image/jpeg',data:bytes.toString('base64')}]);
    }catch{} // A retained description can outlive its original frame.
   }
  }
  const prepareReferences=(lane,body,includeLast=true)=>{
   const prepared=prepareVideoReferences(lane,bundle,pictureBudget-(includeLast?reviewImages.length:0),body);
   memberIds=prepared.ids;
   referenceImages=prepared.visualReferences.length/2;
   if(includeLast){
    const lastSeen=memberIds.flatMap((id,index)=>{
     const last=this.n.store.value('person-appearance/last/'+id);
     if(!last||!Number.isFinite(last.at)||last.at>batch.at)return [];
     return [{index,item:{member_id:'P'+(index+1),at:stamp(last.at),clothing:last.clothing},last}];
    });
    const dynamic=reviewImages.flat();
    if(lastSeen.length)dynamic.push({type:'text',text:'最近所见（带时间的历史外观） '+JSON.stringify(lastSeen.map(row=>row.item))});
    const spare=Math.max(0,pictureBudget-referenceImages-reviewImages.length);
    for(const row of lastSeen.filter(row=>row.last.jpeg).sort((a,b)=>b.last.at-a.last.at).slice(0,Math.min(2,spare))){
     dynamic.push({type:'text',text:'下一张是 '+row.item.member_id+' 在 '+row.item.at+' 的最后所见。'},
      {type:'image',mimeType:'image/jpeg',data:row.last.jpeg});
    }
    prepared.content=[...body,...dynamic];
   }
   return prepared;
  };
  const tools=this.n.agent.tools('task');
  const pictureTokens=evidence?Math.ceil(tiles.length/9)*950:batch.frames.reduce((count,frame)=>count+(frame.window?950:314),0);
  const tokenEstimate=estimateModelTokens({content},'vision')+pictureTokens+Math.min(bundle.members.length,pictureBudget)*600+reviewImages.length*950+3200;
  const start=Date.now(),ticket=await this.n.modelLimits.reserve('vision',tokenEstimate);
  let run, answer,rejectedBeforeModel=false;
  const call=async(name,args)=>{
   if(name==='read_video_batch_frames'&&evidence)return evidence.read(args);
   if(!readTools.has(name))throw Error('画面批次仅授权读取工具');
   const ctx={mode:'task',voice:false,receipts:[],turn:batch.id,input:this.n.id,session:'harness-video'};
   return this.n.agent.callTool(ctx,name,args,randomUUID());
  };
  const parse=reply=>{
   if(evidence?.nextFrame)throw Error('继续用 read_video_batch_frames 从第 '+evidence.nextFrame+' 帧读取本地证据，直至 next_frame 为 null');
   return parseHomeVideoReports(reply,windows);
  };
  try{
   run=await this.n.householdHarness.run('realtime',{stage:'vision',tokenEstimate,tools,content,call,preparePrompt:({lane})=>prepareReferences(lane,content)});
   if(!this.preempt&&run.reason==='end_turn'){
    try{answer=parse(run.text);}
    catch(error){
     const repair=[
      {type:'text',text:'上条返回未通过校验：'+error.message+'。保留有画面依据的事件与分段，只修正所指出的错误，返回一个 JSON 对象。某窗口确实没有需记录的内容时才返回 no_change：'+
       '{"reports":[{"camera":"真实机位ID","window_id":"变化窗口ID","analysis":{"no_change":true}}]}。逐个输出以下窗口：'+JSON.stringify(windows)}
     ];
     run=await this.n.householdHarness.run('realtime',{stage:'vision',tokenEstimate,tools,call,content:repair,preparePrompt:({lane})=>prepareReferences(lane,repair,false)});
     if(!this.preempt&&run.reason==='end_turn')answer=parse(run.text);
    }
   }
  }
  catch(error){
   rejectedBeforeModel=!run&&error.harnessInputRejected===true;
   throw error;
  }
  finally{
   if(rejectedBeforeModel)await this.n.modelLimits.cancel(ticket);
   else await this.n.modelLimits.finish(ticket,run?.fallback?undefined:run?.usage);
   this.n.record('model_call',{stage:'vision',capability:'vision',model:run?.model||this.n.householdHarness.model(),
    status:run?.reason==='end_turn'?'ok':run?.reason==='cancelled'?'cancelled':'error',
    call_id:batch.id,reference_images:referenceImages,elapsed_ms:Date.now()-start,usage:run?.usage||{}});
  }
  if(this.preempt||run.reason==='cancelled'){this.queue.requeue(batch.id);this.save();return;}
  if(!answer)throw Error('全屋画面分析未完成：'+run.reason);
  const reports=new Map(answer.reports.map(report=>[report.window_id,report]));
  const available=evidence?tiles.filter(tile=>!evidence.unavailable.has(tile.index)):tiles;
  for(const window of windows.sort((a,b)=>a.end_ms-b.end_ms||a.start_ms-b.start_ms))
   await this.commit(batch,reports.get(window.window_id),window,memberIds,available);
  this.queue.complete(batch.id);
  this.save();
 }

 async commit(batch,report,window,memberIds=[],tiles=numberedTiles(batch)){
  const {camera,start_ms:start,end_ms:time}=window;
  const analysis=parseAnalysis(JSON.stringify(report.analysis),{eventReview:true,temporary:true});
  const select=tiles.filter(frame=>frame.window_id===window.window_id).sort((a,b)=>a.at-b.at||a.index-b.index);
  markVideoEventReview(this.n.store,camera,time);
  if((!select.length&&batch.localEvidence)||(analysis.no_change===true&&!analysis.event_operations.length))return;
  let media=this.mediaFor(camera);
  if(!media){media=new Media(this.n,camera);this.remoteMedia.set(camera,media);}
  const map=new Map(select.map((f,i)=>[f.index,i+1]));
  for(const row of analysis.sightings||[]){
   row.frame_no=map.get(row.frame_no);
   if(!row.frame_no){delete row.bbox_2d;delete row.person_bbox_2d;}
  }
  const frames=select.map(f=>({file:f.original,time_ms:f.at}));
  videoRules.validateVideoGeometry(analysis,frames.map(f=>f.time_ms-start));
  videoRules.normalizeVideoPublicText(analysis);
  const pose=this.n.store.value('scene/pose/'+camera,{})?.revision||0,prior=this.personAnchors(camera,start,pose);
  const originalLabels=(analysis.sightings||[]).map(row=>row.name);
  const pixels=frames.map(frame=>({...frame,jpeg:readFileSync(path.join(this.path,frame.file)).toString('base64')}));
  resolveVideoMemberReferences(analysis,memberIds,prior.map(row=>row.member_id));
  acceptVideoPeople(this.n,analysis,pixels,memberIds,{track:media.personTrack,pose,prior});
  const eventKey='events/'+stamp(time)+'/harness-'+batch.id+'-'+camera+'-'+createHash('sha256').update(window.window_id).digest('hex').slice(0,12);
  const value={kind:'video_observation',camera,source_device_id:camera,node:this.n.id,
   at:stamp(time),time_ms:time,started_ms:start,ended_ms:time,pose_revision:pose,frames,analysis,
   window_seconds:(time-start)/1000};
  const ongoing=activeVideoEvents(this.n.store,camera,time);
  media.pendingPeople.advance(analysis,time,pose,originalLabels,[],ongoing);
  await this.n.personAppearance.save(analysis,pixels,start,camera).catch(error=>this.n.log('person_appearance_save',error.message));
  if(!this.n.store.value(eventKey))this.n.store.put(eventKey,value);
  media.pendingPeople.rememberObservation(eventKey);
  const outcome=applyVideoEvents(this.n,analysis,{
   start,end:time,camera,room:this.n.domain.room(camera),room_id:this.n.domain.roomId(camera)
  },eventKey,ongoing,[],media.pendingPeople);
  media.updateMotionZones(analysis,outcome.motionEvents,start,time,ongoing,
   this.n.store.value('scene/pose/'+camera,{})?.revision||0);
  this.n.timeline.observe(value,eventKey,media.pendingPeople);
  const evidence={event_key:eventKey,source_device_id:camera,owner_node_id:this.n.id,from_ms:start,to_ms:time};
  this.n.timeline.sceneKnowledge.recordRegions(camera,analysis,evidence);
  await media.pendingPeople.flush(pixels,start);
  await this.n.timeline.sceneKnowledge.archive(camera,analysis,pixels,evidence);
  this.n.store.put('observations/latest/'+camera,value);
  this.n.incidents.offer(camera,analysis.risks,eventKey);
  const rules=monitorRules(this.n.store).filter(rule=>rule.enabled!==false&&(!rule.camera||rule.camera===camera));
  if(analysis.occupancy==='empty'||analysis.invalid_frame===true||analysis.lens_obstruction?.coverage>=.5)
   media.stillness.reset('evidence_interrupted');
  else media.stillness.arm(analysis,rules,time,this.n.store.value('scene/pose/'+camera,{})?.revision||0,
   batch.signals.find(signal=>signal.camera===camera)?.stillness,ongoing.map(event=>event.id));
  media.stillness.resolve(analysis,time);
  for(const match of analysis.rule_matches||[]){
   const rule=rules.find(item=>item.id===(match.rule_id||match.id));
   if(rule&&match.matches===true&&!rule.stillness)await this.n.agent.executeRule(rule,match,eventKey);
  }
 }
}
