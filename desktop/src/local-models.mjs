import {desktopPython,venvPython} from './desktop-platform.mjs';
import {execFile, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {existsSync, readFileSync, statfsSync, statSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const GiB=1024**3, exec=promisify(execFile);
const builtins=['sensevoice-builtin','speakers-builtin'];
const localRoutes={
 'sensevoice-builtin':{id:'sensevoice', model:'sensevoice-builtin', label:'SenseVoice INT8', stages:['asr'], inputs:['audio']},
 'speakers-builtin':{id:'eres2net', model:'eres2netv2-common', label:'ERes2NetV2 + Pyannote', stages:['speaker'], inputs:['audio']}
};

export function addSpeechPriority(pipeline, stage, route, preferred){
 const update=entries=>{
  const pending=entries.filter(item=>item.node!==route.node||item.model!==route.model);
  if(preferred)return [route,...pending];
  if(stage==='asr'){
   const firstNetwork=pending.findIndex(item=>['cloud','pool','peer'].includes(item.kind));
   if(firstNetwork>=0){pending.splice(firstNetwork,0,route);return pending;}
  }
  return [...pending,route];
 };
 const changes={stages:{[stage]:update(pipeline.stages?.[stage]||[{kind:'self'},{kind:'peer'}])}};
 for(const [id,stages] of Object.entries(pipeline.stagesByNode||{})){
  if(!Array.isArray(stages[stage]))continue;
  changes.stagesByNode??={};
  changes.stagesByNode[id]={[stage]:update(stages[stage])};
 }
 return changes;
}

export class LocalModels{
 constructor(node){
  this.n=node;
  this.catalogPath=path.join(node.project,'app/src/main/assets/local-models.json');
  this.catalog=JSON.parse(readFileSync(this.catalogPath,'utf8'));
  this.builtinRoot=path.join(node.project,'model-bundle');
  this.runtime=path.join(node.root,'local-models');
  this.bootstrap=desktopPython(node.project);
  this.jobs=new Map();
  this.workers=new Map();
  this.released=new Set(node.store.meta('released-local-models',[]));
 }
 allow(id,enabled){
  if(enabled)this.released.delete(id);else this.released.add(id);
  this.n.store.setMeta('released-local-models',[...this.released]);
 }
 async release(id){
  const entry=this.config(id);
  if(!this.installed(entry))throw Error('模型尚未安装');
  if(this.jobs.get(id)?.state==='安装中')throw Error('模型正在安装或加载');
  this.allow(id,false);
  this.jobs.delete(id);
  if(entry.engine){
   this.workers.get(id)?.child.kill();
   this.workers.delete(id);
  }else if(entry.stage==='vad'){
   for(const media of this.mediaInputs())media.releaseVad();
  }else await this.n.models.release(entry.stage);
  this.n.emit({type:'changed'});
  return{released:true};
 }
 mediaInputs(){return [this.n.media,...[...this.n.inputs.feeds.values()].map(feed=>feed.media)];}
 config(id){const entry=this.catalog.find(row=>row.id===id);if(!entry)throw Error('未知的本地模型');return entry;}
 folder(id){return path.join(this.runtime,id);}
 verifiedFile(entry){return path.join(this.folder(entry.id),'verified-'+entry.revision);}
 installed(entry){
  if(!entry.requirements.desktop||entry.engine&&process.platform!=='win32')return false;
  if(entry.engine){
   try{
    const dir=this.folder(entry.id);
    return JSON.parse(readFileSync(path.join(dir,'installed.json'),'utf8')).revision===entry.revision
     &&existsSync(path.join(dir,'weights/config.json'))&&existsSync(venvPython(path.join(dir,'venv')));
   }catch{return false;}
  }
  return entry.files.every(file=>{
   try{return statSync(path.join(this.builtinRoot,file.path)).size===file.size;}catch{return false;}
  });
 }
 gpu(){
  if(this.gpuCheckedAt>Date.now()-60000)return this.gpuCheck;
  this.gpuCheckedAt=Date.now();
  this.gpuCheck=exec('nvidia-smi',['--query-gpu=index,memory.total,compute_cap','--format=csv,noheader,nounits'],{timeout:3500,windowsHide:true})
   .then(({stdout})=>stdout.trim().split(/\r?\n/).map(line=>line.split(',').map(x=>Number(x.trim())))
    .filter(([index,memory,cap])=>Number.isInteger(index)&&memory>0&&cap>=8).sort((a,b)=>b[1]-a[1])[0])
   .catch(()=>null);
  return this.gpuCheck;
 }
 async availability(entry){
  const rules=entry.requirements.desktop;
  if(!rules)return '仅支持 Android 端侧运行';
  if(os.totalmem()<rules.ram*GiB*.94)return '系统内存不足';
  if(!existsSync(this.bootstrap))return '缺少电脑端 Python 3.10+ 环境';
  if(entry.engine&&process.platform!=='win32')return '此 CUDA 模型需要 Windows 和 NVIDIA GPU';
  if(rules.vram){
   const gpu=await this.gpu();
   if(!gpu||gpu[1]<rules.vram*1024*.94)return '需要支持 BF16 的 NVIDIA GPU 和足够显存';
  }
  if(!this.installed(entry)){
   const disk=statfsSync(this.n.root);
   if(disk.bavail*disk.bsize<(rules.disk?rules.disk*GiB:entry.files.reduce((bytes,f)=>bytes+f.size,0)+128*1024**2))return '本机剩余存储不足';
  }
  return '';
 }
 async list(){
  const entries=await Promise.all(this.catalog.map(async entry=>{
   const reason=await this.availability(entry),job=this.jobs.get(entry.id),installed=this.installed(entry);
   const released=this.released.has(entry.id);
   const active=installed&&!released&&(entry.engine?this.workers.get(entry.id)?.ready===true:
    entry.stage==='vad'?this.mediaInputs().some(media=>media.vad?.ready===true):
    entry.stage==='asr'?this.n.models.asrReady===true:this.n.models.speakerReady===true);
   const status=active?'运行中':reason?'不可用':installed?'已安装':'可安装';
   return {id:entry.id,label:entry.label,stage:entry.stage,description:entry.description,source:entry.source,
    requirements:entry.requirements,installed,active,status,reason,released,job:job?.state,phase:job?.phase,error:job?.error};
  }));
  return {platform:'desktop',entries};
 }
 route(entry){
  const details=localRoutes[entry.id]||{id:entry.id,model:entry.id,label:entry.label,stages:[entry.stage],inputs:entry.stage==='asr'?['audio']:['text']};
  return {...details,node:this.n.id,kind:'local',vendor:'local'};
 }
 inventory(){
  return this.catalog.filter(entry=>entry.engine&&this.installed(entry)&&!this.jobs.has(entry.id)&&!this.released.has(entry.id)&&
   (this.workers.get(entry.id)?.ready||existsSync(this.verifiedFile(entry))))
   .map(entry=>this.route(entry));
 }
 validateInstall(entry){if(!this.n.running)throw Error('请先启动管家');return this.availability(entry).then(reason=>{if(reason)throw Error(reason);});}
 async request(b, install){
  const entry=this.config(b.id);
  if(this.jobs.get(entry.id)?.state==='安装中')return {accepted:true};
  await this.validateInstall(entry);
  if(this.jobs.get(entry.id)?.state==='安装中')return {accepted:true};
  if(!install&&!this.installed(entry))throw Error('模型尚未安装');
  const job={state:'安装中'};
  this.jobs.set(entry.id,job);
  this.n.emit({type:'changed'});
  this.finish(entry, job, install, b).catch(error=>{
   job.state='失败';job.error=error.message;this.n.emit({type:'changed'});
  });
  return {accepted:true};
 }
 env(entry){
  const folder=this.folder(entry.id);
  return {...process.env,PYTHONUTF8:'1',TEMP:this.n.root,TMP:this.n.root,
   HF_HOME:path.join(folder,'hf-cache'),HF_HUB_DISABLE_TELEMETRY:'1'};
 }
 async finish(entry,job,install,{preferred=false,adjust=true}){
  if(install&&!this.installed(entry)){
   const env=this.env(entry);
   const proxies=this.n.private.proxyUrl;
   if(proxies){env.HTTPS_PROXY=proxies;env.HTTP_PROXY=proxies;}
   if(entry.engine)env.CUDA_VISIBLE_DEVICES=String((await this.gpu())[0]);
   if(!this.n.running)throw Error('管家已停止');
   await new Promise((resolve,reject)=>{
    const child=spawn(this.bootstrap,['-B',path.join(this.n.project,'desktop/src/install-local-model.py'),
     this.catalogPath,entry.id,this.builtinRoot,this.runtime],{cwd:this.n.root,env,windowsHide:true,stdio:['ignore','ignore','pipe']});
    job.child=child;
    let tail='';
    const lines=createInterface({input:child.stderr});
    lines.on('line',line=>{
     if(line.startsWith('BUTLERMESH_INSTALL_STAGE ')){
      job.phase=line.slice('BUTLERMESH_INSTALL_STAGE '.length);
      return;
     }
     const detail=line.replace(/https?:\/\/\S+/g,'[下载地址]').trim();
     if(/^(?:ERROR:|[\w.]+Error:|curl:)/.test(detail))tail=detail.slice(0,750);
    });
    child.on('error',reject);
    child.on('close',code=>{job.child=null;code===0?resolve():reject(Error((job.phase||'安装')+'失败'+(tail?'：'+tail:'（退出码 '+code+'）')));});
   });
  }
  if(!this.n.running)throw Error('管家已停止');
  const wasReleased=this.released.has(entry.id);
  job.phase='加载模型';
  if(wasReleased)this.allow(entry.id,true);
  try{
   if(entry.engine)await this.ensureWorker(entry);
   else if(builtins.includes(entry.id))await this.n.models.load(entry.stage);
  }catch(error){if(wasReleased)this.allow(entry.id,false);throw error;}
  if(adjust&&['asr','tts'].includes(entry.stage)&&(entry.engine||this.n.models.stage==='正常')){
   const pipeline=this.n.store.value('config/pipeline',{});
   this.n.store.configure('pipeline',addSpeechPriority(pipeline,entry.stage,this.route(entry),preferred),{patch:true});
  }
  this.jobs.delete(entry.id);
  this.n.emit({type:'changed'});
 }
 async ensureWorker(entry){
  if(!this.n.running)throw Error('管家已停止');
  if(this.released.has(entry.id))throw Error('本机模型已释放');
  const existing=this.workers.get(entry.id);
  if(existing)return existing.starting;
  if(!this.installed(entry))throw Error('模型尚未安装');
  await this.validateInstall(entry);
  if(this.workers.has(entry.id))return this.workers.get(entry.id).starting;
  const gpu=await this.gpu();
  if(!this.n.running||this.released.has(entry.id))throw Error('本机模型已停止');
  if(this.workers.has(entry.id))return this.workers.get(entry.id).starting;
  const folder=this.folder(entry.id),python=venvPython(path.join(folder,'venv'));
  const env={...this.env(entry),CUDA_VISIBLE_DEVICES:String(gpu[0]),HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'};
  const child=spawn(python,['-B','-u',path.join(this.n.project,'desktop/src/cuda-speech-worker.py'),entry.engine,path.join(folder,'weights')],
   {cwd:this.n.root,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const worker={child,ready:false,pending:new Map()};
  this.workers.set(entry.id,worker);
  worker.starting=new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>{child.kill();reject(Error('模型预热超时'));},180000);
   const fail=error=>{
    clearTimeout(timeout);
    if(this.workers.get(entry.id)===worker)this.workers.delete(entry.id);
    for(const task of worker.pending.values())task.finish(error);
    reject(error);this.n.emit({type:'changed'});
   };
   child.on('error',fail);
   child.on('exit',(code)=>fail(Error('本地模型进程已退出（'+code+'）')));
   child.stdin.on('error',fail);
   let tail='';
   child.stderr.on('data',data=>{tail=(tail+data).slice(-3000);});
   child.once('exit',()=>{if(tail)this.n.log('local_speech_'+entry.id,tail);});
   createInterface({input:child.stdout}).on('line',line=>{
    let result;try{result=JSON.parse(line);}catch{return;}
    if(result.ready){
     try{writeFileSync(this.verifiedFile(entry),'ready\n');}
     catch(error){child.kill();fail(error);return;}
     worker.ready=true;clearTimeout(timeout);resolve(worker);this.n.emit({type:'changed'});return;
    }
    const task=worker.pending.get(result.id);
    if(task)task.finish(result.error?Error(result.error):null,result.result);
   });
  });
  return worker.starting;
 }
 async run(kind,b,route){
  const entry=this.config(route.model);
  if(!entry.engine||entry.stage!==kind)throw Error('本地模型与处理节点不匹配');
  this.n.modelLimits.localReserve(kind);
  const worker=await this.ensureWorker(entry);
  if(worker.pending.size>=3)throw Error('本地模型繁忙');
  const id=randomUUID();
  const input=kind==='tts'?{text:b.text,voice:this.n.store.value('config/tts',{}).localQwenVoice}:{pcm:b.pcm};
  const result=await new Promise((resolve,reject)=>{
   const finish=(error,data)=>{if(!worker.pending.delete(id))return;clearTimeout(timeout);error?reject(error):resolve(data);};
   const timeout=setTimeout(()=>{finish(Error('本地模型请求超时'));worker.child.kill();},90000);
   worker.pending.set(id,{finish});
   worker.child.stdin.write(JSON.stringify({id,...input})+'\n',error=>{if(error)finish(error);});
  });
  return {...result,model:entry.id,pack_id:entry.id};
 }
 stop(){
  for(const job of this.jobs.values())if(job.child?.pid){
   if(process.platform==='win32')execFile('taskkill.exe',['/PID',String(job.child.pid),'/T','/F'],{windowsHide:true},()=>{});
   else job.child.kill();
  }
  for(const worker of this.workers.values())worker.child.kill();
  this.workers.clear();
 }
}
