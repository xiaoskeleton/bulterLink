import{digest}from'./crypto.mjs';
export class WikiDeferred extends Error{constructor(id,reason){super(reason+(id?'；Wiki修改已暂存，稳定后由主设备提交':'；Wiki操作暂停'));this.wikiDeferred=true;this.requestId=id}}
export class WikiWrites{
 constructor(n){this.n=n;this.now=()=>performance.now();this.changedAt=this.now();this.signature='';this.held=false;this.leaseAt=0;this.busy=false;this.serial=Promise.resolve();n.store.db.exec("CREATE INDEX IF NOT EXISTS wiki_write_queue ON kv(json_extract(json,'$.value.status'),clock) WHERE deleted=0 AND k>='wiki-write-requests/' AND k<'wiki-write-requests0'")}
 enabled(){return this.n.mesh.joined}
 topology(peers=this.n.mesh.live()){
  const members=[...this.n.mesh.members].filter(id=>!this.n.membership?.removed(id)).sort();
  const online=[...new Set([this.n.id,...peers.map(p=>p.id)])].filter(id=>members.includes(id)).sort();
  const config=this.n.store.value('config/mesh',{}).priorities||{};
  return {members,online,priorities:members.map(id=>[id,Math.trunc(Number(config[id])||0)])};
 }
 rememberedLeader(topology=this.topology()){
  const previous=this.n.store.value('runtime/wiki-mesh-memory');
  if(previous&&topology.online.includes(previous.leader)&&JSON.stringify(previous.topology)===JSON.stringify(topology))return previous.leader;
  return '';
 }
 rememberLinked(){
  if(!this.enabled()||!this.n.running||this.n.mesh.leader!==this.n.id)return;
  const state=this.status();if(state.paused)return;
  const topology=this.topology();if(topology.online.length<=topology.members.length/2||this.rememberedLeader(topology)===this.n.id)return;
  this.n.store.put('runtime/wiki-mesh-memory',{leader:this.n.id,topology,at:new Date().toISOString()});
 }
 status(){const peers=this.n.mesh.live(),signature=JSON.stringify([this.n.mesh.leader,[...this.n.mesh.members].sort(),peers.map(p=>[p.id,p.url]).sort()]);if(signature!==this.signature){this.signature=signature;this.changedAt=this.now()};const seconds=Math.max(10,Math.min(600,Number(this.n.store.value('config/wiki',{}).stabilizeSeconds||300))),topology=this.topology(peers),restored=this.rememberedLeader(topology)===this.n.mesh.leader,remaining=restored?0:Math.max(0,Math.ceil(seconds-(this.now()-this.changedAt)/1000)),syncing=peers.some(p=>p.syncing);
 const previous=this.n.store.value('runtime/wiki-mesh-memory');
 if(this.enabled()&&this.n.running&&!restored&&!remaining&&!syncing&&this.n.mesh.leader===this.n.id&&topology.online.length>topology.members.length/2&&(!previous||JSON.stringify(previous.topology.members)!==JSON.stringify(topology.members)||JSON.stringify(previous.topology.priorities)!==JSON.stringify(topology.priorities)||topology.online.some(id=>!previous.topology.online.includes(id))))this.n.store.put('runtime/wiki-mesh-memory',{leader:this.n.id,topology,at:new Date().toISOString()});
 const count=this.n.store.statement("SELECT COUNT(*) n FROM kv WHERE deleted=0 AND k>='wiki-write-requests/' AND k<'wiki-write-requests0' AND json_extract(json,'$.value.status')='pending'").get().n;return{paused:remaining>0||syncing,remembered_topology:restored,remaining_seconds:remaining,stabilize_seconds:seconds,leader:this.n.mesh.leader,pending:count,reason:remaining?'组网变化，等待稳定':syncing?'等待资料同步完成':''}}
 ready(){return !this.enabled()||!this.status().paused}
 assertReady(){if(!this.ready())throw new WikiDeferred('',this.status().reason)}
 queue(b){const {id:ignoredId,status:ignoredStatus,at:ignoredAt,...payload}=b;const request={...payload,source:b.source||this.n.id},id=/^[a-f0-9]{40}$/.test(b.id||'')?b.id:digest(JSON.stringify(request)).slice(0,40),key='wiki-write-requests/'+id;const old=this.n.store.value(key);if(!old){if(this.status().pending>=64)throw Error('Wiki暂存队列已满，请稍后再试');this.n.store.put(key,{...request,id,status:'pending',at:new Date().toISOString()})}return{id,key,request:old||{...request,id,status:'pending'}}}
 guard(key,value,options){if(!this.enabled())return;if(this.held){this.assertReady();if(this.n.mesh.leader!==this.n.id||this.now()-this.leaseAt>85000)throw Error('Wiki主设备或租约已变化，停止旧主设备提交');return}const old=this.n.store.op(key),q=this.queue({kind:'mutation',key,value,options,expected:old?.clock||''});throw new WikiDeferred(q.id,this.status().reason||'Wiki仅由主设备提交')}
 async write(b){if(this.n.wikiGit?.legacyEnabled())return this.n.wikiGit.write(b);if(!this.enabled()||this.held)return this.n.store.fileWrite(b.path,b.text,b.expected_clock,b.merge_parent_clocks);const old=this.n.store.op('wiki/'+this.n.store.canonicalWikiPath(b.path));return this.submit({kind:'file',body:b,expected:b.expected_clock??old?.clock??''})}
 async submit(b){const q=this.queue(b),s=this.status();if(s.paused)return{queued:true,committed:false,request_id:q.id,reason:s.reason};if(s.leader!==this.n.id){try{const r=await this.n.mesh.command(s.leader,'wiki.write.request',q.request,10000);if(r._wiki_ops)this.n.store.merge(r._wiki_ops);delete r._wiki_ops;return r}catch{return{queued:true,committed:false,request_id:q.id,reason:'等待主设备接收'}}}try{return await this.commit(q.request)}catch(e){if(/多数|租约|主设备|组网/.test(e.message))return{queued:true,committed:false,request_id:q.id,reason:e.message};throw e}}
 async receive(b){if(this.n.wikiGit?.legacyEnabled())throw Error('家庭 Wiki 已切换 Git，请更新终端后提交');if((b.kind==='mutation'&&!b.key?.startsWith('wiki/'))||!['mutation','file'].includes(b.kind)||!b.id||!this.n.mesh.members.has(b.source))throw Error('Wiki写入来源未加入家庭');return this.submit(b)}
 async commit(request){const run=async()=>{const key='wiki-write-requests/'+request.id,latest=this.n.store.value(key,request);if(latest.status==='done')return latest.receipt;if(latest.status==='needs_review')return{error:latest.error,request_id:request.id};this.assertReady();if(this.n.mesh.leader!==this.n.id)return{queued:true,committed:false,request_id:request.id};return this.n.mesh.withLease('wiki-single-writer',async()=>{this.assertReady();if(this.n.mesh.leader!==this.n.id)throw Error('Wiki主设备已变化');const signature=this.signature;this.held=true;this.leaseAt=this.now();try{const target=request.kind==='file'?'wiki/'+this.n.store.canonicalWikiPath(request.body.path):request.key;if((this.n.store.op(target)?.clock||'')!==request.expected)throw Error('资料已更新；暂存修改保留待复核，未覆盖新版本');const seq=this.n.store.lastSeq();const result=request.kind==='file'?this.n.store.fileWrite(request.body.path,request.body.text,request.expected,request.body.merge_parent_clocks):this.n.store.put(request.key,request.value,{...request.options,base_clock:request.expected});if(signature!==this.signature)throw Error('组网已变化');const receipt={...result,committed:true,request_id:request.id};this.n.store.put(key,{id:request.id,source:request.source,status:'done',receipt,at:new Date().toISOString()});this.rememberLinked();return{...receipt,_wiki_ops:this.n.store.page(seq,128).ops}}catch(e){if(!e.wikiDeferred)this.n.store.put(key,{...request,status:'needs_review',error:e.message});throw e}finally{this.held=false}})};const task=this.serial.then(run,run);this.serial=task.catch(()=>{});return task}
 async maintenance(work){
  if(!this.enabled())return work();
  const run=async()=>{
   if(!this.ready()||this.n.mesh.leader!==this.n.id||this.status().pending)return;
   return this.n.mesh.withLease('wiki-single-writer',async()=>{this.assertReady();if(this.n.mesh.leader!==this.n.id)return;this.held=true;this.leaseAt=this.now();try{return await work()}finally{this.held=false}});
  };
  const task=this.serial.then(run,run);this.serial=task.catch(()=>{});return task;
 }
 async tick(){if(this.busy||!this.enabled()||!this.ready()||this.n.mesh.leader!==this.n.id||this.n.store.value('config/model_runtime',{}).paused)return;this.busy=true;try{const rows=this.n.store.statement("SELECT json FROM kv WHERE deleted=0 AND k>='wiki-write-requests/' AND k<'wiki-write-requests0' AND json_extract(json,'$.value.status')='pending' ORDER BY clock LIMIT 4").all();for(const row of rows)try{
 const request=JSON.parse(row.json).value;
 if(this.n.wikiGit?.legacyEnabled())this.n.store.put('wiki-write-requests/'+request.id,{...request,status:'needs_review',error:'旧版修改已保留，请从当前 Git 版本复核'});
 else await this.commit(request);
}catch{} }finally{this.busy=false}}
}
