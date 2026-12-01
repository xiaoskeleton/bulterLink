import {VideoSessions} from './video-sessions.mjs';
import {desktopPython} from './desktop-platform.mjs';
import {ReadCache} from './cache.mjs';
import {filterTaskMedia} from './task-media.mjs';
import {voiceRequest} from './agent-voice-audio.mjs';
import {SpeechNames} from './speech-names.mjs';
import {createKeyframeSheets} from './keyframes.mjs';
import {runCloudAgent, networkAgent} from './cloud-agent.mjs';
import{MemberReferences}from'./member-references.mjs';
import{cloudModel,normalizeModelRoute}from'./model-identity.mjs';
import{ModelLimitError,estimateModelTokens}from'./model-limits.mjs';
import{speakerMatchThreshold,acceptsSpeaker,suggestsSpeaker}from'./speaker-match.mjs';
import{modelInventory,visionRequest,visionMode,providerModels}from'./model-policy.mjs';
import{cloudAsr,cloudTts}from'./cloud-speech.mjs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {existsSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
export const cosine=(a,b)=>{if(!a||!b||a.length!==b.length)return-1;let d=0,x=0,y=0;for(let i=0;i<a.length;i++){d+=a[i]*b[i];x+=a[i]**2;y+=b[i]**2}return x*y?d/Math.sqrt(x*y):-1};
export class Models {
 constructor(node){this.n=node;this.memberReferences=new MemberReferences(node);this.videoSessions=new VideoSessions();this.jobs=new Map();this.stage='未部署';this.active=0;this.circuits=new Map();this.anonymous=[];this.speakerSamples=new ReadCache({bytes:512*1024,entries:128,maxEntry:8192});this.provider='cpu'}
 async workerRequest(op,b={}){if(!this.proc){const python=desktopPython(this.n.project);if(!existsSync(python))throw Error('PC端侧模型环境尚未安装');this.proc=spawn(python,['-u',path.join(this.n.project,'desktop/src/speech-worker.py'),path.join(this.n.project,'model-bundle')],{cwd:this.n.root,windowsHide:true,env:{...process.env,PYTHONUTF8:'1',TEMP:this.n.root,TMP:this.n.root},stdio:['pipe','pipe','pipe']});this.proc.stderr.on('data',b=>this.n.log('speech_worker',b.toString().slice(0,2000)));createInterface({input:this.proc.stdout}).on('line',line=>{try{const r=JSON.parse(line),p=this.jobs.get(r.id);if(p){this.jobs.delete(r.id);r.error?p.reject(Error(r.error)):p.resolve(r.result)}}catch{}});const child=this.proc;child.on('exit',()=>{if(this.proc!==child)return;this.proc=null;this.stage='未加载';this.asrReady=false;this.speakerReady=false;this.rejectPending();this.n.emit({type:'changed'})})}const id=randomUUID();return new Promise((resolve,reject)=>{this.jobs.set(id,{resolve,reject});this.proc.stdin.write(JSON.stringify({id,op,...b})+'\n',e=>{if(e){this.jobs.delete(id);reject(e)}})})}
 async load(component='all'){
  if(this.loading)await this.loading;
  const need=stage=>(component==='all'||component===stage)&&!this.n.localModels?.released.has(stage==='asr'?'sensevoice-builtin':'speakers-builtin');
  const asr=need('asr')&&!this.asrReady,speaker=need('speaker')&&!this.speakerReady;
  if(!asr&&!speaker)return{ready:!!(this.asrReady||this.speakerReady),speaker_model:this.activeSpeakerModel};
  if(asr)this.stage='启动中';
  this.loading=this.workerRequest('load',{provider:this.provider,asr,speaker}).then(result=>{
   this.asrReady=result.asr;this.speakerReady=result.speaker;this.activeSpeakerModel=result.speaker_model;
   if(result.asr)this.stage='正常';
   this.n.emit({type:'changed'});return result;
  }).catch(error=>{if(asr)this.stage='异常';this.error=error.message;throw error}).finally(()=>this.loading=null);
  return this.loading;
 }
 async release(component){
  await this.loading?.catch(()=>{});
  if(this.proc)await this.workerRequest('unload',{component});
  if(component==='asr'){this.asrReady=false;this.stage='未加载';}
  else{this.speakerReady=false;this.activeSpeakerModel=null;this.speakerSamples.clear();}
  if(!this.asrReady&&!this.speakerReady)this.stop();
 }
 rejectPending(){for(const job of this.jobs.values())job.reject(Error('端侧模型进程已退出'));this.jobs.clear();}
 stop(){this.videoSessions.heads.clear();this.videoSessions.clips.clear();const child=this.proc;this.proc=null;child?.kill();this.stage='未加载';this.asrReady=false;this.speakerReady=false;this.rejectPending();}
  async speakerSample(member,sample,model){
  if(sample.model===model)return sample.embedding;
  if(model!=='redimnet2-b3-cn'||!sample.audio_file)return null;
  const id=sample.sample_id||sample.id;
  const descriptor=this.n.memberReplicas?.descriptor({memberId:member,kind:'voice',id});
  if(!descriptor)return null;
  const key=JSON.stringify([model,descriptor.key,descriptor.clock]);
  const cached=this.speakerSamples.get(key);if(cached)return cached;
  try{
   const asset=await this.n.domain.assetRead({memberId:member,kind:'voice',id,localOnly:true});
   const audio=Buffer.from(asset.data,'base64');let format,pcm;
   for(let offset=12;offset+8<=audio.length;){
    const chunk=audio.toString('ascii',offset,offset+4),size=audio.readUInt32LE(offset+4),start=offset+8;
    if(start+size>audio.length)return null;
    if(chunk==='fmt '&&size>=16)format=[audio.readUInt16LE(start),audio.readUInt16LE(start+2),audio.readUInt32LE(start+4),audio.readUInt16LE(start+14)];
    if(chunk==='data')pcm=audio.subarray(start,start+size);
    offset=start+size+(size%2);
   }
   if(!pcm||format?.join(',')!=='1,1,16000,16')return null;
   const result=await this.workerRequest('identify_embedding',{pcm:pcm.toString('base64')});
   if(result.model!==model||!result.embedding)return null;
   this.speakerSamples.set(key,result.embedding,8*3600000);return result.embedding;
  }catch{return null}
 }
 async identify(vector,seconds=0,model='eres2netv2-common'){
  const config=this.n.store.value('config/voice',{});
  const threshold=model==='redimnet2-b3-cn'?speakerMatchThreshold({speakerMatchThreshold:config.redimnetSpeakerMatchThreshold??.55}):speakerMatchThreshold(config);
  if(!vector)return{name:'未知用户',model};
  const scored=[];
  for(const [key,profile] of Object.entries(this.n.store.prefix('people/%/profile',200))){
   if(profile.kind==='pet'||['observed','merged','removed'].includes(profile.status))continue;
   const member=profile.id||key.split('/')[1];
   const scores=[];
   for(const sample of this.n.domain.voices(member))if(sample.enabled!==false)scores.push(cosine(vector,await this.speakerSample(member,sample,model)));
   const score=Math.max(-1,...scores);
   if(score>-1)scored.push({score,member,profile,support:scores.filter(v=>v>=.30).length});
  }
  scored.sort((a,b)=>b.score-a.score);
  const first=scored[0],runner=scored[1]?.score;
  if(first&&acceptsSpeaker(first.score,runner,threshold))return{name:first.profile.name,member_id:first.member,similarity:first.score,threshold,model};
  const match=this.anonymous.find(v=>v.model===model&&Date.now()-v.at<8*3600000&&cosine(vector,v.vector)>=.72);
  const id=match?.id||randomUUID();
  if(!match){this.anonymous.push({id,vector,model,at:Date.now()});if(this.anonymous.length>32)this.anonymous.shift()}
  const candidate=first&&suggestsSpeaker(first.score,runner,first.support,seconds)?first.profile.name:undefined;
  return{name:'陌生人',candidate_name:candidate,voice_session_id:id,similarity:first?.score||0,threshold,model};
 }
 async localAsr(b,route={}){const moss=route.model==='moss-transcribe-diarize';if(this.n.localModels?.released.has(moss?route.model:'sensevoice-builtin'))throw Error('本机转写模型已释放');if(!moss)this.n.modelLimits.localReserve('asr');const speakerReleased=this.n.localModels?.released.has('speakers-builtin');if(!speakerReleased)this.n.modelLimits.localReserve('speaker');let speakerAvailable=!speakerReleased;try{await this.load(moss?'speaker':'all')}catch(error){if(!moss)throw error;speakerAvailable=false}this.active++;try{
 const callId=randomUUID();
 this.n.modelTraces?.save(callId,'asr','local-speech-worker',JSON.stringify({pcm:b.pcm}));
 let r;
 if(moss){
  const result=await this.n.localModels.run('asr',b,route),pcm=Buffer.from(b.pcm,'base64');
  const candidates=result.segments.filter(part=>typeof part.text==='string'&&part.text.trim()&&Number.isFinite(part.start)&&Number.isFinite(part.end)&&part.end>part.start);
  const speakers=[];
  for(const part of candidates){
   const overlap=candidates.some(other=>other.local_speaker!==part.local_speaker&&Math.min(other.end,part.end)-Math.max(other.start,part.start)>.1);
   const clip=pcm.subarray(Math.round(Math.max(0,part.start)*16000)*2,Math.round(part.end*16000)*2).toString('base64');
   const vector=speakerAvailable&&!overlap&&clip?await this.workerRequest('identify_embedding',{pcm:clip}):{};
   const continuation=vector.model==='redimnet2-b3-cn'?await this.workerRequest('embedding',{pcm:clip}):{};
   speakers.push({...part,overlap,embedding:vector.embedding,continuation_embedding:continuation.embedding});
  }
  r={model:result.model,asr_model:result.model,speakers,text:speakers.map(part=>part.text).join('\n'),
   speaker_model:this.activeSpeakerModel,audio_seconds:pcm.length/32000};
 }else r=await this.workerRequest('transcribe',b);
 r.trace_call_id=callId;
 const profiles=Object.values(this.n.store.prefix('people/%/profile',200)).filter(p=>!['observed','merged','removed'].includes(p.status));
 const voice=this.n.store.value('config/voice',{});
 const correct=(this.speechNames??=SpeechNames.load(path.join(this.n.project,'app/src/main/assets/speech-name-readings.json')))
   .corrector(profiles.map(profile=>profile.name),voice.wakeKeyword||voice.assistantName||'小云',
     profiles.map(profile=>[profile.name,this.n.store.value('people/'+profile.id+'/speech-aliases',{}).aliases||[]]));
 for(const row of r.speakers){
   const corrected=correct(row.text);
   if(corrected!==row.text){row.raw_text=row.text;row.text=corrected}
 row.speaker=row.overlap?{name:'未知用户'}:await this.identify(row.embedding,row.end-row.start,r.speaker_model);row.voice_reference={model:'eres2netv2-common',embedding:r.speaker_model==='redimnet2-b3-cn'?row.continuation_embedding:row.embedding};delete row.embedding;delete row.continuation_embedding}
 if(r.speakers.some(row=>row.raw_text!==undefined)){
   r.raw_text=r.text;
   r.text=r.speakers.map(row=>row.text).join('\n');
 }
 return{...r,provider:this.n.id,asr_status:'正常'}}finally{this.active--}}
 async cloud(kind,b,route={}){if(networkAgent(route.protocol))return runCloudAgent(this.n,kind,b,route);if(['qwen','deepseek','mimo'].includes(route.credential)){const known=providerModels.find(m=>m.credential===route.credential&&m.model===route.model&&m.url===route.url);if(!known)throw Error('模型与提供商授权地址不匹配');route={...route,...known}}if(kind==='tts'||kind==='asr'){const actual=route.model?route:{vendor:'mimo',credential:'mimo',model:kind==='tts'?'mimo-v2.5-tts':'mimo-v2.6-flash',url:'https://api.xiaomimimo.com/v1'},token=this.n.private[actual.credential+'Key']||(actual.vendor==='mimo'?this.n.private.modelKey:null);if(!token)throw Error('此来源尚未授权');return kind==='tts'?cloudTts(this.n,b,actual,token):cloudAsr(this.n,b,actual,token)}const local=kind==='vision'?'vision':'model',hosted=!route.url?this.n.hosted?.selected(local):null,endpoint=route.url||hosted?.url||this.n.private[local+'Url'],key=(route.credential?.startsWith('gateway-')?this.n.modelGateways.validate(route):null)||hosted?.key||this.n.private.providers?.[route.credential]?.key||this.n.private[(route.credential||local)+'Key']||(route.credential==='mimo'?this.n.private.modelKey:this.n.private[local+'Key']);if(!endpoint||!key)throw Error('本机未配置此模型授权');const url=new URL(endpoint);if(url.protocol!=='https:'&&!route.credential?.startsWith('gateway-')&&!['localhost','127.0.0.1','::1'].includes(url.hostname))throw Error('云模型需要HTTPS，本地模型仅允许回环地址');const modelSpec=route.model?route:{model:hosted?.model||this.n.private.visionModel};const source=b._media;const sheet=kind==='vision'&&(source?.keyframeMontage??source?.keyframe_montage)&&(source.kind==='images'||(source.structuredVideo??source.structured_video)||visionMode(modelSpec)!=='video')?await createKeyframeSheets(this.n.project,source.frames||[]):null;const voiceSpec={...route,...(providerModels.find(m=>m.model===route.model&&m.url===route.url)||{})};const modelRequest=kind==='model'?await voiceRequest(this.n,b.request,voiceSpec,b._voice_audio):b.request;const request={...(kind==='vision'?visionRequest(b.request,sheet?{...source,sheet}:source,modelSpec):filterTaskMedia(modelRequest,voiceSpec.inputs)),model:route.model||hosted?.model||this.n.private[local==='model'?'model':'visionModel'],stream:false};if(url.hostname.endsWith('xiaomimimo.com')||route.vendor==='deepseek')request.thinking={type:'disabled'};if(route.vendor==='qwen')request.enable_thinking=false;return this.cloudCompletion(kind,b,route,endpoint,key,request,
  {...(kind==='model'&&modelRequest!==b.request?{_voice_evidence:voiceSpec.inputs?.includes('audio')?'audio':'refined_text'}:{}),
   ...(sheet?{_keyframe_layout:'montage'}:{})})}
 async cloudCompletion(kind,payload,route,endpoint,key,request,metadata){
  const stage=payload._stage||kind;
  const source=payload._media;
  const duration=kind==='vision'?source?.video?.ended_ms-source?.video?.started_ms:0;
  const estimate=estimateModelTokens(request,stage,duration);
  let session=kind==='vision'&&route.credential==='qwen'?this.videoSessions.prepare(request,payload,endpoint,key,estimate):null;
  const history=session?.plan.history||0;
  const reservation=session?.plan.mode==='association'?Math.max(estimate,history+6000):estimate+history;
  const ticket=await this.n.modelLimits.reserve(stage,reservation);
  const xiaomi=new URL(endpoint).hostname.endsWith('xiaomimimo.com');
  const headers={'Content-Type':'application/json',[xiaomi?'api-key':'Authorization']:xiaomi?key:'Bearer '+key};
  let callId,started;
  const send=async(attempt)=>{
   callId=randomUUID();
   started=Date.now();
   const body=JSON.stringify(attempt?.plan.body||request);
   this.n.modelTraces.save(callId,stage,request.model,body);
   const raw=await this.n.requestJson(endpoint.replace(/\/$/,'')+(attempt?'/responses':'/chat/completions'),{
    method:'POST',headers:attempt?{...headers,'x-dashscope-session-cache':'enable'}:headers,
    body,redirect:'error',signal:AbortSignal.timeout(payload._direct_vision?15000:120000)
   });
   this.n.modelTraces.saveResponse(callId,raw);
   return attempt?this.videoSessions.finish(attempt,raw,callId):raw;
  };
  try{
   let result;
   try{result=await send(session)}catch(error){
    if(!session||!this.videoSessions.rejected(session,error))throw error;
    this.n.record('vision_session_fallback',{mode:session.plan.mode,status:error.message});
    session=null;
    result=await send(null);
   }

   await this.n.modelLimits.finish(ticket,result.usage);
   this.n.record('model_call',{call_id:callId,model:result.model||request.model,provider:this.n.id,stage,
    capability:kind,usage:result.usage||{},elapsed_ms:Date.now()-started,status:'ok',
    ...(session?{vision_session:{mode:session.plan.mode,depth:session.plan.depth,history_tokens:session.plan.history}}:{})});
   return {...result,_usage_call_id:callId,...metadata};
  }catch(error){
   const cancelled=error.code==='SERVICE_STOPPED';
   this.n.record('model_call',{call_id:callId,model:request.model,provider:this.n.id,stage,capability:kind,
    elapsed_ms:Date.now()-started,status:cancelled?'cancelled':'error',...(cancelled?{reason:'service_stopped'}:{})});
   throw error;
  }
 }
 async run(kind,b){const result=await this.runRequest(kind,b);if(b._attention_id&&!b._local_only)this.n.attention?.addUsage(b._attention_id,result.usage);return result}
 async runRequest(kind,b){if(b._stage==='wiki_merge')this.n.wikiWrites.assertReady();if(this.n.store.value('config/model_runtime',{}).paused)throw Error('模型调用已暂停：费用排查中');if(!this.n.running)throw Error('管家已停止');if(b._local_only){if(b._route_spec?.kind==='agent')return this.n.agentGateway.run(kind,b,b._route_spec);if(b._route_spec?.kind==='cloud')return this.cloud(kind,b,b._route_spec);if(kind==='asr')return this.localAsr(b,b._route_spec);if(kind==='tts'&&b._route_spec?.kind==='local')return this.n.localModels.run(kind,b,b._route_spec);if(kind==='model'||kind==='vision')return this.cloud(kind,b);if(kind==='tts')return this.cloud(kind,b,b._route_spec||{});throw Error('不支持的模型能力')}const stage=b._route_stage||b._stage||(kind==='model'?'fast':kind),settings=this.n.store.value('config/pipeline',{}),routes=settings.stagesByNode?.[this.n.id]?.[stage]||settings.stages?.[stage]||(stage==='task'?(settings.stagesByNode?.[this.n.id]?.deep||settings.stages?.deep||settings.stages?.fast):null)||(['deep','compression','archive'].includes(stage)?settings.stages?.fast:null)||[{kind:'self'},{kind:'peer'}];let last='没有可用模型';const localClouds=new Set();for(const [i,raw]of routes.entries()){if(b._vision_route&&i!==b._vision_route.index)continue;const r=normalizeModelRoute(raw);if(b._direct_vision&&(r.kind==='agent'||networkAgent(r.protocol)))continue;if(kind==='asr'&&b._continuous_asr&&(cloudModel(r)||r.kind==='agent'))continue;if(b._requires_image){const spec=providerModels.find(m=>m.model===r.model)||r;if(!spec.inputs?.includes('image')){last='此模型不支持截图定位';continue}}const directCloud=cloudModel(r)&&this.n.cloudCredentials.local(r),identity=r.url+'|'+r.model;if(cloudModel(r)&&(['qwen','deepseek','mimo'].includes(r.credential)||r.credential?.startsWith('gateway-'))&&!directCloud){last='云模型授权尚未同步到本机';continue}if(directCloud&&localClouds.has(identity))continue;if(directCloud)localClouds.add(identity);const targets=directCloud?[null]:r.node&&r.node!==this.n.id?this.n.mesh.live().filter(p=>p.id===r.node):['peer','pool'].includes(r.kind)?this.n.mesh.live().filter(p=>p.resources?.[kind==='model'?'agent':kind]).sort((a,b)=>(a.resources.model_load?.active||0)-(b.resources.model_load?.active||0)||((b.resources.capacity?.score||0)-(a.resources.capacity?.score||0))):[null];if(r.kind==='pool')targets.push(null);for(const p of targets){if(b._vision_route&&(p?.id||this.n.id)!==b._vision_route.provider)continue;const key=stage+':'+i+':'+(p?.id||this.n.id),c=this.circuits.get(key);if(c&&c.until>Date.now())continue;const at=Date.now();try{const result=p&&r.kind==='agent'?await this.n.agentGateway.forward(p.id,kind,b,r):p?await this.n.mesh.resource(p.id,kind,{...b,_voice_audio:undefined,_local_only:true,...(r.model?{_route_spec:r}:{})},120000):r.kind==='agent'?await this.n.agentGateway.run(kind,b,r):kind==='asr'&&r.kind!=='cloud'?await this.localAsr(b,r):kind==='tts'&&r.kind==='local'?await this.n.localModels.run(kind,b,r):await this.cloud(kind,b,r);this.circuits.delete(key);this.n.health[kind]='正常';this.selected||={};this.selected[stage]={provider:p?.id||this.n.id,scope:cloudModel(r)?'cloud':'terminal',model:result.model||r.model||result.pack_id||'',fallback:i>0};return{...result,_route:{stage,provider:p?.id||this.n.id,fallback:i>0,elapsed_ms:Date.now()-at,model:result.model||r.model||'',index:i}}}catch(e){if(e.wikiDeferred||e.modelLimit||e.agentActionsStarted)throw e;if(e.message?.startsWith("模型用量保护："))throw new ModelLimitError(b._stage||kind,e.message);if(!this.n.running||e.code==='SERVICE_STOPPED'||e.name==='AbortError')throw e;last=e.message;this.circuits.set(key,{until:Date.now()+15000,error:last});this.n.health[kind]=last}}}this.n.health[kind]='异常';throw Error('模型链暂不可用：'+last)}
 async describe(frames,question,{attentionId,audio,video,references,sceneReference=[],onMedia,maxTokens=1200,keyframeMontage=false,referenceCamera,structuredVideo=false,validateReply,commonPrefix,videoContext,directVision=false}={}){if(!frames?.length)throw Error('没有可用视频帧');let referenceIds=[];if(references===undefined){const bundle=await this.memberReferences.build(referenceCamera);references=bundle.references;referenceIds=bundle.members.map(member=>member.member_id);this.n.record('vision_references',{members:bundle.members,unavailable:bundle.unavailable,reference_images:bundle.members.length})}const payload={...(attentionId?{_attention_id:attentionId}:{}),...(directVision?{_direct_vision:true}:{}),_media:{kind:video==null?'images':'video_clip',prompt:question,frames,audio,video,keyframeMontage,structuredVideo,commonPrefix,videoContext,references:[...references,...sceneReference]},request:{messages:[{role:'user',content:question}],max_tokens:maxTokens}};
 let r=await this.run('vision',payload),firstAttempt;
 if(validateReply){
  const reply=r.choices?.[0]?.message?.content||'';
  try{validateReply(reply)}catch(error){
   this.videoSessions.abandon(r._usage_call_id);
   firstAttempt={error:error.message,call_id:r._usage_call_id};
   payload._media.revision={reply,instruction:'你上一条回复未通过 JSON 校验：'+error.message+'。根据原始证据修正，按前面的 Schema 返回一个完整 JSON 对象。'};
   try{r=await this.run('vision',{...payload,_vision_route:r._route})}catch(error){firstAttempt.correction_error=error.message}
  }
 }const chosen=modelInventory(this.n).find(m=>m.model===r._route?.model)||providerModels.find(m=>m.model===r._route?.model),mode=video==null?'frames':visionMode(chosen);onMedia?.({usage:r.usage,call_id:r._usage_call_id,route:r._route,model:r._route?.model,finish_reason:r.choices?.[0]?.finish_reason,...(firstAttempt?{first_attempt:firstAttempt}:{}),member_reference_ids:referenceIds,type:mode==='video'?'video':'frames',...(mode!=='video'?{keyframe_layout:r._keyframe_layout||'separate'}:{}),audio_present:mode==='video'?!!video?.audio_present:!!chosen?.inputs?.includes('audio')&&!!audio?.wav,audio_source:mode==='video'?'mp4_embedded':'pcm_window',duration_ms:mode==='video'?video?.audio_duration_ms:audio?.meta?.duration_ms});return r.choices?.[0]?.message?.content||''}
 async route(op,b){if(op==='speech.load')return this.load();if(op==='speech.unload'){this.stop();return{unloaded:true}}if(op==='models.list')return{packs:[{id:'sensevoice-builtin',kind:'asr-sensevoice',label:'SenseVoice · PC 端侧',installed:true,active:this.stage==='正常'},{id:'eres2netv2-builtin',kind:'speaker',label:existsSync(path.join(this.n.project,'model-bundle/speakers/redimnet2-b3-cn.onnx'))?'ReDimNet2 B3 中文版 + Pyannote':'ERes2NetV2 + Pyannote',installed:true,active:this.stage==='正常'},...Object.values(this.n.store.prefix('model-deployments/')).filter(x=>x.node===this.n.id)],active_asr:'sensevoice-builtin',provider:this.provider,status:this.stage};if(op==='models.activate'){if(!['sensevoice-builtin','eres2netv2-builtin'].includes(b.id))throw Error('此模型尚未部署');return this.load()}if(op==='models.remove'){this.stop();return{unloaded:true,shared_weights_preserved:true}}throw Error('不支持的模型操作')}
}

