import path from 'node:path';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {HarnessSession} from './harness-session.mjs';
import {harnessMcp} from './harness-mcp.mjs';

export class HouseholdHarness {
 constructor(node) {
  this.node=node;
  this.lanes=new Map();
  this.entry=path.join(node.project,'desktop','vendor','deepseek-harness','node_modules','@deepseek-ai','dsh','lib','bin.js');
 }

 available() {
  return existsSync(this.entry)&&!!this.node.private.deepseekKey;
 }

 model() {
  return this.node.private.harnessModel||'deepseek-flash';
 }

 routeStatus() {
  if(this.node.private.harnessActive!==true)return null;
  const stages=['task','archive'];
  if(this.node.private.harnessVideo===true)stages.push('vision');
  return {model:this.model(),stages,status:!this.node.running?'已停止':
   this.available()?'正常':'异常'};
 }

 async open(kind,definitions) {
  if (!this.available()) throw Error('内置 DeepSeek Harness 尚未准备好');
  if (!['realtime','archive'].includes(kind)) throw Error('家庭 Harness 会话类型无效');
  const workspace=path.join(this.node.root,'household-agent');
  const runtimeHome=path.join(this.node.root,'harness',kind);
  mkdirSync(workspace,{recursive:true});
  mkdirSync(runtimeHome,{recursive:true});
  const notes=path.join(workspace,'AGENTS.md');
  if (!existsSync(notes)) writeFileSync(notes,readFileSync(path.join(this.node.project,
   'app','src','main','assets','harness-agents.md')));
  const patch=path.join(runtimeHome,'butlerlink.patch.yml');
  const model=this.model();
  writeFileSync(patch,
   '- id: acp\n  config:\n    provider: deepseek-official\n    model: '+JSON.stringify(model)+
   '\n- id: compaction-basic\n  config:\n    thresholdRatio: 0.032\n    retainTokens: 8500\n    maxTokens: 1800'+
   '\n- id: session-log-deepseek\n  config:\n    enabled: false\n- id: tool-bash\n  disabled: true\n- id: tool-pwsh\n  disabled: true\n');
  const lane={runtime:null,bridge:null,call:null,workspace,notes};
  lane.bridge=await harnessMcp({
   tools:definitions,
   call:(name,args)=>{
    if(!lane.call)throw Error('没有运行中的家庭任务');
    return lane.call(name,args);
   }
  });
  try{
   lane.runtime=new HarnessSession({
    file:process.execPath,args:[this.entry,'--patch',patch],cwd:workspace,mcpServers:[lane.bridge.endpoint],
    env:{...process.env,DSH_HOME:runtimeHome,DSH_TELEMETRY_MODE:'DISABLED',
     DSH_PERMISSION_MODE:'workspace-write',DEEPSEEK_API_KEY:this.node.private.deepseekKey}
   });
   const key='household-harness-session:'+kind;
   const timeout=setTimeout(()=>lane.runtime.close(),25000);
   try{
    const sessionId=await lane.runtime.open(this.node.store.meta(key,null));
    await lane.runtime.selectModel('deepseek-official',model);
    this.node.store.setMeta(key,sessionId);
   }finally{clearTimeout(timeout);}
   return lane;
  }catch(error){
   if (!lane.runtime?.failure) lane.runtime?.close();
   await lane.bridge.close();
   throw error;
  }
 }

 async run(kind,{tools,call,content}) {
  if(!this.lanes.has(kind)){
   const opened=this.open(kind,tools);
   this.lanes.set(kind,opened);
   opened.catch(()=>{if(this.lanes.get(kind)===opened)this.lanes.delete(kind);});
  }
  const lane=await this.lanes.get(kind);
  if(lane.call)throw Error('家庭 Harness 会话已有运行中的任务');
  lane.call=call;
  try {
   return await lane.runtime.prompt([{type:'text',text:readFileSync(lane.notes,'utf8')},...content]);
  } finally {
   lane.call=null;
   if(lane.runtime.failure){
    this.lanes.delete(kind);
    await lane.bridge.close();
   }
  }
 }

 async interrupt(kind='realtime') {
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
