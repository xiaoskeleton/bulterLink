import path from 'node:path';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {HarnessSession} from './harness-session.mjs';
import {harnessMcp} from './harness-mcp.mjs';
import {videoBatchFramesTool} from './harness-video-evidence.mjs';
import {harnessInventory,harnessProviderConfig,harnessRoutes,harnessStages,providerId} from './harness-model-routes.mjs';

export class HouseholdHarness {
 constructor(node) {
  this.node=node;
  this.lanes=new Map();
  this.selected=new Map();
  this.interruptEpoch=0;
  this.entry=path.join(node.project,'desktop','vendor','deepseek-harness','node_modules','@deepseek-ai','dsh','lib','bin.js');
 }

 available() {
  return existsSync(this.entry)&&(!!this.node.cloudCredentials.token('deepseek')||harnessInventory(this.node).length>0);
 }

 model() {
  return this.node.private.harnessModel||'deepseek-flash';
 }

 routeStatus() {
  if(this.node.private.harnessActive!==true)return null;
  const stages=harnessStages.filter(stage=>stage!=='vision'||this.node.private.harnessVideo===true);
  const options=harnessInventory(this.node);
  const routes=Object.fromEntries(stages.map(stage=>[stage,harnessRoutes(this.node,stage,options)]));
  const active=Object.fromEntries(stages.map(stage=>{
   const selected=this.selected.get(stage),order=routes[stage];
   const current=order.find(route=>route.model===selected?.model&&route.url===selected.url)||order[0];
   return [stage,{model:current?.model||'',label:current?.label,status:!this.node.running?'已停止':
    current&&existsSync(this.entry)?'正常':'异常'}];
  }));
  return {stages,routes,options,active};
 }

 async open(kind,definitions,first,config) {
  if (!this.available()) throw Error('内置 DeepSeek Harness 尚未准备好');
  if (!['realtime','archive'].includes(kind)) throw Error('家庭 Harness 会话类型无效');
  const workspace=path.join(this.node.root,'household-agent');
  const runtimeHome=path.join(this.node.root,'harness',kind);
  mkdirSync(workspace,{recursive:true});
  mkdirSync(runtimeHome,{recursive:true});
  const notes=path.join(workspace,'AGENTS.md');
  if (!existsSync(notes)) writeFileSync(notes,readFileSync(path.join(this.node.project,
   'app','src','main','assets','harness-agents.md')));
  const profile=path.join(runtimeHome,'profiles','acp');
  mkdirSync(profile,{recursive:true});
  const patch=path.join(profile,'cordis.patch.yml');
  writeFileSync(patch,
   '- id: acp\n  config:\n    provider: '+providerId(first)+'\n    model: '+JSON.stringify(first.model)+
   '\n- id: llm-pi-ai\n  config:\n    providers: '+JSON.stringify(config.providers)+
   '\n- id: compaction-basic\n  config:\n    thresholdRatio: 0.032\n    retainTokens: 8500\n    maxTokens: 1800'+
   '\n- id: session-log-deepseek\n  config:\n    enabled: false\n- id: tool-bash\n  disabled: true\n- id: tool-pwsh\n  disabled: true\n');
  const lane={runtime:null,bridge:null,call:null,workspace,notes,version:config.version};
  lane.bridge=await harnessMcp({
   tools:kind==='realtime'?[...definitions,videoBatchFramesTool]:definitions,
   call:(name,args)=>{
    if(!lane.call)throw Error('没有运行中的家庭任务');
    return lane.call(name,args);
   }
  });
  try{
   lane.runtime=new HarnessSession({
    file:process.execPath,args:[this.entry],cwd:workspace,runtimeHome,mcpServers:[lane.bridge.endpoint],
    env:{...process.env,DSH_HOME:runtimeHome,DSH_TELEMETRY_MODE:'DISABLED',
     DSH_PERMISSION_MODE:'workspace-write',...config.env,DEEPSEEK_API_KEY:this.node.cloudCredentials.token('deepseek')}
   });
   const key='household-harness-session:'+kind;
   const timeout=setTimeout(()=>lane.runtime.close(),25000);
   try{
    const sessionId=await lane.runtime.open(this.node.store.meta(key,null));
    this.node.store.setMeta(key,sessionId);
   }finally{clearTimeout(timeout);}
   return lane;
  }catch(error){
   if (!lane.runtime?.failure) lane.runtime?.close();
   await lane.bridge.close();
   throw error;
  }
 }

