import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {request as httpsRequest} from 'node:https';
import {createSocket} from 'node:dgram';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {estimateModelTokens} from './model-limits.mjs';

export const cloudAgentProtocol = 'xiaoyun-cloud-agent-v1';
export const lanAgentProtocol = 'xiaoyun-lan-agent-v1';
export const networkAgent = protocol => [cloudAgentProtocol,lanAgentProtocol].includes(protocol);
const skills=JSON.parse(readFileSync(new URL('../../app/src/main/assets/agent-gateway-manifest.json',import.meta.url),'utf8')).skills;
export const cloudAgentStages = ['task','fast','deep','archive','compression'];

export function publicAgentUrl(value, lan=false) {
 const url=new URL(value);
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||
    /(^|\.)localhost\.?$/i.test(url.hostname)||
    !lan&&/(^|\.)(local|lan|internal|home\.arpa)\.?$/i.test(url.hostname)||
    !url.hostname.includes('.')&&!url.hostname.startsWith('['))
  throw Error(lan?'内网 Agent 需要可解析的 HTTPS 地址':'公网 Agent 需要可公开解析的 HTTPS 地址');
 const host=url.hostname.replace(/^\[|\]$/g,'');
 if(isIP(host)&&!(lan?privateAddress(host):publicAddress(host)))throw Error('Agent 地址与所选网络范围不符');
 return url.href.replace(/\/+$/,'');
}

function privateAddress(address) {
 if(isIP(address)===6)return /^f[cd][a-f0-9]{2}:/i.test(address);
 const [a,b]=address.split('.').map(Number);
 return isIP(address)===4&&(a===10||a===172&&b>=16&&b<=31||a===192&&b===168);
}

function publicAddress(address) {
 if(isIP(address)===6)return /^[23][a-f0-9]{3}:/i.test(address)&&!/^2001:db8:/i.test(address);
 const [a,b,c]=address.split('.').map(Number);
 return isIP(address)===4 && a>0&&a<224&&a!==10&&a!==127&&
  !(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&
  !(a===192&&(b===168||b===0||b===88&&c===99))&&
  !(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113);
}

async function addressesFor(base,lan) {
 const host=new URL(base).hostname.replace(/^\[|\]$/g,'');
 const addresses=await lookup(host,{all:true});
 if(!addresses.length||addresses.some(({address})=>!(lan?privateAddress(address):publicAddress(address))))
  throw Error('Agent 地址解析结果与所选网络范围不符');
 return addresses;
}

async function postPublic(base, endpoint, token, body, signal, lan, pinned) {
 const url=new URL(base+'/'+endpoint),host=url.hostname.replace(/^\[|\]$/g,'');
 const addresses=pinned||await addressesFor(base,lan);
 const data=JSON.stringify(body);
 return new Promise((resolve,reject)=>{
  const request=httpsRequest(url,{method:'POST',signal,
   lookup:(_host,options,done)=>options.all?done(null,addresses):done(null,addresses[0].address,addresses[0].family),
   headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}},
  response=>{
   if(response.statusCode!==200){response.resume();reject(Error('公网 Agent HTTP '+response.statusCode));return;}
   const chunks=[];
   let bytes=0;
   response.on('data',chunk=>{
    bytes+=chunk.length;
    if(bytes>1000000){request.destroy(Error('公网 Agent 响应过大'));return;}
    chunks.push(chunk);
   });
   response.on('error',reject);
   response.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString()));}catch(error){reject(error);}});
  });
  request.on('error',reject);
  request.end(data);
 });
}

async function localAddress({address,family},port) {
 const socket=createSocket(family===6?'udp6':'udp4');
 try{
  await new Promise((resolve,reject)=>{
   socket.once('error',reject);
   socket.connect(port,address,resolve);
  });
  return socket.address().address;
 }finally{socket.close();}
}

async function dispatchLan(node, base, key, route, stage, request, signal) {
 const [target]=await addressesFor(base,true);
 const address=await localAddress(target,Number(new URL(base).port)||443);
 const management=node.lanAgentManagement.access(route.credential,address);
 if(!management)throw Error('内网 Agent 管理授权尚未同步');
 const id=randomUUID();
 try{
  const response=await postPublic(base,'start',key,{
   protocol:lanAgentProtocol,id,model:route.model,stage,request:{messages:request.messages},skills,management
  },signal,true,[target]);
  if(response.accepted!==true||response.id!==id)throw Error('内网 Agent 未确认收件');
  node.record('lan_agent_task',{id,status:'accepted',model:route.model,stage});
  return {reply:'内网 Agent 已接收任务。',ignored:false};
 }catch(error){
  throw Object.assign(Error('内网 Agent 收件未确认'),{agentActionsStarted:true,cause:error});
 }
}

