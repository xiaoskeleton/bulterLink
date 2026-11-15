import {ExternalFeed} from './inputs.mjs';
import {listWindowsDevices} from './video-tools.mjs';
import {saveMemberVideo} from './member-video.mjs';
import fs from 'node:fs';
import path from 'node:path';
export class DesktopCapture {
 constructor(node){this.n=node;this.feed=null;this.devices=[];this.signature='';this.error='';this.queue=Promise.resolve();this.override=null;this.retryAt=0}
 desired(){const s=this.n.store;return{audio:false,video:false,...s.value('config/desktop_capture',{}).nodes?.[this.n.id],...s.value('config/terminal_capture',{}).nodes?.[this.n.id],...(this.override?.until>Date.now()?this.override.desired:{})}}
 start(){if(this.timer)return;this.timer=setInterval(()=>this.reconcile().catch(e=>{this.error=e.message}),1000);this.reconcile().catch(e=>this.error=e.message)}
 reconcile(){this.queue=this.queue.catch(()=>{}).then(async()=>{if(this.feed?.proc&&Date.now()-(this.lastScan||0)>2000){this.lastScan=Date.now();this.feed.scan()}return this.apply()});return this.queue}
 async apply(){const wanted=this.desired(),signature=JSON.stringify(wanted);if(!this.n.running)return;if(this.feed&&signature===this.signature&&this.feed.proc){
  const now=Date.now(),started=this.feed.startTime;
  const stalled=now-started>15000&&((wanted.video&&now-Math.max(started,this.n.media.lastCapture)>15000)||
   (wanted.audio&&now-Math.max(started,this.feed.lastAudioAt||0)>15000));
  if(stalled){
   this.feed.error='音视频采集超过 15 秒未收到数据';
   this.error=this.feed.error;
   this.feed.proc.kill();
  }
  return;
 }if(Date.now()<Math.max(this.retryAt,this.feed?.next||0)&&signature===this.signature)return;if(this.feed){this.failures=signature===this.signature?this.feed.retries:0;this.error=this.feed.error||this.error;await this.feed.stop();this.feed=null}this.signature=signature;this.retryAt=Date.now()+5000;this.n.media.camera=false;this.n.media.mic=false;this.n.media.lastCapture=0;if(!wanted.audio&&!wanted.video){this.error='';return}if(process.platform!=='win32')throw Error('后台音视频采集目前支持 Windows');this.devices=(await listWindowsDevices(this.n.project)).devices;const config=this.n.store.value('config/desktop_hardware',{}),video=this.devices.find(d=>d.kind==='video'&&d.name===config.camera)||this.devices.find(d=>d.kind==='video'&&!/virtual|obs/i.test(d.name))||this.devices.find(d=>d.kind==='video'),audio=this.devices.find(d=>d.kind==='audio'&&d.name===config.microphone)||this.devices.find(d=>d.kind==='audio'&&!/steam|virtual|混音|stereo mix/i.test(d.name));if(wanted.video&&!video)throw Error('未找到可用摄像头');if((wanted.audio||wanted.video)&&!audio)throw Error('未找到可用麦克风');const failures=this.failures||0;this.feed=new ExternalFeed(this.n,{id:this.n.id,videoUrl:wanted.video?'desktop':null,audioUrl:audio?'desktop':null,desktopDevices:{video:wanted.video?video.name:null,audio:audio?.name},segmentSeconds:10});this.feed.retries=failures;this.feed.spawn();this.retryAt=Date.now()+5000}
 status(){const desired=this.desired(),feed=this.feed,camera=!!feed?.proc&&Date.now()-this.n.media.lastCapture<6000,audio=!!feed?.proc&&Date.now()-(feed.lastAudioAt||0)<6000,active=(!desired.video||camera)&&(!desired.audio||audio)&&(camera||audio),error=active?'':feed?.error||this.error||'';return{state:error?'异常':active?'正常':desired.audio||desired.video?'启动中':'未连接',error,background:true,camera:camera&&!!desired.video,microphone_active:audio&&!!desired.audio,recording:camera&&!!feed?.recording,format:'MP4 · 原帧率 · 含声音',devices:this.devices,desired}}
 async temporary({audio=false,video=false,seconds=15}){this.override={until:Date.now()+seconds*1000,desired:{...this.desired(),...(audio?{audio:true}:{}),...(video?{video:true}:{})}};await this.reconcile()}
 async enrollVideo(memberId){const started=Date.now();await this.temporary({video:true,seconds:25});for(let i=0;i<35;i++){await new Promise(r=>setTimeout(r,1000));if(!this.n.running)throw Error('管家已停止');this.feed?.scan();const rows=Object.values(this.n.store.prefix('recordings/index/'+this.n.id+'/',1000));const row=rows.filter(r=>r.device===this.n.id&&r.complete&&r.started_ms>=started-1000).sort((a,b)=>a.started_ms-b.started_ms)[0];if(row){const result=await saveMemberVideo(this.n,fs.readFileSync(path.join(this.n.root,'recordings',row.file)),{memberId,source:this.n.id,started_ms:row.started_ms});this.n.emit({type:'alert',level:'success',text:'形象视频已保存'});return result}}throw Error('未获得完整的形象视频，请检查摄像头')}
 async stop(){clearInterval(this.timer);this.timer=null;await this.queue.catch(()=>{});if(this.feed)await this.feed.stop();this.feed=null;this.override=null;this.n.media.camera=false;this.n.media.mic=false;this.n.media.lastCapture=0}
}
