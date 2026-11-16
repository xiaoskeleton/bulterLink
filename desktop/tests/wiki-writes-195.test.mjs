import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import{HomeNode}from'../src/node.mjs';
const make=()=>{const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/wiki-write195-')),secret:'synthetic-wiki-writer-195-at-least32'});n.running=true;n.mesh.joined=true;n.wikiWrites.clock=0;n.wikiWrites.now=()=>n.wikiWrites.clock;n.mesh.withLease=async(key,work)=>{assert.equal(key,'wiki-single-writer');return work()};n.wikiWrites.status();return n};
test('Wiki freezes for five minutes, every topology change restarts the wait, reads and config still work',async()=>{const n=make();try{assert.equal(n.wikiWrites.status().stabilize_seconds,300);const r=await n.domain.route('file.write',{path:'测试.md',text:'保留的修改'});assert(r.queued&&!r.committed);assert(!n.store.fileRead('测试.md').exists);n.wikiWrites.clock=299999;assert(!n.wikiWrites.ready());n.wikiWrites.clock=300000;assert(n.wikiWrites.ready());n.mesh.members.add('peer');n.mesh.peers.set('peer',{id:'peer',url:'http://fixture',seenAt:Date.now(),trusted:true});assert(!n.wikiWrites.ready());n.wikiWrites.clock+=299999;assert(!n.wikiWrites.ready());n.mesh.leader='peer';n.wikiWrites.status();assert.equal(n.wikiWrites.status().remaining_seconds,300);n.store.configure('tts',{speed:1.5});assert.equal(n.store.value('config/tts').speed,1.5);assert.equal(n.store.fileRead('测试.md').text,'')}finally{await n.close()}});
test('non-leaders forward writes; only the stable leased leader creates the Wiki operation',async()=>{const a=make(),b=make();try{for(const n of[a,b]){n.mesh.members=new Set([a.id,b.id]);n.mesh.leader=a.id;const other=n===a?b:a;n.mesh.peers.set(other.id,{id:other.id,url:'http://fixture/'+other.id,seenAt:Date.now(),trusted:true});n.wikiWrites.status();n.wikiWrites.clock+=300000}b.mesh.command=async(id,op,request)=>{assert.equal(id,a.id);assert.equal(op,'wiki.write.request');return a.wikiWrites.receive(request)};const result=await b.domain.route('file.write',{path:'人员/姓名.md',text:'这次修改统一提交'});assert(result.committed);assert.equal(a.store.fileRead('人员/姓名.md').text,'这次修改统一提交');assert.equal(b.store.op('wiki/人员/姓名.md').node,a.id);assert.equal(b.store.fileRead('人员/姓名.md').text,'这次修改统一提交')}finally{await a.close();await b.close()}});
test('direct writers cannot bypass authority; queued changes survive restart and drain without model calls',async()=>{const n=make();try{assert.throws(()=>n.store.fileWrite('测试.md','直接写入'),e=>e.wikiDeferred);assert(!n.store.fileRead('测试.md').exists);assert.equal(n.wikiWrites.status().pending,1);const {WikiWrites}=await import('../src/wiki-writes.mjs');const restarted=new WikiWrites(n);n.wikiWrites=restarted;restarted.clock=0;restarted.now=()=>restarted.clock;restarted.status();restarted.clock=300000;let calls=0;n.models.run=async()=>{calls++;throw Error('must not call models')};await restarted.tick();assert.equal(calls,0);assert.equal(n.store.fileRead('测试.md').text,'直接写入');assert.equal(n.store.op('wiki/测试.md').node,n.id);assert.equal(restarted.status().pending,0)}finally{await n.close()}});
test('a leader change during lease acquisition fences the old writer; pending data remains',async()=>{const n=make();try{n.wikiWrites.clock=300000;n.mesh.withLease=async(key,work)=>{n.mesh.leader='new-leader';return work()};const result=await n.domain.route('file.write',{path:'测试.md',text:'旧主设备的结果'});assert(result.queued&&!result.committed);assert(!n.store.fileRead('测试.md').exists);assert.equal(n.wikiWrites.status().pending,1)}finally{await n.close()}});
test('archive inference waits for the leader; stale queued edits cannot overwrite a newer page',async()=>{const n=make();try{let calls=0;n.models.run=async()=>{calls++};n.record('transcript',{text:'待归档的合成对话'});n.mesh.leader='other-leader';await assert.rejects(n.agent.archive(),e=>e.wikiDeferred);assert.equal(calls,0);n.mesh.leader=n.id;n.wikiWrites.status();const q=await n.domain.route('file.write',{path:'测试.md',text:'旧稿'});n.mesh.joined=false;n.store.fileWrite('测试.md','新稿');n.mesh.joined=true;n.wikiWrites.clock=300000;await n.wikiWrites.tick();assert.equal(n.store.fileRead('测试.md').text,'新稿');assert.equal(n.store.value('wiki-write-requests/'+q.request_id).status,'needs_review')}finally{await n.close()}});

test('the pending drain and scheduled maintenance never acquire the same Wiki lease concurrently',async()=>{
 const n=make();
 try{
  const pending=await n.wikiWrites.write({path:'排队提交.md',text:'等待主设备提交'});
  assert(pending.queued);
  n.wikiWrites.clock=300000;
  let held=false,overlap=false;
  n.mesh.withLease=async(key,work)=>{
   assert.equal(key,'wiki-single-writer');
   if(held){overlap=true;throw Error('未取得家庭多数执行租约')}
   held=true;
   try{await new Promise(resolve=>setTimeout(resolve,25));return await work()}finally{held=false}
  };
  await Promise.all([n.wikiWrites.tick(),n.wikiWrites.maintenance(()=>{})]);
  assert.equal(overlap,false);
  assert.equal(n.wikiWrites.status().pending,0);
  assert.equal(n.store.fileRead('排队提交.md').text,'等待主设备提交');
 }finally{await n.close()}
});

test('restoring the remembered online members reuses the former leader immediately',async()=>{
 const n=make();
 try{
  const peer='synthetic-primary',third='synthetic-third';
  n.mesh.members=new Set([n.id,peer,third]);
  const online=(id,score)=>n.mesh.peers.set(id,{id,url:id+'-new-address',trusted:true,seenAt:Date.now(),resources:{capacity:{score}}});
  online(peer,0);online(third,999999);
  const topology=n.wikiWrites.topology();
  n.store.put('runtime/wiki-mesh-memory',{leader:peer,topology});
  n.mesh.leader=third;n.mesh.elect();
  assert.equal(n.mesh.leader,peer);
  assert.equal(n.wikiWrites.status().remaining_seconds,0);
  n.mesh.peers.delete(peer);
  n.mesh.elect();
  assert.notEqual(n.mesh.leader,peer);
  assert(n.wikiWrites.status().remaining_seconds>0);
  n.wikiWrites.clock+=300000;n.wikiWrites.status();
  assert.equal(n.store.value('runtime/wiki-mesh-memory').leader,peer);
  online(peer,0);
  n.mesh.elect();
  assert.equal(n.mesh.leader,peer);
  assert.equal(n.wikiWrites.status().remaining_seconds,0);
  n.store.configure('mesh',{priorities:{[third]:1}});
  assert.equal(n.wikiWrites.rememberedLeader(),'');
 }finally{await n.close()}
});