export async function cloudAgentSession({send, request, model, stage, execute, signal}) {
 const calls=new Map(),tools=new Set((request.tools||[]).map(tool=>tool.function.name));
 const started=await send('start',{protocol:cloudAgentProtocol,model,stage,request,skills});
 if(!/^[\w-]{1,120}$/.test(started.id||''))throw Error('公网 Agent 任务标识无效');
 let result;
 try{
  for(let step=0;step<120;step++){
   signal?.throwIfAborted();
   const event=await send('next',{id:started.id,...(result?{tool_result:result}:{})});
   result=undefined;
   if(event.type==='pending'){
    await new Promise(resolve=>setTimeout(resolve,500));
    continue;
   }
   if(event.type==='done'){
    if(typeof event.reply!=='string'||event.reply.length>20000||
       request.tool_choice==='required'&&!calls.size)throw Error('公网 Agent 答复格式无效');
    return event;
   }
   if(event.type!=='tool')throw Error('公网 Agent 任务未完成');
   const {call_id,name,arguments:args}=event;
   if(!execute||request.tool_choice==='none'||!tools.has(name)||!/^[-\w]{1,120}$/.test(call_id||'')||
      !args||typeof args!=='object'||Array.isArray(args))throw Error('公网 Agent 请求了未授权工具');
   const signature=JSON.stringify([name,args]);
   if(!calls.has(call_id)){
    if(calls.size>=25)throw Error('公网 Agent 工具调用已达上限');
    const receipt=Promise.resolve().then(()=>execute(name,args,call_id));
    calls.set(call_id,{signature,receipt});
   }
   const previous=calls.get(call_id);
   if(previous.signature!==signature)throw Error('公网 Agent 重用了工具标识');
   result={call_id,receipt:await previous.receipt};
  }
  throw Error('公网 Agent 任务超时');
 }catch(error){
  if(calls.size)error.agentActionsStarted=true;
  throw error;
 }
}

export async function runCloudAgent(node, kind, body, route) {
 if(kind!=='model'||body._requires_image)throw Error('公网 Agent 仅支持文字处理');
 const key=node.modelGateways.validate(route);
 const lan=route.protocol===lanAgentProtocol,base=publicAgentUrl(route.url,lan);
 const stage=body._stage||'fast',request={...body.request};
 if(lan&&(!['fast','deep'].includes(body._route_stage||stage)||typeof body._agentTool!=='function'))
  throw Error('内网异步 Agent 仅适用于快速和深度任务');
 const configured=node.modelGateways.definitions().find(item=>item.credential===route.credential);
 if(!configured?.stages?.includes(body._route_stage||stage))throw Error('公网 Agent 未授权用于此节点');
 if(request.tool_choice==='none')delete request.tools;
 else if(body._agentTools)request.tools=body._agentTools;
 if(!Array.isArray(request.messages)||request.messages.some(message=>Array.isArray(message.content)&&
    message.content.some(part=>part.type!=='text'))||request.tools?.length&&!body._agentTool||
    Buffer.byteLength(JSON.stringify(request))>1000000)throw Error('公网 Agent 输入或工具上下文不适用');
 const ticket=await node.modelLimits.reserve(stage,estimateModelTokens(request,stage));
 const id=randomUUID(),start=Date.now(),controller=new AbortController();
 node.aborters.add(controller);
 const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(180000)]);
 let outcome, usage;
 node.modelTraces?.save(id,stage,route.model,JSON.stringify(request));
 try{
  outcome=lan?await dispatchLan(node,base,key,route,stage,request,
   AbortSignal.any([signal,AbortSignal.timeout(15000)])):await cloudAgentSession({model:route.model,stage,request,execute:body._agentTool,signal,
   send:(endpoint,data)=>postPublic(base,endpoint,key,data,AbortSignal.any([signal,AbortSignal.timeout(25000)]),lan)});
  usage={};
  for(const key of ['prompt_tokens','completion_tokens','total_tokens'])
   if(Number.isSafeInteger(outcome.usage?.[key])&&outcome.usage[key]>=0)usage[key]=outcome.usage[key];
  return {model:route.model,choices:[{message:{role:'assistant',content:stage==='compression'?outcome.reply:JSON.stringify({
   reply:outcome.reply,ignored:outcome.ignored===true
  })}}],usage,_usage_call_id:id,_agent_gateway:true};
 }finally{
  node.aborters.delete(controller);
  await node.modelLimits.finish(ticket,usage);
  node.record('model_call',{call_id:id,model:route.model,stage,provider:node.id,
   status:outcome?'ok':'error',usage:usage||{},elapsed_ms:Date.now()-start});
 }
}
