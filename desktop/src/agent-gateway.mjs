import {createHash, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {cloudAgentProtocol,lanAgentProtocol} from './cloud-agent.mjs';
import {estimateModelTokens} from './model-limits.mjs';
import {webDevelopmentTool} from './web-development.mjs';
import meshRules from '../../app/src/main/assets/core/mesh-rules.js';

const stages = ['fast', 'deep', 'archive', 'compression'];
const tokenHash = token => createHash('sha256').update(token).digest();
const manifest = JSON.parse(readFileSync(new URL('../../app/src/main/assets/agent-gateway-manifest.json', import.meta.url),'utf8'));

export class AgentGateway {
 constructor(node) {
  this.node = node;
  this.jobs = new Map();
  this.lastPoll = new Map();
  this.invites = new Map();
  this.relays = new Map();
 }

 definitions() { return this.node.store.meta('agent-gateway-workers', {}); }

 list() {
  return Object.values(this.definitions()).map(({secret, ...worker}) => ({
   ...worker, online: Date.now() - (this.lastPoll.get(worker.id) || 0) < 12000 ||
    [...this.jobs.values()].some(job => job.worker === worker.id && job.claimed)
  }));
 }

 catalog() {
  return this.list().map(worker => ({
   id: worker.id, model: worker.id, label: worker.name, stages: worker.stages,
   inputs: ['text'], vendor: 'agent', kind: 'agent', node: this.node.id, online: worker.online
  }));
 }

 profile({name, stages: selected}) {
  name = String(name || '').trim();
  if (!name || name.length > 80 || !Array.isArray(selected) || !selected.length ||
      selected.some(stage => !stages.includes(stage))) throw Error('请填写 Agent 名称并选择处理节点');
  return {name,stages:[...new Set(selected)]};
 }

 invite(profile) {
  for (const [key,invite] of this.invites) if (invite.expires <= Date.now()) this.invites.delete(key);
  if (this.invites.size >= 16) throw Error('未使用的邀请已达上限');
  const invitation = randomBytes(32).toString('hex');
  this.invites.set(invitation,{profile:this.profile(profile),expires:Date.now()+600000});
  return {invitation,expires_in:600,protocol:manifest.protocol};
 }

 redeem(header, registration={}) {
  const key = /^Bearer ([a-f0-9]{64})$/.exec(header||'')?.[1];
  const invite = this.invites.get(key);
  if (!invite || invite.expires <= Date.now()) return null;
  if(registration.endpoint){
   const protocol=registration.scope==='lan'?lanAgentProtocol:cloudAgentProtocol;
   const {id}=this.node.modelGateways.save({...invite.profile,protocol,
    url:registration.endpoint,model:registration.model,apiKey:registration.apiKey,inputs:['text']});
   this.invites.delete(key);
   return {id,protocol,manifest,...(protocol===lanAgentProtocol?{management:this.node.lanAgentManagement.bootstrap(id)}:{})};
  }
  const worker = this.register({...invite.profile,programming:registration.programming===true});
  this.invites.delete(key);
  return {...worker,manifest};
 }

 capabilities(worker,{programming}){
  const workers=this.definitions();
  if(!workers[worker])throw Error('Agent 接入已撤销');
  workers[worker].programming=programming===true;
  this.node.store.setMeta('agent-gateway-workers',workers);
  return {programming:workers[worker].programming};
 }

 manifest(worker) {
  const {secret,...profile}=this.definitions()[worker];
  return {...manifest,worker:profile};
 }

 async forward(owner, kind, body, route) {
  if (this.relays.size >= 16) throw Error('Agent 网关忙');
  const tools = body.request.tool_choice === 'none' ? [] : (body._agentTools || body.request.tools || []);
  const id=randomUUID(), relay={owner,execute:body._agentTool,started:false,
   names:new Set(tools.map(tool=>tool.function.name)),calls:new Map(),busy:false};
  this.relays.set(id,relay);
  try {
   return await this.node.mesh.resource(owner,'agent.gateway.run',{
    id,kind,route,stage:body._stage,selected_stage:body._route_stage,
    requires_image:body._requires_image,has_tools:typeof relay.execute==='function',
    request:body._agentTools && body.request.tool_choice !== 'none'
     ? {...body.request,tools:body._agentTools} : body.request
   },195000);
  } catch (error) {
   if(relay.started) error.agentActionsStarted=true;
   throw error;
  } finally {this.relays.delete(id);}
 }

 remoteRun(sender, job) {
  if (!this.node.mesh.members.has(sender) || !this.node.mesh.live().some(peer=>peer.id===sender))
   throw Error('Agent 调用者未通过家庭认证');
  return this.run(job.kind,{_stage:job.stage,_route_stage:job.selected_stage,
   _requires_image:job.requires_image,request:job.request,
   _agentTool:job.has_tools ? async (name,args,callId)=>(await this.node.mesh.resource(sender,'agent.gateway.tool',
    {id:job.id,name,arguments:args,call_id:callId},180000)).receipt : undefined},job.route);
 }

 remoteTool(sender, request) {
  const relay=this.relays.get(request.id);
  if (!relay?.execute || relay.owner!==sender || !this.node.running)
   throw Error('Agent 工具会话已失效');
  return this.executeScoped(relay,request);
 }

 executeScoped(relay,request) {
  if(!relay.names.has(request.name)||!/^[-\w]{1,120}$/.test(request.call_id||'')||
     !request.arguments||typeof request.arguments!=='object'||Array.isArray(request.arguments))
   throw Error('此请求未授权该工具');
  const signature=JSON.stringify([request.name,request.arguments]);
  const previous=relay.calls.get(request.call_id);
  if(previous){
   if(previous.signature!==signature)throw Error('工具调用标识已用于其他参数');
   return previous.receipt;
  }
  if(relay.busy||relay.calls.size>=25)throw Error('工具调用已达限制或已有请求进行中');
  relay.started=true;
  relay.busy=true;
  const receipt=Promise.resolve().then(()=>relay.execute(request.name,request.arguments,request.call_id))
   .finally(()=>{relay.busy=false;});
  relay.calls.set(request.call_id,{signature,receipt});
  return receipt;
 }

 register(input) {
  const profile=this.profile(input),workers=this.definitions();
  if(Object.keys(workers).length>=16)throw Error('最多接入 16 个 Agent');
  const id='agent-'+randomUUID(),token=randomBytes(32).toString('hex');
  workers[id]={id,...profile,programming:input.programming===true,secret:tokenHash(token).toString('hex')};
  this.node.store.setMeta('agent-gateway-workers',workers);
  this.node.emit({type:'changed'});
  return {id,token,protocol:'xiaoyun-agent-v1'};
 }

 remove(id) {
  const workers=this.definitions();
  delete workers[id];
  this.node.store.setMeta('agent-gateway-workers',workers);
  this.lastPoll.delete(id);
  for(const job of this.jobs.values())if(job.worker===id)job.reject(Error('Agent 接入已撤销'));
  this.node.emit({type:'changed'});
  return {removed:true};
 }

 authenticate(header) {
  const match=/^Bearer (agent-[a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(header||'');
  if(!match)return null;
  const worker=this.definitions()[match[1]];
  return worker&&timingSafeEqual(tokenHash(match[2]),Buffer.from(worker.secret,'hex'))?worker.id:null;
 }

 claim(worker) {
  this.lastPoll.set(worker, Date.now());
  if (!this.node.running) return {job:null};
  const job = [...this.jobs.values()].find(job => job.worker === worker && !job.claimed);
  if (!job) return {job:null};
  job.claimed = true;
  return {job:{id:job.id, stage:job.stage, deadline:job.deadline, request:job.request}};
 }

 jobFor(worker, id) {
  const job = this.jobs.get(id);
  if (!job || job.worker !== worker || !job.claimed || job.settled || Date.now() >= job.deadline) {
   throw Error('请求不存在、已完成或已过期');
  }
  return job;
 }

 async tool(worker, {id, call_id, name, arguments:args}) {
  const job = this.jobFor(worker, id);
  if (!job.executeTool || !/^[\w-]{1,120}$/.test(call_id || '') || !args ||
      typeof args !== 'object' || Array.isArray(args) ||
      !(job.request.tools || []).some(tool => tool.function.name === name))
   throw Error('此请求未授权该工具或参数无效');
  const signature = JSON.stringify([name,args]);
  const prior = job.calls.get(call_id);
  if (prior) {
   if (prior.signature !== signature) throw Error('工具调用标识已用于其他参数');
   return prior.result;
  }
  if (job.inTool || job.calls.size >= 25 || job.terminalTool) throw Error('工具调用已达限制或已有请求进行中');
  job.inTool = true;
  const result = Promise.resolve().then(() => job.executeTool(name,args,call_id)).then(receipt=>{
   if (!receipt.error && ['finish_archive','ignore_input','delegate'].includes(name)) job.terminalTool = name;
   return receipt;
  })
   .finally(() => {job.inTool=false;});
  job.calls.set(call_id,{signature,result});
  return result;
 }

 complete(worker, {id, reply, ignored, usage, failed}) {
  const job = this.jobFor(worker, id);
  if (failed === true) {
   job.reject(Error('外部 Agent 执行失败'));
   return {accepted:true};
  }
  if (job.inTool || typeof reply !== 'string' || reply.length > 20000 ||
      (job.request.tool_choice === 'required' && !job.calls.size)) throw Error('Agent 返回格式无效');
  const counts = {};
  for (const key of ['prompt_tokens','completion_tokens','total_tokens']) {
   if (Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) counts[key] = usage[key];
  }
  job.resolve({model:worker, choices:[{message:{role:'assistant',
   content:job.stage==='compression'?reply:JSON.stringify({reply,ignored:ignored===true})
  }}], usage:counts, _usage_call_id:id, _agent_gateway:true});
  return {accepted:true};
 }

 async run(kind, body, route) {
  const stage = body._stage || 'fast';
  const selectedStage = body._route_stage || stage;
  const worker = this.list().find(worker => worker.id === route.model && worker.id === route.id);
  let request = body._agentTools && body.request?.tool_choice !== 'none' ? {...body.request, tools:body._agentTools} : body.request;
  if (kind !== 'model' || route.node !== this.node.id || !worker?.online ||
      !meshRules.agentStageAllowed(worker.stages,selectedStage)) throw Error('Agent 离线或未授权用于此节点');
  if (request?.tools?.length && typeof body._agentTool !== 'function')
   throw Error('此来源需要通过完整 Agent 任务入口调用');
  if (body._requires_image || !request?.messages || request.messages.some(message =>
      Array.isArray(message.content) && message.content.some(part => part.type !== 'text'))) {
   throw Error('此 Agent 接入仅支持文本和工具调用');
  }
  const canDevelop=worker.programming&&this.node.webDevelopment?.enabled()&&
   ['task','fast','deep'].includes(stage)&&request.tool_choice!=='none'&&typeof body._agentTool==='function';
  if(canDevelop)request={...request,tools:[...(request.tools||[]),webDevelopmentTool]};
  if (this.jobs.size >= 16 || [...this.jobs.values()].some(job => job.worker === worker.id) ||
      Buffer.byteLength(JSON.stringify(request)) > 1000000)
   throw Error('Agent 网关忙或请求内容过大');
  const id = randomUUID(), started = Date.now();
  const ticket = await this.node.modelLimits.reserve(stage, estimateModelTokens(request, stage));
  let result;
  try {
   if (!this.node.running || !this.definitions()[worker.id] || this.jobs.size >= 16 || [...this.jobs.values()].some(job => job.worker === worker.id))
    throw Error('Agent 网关暂不可用');
   this.node.modelTraces?.save(id,stage,worker.id,JSON.stringify(request));
   result = await new Promise((resolve, reject) => {
    const finish = (fn, value) => {
     job.settled = true;
     clearTimeout(timer);
     this.jobs.delete(id);
     fn(value);
    };
    const timeout = body._agentTool ? 180000 : 52000;
    const job = {id, worker:worker.id, stage, request, deadline:Date.now()+timeout,
     executeTool:canDevelop?(name,args,id)=>name==='begin_web_change'?this.node.webDevelopment.begin(worker.id,request,args.description):body._agentTool(name,args,id):body._agentTool, calls:new Map(),
     resolve:value => finish(resolve, value), reject:error => {
      if (job.calls.size) error.agentActionsStarted=true;
      finish(reject,error);
     }};
    const timer = setTimeout(() => job.reject(Error('外部 Agent 响应超时')), timeout);
    this.jobs.set(id, job);
   });
   return result;
  } finally {
   await this.node.modelLimits.finish(ticket, result?.usage);
   this.node.record('model_call', {call_id:id, model:worker.id, provider:this.node.id, stage,
    status:result?'ok':'error', elapsed_ms:Date.now()-started, usage:result?.usage || {}});
  }
 }

 stop() {
  for (const job of this.jobs.values()) job.reject(Error('管家已停止'));
  this.lastPoll.clear();
  this.invites.clear();
  this.relays.clear();
 }
}
