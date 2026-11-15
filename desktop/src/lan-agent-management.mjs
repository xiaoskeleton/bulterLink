import {readFileSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {MeshCrypto} from './crypto.mjs';
import {lanAgentProtocol} from './cloud-agent.mjs';
import {createHash} from 'node:crypto';
import {safePath} from './store.mjs';

const manifest=JSON.parse(readFileSync(new URL('../../app/src/main/assets/agent-lan-api.json',import.meta.url),'utf8'));
const operations=new Set(manifest.operations);
const credentials=(id,key)=>createHash('sha256').update('xiaoyun-lan-management-v1:'+id+':'+key).digest('hex');
export const lanSource=address=>/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][a-f0-9]{2}:)/i
 .test((address||'').replace(/^::ffff:/,''));

export class LanAgentManagement {
 constructor(node){this.node=node;this.crypto=new Map();}

 access(id,address) {
  const route=this.node.modelGateways.definitions().find(item=>item.id===id&&item.protocol===lanAgentProtocol);
  const binding=route&&this.node.modelGateways.binding(id,route.url);
  if(!binding)return null;
  const key=credentials(id,binding.key);
  const host=address.includes(':')?'['+address+']':address;
  const url='http://'+host+':'+this.node.meshPort+'/agent-gateway/v1/manage/'+id;
  return {id,key,url,manifest_url:url+'/manifest'};
 }

 bootstrap(id) {
  const addresses=Object.values(networkInterfaces()).flat().filter(a=>!a.internal&&lanSource(a.address));
  return addresses.map(a=>this.access(id,a.address)).filter(Boolean);
 }

 async respond(path,source,authorization,read) {
  const match=/^\/agent-gateway\/v1\/manage\/(gateway-[\w-]{1,80})(\/manifest)?$/.exec(path);
  if(!match||!lanSource(source)||!this.node.running)return null;
  const id=match[1],access=this.access(id,'127.0.0.1');
  if(!access){this.crypto.delete(id);return null;}
  const prior=this.crypto.get(id);
  const crypto=prior?.key===access.key?prior.crypto:new MeshCrypto(access.key);
  if(prior?.key!==access.key){
   if(this.crypto.size>=64)this.crypto.delete(this.crypto.keys().next().value);
   this.crypto.set(id,{key:access.key,crypto});
  }
  if(!crypto.authenticated(authorization))return null;
  const request=crypto.open(await read(),path,true);
  if(this.access(id,'127.0.0.1')?.key!==access.key)return null;
  try{return crypto.seal({result:await this.route(match[2]?'manifest':request.operation,request.data||{},id)},path);}
  catch(error){return crypto.seal({error:error.message},path);}
 }

 async route(operation,data,id) {
  const node=this.node;
  if(!operations.has(operation))throw Error('该接口不在家庭管理范围内');
  if(operation==='manifest')return {...manifest,alternates:node.mesh.live().filter(peer=>peer.resources?.agent_gateway)
   .map(peer=>peer.url+'/agent-gateway/v1/manage/'+id+'/manifest')};
  if(operation==='file.list')return node.domain.route(operation,{...data,include_raw:data.include_raw!==false});
  if(operation==='file.read'){
   const file=node.store.canonicalWikiPath(data.path);
   safePath(node.store.wiki,file);
   const item=node.store.op('wiki/'+file),text=item&&!item.deleted?String(item.value):'';
   const offset=Math.max(0,Math.min(text.length,Math.trunc(Number(data.offset)||0)));
   const end=Math.min(text.length,offset+Math.max(1,Math.min(30000,Math.trunc(Number(data.limit)||30000))));
   return {path:file,text:text.slice(offset,end),clock:item?.clock||'',exists:!!item&&!item.deleted,
    has_more:end<text.length,next_offset:end};
  }
  if(operation==='file.write'&&typeof data.expected_clock!=='string')throw Error('Wiki 写入需要版本');
  if(['ha','miio'].includes(operation)){
   const write=operation==='ha'?String(data.path).startsWith('services/') :
    ['set_properties','action'].includes(data.method);
   if(write&&!/^[\w:-]{1,120}$/.test(data.operationId||''))throw Error('设备写入需要稳定的 operationId');
  }
  if(operation==='configure'&&['model_runtime','model_limits'].includes(data.key))
   throw Error('模型保护设置由家庭管理台维护');
  return node.command(operation,data);
 }
}
