import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import{HomeNode}from'../src/node.mjs';import{archiveBatches}from'../src/archive-batches.mjs';import{estimateTokens}from'../src/event-tokens.mjs';import{archivePack}from'../src/archive-pack.mjs';
const make=()=>new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/events172-')),secret:'synthetic-only-household-secret-172'});
test('request is queryable before model completes; final dialogue remains in database without a Wiki event copy',async()=>{const n=make();n.running=true;try{n.domain.devices=async()=>({devices:[]});n.agent.compress=()=>{};n.models.run=async()=>{assert.equal(n.store.eventDb.query({kind:'command'}).records.length,1);return{choices:[{message:{content:'{"reply":"收到"}'}}]}};await n.agent.run({text:'合成测试请求',text_input:true,speaker:{name:'测试人物',member_id:'fixture'}});const rows=n.store.eventDb.query({limit:20}).records;assert.equal(rows.filter(r=>r.kind==='command').length,1);assert.equal(rows.filter(r=>r.kind==='dialogue_result').length,1);assert.equal(n.store.fileList('raw',true).files.length,0)}finally{n.running=false;n.store.close()}});
const noChange=()=>({choices:[{message:{role:'assistant',tool_calls:[{id:'done',type:'function',function:{name:'finish_archive',arguments:JSON.stringify({no_changes:true})}}]}}]});
function sync(a,b){let cursor=0;while(true){const p=a.store.page(cursor,128);b.store.merge(p.ops);cursor=p.cursor;if(!p.has_more)break}}
test('legacy execution-environment config cannot bypass the model priorities; archive needs a real completion tool',async()=>{const n=make();n.running=true;try{n.store.configure('agents',{archive:{provider:'codex',node:n.id}});n.record('transcript',{text:'合成静音内容，无新家庭事实'});n.agent.codex.run=async()=>{throw Error('obsolete execution route used')};let calls=0;n.models.run=async()=>{calls++;return{choices:[{message:{role:'assistant',tool_calls:[{id:'done',type:'function',function:{name:'finish_archive',arguments:JSON.stringify({no_changes:true})}}]}}]}};const result=await n.agent.archive();assert.equal(calls,1);assert.equal(result.batches,1);assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,0)}finally{n.running=false;n.store.close()}});
test('structured events synchronize idempotently, filter and paginate without daily files or credentials',async()=>{const a=make(),b=make();try{a.store.put('rooms/study',{id:'study',name:'书房'});a.store.put('room-assignments/'+a.id,{room_id:'study'});a.store.put('terminal-labels/'+a.id,{name:'测试终端'});for(let i=0;i<8;i++)a.store.put('dialogue/'+i,{at:'2026-11-10T01:00:0'+i+'+08:00',user:'测试命令'+i,mode:'fast',speaker:{name:'测试人物',member_id:'p'},input_device:a.id});a.record('model_call',{usage:{total_tokens:999},request:{apiKey:'never-index-this-credential'}});sync(a,b);sync(a,b);await Promise.all([a.store.eventDb.start(),b.store.eventDb.start()]);const first=b.store.eventDb.query({person:'p',room:'study',device:a.id,kind:'command',limit:3});assert.equal(first.records.length,3);assert(first.has_more);assert.equal(first.records[0].person,'测试人物');assert.equal(first.records[0].input_device,a.id);const second=b.store.eventDb.query({person:'p',limit:100,before:first.before});assert.equal(second.records.length,5);assert.equal(new Set([...first.records,...second.records].map(e=>e.event_id)).size,8);assert(!JSON.stringify(first).includes('never-index'));assert.equal(a.store.fileList('events',true).files.length,0);a.mesh.live=()=>[{id:b.id}];a.mesh.command=async(id,op,args)=>{assert.equal(op,'events.query');return b.domain.queryEvents(args)};const whole=await a.domain.queryEvents({from:'2026-11-09T00:00:00Z',limit:100});assert.equal(whole.records.length,8);assert.equal(whole.sources.length,2)}finally{a.store.close();b.store.close()}});
test('thousands of system records do not create thousands of archive calls; no-change commits without Wiki writes',async()=>{const n=make();n.running=true;try{for(let i=0;i<6;i++){n.record('transcript',{text:'测试片段'+i});for(let j=0;j<130;j++)n.store.put('runtime/noise/'+i+'/'+j,{technical:true})}let calls=0;n.models.run=async(_,b)=>{calls++;assert(b.request.messages.some(m=>m.role==='user'&&m.content.includes('family_archive_v2')));return noChange()};const before=n.store.fileList('',true).files;const result=await n.agent.archive();assert.equal(result.batches,1);assert.equal(result.events,6);assert.equal(calls,1);assert.deepEqual(n.store.fileList('',true).files,before);assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,0);assert.equal((await n.agent.archive()).batches,0);assert.equal(calls,1)}finally{n.running=false;n.store.close()}});
test('context batches stay in budget, keep provenance and preserve the full database excerpt',async()=>{const n=make();try{for(let i=0;i<10;i++)n.record('transcript',{text:'家庭测试内容'.repeat(120)});await n.store.eventDb.start();const batches=[];for await(const batch of archiveBatches(n.store.eventDb,n.store.lastSeq(),{contextWindowTokens:12000,reserveTokens:2048,batchInputTokens:1400}))batches.push(batch);assert(batches.length>1);assert.equal(batches.flatMap(b=>b.events).length,10);for(const b of batches){assert(b.estimated_tokens<=b.budget);assert(estimateTokens(JSON.stringify(archivePack(b.events)))<=b.budget);assert(b.events.every(e=>e.source_key&&e.id))}assert(n.store.eventDb.query({limit:1}).records[0].text.length>500)}finally{n.store.close()}});
test('failure leaves only uncommitted events pending and synchronized markers prevent repeat work after handoff',async()=>{const a=make(),b=make();a.running=true;try{a.store.configure('archive',{batchInputTokens:1400,contextWindowTokens:12000,reserveTokens:2048});for(let i=0;i<4;i++)a.record('transcript',{text:'家庭重要记录'.repeat(100)});let calls=0;a.models.run=async()=>{if(++calls===2)throw Error('synthetic failure');return noChange()};await assert.rejects(a.agent.archive(),/synthetic failure/);const pending=a.store.eventDb.pending(a.store.lastSeq());assert(pending.length>0&&pending.length<4);sync(a,b);await b.store.eventDb.start();assert.equal(b.store.eventDb.pending(b.store.lastSeq()).length,pending.length);assert.equal(a.store.fileList('archive-input',true).files.length,0)}finally{a.running=false;a.store.close();b.store.close()}});

