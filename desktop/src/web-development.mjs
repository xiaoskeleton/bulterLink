import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

export const webDevelopmentTool={type:'function',function:{
 name:'begin_web_change',
 description:'仅住户明确要求修改界面代码或交互，且现有设置不能完成时调用。开始开发并在本地出测试截图，应用前将向住户确认。普通排布或家电控制无需此工具。调用成功后系统会播报，保持空回复等待预览。',
 parameters:{type:'object',properties:{description:{type:'string'}},required:['description'],additionalProperties:false}
}};
const digest=value=>createHash('sha256').update(value).digest('hex');
const expiresIn=20*60*1000;
export function presentationHash(bundle){
 const hash=createHash('sha256');
 for(const name of Object.keys(bundle.files).sort())hash.update(name+'\0'+bundle.files[name]+'\n','utf8');
 return hash.digest('hex');
}
export function snapshotPresentation(node,presentation){
 const active=presentation?.active();
 const root=active?.dir||path.join(node.project,'app/src/main/assets'),files={};
 for(const dir of ['','art','core']){
  const folder=path.join(root,dir);
  if(!fs.existsSync(folder))continue;
  for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
   const key=dir?dir+'/'+entry.name:entry.name;
   if(entry.isFile()&&rules.presentationPath(key)&&(!dir||dir!=='core'||['core/device-presentation.js','core/night-mode.js','core/mesh-rules.js'].includes(key)))
    files[key]=fs.readFileSync(path.join(folder,entry.name)).toString('base64');
  }
 }
 for(const name of ['desktop.css','desktop-ui.js']){
  if(!files[name])files[name]=fs.readFileSync(path.join(node.project,'desktop/web',name)).toString('base64');
 }
 const bundle={schema:1,version:active?.version||'builtin',files};
 return {bundle,hash:presentationHash(bundle),platform:'desktop'};
}
function validImage(data){
 if(typeof data!=='string'||data.length>1_200_000)return false;
 const image=Buffer.from(data,'base64');
 return image.length>=32&&image.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&
  image.toString('ascii',12,16)==='IHDR'&&image.readUInt32BE(16)>=240&&image.readUInt32BE(20)>=150;
}
export class WebDevelopment{
 constructor(node,presentation){this.node=node;this.presentation=presentation;this.pending=new Map()}
 enabled(){return this.node.store.value('config/pipeline',{}).allowWebDevelopment===true}
 sweep(){for(const [id,job] of this.pending)if(job.until<=Date.now())this.pending.delete(id)}
 async target(target){return target===this.node.id?snapshotPresentation(this.node,this.presentation):
  this.node.mesh.resource(target,'presentation.development.source',{})}
 get(id,worker){
  this.sweep();const job=this.pending.get(id);
  if(!job||worker&&job.worker!==worker)throw Error('网页改造任务已过期或未获授权');
  if(!this.enabled()||!this.node.agentGateway.definitions()[job.worker]?.programming)throw Error('网页自编程权限已关闭');
  return job;
 }
 async begin(worker,request,description){
  this.sweep();
  if(!this.enabled()||!this.node.agentGateway.definitions()[worker]?.programming)throw Error('此 Agent 未获网页自编程授权');
  const turn=request.messages.findLast(message=>{
   if(message.role!=='user'||typeof message.content!=='string')return false;
   try{const data=JSON.parse(message.content);return data.input_device?.id&&data.request}catch{return false}
  });
  const data=turn&&JSON.parse(turn.content),target=data?.input_device?.id;
  if(!target||data.input_type==='background_task'||this.pending.size>=6)throw Error('无法确认发起终端，或网页改造队列已满');
  if([...this.pending.values()].some(job=>job.target===target))throw Error('该终端已存在待处理的网页改造');
  const source=await this.target(target);
  const id=randomUUID(),job={id,target,worker,source,description:String(description||'').trim().slice(0,400),
   request:String(data.request).slice(0,1600),speaker:data.speaker?.member_id||null,until:Date.now()+expiresIn};
  if(!job.description)throw Error('请提供具体的网页改造需求');
  this.pending.set(id,job);
  this.node.speech({text:'正在进行功能改造，完成后会在这里向您确认效果',kind:'progress',_input_device:target}).catch(()=>{});
  return {id,target,base_hash:source.hash,base_version:source.bundle.version,platform:source.platform};
 }
 pendingFor(target){
  this.sweep();
  const remote=this.remoteReview;
  if(target===this.node.id&&remote?.review.expires>Date.now()&&this.enabled())return remote.review;
  return [...this.pending.values()].find(job=>job.target===target)?.review||null;
 }
 receive(sender,capability,review){
  if(!this.enabled()||!this.node.mesh.live().some(peer=>peer.id===sender&&peer.resources?.presentation_development_host))
   throw Error('未允许此网页改造网关');
  const source=snapshotPresentation(this.node,this.presentation);
  if(capability==='presentation.development.source')return source;
  if(capability!=='presentation.development.preview'||review.target!==this.node.id||
     review.expires<=Date.now()||!validImage(review.image)||review.base_hash!==source.hash)
   throw Error('预览已过期或本机网页版本已变更');
  const pending=this.pendingFor(this.node.id);
  if(pending&&pending.id!==review.id)throw Error('本机已有待确认的网页预览');
  this.remoteReview={sender,review};
  this.node.emit({type:'presentation_preview',...review});
  return {received:true};
 }
 source(worker,id){
  const job=this.get(id,worker);
  return {bundle:job.source.bundle,base_hash:job.source.hash,platform:job.source.platform,description:job.description,request:job.request};
 }
 async preview(worker,{id,bundle,image,base_hash}){
  const job=this.get(id,worker);
  if(!validImage(image))throw Error('请附上实际渲染的 PNG 预览图');
  if(!bundle?.files||!rules.presentationManifest(bundle.schema,bundle.version,Object.keys(bundle.files))||
   Object.values(bundle.files).some(v=>typeof v!=='string')||Buffer.byteLength(JSON.stringify(bundle))>5_600_000)throw Error('网页包无效');
  if(base_hash!==job.source.hash)throw Error('预览没有基于目标网页版本');
  const current=await this.target(job.target);
  if(current.hash!==base_hash)throw Error('目标网页已更新，请重新发起改造');
  const hash=presentationHash(bundle);
  if(hash===base_hash)throw Error('候选网页没有变更');
  if(job.review)throw Error('此任务已经进入确认，请发起新的改造');
  const review={id,version:bundle.version,base_hash,hash,image_hash:digest(image),target:job.target,
   description:job.description,speaker:job.speaker,image,expires:job.until};
  job.review=review;job.bundle=bundle;
  try{
   if(job.target===this.node.id)this.node.emit({type:'presentation_preview',...review});
   else await this.node.mesh.resource(job.target,'presentation.development.preview',review);
  }catch(error){delete job.review;delete job.bundle;throw error}
  this.node.speech({text:'网页改造的截图已发到这台终端。确认效果后，可以点击提交，或说确认发布网页。',kind:'progress',_input_device:job.target}).catch(()=>{});
  return {waiting_for_review:true,version:bundle.version,hash};
 }
 decision(id,hash,target,approved){
  const job=this.get(id);
  if(!job.review||job.target!==target||job.review.hash!==hash||job.deciding)
   throw Error('截图、网页包或确认终端不匹配');
  if(!approved){this.pending.delete(id);return {cancelled:true}}
  return job;
 }
 async confirmVoice(target,speaker,text){
  if(target!==this.node.id||!/^确认发布网页[。！!]?$/u.test(String(text).trim()))return null;
  const review=this.pendingFor(target);
  if(!review)return null;
  if(!review.speaker||review.speaker!==speaker?.member_id)return {reply:'请在这台终端点开网页预览，再确认发布。',ignored:false};
  try{await this.confirmLocal({id:review.id,hash:review.hash,approved:true});this.node.emit({type:'presentation_applied'});return {reply:'网页已更新。',ignored:false};}
  catch(error){return {reply:error.message,ignored:false};}
 }
 async confirmLocal({id,hash,approved}){
  const remote=this.remoteReview;
  if(remote?.review.id===id&&remote.review.expires>Date.now()){
   if(!this.enabled()||remote.review.hash!==hash||remote.running)throw Error('预览与确认不匹配');
   remote.running=true;
   const args={id,hash,approved:approved===true};
   try{
    const result=await this.node.mesh.resource(remote.sender,'presentation.development.approve',args);
    if(!args.approved){this.remoteReview=null;return result}
    if(snapshotPresentation(this.node,this.presentation).hash!==remote.review.base_hash||
     presentationHash(result.bundle)!==hash||result.bundle.version!==remote.review.version)throw Error('实际网页包或本机版本与预览不一致');
    const applied=this.presentation.install(result.bundle);
    this.remoteReview=null;
    await this.node.mesh.resource(remote.sender,'presentation.development.applied',args).catch(()=>{});
    return applied;
   }finally{remote.running=false}
  }

  const job=this.decision(id,hash,this.node.id,approved===true);
  if(job.cancelled)return job;
  job.deciding=true;
  try{
   if(snapshotPresentation(this.node,this.presentation).hash!==job.review.base_hash)throw Error('当前网页已变更，请重新预览');
   const result=this.presentation.install(job.bundle);
   this.pending.delete(id);
   return result;
  }finally{job.deciding=false}
 }
 approveRemote(sender,{id,hash,approved}){
  const job=this.decision(id,hash,sender,approved===true);
  if(job.cancelled)return job;
  return {bundle:job.bundle,hash:job.review.hash,base_hash:job.review.base_hash};
 }
 acknowledge(sender,{id,hash}){
  const job=this.decision(id,hash,sender,true);
  this.pending.delete(job.id);
  return {updated:true,version:job.bundle.version};
 }
}
