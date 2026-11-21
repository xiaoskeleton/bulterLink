import {spawn} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync, renameSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import path from 'node:path';
import {previewRenderer,unpackWebsite,packWebsite,renderWebsite} from './codex-web-preview.mjs';

const configPath=process.argv[2];
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const renderer=previewRenderer(config),development=[];
let declaredCapability=false;
const gateway = new URL(config.gateway);
if (!['localhost','127.0.0.1'].includes(gateway.hostname) && gateway.protocol !== 'https:')
 throw Error('Agent 网关须使用本机回环或 HTTPS');
mkdirSync(config.workspace, {recursive:true});
const env = {...process.env};
for (const key of Object.keys(env)) if (key.startsWith('CODEX_')) delete env[key];
Object.assign(env, {CODEX_HOME:config.codexHome, TEMP:config.workspace, TMP:config.workspace});
if (config.proxyUrl) for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY']) env[key]=config.proxyUrl;

async function request(endpoint, body, timeout=5000, credential=config.id+'.'+config.token) {
 const response = await fetch(config.gateway+'/'+endpoint, {method:'POST', redirect:'error',
  headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
  body:JSON.stringify(body), signal:AbortSignal.timeout(timeout)});
 if (!response.ok) throw Error('网关 HTTP '+response.status);
 return response.json();
}

function turnInput(messages){
 const dialogue=messages.filter(message=>message.role!=='system');
 const requestIndex=dialogue.findLastIndex(message=>{
  if(message.role!=='user'||typeof message.content!=='string')return false;
  try{return typeof JSON.parse(message.content)?.request==='string';}catch{return false;}
 });
 const current=requestIndex<0?dialogue.pop():dialogue.splice(requestIndex,1)[0];
 return (dialogue.length?'上下文（仅供参考）：'+JSON.stringify(dialogue)+'\n':'')+
  '小云已将下面的当前任务明确交给你。若结构化内容有 request 字段，该字段就是任务。\n'+
  (typeof current?.content==='string'?current.content:JSON.stringify(current?.content||''));
}