 async run(kind,{stage,tools,call,content,preparePrompt,tokenEstimate=0}) {
  const epoch=this.interruptEpoch;
  const inventory=harnessInventory(this.node);
  const routes=harnessRoutes(this.node,stage,inventory);
  if(!routes.length)throw Error('此 Harness 节点没有可用的已授权模型');
  const config=harnessProviderConfig(this.node,inventory);
  let opened=this.lanes.get(kind),lane=opened?await opened:null;
  if(lane?.call)throw Error('家庭 Harness 会话已有运行中的任务');
  if(lane&&lane.version!==config.version){
   this.lanes.delete(kind);
   await lane.runtime.shutdown();
   await lane.bridge.close();
   lane=null;
  }
  if(!lane){
   opened=this.open(kind,tools,routes[0],config);
   this.lanes.set(kind,opened);
   try{lane=await opened;}catch(error){
    if(this.lanes.get(kind)===opened)this.lanes.delete(kind);
    throw error;
   }
  }
  if(lane.call)throw Error('家庭 Harness 会话已有运行中的任务');
  let usedTool=false,lastError;
  const notes={type:'text',text:readFileSync(lane.notes,'utf8')};
  lane.call=(name,args)=>{
   usedTool=true;
   return call(name,args);
  };
  const cancelled=()=>kind==='realtime'&&epoch!==this.interruptEpoch;
  try{
   for(const [index,route] of routes.entries()){
    if(cancelled())return {reason:'cancelled'};
    const fallbackTicket=index&&this.node.modelLimits?await this.node.modelLimits.reserve(stage,tokenEstimate):null;
    let result,rejectedInput=false,promptStarted=false;
    try{
     await lane.runtime.selectModel(providerId(route),route.model);
     if(cancelled())return {reason:'cancelled'};
     promptStarted=true;
     const prepared=preparePrompt?.({lane,route:providerId(route)+':'+route.model});
     result=await lane.runtime.prompt([notes,...(prepared?.content??content)],prepared?.visualReferences);
     if(result.reason==='cancelled')return {...result,model:route.model,fallback:index>0};
     if(result.reason!=='end_turn')throw Error('Harness 任务未完成：'+result.reason);
     this.selected.set(stage,route);
     return {...result,model:route.model,fallback:index>0};
    }catch(error){
     if(cancelled())return {reason:'cancelled'};
     rejectedInput=error.acpCode===-32602;
     if(rejectedInput&&promptStarted){
      error.harnessInputRejected=true;
      throw error;
     }
     if(lane.runtime.failure||(usedTool&&stage!=='vision'))throw error;
     lastError=error;
    }finally{
     if(fallbackTicket){
      if(rejectedInput)await this.node.modelLimits.cancel(fallbackTicket);
      else await this.node.modelLimits.finish(fallbackTicket,result?.usage);
     }
    }
   }
   throw lastError;
  }finally{
   lane.call=null;
   if(lane.runtime.failure){
    this.lanes.delete(kind);
    await lane.bridge.close();
   }
  }
 }

 async interrupt(kind='realtime') {
  if(kind==='realtime')this.interruptEpoch++;
  const opened=this.lanes.get(kind);
  return opened? (await opened).runtime.interrupt():false;
 }

 async stop() {
  const pending=[...this.lanes.values()];
  this.lanes.clear();
  await Promise.allSettled(pending.map(async item=>{
   const lane=await item;
   await lane.runtime.shutdown();
   await lane.bridge.close();
  }));
 }
}
