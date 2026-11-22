import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {safePath} from './store.mjs';
import {evidencePcm} from './audio-evidence.mjs';
import {wav} from './cloud-speech.mjs';
import {wavAudio} from './cloud-speech.mjs';

const types={image:'image/jpeg',video:'video/mp4',audio:'audio/wav'};
export function mediaBox(value){
 return Array.isArray(value)&&value.length===4&&value.every(x=>Number.isInteger(x)&&x>=0&&x<=1000)&&value[0]<value[2]&&value[1]<value[3]?value:undefined;
}
export class TaskMedia{
 constructor(node){this.node=node;this.entries=new Map()}
 save(kind,data,fields={}){
  if(!types[kind]||typeof data!=='string'||!data.length||data.length>10000000)throw Error('媒体文件为空或超过本轮大小上限');
  const now=Date.now();
  for(const [id,row]of this.entries)if(row.expires<now)this.entries.delete(id);
  while(this.entries.size>=8||[...this.entries.values()].reduce((sum,row)=>sum+row.data.length,0)+data.length>20000000)this.entries.delete(this.entries.keys().next().value);
  const media_id=randomUUID(),meta={media_id,kind,...fields};
  this.entries.set(media_id,{...meta,data,mime:types[kind],expires:now+10*60000});
  return meta;
 }
 open(id){
  const row=this.entries.get(id);
  if(!row||row.expires<Date.now())throw Error('媒体预览已过期，请重新读取');
  const {expires,...media}=row;return media;
 }
 present(meta){
  const row=this.open(meta.media_id);
  const entry=this.entries.get(meta.media_id);
  if(row.kind!=='audio'&&entry.presented)return;
  if(row.kind!=='audio')entry.presented=true;
  this.node.emit({type:'task_media',media_id:meta.media_id,kind:row.kind,title:meta.title||row.title,box:row.box});
 }
 async audio(e,seconds,offset){
  const {node}=this;
  const file=e.audio_file||e.audio_files?.[0];
  if(!file)throw Error('该事件没有可播放的原声');
  if(e.owner_node_id!==node.id){
   const result=await node.mesh.resource(e.owner_node_id,'task.media.audio',{file,seconds,offset},15000);
   if(!result?.data)throw Error(result?.error||'来源终端没有可读录音');
   return result.data;
  }
  return this.localAudio(file,seconds,offset).data;
 }
 localAudio(file,seconds=12,offset=0){
  if(typeof file!=='string'||!/^(?:[a-z0-9_.-]+\/)?[a-z0-9_.-]+\.(?:wav|pcm)$/i.test(file))throw Error('无效的录音文件');
  const requested=safePath(path.join(this.node.root,'audio'),file),original=fs.existsSync(requested)?requested:requested+'.processed';
  if(!fs.existsSync(original)||fs.statSync(original).size>1000000)throw Error('原声已清理或超过大小上限');
  const pcm=evidencePcm(fs.readFileSync(original),file);
  const start=Math.max(0,Math.floor((Number(offset)||0)*16000))*2;
  if(start>=pcm.length)throw Error('录音起点超出原声范围');
  const size=Math.floor(Math.min(20,Math.max(.2,Number(seconds)||12))*16000)*2;
  return {data:wav(pcm.subarray(start,start+size)).toString('base64')};
 }
 async read(args){
  const {node}=this,e=node.timeline.evidence(args),kind=args.kind;
  const fields={title:String(args.title||'').slice(0,100),event_key:e.event_key,at_ms:e.from_ms,source_device_id:e.source_device_id,historical:kind==="image"||kind==="video"};
  if(kind==='image'){
   const saved=e.frames?.length?await node.domain.route('monitor.frame',{event_key:e.event_key,owner_node_id:e.owner_node_id,index:0}).catch(()=>null):null;
   const frame=saved?.jpeg?saved:await node.timeline.detail({event_key:e.event_key});
   return this.save(kind,frame.jpeg,{...fields,at_ms:frame.at_ms||Date.parse(frame.captured_at)||fields.at_ms});
  }
  if(kind==='video'){
   if(!e.video)throw Error('该事件没有录像证据');
   const clip=await node.timeline.fetchOriginal(e,'life.clip',{...e,to_ms:Math.min(e.to_ms,e.from_ms+4000)},'data');
   return this.save(kind,clip.data,fields);
  }
  if(kind==='audio')return this.save(kind,await this.audio(e,args.seconds,args.offset_seconds),fields);
  throw Error('媒体类型必须为 image、video 或 audio');
 }
 async presentEvent(args){
  let media, videoError;
  try{media=await this.read({...args,kind:'video'});}
  catch(error){videoError=error.message;media=await this.read({...args,kind:'image'});}
  this.present(media);
  return {...media,presented:true,...(videoError?{video_unavailable:videoError}:{})};
 }
 part(meta){
  const row=this.open(meta.media_id),url='data:'+row.mime+';base64,'+row.data;
  if(row.kind==='audio')return {type:'input_audio',input_audio:{data:url,format:'wav'}};
  return {type:row.kind+'_url',[row.kind+'_url']:{url}};
 }
 async play(meta,intro,ctx){
  const row=this.open(meta.media_id);
  if(row.kind!=='audio'){this.present(meta);return}
  if(typeof intro!=='string'||!intro.trim())throw Error('播放原声前请提供一句介绍');
  const job=await this.node.speech({text:intro.slice(0,180),_conversation:ctx.session,_input_device:ctx.input,kind:'progress'});
  if(job.source_device_id&&job.source_device_id!==this.node.id)throw Error('原声播放需在当前处理终端完成');
  await this.node.speechJobs.get(job.job_id)?.finished;
  if(this.node.speechStatus(job).status!=='done')throw Error('原声介绍未播完');
  this.present({...meta,kind:'audio'});
  const audio=wavAudio(Buffer.from(row.data,'base64'));
  const start=Date.now(),duration=Buffer.from(audio.samples,'base64').length/4/audio.rate*1000;
  this.node.media.taskReplay={start,end:start+duration+800};
  try{await this.node.output.play(audio,1);}finally{this.node.media.taskReplay.end=Date.now()+800;}
 }
}
export function filterTaskMedia(request,inputs){
 const messages=request.messages?.map(message=>{
  if(!Array.isArray(message.content))return message;
  const content=message.content.filter(part=>{
   const kind={input_audio:'audio',video_url:'video',image_url:'image'}[part.type];
   return !kind||inputs?.includes(kind);
  });
  if(content.length<message.content.length)content.push({type:'text',text:'此模型无法读取此附件，请依据已有文字证据，不能假称已查看原文件。'});
  return content.length?{...message,content}:null;
 }).filter(Boolean);
 return messages?{...request,messages}:request;
}
