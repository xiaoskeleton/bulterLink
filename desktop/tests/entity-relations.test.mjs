import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {HomeNode} from '../src/node.mjs';
const make=()=>new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/relations-')),secret:'synthetic-household-relations-fixture'});
const person={kind:'person',id:'resident',name:'测试住户'};
const object={kind:'object',id:'9'.repeat(24),name:'手机'};
const room={kind:'room',id:'study',name:'书房'};
const when=Date.parse('2026-11-12T10:00:00Z');
const key='scene/object-events/'+object.id+'/fixture';
test('one interaction links person, object, room and terminal, and relationship edits synchronize',async()=>{
 const a=make(),b=make();
 try{
  a.store.put('people/'+person.id+'/profile',person);
  a.store.put('rooms/'+room.id,room);a.store.put('room-assignments/'+a.id,{room_id:room.id});
  a.store.put(key,{track_id:object.id,name:object.name,member_id:person.id,at_ms:when,camera:a.id,
   room:room.name,action:'pickup',position:'从桌面拿起',event_key:'events/source'});
  const filters=[person,object,room,{kind:'terminal',id:a.id}];
  const event=a.store.eventDb.query({entities:filters,kind:'object_interaction'}).records[0];
  assert.equal(event.action,'pickup');
  assert.equal(event.evidence.event_key,'events/source');
  assert.equal(event.entities.find(e=>e.kind==='object').id,object.id);
  assert.equal(a.store.eventDb.query({entities:[person,{...object,id:'different'}]}).records.length,0);
  assert.equal(a.store.eventDb.relations.objectUse(person.id,'手机').interactions.length,1);
  const saved=await a.domain.route('relations.save',{from:person,to:object,name:'使用过',description:'从书桌拿起手机',evidence:[key],status:'inferred'});
  b.store.merge(a.store.page(0,128).ops);
  const [summary]=(await b.domain.route('relations.list',{entities:[person,object]})).relations;
  assert.equal(summary.id,saved.id);assert.equal(summary.description,undefined);
  assert.deepEqual((await b.domain.route('relations.get',{id:saved.id})).evidence,[key]);
  await b.domain.route('relations.save',{...saved,status:'confirmed'});
  assert.equal((await b.domain.route('relations.get',{id:saved.id})).status,'confirmed');
  await b.domain.route('relations.delete',{id:saved.id});
  assert.equal((await b.domain.route('relations.list',{entities:[person,object]})).relations.length,0);
 }finally{a.store.close();b.store.close()}
});
test('archive persists inferred relationships only when both endpoints appear in its cited events',async()=>{
 const n=make();n.running=true;
 try{
  n.store.put(key,{track_id:object.id,name:object.name,member_id:person.id,at_ms:when,camera:n.id,action:'use',event_key:'events/source'});
  const relation={from:person,to:object,name:'使用过',description:'有直接使用证据',evidence:[key]};
  assert.throws(()=>n.store.eventDb.relations.plan({...relation,to:{...object,id:'wrong'}},'archive',new Set([key])),/两端/);
  n.models.run=async()=>({choices:[{message:{role:'assistant',tool_calls:[{id:'finish',type:'function',function:{name:'finish_archive',arguments:JSON.stringify({no_changes:false,relationships:[relation]})}}]}}]});
  const archived=await n.agent.archive({maxBatches:1});
  assert.equal(archived.events,1);
  const [row]=(await n.domain.route('relations.list',{entities:[person,object]})).relations;
  assert.equal(row.status,'inferred');assert.equal(row.source,'archive');
 }finally{n.running=false;n.store.close()}
});

