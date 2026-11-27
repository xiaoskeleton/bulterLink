import {createHash} from 'node:crypto';
import {modelInventory} from './model-policy.mjs';
import {modelIdentity} from './model-identity.mjs';

export const harnessStages=['task','archive','vision'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const flash='deepseek-flash';

export function harnessInventory(node){
 return modelInventory(node).filter(route=>route.kind==='cloud'&&
  (['qwen','deepseek','mimo'].includes(route.vendor)||route.protocol==='openai-chat')&&
  route.inputs?.includes('text')&&harnessStages.some(stage=>supports(route,stage)||
   route.vendor==='deepseek'&&route.model===flash)).map(route=>({...route,
   scope:'cloud',stages:route.model===flash&&route.vendor==='deepseek'?
    [...new Set([...route.stages,'vision'])]:route.stages,
   inputs:route.model===flash&&route.vendor==='deepseek'?['text','image']:route.inputs
  }));
}

function supports(route,stage){
 return (route.stages.includes(stage)||stage==='task'&&route.stages.some(x=>['fast','deep'].includes(x)))&&
  (stage!=='vision'||route.inputs.includes('image'));
}

export function harnessRoutes(node,stage,inventory=harnessInventory(node)){
 const catalog=inventory.filter(route=>supports(route,stage));
 const saved=node.store.value('config/pipeline',{}).harnessStages?.[stage];
 if(Array.isArray(saved)){
  const seen=new Set();
  return saved.map(entry=>catalog.find(route=>modelIdentity(route)===modelIdentity(entry))).filter(route=>{
   if(!route)return false;
   const key=modelIdentity(route);
   if(seen.has(key))return false;
   seen.add(key);
   return true;
  });
 }
 const preferred=node.private.harnessModel||flash;
 return catalog.sort((a,b)=>Number(b.model===preferred)-Number(a.model===preferred)||
  a.label.localeCompare(b.label));
}

export function harnessProviderConfig(node,inventory){
 const providers={},env={};
 for(const route of inventory.filter(route=>route.vendor!=='deepseek')){
  const provider=providerId(route);
  const credential=route.protocol==='openai-chat'?node.modelGateways.binding(route.credential,route.url)?.key:
   node.cloudCredentials.token(route.credential);
  if(!credential)continue;
  const apiKeyEnv='BUTLERLINK_MODEL_'+provider.toUpperCase().replaceAll('-','_');
  env[apiKeyEnv]=credential;
  providers[provider]??={api:'openai-completions',baseURL:route.url,apiKeyEnv,
   defaultContextWindow:128000,models:[],retryPolicy:{mode:'normal',maxRetries:0}};
  providers[provider].models.push({id:route.model,name:route.label,input:route.inputs.filter(x=>['image','text'].includes(x))});
 }
 return {providers,env,version:hash(JSON.stringify([providers,env,node.cloudCredentials.token('deepseek')]))};
}

export const providerId=route=>route.vendor==='deepseek'?'deepseek-official':
 'butlerlink-'+hash(route.url+'|'+route.credential).slice(0,16);
