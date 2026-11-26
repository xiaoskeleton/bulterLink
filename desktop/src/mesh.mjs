import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import{SyncProgress}from'./sync-progress.mjs';
import {normalizeVoice,similarVoice} from './voice-similarity.mjs';
import os from 'node:os';
import {isIPv4} from 'node:net';
import {enrollmentLanAddress} from './lan-enrollment.mjs';
import {randomUUID} from 'node:crypto';
import {Discovery} from './discovery.mjs';
import {digest} from './crypto.mjs';
export class Mesh {
 constructor(node){this.node=node;this.peers=new Map(node.store.meta('peers',[]).map(p=>[p.url,{...p,trusted:false}]));this.members=new Set(node.store.meta('members',[node.id]));this.members.add(node.id);this.held=new Map();this.activeActions=new Map();this.leader=node.id;this.contender='';this.contenderSince=0;this.busy=new Set();this.returnProbeAfter=new Map();this.joined=false;this.progress=new SyncProgress(node);this.voiceOffers=[];for(const column of ['normalized','input_device'])try{node.store.db.exec(`ALTER TABLE voice_claims ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`)}catch{}node.store.db.exec('CREATE INDEX IF NOT EXISTS voice_claims_recent ON voice_claims(started,seen)')}
 capacity(){const priorities=this.node.store.value('config/mesh',{}).priorities||{};return{score:(priorities[this.node.id]||0)*1000000+Math.floor(os.totalmem()/100000000)+os.availableParallelism()*5+100,total_memory:os.totalmem(),available_memory:os.freemem(),cpu_cores:os.availableParallelism(),plugged:true}}
 live(){const unique=new Map();for(const p of [...this.peers.values()].filter(p=>p.id&&p.id!==this.node.id&&!this.node.membership?.removed(p.id)&&p.trusted&&Date.now()-p.seenAt<8000).sort((a,b)=>a.seenAt-b.seenAt))unique.set(p.id,p);return[...unique.values()]}
 rememberMembers(ids){for(const id of ids||[])if(typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id)){if(!this.node.membership?.removed(id))this.members.add(id)};this.node.store.setMeta('members',[...this.members])}
 addPeer(p){if(!/^http:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(p.url))throw Error('节点地址无效');if(!this.peers.has(p.url))this.peers.set(p.url,{...p,sentCursor:0,receivedCursor:0,trusted:false});else Object.assign(this.peers.get(p.url),p);return this.peers.get(p.url)}
 // An authenticated inbound sync can find us even when its mDNS advertisement cannot.
 async learnReturnAddress(request,address){
  const id=request.id;
  if(!this.joined||!this.node.running||request._sender!==id||id===this.node.id||
     !this.members.has(id)||this.node.membership?.removed(id)||this.live().some(p=>p.id===id))return;
  const host=address?.replace(/^::ffff:/i,'');
  if(!host||!isIPv4(host)||!enrollmentLanAddress(host))return;
  const port=request.mesh_port;
  if(port!==undefined&&(!Number.isInteger(port)||port<1||port>65535))return;
  const now=Date.now();
  if((this.returnProbeAfter.get(id)||0)>now)return;
  this.returnProbeAfter.set(id,now+30000);
  const crypto=this.node.crypto;
  // Older desktop and mobile versions use these ports and do not announce one in sync.
  for(const candidate of port===undefined?[18890,18880]:[port]){
   const url='http://'+host+':'+candidate;
   if(this.peers.get(url)?.id&&this.peers.get(url).id!==id)continue;
   let result;
   try{result=await crypto.call(url,'/state',{view:'终端'},1800)}catch{continue}
   if(!this.joined||!this.node.running||this.node.crypto!==crypto||this.node.membership?.removed(id))return;
   if(result.id!==id||result.running!==true)continue;
   const peer=this.addPeer({url});
   Object.assign(peer,{id,resources:result.resources,seenAt:Date.now(),trusted:true});
   this.savePeers();
   this.node.emit({type:'changed'});
   return peer;
  }
 }
 savePeers(){this.node.store.setMeta('peers',[...this.peers.values()].map(p=>({...p,trusted:false})))}
 start(){if(this.joined)return;this.joined=true;this.discovery=new Discovery(this.node.id,this.node.meshPort,p=>this.addPeer(p)).start();this.timer=setInterval(()=>this.tick(),1000);this.tick()}
 async tick(){this.node.membership?.apply();this.elect();this.node.cloudCredentials?.tick().catch(()=>{});for(const peer of this.peers.values())if(!this.busy.has(peer.url)){this.busy.add(peer.url);this.sync(peer).catch(e=>{peer.last_error=e.message;peer.syncing=false;this.node.emit({type:'sync',active:[...this.peers.values()].some(p=>p.syncing)});if(Date.now()-(peer.seenAt||0)>8000)peer.trusted=false}).finally(()=>this.busy.delete(peer.url))}}
 async sync(peer){if(await this.progress.sync(peer))return;for(let batch=0;batch<8;batch++){if(!this.node.running)return;const outgoing=this.node.store.page(peer.sentCursor||0,128);const r=await this.node.crypto.call(peer.url,'/sync',{...meshRules.syncRequest(this.node.id,[...this.members],outgoing,peer.receivedCursor||0),mesh_port:this.node.meshPort},7000);if(!Array.isArray(r.ops)||!r.id||r.id===this.node.id)throw Error('同步身份无效');if(!this.node.running)return;this.node.store.merge(r.ops);this.rememberMembers([...(r.members||[]),r.id]);Object.assign(peer,{id:r.id,resources:r.resources,trusted:true,sentCursor:r.ack,receivedCursor:r.cursor,seenAt:Date.now(),last_error:'',syncing:!!outgoing.has_more||!!r.has_more});this.savePeers();this.node.emit({type:'sync',active:[...this.peers.values()].some(p=>p.syncing)});if(!peer.syncing)break}}
 receiveSync(b,address){
  if(this.node.membership?.removed(b.id))return this.node.membership.denied(b.id);
  if(!b.id||!Array.isArray(b.members))throw Error('同步身份缺失');
  const known=this.members.has(b.id);
  this.rememberMembers([...b.members,b.id]);
  let answer;
  if(b.phase)answer=this.progress.receive(b);
  else{
   this.node.store.merge(b.ops);
   answer={...this.node.store.page(b.cursor||0,128),ack:b.sentCursor,resources:this.node.resources(),id:this.node.id,members:[...this.members]};
  }
  if(known&&(!b.phase||b.phase==='hello'))this.learnReturnAddress(b,address).catch(()=>{});
  return answer;
 }
 elect(){
 const remembered=this.node.wikiWrites?.rememberedLeader();
 if(remembered){
  this.contender='';this.contenderSince=0;
  if(this.leader!==remembered){const previous=this.leader;this.leader=remembered;this.node.record('coordinator_changed',{previous,leader:remembered,reason:'remembered_topology'});this.node.emit({type:'changed'})}
  return;
 }
 const candidates=[{id:this.node.id,score:this.capacity().score},...this.live().map(p=>({id:p.id,score:p.resources?.capacity?.score||0}))].sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));const preferred=candidates[0].id;if(preferred===this.leader){this.contender='';return}if(preferred!==this.contender){this.contender=preferred;this.contenderSince=Date.now()}if(!candidates.some(x=>x.id===this.leader)||Date.now()-this.contenderSince>=30000){const previous=this.leader;this.leader=preferred;this.node.record('coordinator_changed',{previous,leader:this.leader});this.node.emit({type:'changed'})}}
 status(){return{leader:this.leader,self_is_leader:this.leader===this.node.id,candidate_count:this.live().length+1,heartbeat_timeout_ms:8000,higher_capacity_stable_ms:30000}}
 peer(id){const peer=this.live().find(p=>p.id===id);if(!peer)throw Error('来源终端离线或尚未通过家庭认证');return peer}
 command(id,operation,data={},timeout=60000){return this.node.crypto.call(this.peer(id).url,'/command',{operation,data},timeout)}
 resource(id,capability,payload={},timeout=60000){return this.node.crypto.call(this.peer(id).url,'/resource',{capability,payload},timeout)}
 vote(b){
  if(b.purpose==='voice.offer')return this.offerVoice(b);
  if(b.purpose==='voice')return this.voiceVote(b);
  if(!b.release&&!this.members.has(b.owner))throw Error('操作来源未加入家庭');
  const {reply,hold}=meshRules.lease(this.held.get(b.key),b,Date.now(),this.node.running);
  if(hold)this.held.set(b.key,hold);else this.held.delete(b.key);
  return reply;
 }
 async withLease(key,work){const ballot={key,owner:this.node.id,token:randomUUID()},accepted=[];let count=this.vote(ballot).granted?1:0;try{for(const peer of this.live())try{const r=await this.node.crypto.call(peer.url,'/lease',ballot,4000);if(r.granted){count++;accepted.push(peer)}}catch{}if(count<meshRules.majority(this.members.size))throw Error('未取得家庭多数执行租约，当前仅可查询');if(!this.node.running)throw Error('管家已停止');return await work()}finally{ballot.release=true;this.vote(ballot);await Promise.allSettled(accepted.map(p=>this.node.crypto.call(p.url,'/lease',ballot,2000)))}}
 actionVote(b){if(!this.members.has(b.owner)||typeof b.request!=='string'||b.request.length>100000||typeof b.id!=='string'||b.id.length>160)throw Error('操作预留无效');const db=this.node.store.db;if(!b.finish)db.prepare("INSERT OR IGNORE INTO action_votes VALUES(?,?,?,?,'pending',NULL)").run(b.id,b.request,b.owner,b.token);const old=db.prepare('SELECT * FROM action_votes WHERE id=?').get(b.id);if(!old)return{granted:false};if(old.request!==b.request)throw Error('操作ID已用于另一请求');const owned=old.owner===b.owner&&old.token===b.token;if(b.finish&&owned){db.prepare("UPDATE action_votes SET status='done',result=? WHERE id=?").run(JSON.stringify(b.result),b.id);return{done:true,result:b.result}}return old.status==='done'?{done:true,result:JSON.parse(old.result)}:{granted:owned}}
 async execute(id,request,work,{local=false}={}){if(this.activeActions.has(id))return this.activeActions.get(id);const run=this.executeOnce(id,request,work,local);this.activeActions.set(id,run);try{return await run}finally{this.activeActions.delete(id)}}
 async executeOnce(id,request,work,local){if(!id||id.length>160)throw Error('必须提供稳定操作ID');const raw=JSON.stringify(request),db=this.node.store.db,old=db.prepare('SELECT * FROM actions WHERE id=?').get(id);if(old){if(old.request!==raw)throw Error('操作ID已用于其他请求');if(old.status==='done')return{...JSON.parse(old.result),deduplicated:true};throw Error('此前操作结果不确定，请先查询状态，不会重复执行')}db.prepare("INSERT INTO actions VALUES(?,?,'pending',NULL)").run(id,raw);try{const result=local?await work():await this.executeDistributed(id,raw,work);db.prepare("UPDATE actions SET status='done',result=? WHERE id=?").run(JSON.stringify(result),id);this.node.record('operation_result',{operation_id:id,request,receipt:result});return result}catch(e){db.prepare("UPDATE actions SET status='uncertain' WHERE id=?").run(id);throw e}}
 async executeDistributed(id,raw,work){const ballot={id,request:raw,owner:this.node.id,token:randomUUID()},accepted=[];let count=0;const inspect=r=>{if(r.done)return{...r.result,deduplicated:true};if(r.granted)count++;return null};let result=inspect(this.actionVote(ballot));if(!result)for(const p of this.live())try{const r=await this.command(p.id,'action.vote',ballot,4000);result=inspect(r);if(r.granted)accepted.push(p);if(result)break}catch{}if(!result){if(count<meshRules.majority(this.members.size))throw Error('未取得操作ID多数持久预留');result=await work();ballot.finish=true;ballot.result=result;this.actionVote(ballot);await Promise.allSettled(accepted.map(p=>this.command(p.id,'action.vote',ballot,3000)))}return result}
 offerVoice(body){
  if(!this.node.running||body.owner!==body._sender||!this.members.has(body.owner)||!Number.isFinite(body.started_ms)||Math.abs(Date.now()-body.started_ms)>=120000)throw Error('语音认领来源或时间无效');
  if(this.voiceOffers.length>=32)throw Error('语音认领繁忙');
  return new Promise((resolve,reject)=>{
   this.voiceOffers.push({body,resolve,reject});
   if(this.voiceOffers.length!==1)return;
   setTimeout(()=>{
    const rank=offer=>Math.max(0,Math.min(7,Number(offer.body.quality)||0));
    const batch=this.voiceOffers.splice(0).sort((a,b)=>rank(b)-rank(a)||a.body.owner.localeCompare(b.body.owner)||String(a.body.input_device||'').localeCompare(String(b.body.input_device||'')));
    for(const candidate of batch)try{candidate.resolve(this.voiceVote(candidate.body))}catch(error){candidate.reject(error)}
   },260);
  });
 }
 voiceVote(b){if(!this.members.has(b.owner)||!/^[a-f0-9]{64}$/.test(b.fingerprint))throw Error('语音认领无效');const db=this.node.store.db,now=Date.now(),old=db.prepare('SELECT * FROM voice_claims WHERE fingerprint=?').get(b.fingerprint),normalized=String(b.normalized||'').slice(0,512),input=String(b.input_device||'').slice(0,128),config=this.node.store.value('config/voice',{}),window=Math.max(500,Math.min(10000,config.dedupWindowMs||3500));if(normalized){for(const row of db.prepare(`SELECT owner,normalized FROM voice_claims WHERE (owner<>? OR (?<>'' AND input_device<>'' AND input_device<>?)) AND started BETWEEN ? AND ? AND seen>? ORDER BY seen DESC LIMIT 32`).all(b.owner,input,input,b.started_ms-window,b.started_ms+window,now-120000))if(row.normalized&&similarVoice(normalized,row.normalized,config.dedupSimilarity||.84))return{granted:false,owner:row.owner,similar:true}}if(old&&now-old.seen<120000&&old.owner!==b.owner&&Math.abs(b.started_ms-old.started)<2500)return{granted:false,owner:old.owner};db.prepare('INSERT OR REPLACE INTO voice_claims(fingerprint,owner,request_id,started,seen,normalized,input_device) VALUES(?,?,?,?,?,?,?)').run(b.fingerprint,b.owner,b.request_id,b.started_ms,now,normalized,input);db.prepare('DELETE FROM voice_claims WHERE seen<?').run(now-120000);return{granted:true}}
 async claimVoice(text,started,input="",quality=0){const peers=this.live().filter(p=>p.resources?.voice_claim_vote!==false);if(!peers.length&&!this.node.inputs?.feeds?.size)return true;const config=this.node.store.value('config/voice',{}),normalized=normalizeVoice(text,config.wakeKeyword||config.assistantName||'小云')||'__wake__';const ids=[this.node.id,...peers.map(p=>p.id)].sort();const b={purpose:'voice',fingerprint:digest(normalized),normalized:normalized.slice(0,512),owner:this.node.id,request_id:randomUUID(),started_ms:started,input_device:input};
  if(peers.every(p=>p.resources?.voice_coordination===1)){
   b.purpose='voice.offer';b.quality=quality;
   try{
    const coordinator=ids[0];
    const answer=coordinator===this.node.id?await this.offerVoice({...b,_sender:this.node.id}):await this.node.crypto.call(peers.find(p=>p.id===coordinator).url,'/lease',b,2400);
    return answer.granted===true;
   }catch(error){this.node.record('voice_coordination_error',{input_device:input,error:error.message});return false}
  }
  await new Promise(r=>setTimeout(r,ids.indexOf(this.node.id)*120));
  for(const voter of ids){if(voter===this.node.id){if(!this.voiceVote(b).granted)return false}else{const peer=peers.find(p=>p.id===voter);try{const r=await this.node.crypto.call(peer.url,'/lease',b,3000);if(!r.granted)return false}catch{}}}return true}

 stop(){this.joined=false;this.returnProbeAfter.clear();clearInterval(this.timer);this.discovery?.stop();this.savePeers()}
}
