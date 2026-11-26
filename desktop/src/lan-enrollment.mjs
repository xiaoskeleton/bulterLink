import {createPublicKey,diffieHellman,generateKeyPairSync,randomBytes,createPrivateKey} from 'node:crypto';
import {isIP} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {MeshCrypto,digest} from './crypto.mjs';

const prefix='mesh/join-requests/';
const identifier=/^[A-Za-z0-9_-]{1,100}$/;
const tokenFormat=/^[a-f0-9]{64}$/;
const ttl=15*60*1000;
const paths=new Set(['/enrollment/info','/enrollment/request','/enrollment/status']);
export const isEnrollmentPath=value=>paths.has(value);
export function enrollmentLanAddress(address=''){
 const ip=address.replace(/^::ffff:/i,'').split('%')[0];
 return isIP(ip)>0&&/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip);
}
function localUrl(value){
 try{
  const u=new URL(value);
  return u.protocol==='http:'&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash&&enrollmentLanAddress(u.hostname.replace(/^\[|\]$/g,''))?u.origin:'';
 }catch{return ''}
}
function publicKey(encoded){
 if(typeof encoded!=='string'||encoded.length>180)throw Error('申请公钥无效');
 const key=createPublicKey({key:Buffer.from(encoded,'base64'),format:'der',type:'spki'});
 if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error('申请公钥无效');
 return key;
}
const encodePublic=key=>key.export({type:'spki',format:'der'}).toString('base64');
const checkCode=row=>digest(row.public_key).slice(0,6).toUpperCase();
const internetRequest=proof=>digest('internet-enrollment:'+proof);
const internetDevice=proof=>'internet-'+digest('internet-terminal:'+proof).slice(0,40);
function transport(privateKey,peerKey,request){
 const shared=diffieHellman({privateKey,publicKey:publicKey(peerKey)});
 return new MeshCrypto(digest(shared.toString('hex')+':'+request));
}
async function call(url,operation,body={}){
 const response=await fetch(url+'/enrollment/'+operation,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(2200)});
 if(!response.ok)throw Error('家庭终端暂不可连接');
 const reader=response.body.getReader(),chunks=[];
 let length=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   length+=value.length;
   if(length>16384){await reader.cancel();throw Error('家庭终端响应无效')}
   chunks.push(Buffer.from(value));
  }
 }finally{reader.releaseLock()}
 const result=JSON.parse(Buffer.concat(chunks).toString());
 if(result.error)throw Error(result.error);
 return result;
}
export class LanEnrollment {
 constructor(node){this.n=node;this.rate=new Map();this.requesting=false;this.polling=false}
 ready(){return this.n.running&&this.n.mesh.joined&&!this.n.private.setupRequired&&!this.n.membership.status().removed}
 tag(){return digest('enrollment-public-id:'+this.n.crypto.secret).slice(0,24)}
 inviteToken(id){return digest('enrollment-invitation:'+this.n.crypto.secret+':'+id)}
 pending(){
  if(!this.ready())return [];
  return this.n.store.statement('SELECT json FROM kv WHERE k>=? AND k<? AND deleted=0 ORDER BY clock DESC LIMIT 128')
   .all(prefix,'mesh/join-requests0').map(r=>JSON.parse(r.json).value)
   .filter(r=>r.status==='pending'&&r.expires_at>Date.now()).map(r=>({
    id:r.id,name:r.name,issuer:r.issuer,code:checkCode(r),at:r.at,expires_at:r.expires_at,access:r.access
   }));
 }
 async discover(){
  if(!this.n.private.setupRequired)throw Error('此终端已加入家庭');
  try{this.n.mesh.discovery?.query()}catch{}
  const urls=[...new Set([...this.n.mesh.peers.values()].map(p=>localUrl(p.url)).filter(Boolean))].slice(0,16);
  const results=await Promise.allSettled(urls.map(async url=>({...await call(url,'info'),url})));
  const families=new Map();
  for(const result of results)if(result.status==='fulfilled'){
   const row=result.value;if(!/^[a-f0-9]{24}$/.test(row.family_id)||row.family_id===this.tag())continue;
   if(!families.has(row.family_id))families.set(row.family_id,row);
  }
  return {families:[...families.values()]};
 }
 async request(b){
  if(!this.n.private.setupRequired||this.requesting)throw Error('此终端无法提交新的入网申请');
  const name=String(b.name||'').trim(),url=localUrl(b.url);
  if(!name||name.length>40||!url||![...this.n.mesh.peers.values()].some(p=>localUrl(p.url)===url))throw Error('请选择已探测的家庭并填写终端名称');
  this.requesting=true;
  try{
   const info=await call(url,'info');
   if(info.family_id!==b.family_id)throw Error('家庭标识已变化，请重新探测');
   const {publicKey:key,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
   const proof=randomBytes(32).toString('hex');
   const entry={id:digest('enrollment-request:'+proof),proof,family_id:info.family_id,url,name,
    public_key:encodePublic(key),private_key:privateKey.export({type:'pkcs8',format:'pem'}).toString(),expires_at:Date.now()+ttl};
   this.n.store.setMeta('enrollment:outgoing',entry);
   await call(url,'request',{device:this.n.id,name,public_key:entry.public_key,request_id:entry.id,family_id:entry.family_id});
   return {status:'pending',code:checkCode(entry)};
  }finally{this.requesting=false}
 }
 outgoing(){
  const entry=this.n.store.meta('enrollment:outgoing');
  return this.n.private.setupRequired&&entry?.expires_at>Date.now()?{status:'pending',code:checkCode(entry)}:null;
 }
 async poll(){
  const entry=this.n.store.meta('enrollment:outgoing');
  if(!this.n.private.setupRequired)return {status:'joined'};
  if(!entry||entry.expires_at<=Date.now())return {status:'expired'};
  if(this.polling)return {status:'pending',code:checkCode(entry)};
  this.polling=true;
  try{
   const response=await call(entry.url,'status',{proof:entry.proof,family_id:entry.family_id});
   if(response.status!=='approved'){
    if(['rejected','expired'].includes(response.status))this.n.store.setMeta('enrollment:outgoing',null);
    return {...response,code:checkCode(entry)};
   }
   const {familyKey,token}=transport(createPrivateKey(entry.private_key),response.public_key,entry.id).open(response.grant,'enrollment:'+entry.id);
   if(digest('enrollment-public-id:'+familyKey).slice(0,24)!==entry.family_id)throw Error('家庭授权校验失败');
   await this.n.finishOnboarding({mode:'join',name:entry.name,invitation:JSON.stringify({familyKey,token})},entry.url);
   this.n.store.setMeta('enrollment:outgoing',null);
   return {status:'joined'};
  }finally{this.polling=false}
 }
 async acceptHttp(path,address,b,access='lan'){
  if(!this.ready()||!enrollmentLanAddress(address))throw Error('没有可申请的局域网家庭');
  if(path==='/enrollment/info')return {family_id:this.tag(),name:this.n.store.value('config/household',{}).name||'我的家',terminal:this.n.domain.terminalName(this.n.id)};
  if(b.family_id!==this.tag())throw Error('家庭标识无效');
  if(path==='/enrollment/status'){
   if(!tokenFormat.test(b.proof||''))throw Error('申请校验无效');
   const id=digest('enrollment-request:'+b.proof),row=this.n.store.value(prefix+id);
   if(!row||row.access==='internet'||row.expires_at<=Date.now())return {status:'expired'};
   if(row.status!=='approved')return {status:row.status};
   const token=this.inviteToken(id);
   const invitation=this.n.store.value('mesh/invitations/'+digest(token));
   if(!invitation||invitation.used_by&&invitation.used_by!==row.device||invitation.approved_device!==row.device||invitation.used_by&&this.n.membership.removed(row.device))return {status:'expired'};
   const {publicKey:key,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
   return {status:'approved',public_key:encodePublic(key),grant:transport(privateKey,row.public_key,id)
    .seal({familyKey:this.n.crypto.secret,token},'enrollment:'+id)};
  }
  const id=b.request_id,name=String(b.name||'').trim(),device=b.device;
  if(typeof id!=='string'||!tokenFormat.test(id)||typeof device!=='string'||!identifier.test(device)||!name||name.length>40||device===this.n.id)throw Error('入网申请无效');
  publicKey(b.public_key);
  const existing=this.n.store.value(prefix+id);
  if(existing){
   if(existing.device!==device||existing.public_key!==b.public_key)throw Error('入网申请无效');
   return {status:existing.status};
  }
  if(this.n.mesh.members.has(device)&&!this.n.membership.removed(device))throw Error('该终端已属于本家庭');
  const pending=this.pending(),now=Date.now();
  for(const [ip,rate] of this.rate)if(rate.until<=now)this.rate.delete(ip);
  const budget=this.rate.get(address)||{count:0,until:now+60000};
  if(pending.length>=24||budget.count>=4||this.rate.size>=128&&!this.rate.has(address))throw Error('申请过多，请稍后重试');
  budget.count++;this.rate.set(address,budget);
  const repeat=this.n.store.statement('SELECT json FROM kv WHERE k>=? AND k<? AND deleted=0 ORDER BY clock DESC LIMIT 128')
   .all(prefix,'mesh/join-requests0').some(r=>{const x=JSON.parse(r.json).value;return x.device===device&&x.status==='pending'&&x.expires_at>now});
  if(repeat)throw Error('该终端已有待处理的申请');
  this.n.store.put(prefix+id,{id,device,name,public_key:b.public_key,issuer:this.n.id,status:'pending',at:now,expires_at:now+ttl,access});
  this.n.emit({type:'changed',key:prefix+id});return {status:'pending'};
 }
 async requestInternet(proof,name,address){
  const {publicKey:key}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const public_key=encodePublic(key);
  await this.acceptHttp('/enrollment/request',address,{device:internetDevice(proof),name,public_key,
   request_id:internetRequest(proof),family_id:this.tag()},'internet');
  return {status:'pending',code:checkCode({public_key})};
 }
 lanInvitation(proof,nativeId){
  const gatewayId=internetDevice(proof);
  const member=this.n.store.value('mesh/members/'+gatewayId);
  if(!this.ready()||!identifier.test(nativeId||'')||nativeId===this.n.id||nativeId.startsWith('internet-')||
      member?.access!=='internet'||member.status!=='active'||member.lan_node&&member.lan_node!==nativeId)
   throw Error('无法为此终端签发局域网邀请');
  const existing=this.n.store.value('mesh/members/'+nativeId);
  if(existing?.status==='active'&&member.lan_node!==nativeId)throw Error('此终端编号已加入家庭');
  const token=this.inviteToken('internet-to-lan:'+gatewayId+':'+nativeId);
  const key='mesh/invitations/'+digest(token);
  const prior=this.n.store.value(key);
  if(!prior||prior.expires_at<Date.now()){
   this.n.store.put(key,{expires_at:Date.now()+ttl,issued_by:this.n.id,approved_device:nativeId,gateway_id:gatewayId,
    ...(prior?.used_by?{used_by:prior.used_by}:{})});
  }
  return {invitation:JSON.stringify({familyKey:this.n.crypto.secret,token}),name:this.clientIdentity(proof).name,
   room_assigned:!!this.n.store.value('room-assignments/'+(member.lan_node||gatewayId))};
 }
 linkLan(gatewayId,id){
  const key='mesh/members/'+gatewayId,member=this.n.store.value(key);
  if(member?.access!=='internet'||member.status!=='active'||member.lan_node&&member.lan_node!==id)
   throw Error('终端的网关授权已变更');
  const s=this.n.store;
  for(const prefix of ['room-assignments/','terminal-labels/']){
   const previous=s.value(prefix+gatewayId);
   if(previous&&!s.value(prefix+id))s.put(prefix+id,{...previous,...(prefix==='terminal-labels/'?{device_id:id}:{})});
  }
  s.put('mesh/internet-links/'+id,{gateway_id:gatewayId});
  s.put(key,{...member,lan_node:id});
  this.clientPresence.delete(gatewayId);
 }
 internetStatus(proof){
  if(typeof proof!=='string'||!tokenFormat.test(proof))return {status:'unknown'};
  const id=internetDevice(proof), memberKey='mesh/members/'+id, member=this.n.store.value(memberKey);
  if(member?.status==='removed'||member?.lan_node&&this.n.membership.removed(member.lan_node))return {status:'removed'};
  if(member?.status==='active'&&member.access==='internet')return {status:'joined'};
  const request=this.n.store.value(prefix+internetRequest(proof));
  if(!request||request.access!=='internet'||request.device!==id)return {status:'unknown'};
  if(request.expires_at<=Date.now())return {status:'expired'};
  if(request.status!=='approved')return {status:request.status,code:checkCode(request)};
  this.n.store.put(memberKey,{id,name:request.name,status:'active',access:'internet',actor:request.issuer,
   joined_at:new Date().toISOString()});
  this.n.emit({type:'changed',key:memberKey});
  return {status:'joined'};
 }
 clientPresence=new Map();
 noteClient(proof,transport,report){
  const id=this.clientIdentity(proof).id, previous=this.clientPresence.get(id);
  let resources=previous?.resources;
  if(report?.capture_supported===true){
   const running=report.capture?.running===true;
   resources={capture_supported:true,camera:report.camera===true,preview:false,
    recording:report.recording===true,microphone_active:report.microphone_active===true,
    sound_control:report.sound_control===true,
    camera_facings:Array.isArray(report.camera_facings)?['front','back'].filter(value=>report.camera_facings.includes(value)):[],
    capture_desired:{video:report.capture_desired?.video===true,audio:report.capture_desired?.audio===true,sound:report.capture_desired?.sound!==false,facing:['front','back'].includes(report.capture_desired?.facing)?report.capture_desired.facing:undefined},
    capture:{running,state:running?'正常':report.capture?.state==='启动中'?'启动中':report.capture?.state==='异常'?'异常':'已停止'}};
  }
  this.clientPresence.set(id,{...previous,transport,seen:Date.now(),resources});
 }
 isInternetClient(id){
  const reverse=this.n.store.value('mesh/internet-links/'+id);
  const member=this.n.store.value('mesh/members/'+(reverse?.gateway_id||id));
  if(member?.access!=='internet'||member.status!=='active')return false;
  const recent=this.clientPresence.get(id);
  return !!recent&&Date.now()-recent.seen<25000&&!this.n.membership.removed(id)&&
    !this.n.mesh.live().some(peer=>peer.id===id);
 }
 pollClientCapture(proof,query){
  const id=this.clientIdentity(proof).id, row=this.clientPresence.get(id), now=Date.now();
  if(!row?.resources?.capture_supported)throw Error('此终端不支持采集');
  row.capturePolledAt=now;
  const pending=row.captureAction;
  if(pending&&query.ack?.id===pending.id){
   delete row.captureAction;
   if(query.ack.ok===true)pending.resolve({requested:true,device:id,desired:row.resources.capture_desired});
   else pending.reject(Error(String(query.ack.error||'终端未能切换采集状态').slice(0,180)));
   this.n.emit({type:'terminal_capture_changed',device:id,desired:row.resources.capture_desired,resources:{...row.resources,preview:true,gateway_capture:true,gateway_preview:true}});
  }
  const preview=row.previewUntil>now&&row.resources.capture_desired.video;
  if(query.frame)this.acceptClientFrame(proof,query.frame);
  return {preview,action:row.captureAction?{id:row.captureAction.id,change:row.captureAction.change}:undefined};
 }
 acceptClientFrame(proof,frame){
  const id=this.clientIdentity(proof).id,row=this.clientPresence.get(id),now=Date.now();
  if(!row||!this.isInternetClient(id)||!(row.previewUntil>now)||!row.resources?.capture_desired.video)return false;
  const jpeg=frame?.jpeg,stamp=Date.parse(frame?.captured_at);
  if(typeof jpeg==='string'&&jpeg.length<=270000&&/^\/9j\/[a-z0-9+/=]+$/i.test(jpeg)&&
     Number.isFinite(stamp)&&Math.abs(stamp-now)<10000&&stamp>(row.frame?.stamp||0)){
   row.frame={stamp,jpeg,camera:id,captured_at:frame.captured_at};
  }
  return true;
 }
 captureClient(id,data){
  const row=this.clientPresence.get(id);
  if(!this.isInternetClient(id)||!row?.capturePolledAt||Date.now()-row.capturePolledAt>5000)
   throw Error('终端未连接或尚未支持远程开关');
  const change={};
  for(const key of ['video','audio','sound'])if(key in data){
   if(typeof data[key]!=='boolean')throw Error('音视频开关必须为布尔值');
   change[key]=data[key];
  }
  if('facing' in data){
   if(!row.resources.camera_facings?.includes(data.facing))throw Error('此终端不支持所选摄像头');
   change.facing=data.facing;row.frame=null;
  }
  if(!Object.keys(change).length)throw Error('请选择采集设置');
  if(row.captureAction)throw Error('终端正在处理上一项操作，请稍后重试');
  return new Promise((resolve,reject)=>{
   const action={id:randomBytes(16).toString('hex'),change,
    resolve:value=>{clearTimeout(timer);resolve(value)},
    reject:error=>{clearTimeout(timer);reject(error)}};
   const timer=setTimeout(()=>{
    const current=this.clientPresence.get(id);
    if(current?.captureAction===action)delete current.captureAction;
    reject(Error('终端未确认，本次操作可能尚未完成，请刷新状态'));
   },6500);
   row.captureAction=action;
  });
 }
 requestClientPreview(id){
  const row=this.clientPresence.get(id);
  if(!this.isInternetClient(id)||!row?.capturePolledAt||Date.now()-row.capturePolledAt>5000||
     !row.resources.capture_desired.video)throw Error('终端当前未开启视频监控');
  const now=Date.now();
  row.previewUntil=now+1400;
  return row.frame&&now-row.frame.stamp<2000?row.frame:null;
 }
 async clientSnapshot(id){
  for(let attempt=0;attempt<15;attempt++){
   const frame=this.requestClientPreview(id);
   if(frame)return frame;
   await delay(130);
  }
  throw Error('终端画面正在连接，请稍后再试');
 }
 clientIdentity(proof){
  const gatewayId=internetDevice(proof),member=this.n.store.value('mesh/members/'+gatewayId);
  const id=member?.lan_node||gatewayId;
  return {id,name:this.n.store.value('terminal-labels/'+id)?.name||member?.name||'家庭终端'};
 }
 internetTerminals(){
  const lan=new Set(this.n.mesh.live().map(peer=>peer.id));
  return Object.values(this.n.store.prefix('mesh/members/',500))
      .filter(row=>row.access==='internet'&&row.status==='active'&&!lan.has(row.lan_node||row.id)&&
        (!row.lan_node||!this.n.membership.removed(row.lan_node))).map(({id:gatewayId,name,lan_node})=>{
    const id=lan_node||gatewayId;
    const recent=this.clientPresence.get(id);
    const online=!!recent&&Date.now()-recent.seen<25000;
    return {id,name:this.n.store.value('terminal-labels/'+id)?.name||name,online,room:this.n.domain?.room?.(id)||'',room_id:this.n.domain?.roomId?.(id)||'',
      ...(online?{connection_transport:recent.transport,resources:recent.resources?{...recent.resources,gateway_capture:Date.now()-(recent.capturePolledAt||0)<5000,
       gateway_preview:Date.now()-(recent.capturePolledAt||0)<5000,preview:Date.now()-(recent.capturePolledAt||0)<5000}:undefined}:{})};
   });
 }
 async decide(b,forwarded=false){
  if(!this.ready()||!tokenFormat.test(b.id||'')||!['approve','reject'].includes(b.decision))throw Error('入网审批无效');
  const row=this.n.store.value(prefix+b.id);
  if(!row||row.expires_at<=Date.now()||row.status!=='pending')throw Error('申请已处理或过期');
  if(row.issuer!==this.n.id){
   if(forwarded)throw Error('审批来源终端不符');
   return this.n.mesh.command(row.issuer,'enrollment.decide.forward',b,15000);
  }
  // The receiving terminal owns the decision. There is no asynchronous step before it is recorded.
  const status=b.decision==='approve'?'approved':'rejected';
  if(status==='approved'&&row.access!=='internet'){
   this.n.store.put('mesh/invitations/'+digest(this.inviteToken(row.id)),{expires_at:row.expires_at,issued_by:this.n.id,approved_device:row.device});
  }
  this.n.store.put(prefix+b.id,{...row,status,decided_at:Date.now()});
  this.n.emit({type:'changed',key:prefix+b.id});
  return {status};
 }
}