test('a capped archive run handles structured events ahead of the raw transcript backlog',async()=>{
 const n=make();n.running=true;
 try{
  const at='2026-11-10T01:00:00Z';
  for(let i=0;i<8;i++)n.store.put('events/a-transcript-'+i,{kind:'transcript',text:'背景环境谈话'.repeat(100),at});
  n.store.put('events/z-command',{kind:'command_received',text:'明确家庭请求',at});
  n.store.configure('archive',{targetBatchInputTokens:900,maxBatchesPerRun:1});
  n.models.run=async()=>noChange();
  const result=await n.agent.archive();
  assert.equal(result.batches,1);
  assert.equal(n.store.eventDb.query({kind:'command'}).records.length,1);
  const pending=n.store.eventDb.pending(n.store.lastSeq(),'',100);
  assert.ok(pending.length>0&&pending.every(event=>event.kind==='transcript'));
  assert.equal(n.store.eventDb.query({kind:'transcript'}).records.length,8);
 }finally{n.running=false;n.store.close()}
});

test('legacy scene index repairs the capture time without replacing evidence or progress',async()=>{
 const {EventDatabase}=await import('../src/event-database.mjs');
 const n=make();
 try{
  await n.store.eventDb.start();
  const key='events/scene-time-upgrade',captured='2026-11-11T15:40:22.511Z',analyzed='2026-11-11T15:40:26.795Z';
  const source=n.store.put(key,{kind:'video_observation',at:analyzed,timestamp:analyzed,ended_ms:Date.parse(captured),analysis:{changes:['模拟物品移动']}});
  const projected=n.store.eventDb.query({event_id:key}).records[0];
  assert.equal(projected.at,captured);
  n.store.statement('UPDATE family_events SET at=?,payload=? WHERE k=?').run(analyzed,JSON.stringify({...projected,at:analyzed}),key);
  n.store.put('archive/processed/'+source.id,{source_key:key});
  n.store.setMeta('family-events-v3',false);
  const updated=new EventDatabase(n.store);
  try{
   await updated.start();
   const after=updated.query({event_id:key}).records[0];
   assert.equal(after.at,captured);
   assert.equal(after.id,source.id);
   assert.equal(after.source_clock,source.clock);
   assert.equal(n.store.value(key).at,analyzed);
   assert.equal(n.store.value('archive/processed/'+source.id).source_key,key);
  }finally{updated.close()}
 }finally{n.store.close()}
});