test('archive rolls selected historical observations into a relation without reprocessing them',async()=>{
 const n=make();n.running=true;
 const past=key+'-past',current=key+'-current',outside=key+'-outside';
 const relation={from:person,to:object,name:'常用',description:'在不同日期多次直接使用',core_targets:['to'],evidence:[past,current]};
 const receipt=args=>({choices:[{message:{role:'assistant',tool_calls:[{id:'finish',type:'function',function:{name:'finish_archive',arguments:JSON.stringify(args)}}]}}]});
 const save=(ref,age)=>n.store.put(ref,{track_id:object.id,name:object.name,member_id:person.id,at_ms:Date.now()-age*86400000,
  camera:n.id,action:'use',event_key:'events/source'});
 try{
  save(past,2);
  n.models.run=async()=>receipt({no_changes:true});
  assert.equal((await n.agent.archive({maxBatches:1})).events,1);
  save(current,0);
  n.models.run=async(_,b)=>{
   const input=JSON.parse(b.request.messages.find(m=>m.role==='user').content).request;
   assert(input.includes('archive_history')&&!input.includes(past));
   const history=b.request.messages.find(m=>m.role==='tool');
   if(!history)return {choices:[{message:{role:'assistant',tool_calls:[{id:'history',type:'function',function:{name:'read_context',arguments:'{"category":"archive_history"}'}}]}}]};
   assert(history.content.includes(past));
   return receipt({relationships:[relation]});
  };
  assert.equal((await n.agent.archive({maxBatches:1})).events,1);
  const [row]=n.store.eventDb.relations.list({entities:[person,object]}).relations;
  assert.deepEqual(n.store.eventDb.relations.get(row.id).evidence,[past,current]);
  assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,0);

  save(outside,4);
  const ctx={mode:'archive',archiveBatch:{sources:[{source_key:current}],profile_evidence:[{source_key:past}]}};
  const page=await n.agent.tool(ctx,'query_household_events',{entities:[person,object]});
  assert.deepEqual(page.records.map(row=>row.source_key),[current,past]);
  await assert.rejects(n.agent.tool(ctx,'finish_archive',{relationships:[{...relation,evidence:[current,outside]}]}),/relationships\[0\] evidence\[1\] 未进入本轮/);
  await assert.rejects(n.agent.tool(ctx,'finish_archive',{relationships:[{...relation,to:{...object,id:'other'}}]}),/两端/);
 }finally{n.running=false;n.store.close()}
});

test('only confirmed critical relations appear in each entity’s core fields',async()=>{
 const n=make();
 try{
  const other={kind:'person',id:'partner',name:'伴侣'};
  n.store.put('people/'+person.id+'/profile',person);
  n.store.put('people/'+other.id+'/profile',{...other,name:'更新后的称呼'});
  const marriage=await n.domain.route('relations.save',{from:person,to:other,name:'夫妻',description:'住户确认',status:'inferred'});
  assert.deepEqual(await n.domain.route('relations.core',person),{});
  await n.domain.route('relations.save',{...marriage,status:'confirmed'});
  await n.domain.route('relations.save',{from:person,to:object,name:'持有者',description:'住户确认'});
  assert.deepEqual((await n.domain.route('relations.core',person)).spouses.map(p=>p.name),['更新后的称呼']);
  assert.deepEqual((await n.domain.route('relations.core',other)).spouses.map(p=>p.name),[person.name]);
  assert.deepEqual((await n.domain.route('relations.core',object)).holders.map(p=>p.name),[person.name]);
  assert.equal((await n.knowledge.lookup({kind:'person',id:person.id})).core.holders,undefined);
  assert.equal((await n.knowledge.lookup({kind:'person',id:person.id})).core.spouses[0].id,other.id);
  await n.domain.route('relations.delete',{id:marriage.id});
  assert.deepEqual(await n.domain.route('relations.core',other),{});
 }finally{n.store.close()}
});

test('free-form relations can enter either endpoint core without flattening direction',async()=>{
 const n=make();
 try{
  const child={kind:'person',id:'child',name:'家人'};
  const parent=await n.domain.route('relations.save',{from:person,to:child,name:'父子',description:'住户确认的父子关系',core_targets:['to']});
  assert.deepEqual(await n.domain.route('relations.core',person),{});
  const core=await n.domain.route('relations.core',child);
  assert.deepEqual(core.key_relationships.map(r=>[r.relation,r.direction,r.name]),[['父子','incoming',person.name]]);
  const association=await n.domain.route('relations.save',{from:object,to:room,name:'经常一起出现',description:'常在书房见到',status:'inferred',core_targets:['from']});
  assert.equal((await n.domain.route('relations.core',object)).key_relationships[0].relation,'经常一起出现');
  assert.equal((await n.domain.route('relations.get',{id:association.id})).status,'inferred');
  await n.domain.route('relations.save',{...parent,core_targets:['from','to']});
  assert.equal((await n.domain.route('relations.core',person)).key_relationships[0].direction,'outgoing');
 }finally{n.store.close()}
});

test('recognized co-occurring objects attach to their original event without adding archive events',async()=>{
 const n=make(),ref='events/cooccurrence';
 try{
  const {sceneEntityKey}=await import('../src/entity-relations.mjs');
  n.store.put(ref,{kind:'video_observation',at:new Date(when).toISOString(),camera:n.id,
   analysis:{changes:['两件物品被放在书桌'],sightings:[{member_id:person.id,name:person.name,visible:true,confidence:.96}]}});
  const glass={kind:'object',id:'glass',name:'水杯'};
  n.store.put(sceneEntityKey(ref),{event_key:ref,objects:[object,glass]});
  const result=n.store.eventDb.query({entities:[person,object,glass],kind:'scene'});
  assert.equal(result.records[0].source_key,ref);
  assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,1);
 }finally{n.store.close()}
});