async function runTurn(job) {
 const remaining=job.deadline-Date.now()-2000;
 if (remaining<=0) throw Error('请求已过期');
 const child=spawn(config.executable||'codex',['app-server','--listen','stdio://',
  '--disable','shell_tool','--disable','shell_snapshot','-c','web_search="disabled"'],
  {cwd:job.workspace||config.workspace,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 const pending=new Map();
 let sequence=0, finalText='', usage, resolveTurn, rejectTurn;
 const turn=new Promise((resolve,reject)=>{resolveTurn=resolve;rejectTurn=reject;});
 turn.catch(()=>{});
 const fail=error=>{
  for(const waiter of pending.values())waiter.reject(error);
  pending.clear();
  rejectTurn(error);
 };
 const send=value=>{if(child.stdin.writable)child.stdin.write(JSON.stringify(value)+'\n');};
 const rpc=(method,params)=>new Promise((resolve,reject)=>{
  const id=++sequence;
  pending.set(id,{resolve,reject});
  send({id,method,params});
 });
 child.stdin.on('error',fail);
 child.on('error',fail);
 child.on('exit',()=>fail(Error('Codex App Server 已退出')));
 const timer=setTimeout(()=>fail(Error('Codex 任务超时')),remaining);
 createInterface({input:child.stdout}).on('line',async line=>{
  let message;
  try {message=JSON.parse(line);} catch {return;}
  const {id,method,params}=message;
  if(id!==undefined&&!method){
   const waiter=pending.get(id);
   if(waiter){
    pending.delete(id);
    if(message.error)waiter.reject(Error('Codex 协议请求失败 '+message.error.code));
    else waiter.resolve(message.result);
   }
   return;
  }
  if(method==='item/tool/call'&&id!==undefined){
   try{
    const receipt=await request('tool',{id:job.id,call_id:params.callId,
     name:params.tool,arguments:params.arguments},Math.max(1000,job.deadline-Date.now()));
    if(params.tool==='begin_web_change'&&!receipt.error&&receipt.id&&renderer)development.push(receipt);
    const contentItems=[{type:'inputText',text:JSON.stringify(receipt.data??receipt)}];
    for(const image of receipt.images||[])contentItems.push({type:'inputImage',imageUrl:image});
    send({id,result:{success:!receipt.error,contentItems}});
   }catch(error){
    send({id,result:{success:false,contentItems:[{type:'inputText',text:error.message}]}});
   }
   return;
  }
  if(id!==undefined&&method){
   send({id,error:{code:-32601,message:'此会话仅开放小云提供的家庭工具'}});
   return;
  }
  if(method==='thread/tokenUsage/updated')usage=params.tokenUsage?.total;
  if(method==='item/completed'&&params.item?.type==='agentMessage'&&params.item.phase!=='commentary')
   finalText=params.item.text;
  if(method==='turn/completed'){
   if(params.turn.status==='completed')resolveTurn();
   else {
    const message=String(params.turn.error?.message||'');
    const reason=/timeout|timed out/i.test(message)?'网络超时':/401|unauthorized/i.test(message)?'登录认证失败':params.turn.status;
    rejectTurn(Error('Codex 任务未完成：'+reason));
   }
  }
 });
 try{
  await rpc('initialize',{clientInfo:{name:'xiaoyun_agent_worker',version:'1.0.0'},
   capabilities:{experimentalApi:true}});
  send({method:'initialized'});
  const instructions=job.request.messages.filter(message=>message.role==='system').map(message=>message.content).join('\n');
  const dynamicTools=(job.request.tools||[]).map(({function:tool})=>({
   type:'function',name:tool.name,description:tool.description,inputSchema:tool.parameters
  }));
  const started=await rpc('thread/start',{cwd:job.workspace||config.workspace,approvalPolicy:'never',sandbox:job.workspace?'workspace-write':'read-only',
   ...(config.model?{model:config.model}:{}),ephemeral:true,dynamicTools,
   developerInstructions:skills+'\n'+instructions+'\n在当前会话中自行使用提供的家庭工具完成任务，依据工具回执作答。'});
  await rpc('turn/start',{threadId:started.thread.id,
   input:[{type:'text',text:turnInput(job.request.messages)}],
   effort:'low',outputSchema:{type:'object',additionalProperties:false,required:['reply','ignored'],
    properties:{reply:{type:'string'},ignored:{type:'boolean'}}}});
  await turn;
  const decision=JSON.parse(finalText);
  return {reply:decision.reply,ignored:decision.ignored,usage:{
   prompt_tokens:usage?.inputTokens,completion_tokens:usage?.outputTokens,total_tokens:usage?.totalTokens
  }};
 }finally{
  clearTimeout(timer);
  child.kill();
 }
}

if(config.invitation&&!config.id){
 const registered=await request('register',{programming:!!renderer},5000,config.invitation);
 config.id=registered.id;
 config.token=registered.token;
 delete config.invitation;
 writeFileSync(configPath+'.part',JSON.stringify(config,null,2),{mode:0o600});
 renameSync(configPath+'.part',configPath);
}
async function develop(draft){
 const source=await request('web-source',{id:draft.id},20000);
 const folder=path.join(config.workspace,'web-development',draft.id);
 unpackWebsite(source.bundle,folder);
 const outcome=await runTurn({workspace:folder,deadline:Date.now()+13*60*1000,request:{tools:[],messages:[
  {role:'system',content:'在当前隔离工作区直接编辑目标网页源码。保留 index.html、agent.js、ui.js 入口和原生桥接契约。按住户要求只改网页展示层或交互，使用提供的文件编辑能力。完成后简短说明修改。'},
  {role:'user',content:JSON.stringify({request:source.request,description:source.description,target_platform:source.platform,base_hash:source.base_hash})}
 ]}});
 if(outcome.ignored)throw Error('未生成网页改造');
 const version='web-'+Date.now()+'-'+draft.id.slice(0,6),bundle=packWebsite(folder,version);
 const view=['设备','家庭','设置','监控','记录','对话'].find(name=>source.description.includes(name+'页'));
 const image=await renderWebsite(renderer,bundle,source.platform,view);
 writeFileSync(path.join(folder,'preview.png'),Buffer.from(image,'base64'));
 writeFileSync(path.join(folder,'approved-candidate.json'),JSON.stringify(bundle));
 return request('web-preview',{id:draft.id,base_hash:source.base_hash,bundle,image},40000);
}

let skills='', lastError;
while(true){
 try{
  if(!skills){
   const manifest=await request('manifest',{});
   skills=manifest.skills.map(skill=>skill.instructions).join('\n');
  }
  if(!declaredCapability){
   await request('capabilities',{programming:!!renderer});
   declaredCapability=true;
  }
  const {job}=await request('claim',{});
  if(job){
   try{
    await request('complete',{id:job.id,...await runTurn(job)});
    console.log('Codex 已完成网关任务 '+job.id);
   }catch(error){
    await request('complete',{id:job.id,failed:true}).catch(()=>{});
    console.error(error.message);
   }
  }
  if(development.length){
   try{await develop(development.shift());console.log('网页候选已提交预览')}catch(error){console.error('网页改造未完成：'+error.message)}
  }
  lastError=undefined;
 }catch(error){
  if(lastError!==error.message)console.error(error.message);
  lastError=error.message;
 }
 await wait(1000);
}