test('transcript captions use source and spoken time, and history can filter identified and unknown speakers',async()=>{
 const n=make();
 try{
  await n.store.eventDb.start();
  const start=Date.parse('2026-11-10T01:00:00Z');
  for(const [key,device,speaker,local] of [
   ['a','camera-a',{member_id:'person-a',name:'甲'},'S01'],
   ['b','camera-a',{},'S02'],
   ['c','camera-b',{member_id:'person-a',name:'甲'},'S01']
  ])n.store.put('events/transcript-'+key,{kind:'transcript',input_device:device,text:key,start_ms:start,end_ms:start+1500,timestamp:'2026-11-10T02:00:00Z',speaker,local_speaker:local});
  n.store.put('events/transcript-noise',{kind:'transcript',input_device:'camera-a',text:'. …… —',start_ms:start,end_ms:start+1000,timestamp:new Date(start).toISOString()});
  const query={kind:'transcript',device:'camera-a',captions:true,from:new Date(start).toISOString(),to:new Date(start+2000).toISOString()};
  const first=n.store.eventDb.query({...query,limit:1});
  assert.equal(first.records[0].caption.speaker_key,'S02');
  assert.equal(first.records[0].caption.speaker,'未知用户');
  assert.equal(n.store.eventDb.query({...query,before:first.before}).records[0].caption.text,'a');
  const [identified]=n.store.eventDb.query({...query,speaker:'person-a'}).records;
  assert.deepEqual(identified.caption,{text:'a',speaker:'甲',speaker_key:'person-a',start_ms:start,end_ms:start+1500});
  assert.equal(n.store.eventDb.query({...query,speaker:'__unknown__'}).records.length,1);
  const {EventDatabase}=await import('../src/event-database.mjs');
  n.store.setMeta('family-events-v5',false);
  n.store.statement("UPDATE family_events SET at=? WHERE k='events/transcript-a'").run('2026-11-10T02:00:00.000Z');
  const upgraded=new EventDatabase(n.store);
  try{await upgraded.start();assert.equal(upgraded.query({...query,speaker:'person-a'}).records.length,1)}finally{upgraded.close()}
 }finally{n.store.close()}
});

test('old event updates use the first description for the same temporary person marker',async()=>{
 const {default:rules}=await import('../../app/src/main/assets/core/mesh-rules.js');
 const n=make();
 try{
  await n.store.eventDb.start();
  const id='test-activity',actor='U0123456789ab',person='[[p:'+actor+']]',start='2026-11-10T12:03:04.000Z';
  const base={id,kind:'life_activity',subject:person,activity_label:'在客厅收拾东西',started_ms:Date.parse(start),camera:n.id};
  n.store.put('events/fixture-start',{...base,phase:'start',at:start,person_refs:{[actor]:{id:actor,label:'穿粉色格子睡衣的女子'}}});
  n.store.put('events/fixture-end',{...base,phase:'end',at:'2026-11-10T12:03:05.000Z'});
  const result=n.store.eventDb.activities({from:start});
  assert.equal(result.records[0].person,person);
  assert.equal(rules.renderVideoPersonText(result.records[0],'person'),'穿粉色格子睡衣的女子');
  assert.equal(n.store.value('events/fixture-end').person_refs,undefined);
  const observed={subject:'[[p:visitor]]',person_refs:{visitor:{id:'visitor',name:'陌生人 2',label:'戴眼镜的男子'}}};
  assert.equal(rules.renderVideoPersonText(observed,'subject',{}),'戴眼镜的男子');
  assert.equal(rules.renderVideoPersonText(observed,'subject',{'people/visitor/profile':{name:'李先生'}}),'李先生');
 }finally{n.store.close()}
});

test('a recorded event inherits importance when the model closes it without a priority',async()=>{
 const {parseAnalysis}=await import('../src/video-analysis.mjs');
 const {activeVideoEvents,applyVideoEvents}=await import('../src/video-event-lifecycle.mjs');
 const n=make(),camera=n.id,at=Date.now(),clip={start:at,end:at+2000,camera,room:'客厅'};
 try{
  n.store.put('people/p1/profile',{id:'p1',name:'家人甲',kind:'person'});
  applyVideoEvents(n,{event_operations:[{action:'create',title:'擦台面',detail:'开始擦台面',
   importance:'low',subject:'家人甲',member_id:'p1'}]},clip,'events/test-start',[]);
  const [event]=activeVideoEvents(n.store,camera,clip.end);
  const next={...clip,start:at+3000,end:at+5000};
  const close=parseAnalysis(JSON.stringify({action:'end',event_id:event.id,detail:'放回抹布',offset_ms:400}));
  applyVideoEvents(n,close,next,'events/test-end',[event]);
  const [end]=Object.values(n.store.prefix('events/household-lifecycle/')).filter(row=>row.phase==='end');
  assert.equal(end.importance,'low');
  assert.equal(end.ended_ms,at+3400);
  assert.equal(n.store.value('life/event-ended/'+event.id).observed_ms,at+3400);
  assert.equal(activeVideoEvents(n.store,camera,next.end).length,0);
 }finally{n.store.close()}
});
