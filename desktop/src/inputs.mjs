import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import {XiaomiCameraEngine} from './xiaomi-camera.mjs';
import {localPreviewUrl} from './live-preview.mjs';
import {screenMask} from './screen-mask.mjs';
import {spawn} from 'node:child_process';import {randomUUID} from 'node:crypto';import fs from 'node:fs';import path from 'node:path';import {ffmpeg} from './video-tools.mjs';import {digest} from './crypto.mjs';import {Media} from './media.mjs';
import {visualScore} from './visual-gate.mjs';
import {cameraOffline} from './camera-offline.mjs';
const networkOutageMs=30000,networkStallMs=20000,recoveryStableMs=90000;
function javaHash(text){let h=0;for(const c of text)h=(Math.imul(h,31)+c.charCodeAt(0))|0;return h&0x7fffffff}
export class Inputs{
 constructor(node){this.n=node;this.feeds=new Map();this.next=0;this.xiaomiCamera=new XiaomiCameraEngine(node)}
 sources(){return this.n.store.value('config/inputs',{}).sources||[]}
 source(id){return this.sources().find(s=>s.id===id)}
 ownerId(id){const source=this.source(id),preferred=source?.processorNode;
  if(source?.xiaomiDid)return meshRules.xiaomiCameraOwner(source,[
   {id:this.n.id,online:this.n.running,resources:{xiaomi_camera_ingest:this.xiaomiCamera.available()?1:0}},
   ...this.n.mesh.live().filter(p=>!this.n.enrollment?.isInternetClient(p.id))
  ]);
  const loopback=[source?.videoUrl,source?.audioUrl].filter(Boolean).some(url=>/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(url));if(loopback&&preferred)return preferred;if(preferred&&(preferred===this.n.id||this.n.mesh.live().some(p=>p.id===preferred)))return preferred;const ids=[this.n.id,...this.n.mesh.live().map(p=>p.id)].filter(Boolean).sort();return ids[javaHash(id)%ids.length]}
 status(){return this.sources().map(s=>{const owner=this.ownerId(s.id),feed=this.feeds.get(s.id),peer=this.n.mesh.live().find(p=>p.id===owner),remote=(peer?.resources?.external_inputs||[]).find(x=>x.id===s.id);return{id:s.id,name:s.name||s.id,room:s.room||'',external:true,assigned_node_id:owner,owner_node_id:owner,online:s.enabled!==false&&(owner===this.n.id?!!feed?.networkOnline():!!remote?.online),camera:!!(s.videoUrl||s.xiaomiDid),live_video:owner===this.n.id&&!!localPreviewUrl(s),audio_input:!!s.audioUrl,enabled:s.enabled!==false,recording:owner===this.n.id?!!feed?.recording:!!remote?.recording,error:feed?.offlineFailure(feed.outageError)?'':feed?.outageError||remote?.error||''}})}
 async tick(){
  if(!this.n.running||this.reconciling)return;
  const pending=this.reconcile();
  this.reconciling=pending;
  try{await pending}finally{this.reconciling=null}
 }
 async reconcile(){
  const wanted=this.sources().filter(s=>s.enabled!==false&&this.ownerId(s.id)===this.n.id);
  const ids=new Set(wanted.map(s=>s.id));
  for(const [id,feed] of this.feeds){
   if(ids.has(id))continue;
   await feed.stop();
   this.feeds.delete(id);
  }
  for(const source of wanted){
   const old=this.feeds.get(source.id),signature=JSON.stringify(source);
   if(old?.signature===signature)continue;
   if(old)await old.stop();
   if(!this.n.running)return;
   const feed=new ExternalFeed(this.n,source);
   feed.signature=signature;
   this.feeds.set(source.id,feed);
   feed.start();
  }
  for(const feed of this.feeds.values())feed.tick();
 }
 media(id){const feed=this.feeds.get(id);if(!feed)throw Error('此节点当前未接入该来源');return feed.media}
 async stop(){await this.reconciling?.catch(()=>{});await Promise.allSettled([...this.feeds.values()].map(f=>f.stop()));this.feeds.clear();await this.xiaomiCamera.stop()}
}
export class ExternalFeed{
 constructor(node,config){this.n=node;this.config={...config};this.id=config.id;this.media=config.desktopDevices?node.media:new Media(node,config.id);this.online=false;this.error='';this.retries=0;this.next=0;this.active=true;this.prefix=digest(this.id).slice(0,8);this.session=randomUUID();this.seq=0;this.startTime=Date.now();this.createdAt=this.startTime;this.outageError='';this.recording=false;this.lastGate=0;this.score=0;this.secretHeaders=''}
 async start(){if(this.starting||this.proc||!this.active)return;this.starting=true;try{const c=this.config;if(c.xiaomiDid){const videoUrl=await this.n.inputs.xiaomiCamera.open(c);if(!this.active||!this.n.running){await this.n.inputs.xiaomiCamera.release(c.id);return}Object.assign(c,{videoUrl,audioUrl:videoUrl,transcribe:false});this.spawn();return}const urls=[c.videoUrl,c.audioUrl].filter(Boolean);for(const address of urls){const u=new URL(address);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search)throw Error('输入源使用HTTP(S)地址，授权请保存在私有设置');}let credentials=this.n.private.inputCredentials?.[this.id];if(!credentials)for(const peer of this.n.mesh.live())try{const auth=await this.n.mesh.resource(peer.id,'input.auth',{source:this.id});if(auth.available){credentials=auth.credentials;break}}catch{}if(credentials)this.secretHeaders=credentials.bearer?'Authorization: Bearer '+credentials.bearer+'\r\n':credentials.username?'Authorization: Basic '+Buffer.from(credentials.username+':'+(credentials.password||'')).toString('base64')+'\r\n':'';this.spawn()}catch(e){if(this.config.desktopDevices){this.error=e.message;this.next=Date.now()+15000}else this.scheduleNetworkRetry(e.message)}finally{this.starting=false}}
 spawn(){if(!this.active||!this.n.running)return;const c=this.config,args=['-hide_banner','-loglevel','warning'],headers=this.secretHeaders;const macCapture=!!c.desktopDevices&&process.platform==='darwin',macFrameRate='30';const addInput=address=>{if(c.xiaomiDid)args.push('-rtsp_transport','tcp','-timeout','10000000');if(headers)args.push('-headers',typeof headers==='string'?headers:Object.entries(headers).map(([k,v])=>k+': '+v+'\r\n').join(''));args.push('-use_wallclock_as_timestamps','1','-analyzeduration','0','-probesize','32768',...(c.xiaomiDid?[]:['-rw_timeout','15000000']),'-i',address)};if(c.desktopDevices){
  const {video,audio}=c.desktopDevices;
  args.push('-thread_queue_size','512');
  if(macCapture){
   args.push('-f','avfoundation');
   if(video)args.push('-framerate',macFrameRate,'-pixel_format','nv12');
   args.push('-i',`${video?.index??'none'}:${audio?.index??'none'}`);
  }else{
   args.push('-f','dshow','-i',[video&&'video='+video.name,audio&&'audio='+audio.name].filter(Boolean).join(':'));
  }
 }else if(c.videoUrl)addInput(c.videoUrl);let audioIndex=0;if(!c.desktopDevices&&c.audioUrl&&c.audioUrl!==c.videoUrl){audioIndex=c.videoUrl?1:0;addInput(c.audioUrl)}if(c.videoUrl){args.push('-map','0:v:0','-vf','scale=640:-2','-r','30','-f','image2pipe','-vcodec','mjpeg','-q:v','5','pipe:1');args.push('-map','0:v:0','-vf','fps=3,scale=64:36,format=gray','-f','rawvideo','pipe:4')}if(c.audioUrl&&!c.xiaomiDid)args.push('-map',audioIndex+':a:0','-ac','1','-ar','16000','-f','s16le','pipe:3');const record=this.recordingEnabled();if(record){const template=path.join(this.n.root,'recordings','%Y-%m-%dT%H-%M-%SZ-'+this.prefix+'.mp4');args.push('-map','0:v:0');if(c.audioUrl)args.push('-map',audioIndex+':a:0'+(c.xiaomiDid?'?':''));else args.push('-map','0:a?');
 // AVFoundation can report its 1 MHz timestamp timebase as the nominal rate.
 // The segment muxer needs the negotiated capture rate to avoid duplicating frames.
 if(macCapture)args.push('-r',macFrameRate);
 args.push('-c:v','libx264','-preset','ultrafast','-tune','zerolatency','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-b:a','64k','-flush_packets','1','-f','segment','-segment_time',String(c.segmentSeconds||60),'-force_key_frames','expr:gte(t,n_forced*1)','-reset_timestamps','1','-strftime','1','-segment_format_options','movflags=+frag_keyframe+empty_moov+default_base_moof:frag_duration=500000:flush_packets=1',template)}const child=spawn(ffmpeg(this.n.project),args,{cwd:this.n.root,windowsHide:true,stdio:['pipe','pipe','pipe','pipe','pipe'],env:{...process.env,TZ:'UTC'}});child.stdin.on('error',()=>{});this.proc=child;this.recording=record;this.videoReady=false;this.session=randomUUID();this.seq=0;this.samples=0;this.startTime=Date.now();this.lastAudioAt=0;let images=Buffer.alloc(0),pcm=Buffer.alloc(0),gray=Buffer.alloc(0),previous,earlier;child.stdout.on('data',b=>{if(!this.active||this.stoppingProcess)return;images=Buffer.concat([images,b]);for(;;){const start=images.indexOf(Buffer.from([255,216])),end=start<0?-1:images.indexOf(Buffer.from([255,217]),start+2);if(start<0||end<0)break;const jpeg=images.subarray(start,end+2);images=images.subarray(end+2);const time=Date.now(),analysis=time-this.lastGate>=333;if(analysis)this.lastGate=time;const firstVideo=c.desktopDevices&&!this.videoReady;
 if(!c.desktopDevices)this.networkPacket(time);
 this.media.frame({jpeg:jpeg.toString('base64'),time_ms:time,score:this.score,luma:this.luma,analysis});
 if(c.desktopDevices){
  this.videoReady=true;
  this.online=true;
  this.lastSeen=time;
  this.error='';
  if(time-this.startTime>=30000)this.retries=0;
  this.n.events.emit('video-frame',jpeg);
  if(firstVideo)this.n.emit({type:'changed'});
 }}if(images.length>1500000)images=Buffer.alloc(0)});child.stdio[3]?.on('data',b=>{if(!this.active||this.stoppingProcess)return;pcm=Buffer.concat([pcm,b]);while(pcm.length>=8000){const chunk=pcm.subarray(0,8000);pcm=pcm.subarray(8000);if(this.seq===0)this.audioStartTime=Date.now()-chunk.length/32;this.media.audio({session:this.session,seq:this.seq++,started_ms:this.audioStartTime+this.samples/16,pcm:chunk.toString('base64')});this.samples+=4000;this.lastAudioAt=Date.now();if(c.desktopDevices){this.lastSeen=this.lastAudioAt;this.online=true;this.error='';if(!c.videoUrl&&this.lastAudioAt-this.startTime>=30000)this.retries=0}else if(!c.videoUrl)this.networkPacket(this.lastAudioAt)}});child.stdio[4]?.on('data',b=>{if(!this.active||this.stoppingProcess)return;gray=Buffer.concat([gray,b]);while(gray.length>=2304){const pixels=gray.subarray(0,2304);gray=gray.subarray(2304);const camera=this.n.store.value('config/video',{}).cameras?.[this.id],moved=camera?.screenRegion?this.n.store.value('life/screen-suggestion/'+this.id)?.moved_at||0:0;const region=moved>(camera?.screenRegionSavedAt||0)?null:camera?.screenRegion;const key=JSON.stringify(region);if(this.maskKey!==key){this.maskKey=key;this.screenMask=screenMask(64,36,region)}this.score=visualScore(previous,pixels,64,this.screenMask,earlier);earlier=previous;previous=Buffer.from(pixels);this.luma=previous}});child.stderr.on('data',b=>{const message=b.toString().split(/\r?\n/).filter(line=>!line.includes('deprecated pixel format used')&&!/Codec AVOption b:a .* has not been used for any stream/.test(line)).join('\n').trim();if(message)this.error=message.replace(/(?:https?|rtsp):\/\/\S+/g,'[input-url]').slice(-1000)});child.on('error',e=>{this.error=e.message});child.once('close',(code,signal)=>{this.online=false;this.recording=false;this.proc=null;if(!this.active)return;try{this.scan(true)}catch(e){this.n.log?.('input_recording_index',e.message)}if(this.restarting){this.restarting=false;this.next=Date.now()+1000;return}this.error=this.error.trim()||'采集流断开（'+(signal||('退出码 '+code))+'）';if(!c.desktopDevices){this.scheduleNetworkRetry(this.error);return}if(this.active){const retry=this.retries++;this.next=Date.now()+Math.min(300000,1000*2**Math.min(retry,9));if(retry===0||Date.now()-(this.lastErrorAt||0)>=900000){this.lastErrorAt=Date.now();this.n.record('input_error',{input_device:this.id,error:this.error||'输入流断开',retry_in_ms:this.next-Date.now()})}}})}
 liveRecording(){
  if(!this.proc||!this.recording)return null;
  const file=fs.readdirSync(path.join(this.n.root,'recordings')).filter(name=>name.endsWith('-'+this.prefix+'.mp4')).sort().at(-1);
  const match=file?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z/);
  if(!match)return null;
  const started_ms=Date.parse(match[1]+'T'+match[2]+':'+match[3]+':'+match[4]+'Z');
  if(started_ms<this.startTime-2000)return null;
  return {file,started_ms,ended_ms:Date.now()};
 }
 scan(final=false,from){const files=fs.readdirSync(path.join(this.n.root,'recordings')).filter(f=>f.endsWith('-'+this.prefix+'.mp4')).sort(),latest=files.at(-1);for(const file of files){const full=path.join(this.n.root,'recordings',file),stat=fs.statSync(full);if(!stat.size||from&&stat.mtimeMs<from)continue;const key='recordings/index/'+this.n.id+'/'+file,old=this.n.store.value(key);const parts=file.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z/),started=parts?Date.parse(parts[1]+'T'+parts[2]+':'+parts[3]+':'+parts[4]+'Z'):stat.birthtimeMs;const complete=final||Date.now()-stat.mtimeMs>8000||file!==latest;const value={...old,file,device:this.id,owner_node_id:this.n.id,started_ms:started,ended_ms:stat.mtimeMs,bytes:stat.size,complete};if(!old||old.bytes!==value.bytes||old.complete!==complete)this.n.store.put(key,value)}if(!from)this.media.cleanup()}
 recordingEnabled(){
  const video=this.n.store.value('config/video',{});
  return !!this.config.videoUrl&&(video.cameras?.[this.id]?.enabled??video.enabled)===true;
 }
 networkOnline(now=Date.now()){
  return this.lastSeen!==undefined&&now-this.lastSeen<networkOutageMs;
 }
 networkPacket(now){
  const recovered=!this.networkOnline(now)||!!this.outageError;
  if(this.outageReported){
   if(this.recoverySince==null||now-(this.lastSeen??0)>=networkStallMs)this.recoverySince=now;
   if(now-this.recoverySince>=recoveryStableMs)this.outageReported=false;
  }
  this.lastSeen=now;
  this.retries=0;
  this.error='';
  this.outageError='';
  if(recovered)this.n.emit({type:'changed'});
 }
 scheduleNetworkRetry(error){
  this.error=error;
  const delay=Math.min(30000,1000*2**Math.min(this.retries++,5));
  this.next=Date.now()+delay;
  clearTimeout(this.retryTimer);
  this.retryTimer=setTimeout(()=>this.startNetworkIfDue(),delay);
  this.retryTimer.unref();
 }
 startNetworkIfDue(now=Date.now()){
  if(!this.active||!this.n.running||this.proc||this.starting||now<this.next)return;
  clearTimeout(this.retryTimer);
  this.next=now+15000;
  this.stallKilled=false;
  this.start();
 }
 offlineFailure(error){return !!this.config.xiaomiDid&&cameraOffline(error)}
 checkNetworkOutage(now){
  if(this.offlineFailure(this.outageError)&&this.error&&!this.offlineFailure(this.error))this.outageError='';
  if(!this.outageError&&now-(this.lastSeen??this.createdAt)>=networkOutageMs){
   this.outageError=this.error||'采集流持续无数据';
   this.recoverySince=null;
   if(!this.outageReported&&this.config.reportDisconnects!==false&&!this.offlineFailure(this.outageError)){
    this.outageReported=true;
    this.n.record('input_error',{input_device:this.id,error:this.outageError,
     downtime_ms:now-(this.lastSeen??this.createdAt),retry_in_ms:Math.max(0,this.next-now)});
   }
   this.n.emit({type:'changed'});
  }
  if(this.proc&&!this.restarting&&!this.stallKilled&&now-Math.max(this.startTime,this.lastSeen??0)>=networkStallMs){
   this.error='采集流超过 20 秒未收到数据';
   this.stallKilled=true;
   void this.stopProcess({graceful:false});
  }
 }
 tick(){
  if(!this.active)return;
  const now=Date.now();
  this.media.stillness.expire(now);
  if(!this.config.desktopDevices){
   this.checkNetworkOutage(now);
   this.startNetworkIfDue(now);
  }else if(!this.proc&&now>=this.next){
   this.next=now+15000;
   this.stallKilled=false;
   this.start();
  }
  if(!this.proc)return;
  this.scan();
  if(this.recordingEnabled()!==this.recording&&this.proc.stdin.writable){
   this.restarting=true;
   void this.stopProcess();
  }
 }
 stopProcess({graceful=true}={}){
  if(this.stoppingProcess)return this.stoppingProcess;
  const child=this.proc;
  if(!child)return Promise.resolve();
  this.stoppingProcess=new Promise(resolve=>{
   const signal=()=>child.kill('SIGTERM');
   const terminate=graceful?setTimeout(signal,250):null;
   const force=setTimeout(()=>child.kill('SIGKILL'),graceful?1200:700);
   child.once('close',()=>{
    clearTimeout(terminate);
    clearTimeout(force);
    resolve();
   });
   if(graceful&&child.stdin.writable)child.stdin.end('q\n');
   else signal();
  }).finally(()=>{this.stoppingProcess=null});
  return this.stoppingProcess;
 }
 async stop(){
  this.active=false;
  clearTimeout(this.retryTimer);
  await this.stopProcess();
  this.media.stop();
  if(!this.config.desktopDevices)await this.media.audioQueue.catch(()=>{});
  if(this.config.xiaomiDid)await this.n.inputs.xiaomiCamera.release(this.id);
  this.scan(true);
 }
}
