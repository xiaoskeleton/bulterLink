import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import{HomeNode}from'../src/node.mjs';import{readWikiMany}from'../src/wiki-read-many.mjs';
import {ExternalFeed} from '../src/inputs.mjs';
import {estimateModelTokens} from '../src/model-limits.mjs';
const make=()=>new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/archive199-')),secret:'synthetic-archive-efficiency199-isolated-family'});
const calls=(...items)=>({choices:[{message:{role:'assistant',tool_calls:items.map(([name,args],i)=>({id:'tool-'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}))}}]});
test('archive history reads preserve pagination and source keys without raw video payloads',async()=>{
 const n=make();n.running=true;
 try{
  const prefix='events/fixture-large/';
  for(let i=0;i<8;i++)n.store.put(prefix+i,{kind:'video_observation',at:'2026-11-15T10:00:00Z',camera:'fixture',
   analysis:{summary:'玩具被放回柜子',changes:['玩具被放回柜子']},frames:[{jpeg:'a'.repeat(150000)}]});
  const context={archiveBatch:{},archiveReadTokens:18000};
  const page=await n.agent.tool(context,'read_events',{prefix,limit:100});
  assert.equal(page.view,'evidence_excerpt');
  assert.equal(page.records.length,6);
  assert.equal(page.records[0].key,prefix+'0');
  assert(page.records[0].value.text.includes('玩具'));
  assert.equal(page.has_more,true);
  assert(estimateModelTokens(page,'archive')<2000);
  const next=await n.agent.tool(context,'read_events',{prefix,cursor:page.cursor,limit:100});
  assert.deepEqual(next.records.map(event=>event.key),[prefix+'6',prefix+'7']);
  assert.equal(next.has_more,false);
  assert.equal((await n.agent.tool({archiveBatch:{},archiveReadTokens:100},'read_events',{prefix})).context_limited,true);
  const original=await n.agent.tool({},'read_events',{prefix,limit:1});
  assert.equal(original.records[0].value.frames[0].jpeg.length,150000);
 }finally{n.running=false;n.store.close()}
});
test('event archive cannot surface historical keys outside the submission scope',async()=>{
 const n=make();n.running=true;
 try{
  const [older,current]=observations(n);
  const source_key=current.key;
  const context={archiveBatch:{sources:[{source_key}]},archiveReadTokens:18000};
  const request={from:'2026-01-01T00:00:00Z',limit:6,local_only:true};
  const unscoped=await n.agent.tool({},'query_household_events',request);
  assert(unscoped.records.some(row=>row.source_key===older.key));
  const scoped=await n.agent.tool(context,'query_household_events',request);
  assert.deepEqual(scoped.records.map(row=>row.source_key),[current.key]);
  assert.equal(scoped.has_more,false);
  const raw=await n.agent.tool(context,'read_events',{prefix:'events/'});
  assert.deepEqual(raw.records.map(row=>row.key),[current.key]);
  assert.deepEqual((await n.agent.tool(context,'query_household_events',{event_id:older.key})).records,[]);
  await assert.rejects(n.agent.tool(context,'read_event_evidence',{event_key:older.key}),/本批事件/);
  assert.deepEqual((await n.agent.tool({archiveBatch:{sources:[]}},'query_household_events',request)).records,[]);
 }finally{n.running=false;n.store.close()}
});
test('object archive reads the local event index and excludes raw-log keyword matches',async()=>{
 const n=make();
 try{
  const indexed=n.record('life_activity',{subject:'甲',room:'测试房间',phase:'instant',activity_label:'阅读'});
  n.record('vision_references',{text:'测试房间'});
  n.mesh.live=()=>assert.fail('archive evidence should already be synchronized locally');
  const ctx={archiveBatch:{object_review:{}},archiveReadTokens:18000};
  const page=await n.agent.tool(ctx,'read_events',{query:'测试房间'});
  assert.deepEqual(page.records.map(row=>row.key),[indexed.key]);
  assert.equal(page.has_more,false);
  const events=await n.agent.tool(ctx,'query_household_events',{room:'测试房间'});
  assert.deepEqual(events.records.map(row=>row.source_key),[indexed.key]);
 }finally{n.running=false;n.store.close()}
});
test('short recoveries fold repeated input outages into one incident',()=>{
 const records=[];
 const feed=Object.assign(Object.create(ExternalFeed.prototype),{
  id:'fixture-camera',config:{},createdAt:0,n:{record:(...row)=>records.push(row),emit(){}}
 });
 feed.networkPacket(1000);
 feed.checkNetworkOutage(32000);
 feed.networkPacket(35000);
 feed.checkNetworkOutage(67000);
 assert.equal(records.length,1);
 assert(!feed.networkOnline(67000));
 for(let at=70000;at<=160000;at+=5000)feed.networkPacket(at);
 feed.checkNetworkOutage(192000);
 assert.equal(records.length,2);
});
test('an optional external feed goes offline and recovers without writing an error event',()=>{
 const records=[];
 const feed=Object.assign(Object.create(ExternalFeed.prototype),{
  id:'optional-camera',config:{reportDisconnects:false},createdAt:0,n:{record:(...row)=>records.push(row),emit(){}}
 });
 feed.networkPacket(1000);
 feed.checkNetworkOutage(32000);
 assert.equal(feed.networkOnline(32000),false);
 assert(feed.outageError);
 feed.networkPacket(33000);
 assert.equal(feed.networkOnline(33000),true);
 assert.equal(feed.outageError,'');
 assert.deepEqual(records,[]);
});
test('full archive request that exceeds context is withheld and the journal remains pending',async()=>{
 const n=make();n.running=true;
 try{
  n.store.configure('archive',{contextWindowTokens:4096,reserveTokens:2048,batchInputTokens:512});
  n.record('transcript',{text:'合成观察'});
  n.models.run=async()=>assert.fail('oversized request reached the model');
  await assert.rejects(n.agent.archive(),/归档请求超过上下文窗口/);
  assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,1);
 }finally{n.running=false;n.store.close()}
});
test('batch reading is on demand, bounded and carries versions; unread docs are explicit',async()=>{let reads=0;const r=await readWikiMany(['人物/甲.md','房间/书房.md','房间/卧室.md'],async p=>{reads++;return{path:p,text:'字'.repeat(20000),clock:'version',exists:true}});assert.equal(reads,2);assert.equal(r.documents[0].text.length,20000);assert.equal(r.documents[1].text.length,16000);assert(r.documents[1].truncated);assert.equal(r.documents[1].clock,'version');assert(r.documents[2].not_loaded);await assert.rejects(readWikiMany(Array(9).fill('a'),()=>{}));});
const summary=(keys,body='晚饭后常在书房阅读')=>({kind:'household',entity_id:'family',type:'summary',title:'晚饭后的阅读习惯',body,evidence:[keys].flat()});
function observations(node){return [2,0].map(day=>node.record('life_activity',{at:new Date(Date.now()-day*86400000).toISOString(),phase:'instant',subject:'住户',activity_label:'阅读',activity_context:'晚饭后在书房阅读'}));}
test('archive submission rejects unadvertised reads and collects all evidence for the last step',async()=>{
 const n=make();n.running=true;
 try{
  const events=observations(n);
  let rounds=0,reads=0;
  const original=n.agent.callTool.bind(n.agent);
  n.agent.callTool=(ctx,name,...args)=>{
   if(name==='read_events')reads++;
   return original(ctx,name,...args);
  };
  n.models.run=async(_,b)=>{
   if(++rounds<=22)return calls(['read_events',{prefix:'events/',limit:2}]);
   assert.deepEqual(b.request.tools.map(t=>t.function.name),['finish_archive']);
   assert.deepEqual(b._agentTools.map(t=>t.function.name),['finish_archive']);
   assert.equal(b.request.tool_choice.function.name,'finish_archive');
   if(rounds<=24){
    const reply=await b._agentTool('read_events',{},'unadvertised');
    assert(reply.error);
    return calls(['read_events',{prefix:'events/',limit:1}]);
   }
   assert(b.request.messages.some(message=>message.role==='system'&&message.content.includes('第 25 轮')));
   assert(!b.request.messages.some(message=>message.role==='assistant'));
   const evidence=JSON.parse(b.request.messages.at(-1).content).already_read_evidence;
   assert.deepEqual(evidence.map(entry=>entry.receipt.key).sort(),events.map(event=>event.key).sort());
   return calls(['finish_archive',{no_changes:true}]);
  };
  assert.equal((await n.agent.archive({maxBatches:1})).batches,1);
  assert.equal(rounds,25);
  assert.equal(reads,22);
 }finally{n.running=false;n.store.close()}
});
test('reads only the requested entity and commits source-backed archive records',async()=>{
 const n=make();n.running=true;let step=0;
 try{
  n.knowledge.importDocument('家庭认识/家庭概况.md','原有摘要');
  const events=observations(n);
  n.models.run=async(_,b)=>{
   const prompt=JSON.parse(b.request.messages.find(m=>m.role==='user').content);
   assert(!prompt.wiki_index&&!prompt.home_brief&&!prompt.devices);
   assert(!b.request.tools.some(t=>['wiki_shell','write_file'].includes(t.function.name)));
   if(++step===1)return calls(['read_entity_profile',{kind:'household'}]);
   assert(b.request.messages.some(m=>m.role==='tool'&&m.content.includes('原有摘要')));
   return calls(['finish_archive',{no_changes:false,records:[summary(events.map(event=>event.key))]}]);
  };
  assert.equal((await n.agent.archive()).batches,1);
  assert.equal(step,2);
  assert.equal(n.knowledge.read().records.length,2);
  assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,0);
 }finally{n.running=false;n.store.close()}
});
test('invalid evidence leaves events pending and the model can correct its submission',async()=>{
 const n=make();n.running=true;let step=0;
 try{
  const events=observations(n);
  n.models.run=async(_,b)=>{
   if(++step===1)return calls(['finish_archive',{no_changes:false,records:[summary('events/invented')]}]);
   assert(b.request.messages.some(m=>m.role==='tool'&&m.content.includes('本批事件键')));
   assert.equal(n.knowledge.read().records.length,0);
   assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,2);
   return calls(['finish_archive',{no_changes:false,records:[summary(events.map(event=>event.key))]}]);
  };
  await n.agent.archive();assert.equal(step,2);assert.equal(n.knowledge.read().records.length,1);
  const feedback=Object.values(n.store.prefix('events/')).find(event=>event.kind==='archive_validation_feedback');
  assert.match(feedback?.reason??'',/本批事件键/);
  assert.deepEqual(n.store.errorQuery().records,[]);
 }finally{n.running=false;n.store.close()}
});
test('normal shutdown is excluded from error paging, details and unread totals',()=>{
 const n=make();
 try{
  n.store.put('events/real',{kind:'archive_error',error:'模型未能完成归档'});
  n.store.put('events/stopped',{kind:'archive_error',error:'管家已停止'});
  n.store.put('events/queued',{kind:'voice_error',receipt:{error:'管家已停止，输入原文已保留'}});
  n.store.put('events/later',{kind:'archive_error',reason:'管家已停止'});
  assert.deepEqual(n.store.errorQuery({limit:1}).records.map(row=>row.key),['events/real']);
  assert.equal(n.store.errorQuery({limit:1}).has_more,false);
  assert.equal(n.store.errorUnread().unread,1);
  assert.throws(()=>n.store.errorDetail('events/stopped'),/异常记录不存在/);
  assert.equal(n.store.errorDetail('events/real').message,'模型未能完成归档');
  assert.equal(n.store.errorUnread(true).unread,0);
  assert.equal(n.store.value('events/stopped').error,'管家已停止');
 }finally{n.store.close()}
});
test('an offline Xiaomi RTSP stream is excluded from errors and unread totals',()=>{
 const n=make();
 try{
  const source='xiaomi-camera-fixture';
  n.store.put('events/camera-offline',{kind:'input_error',input_device:source,error:'method DESCRIBE failed: 404 (Not Found)'});
  n.store.put('events/camera-auth',{kind:'input_error',input_device:source,error:'Mi Home HTTP 401'});
  n.store.put('events/unrelated',{kind:'input_error',input_device:'another-source',error:'method DESCRIBE failed: 404 (Not Found)'});
  assert.deepEqual(n.store.errorQuery().records.map(row=>row.key),['events/unrelated','events/camera-auth']);
  assert.equal(n.store.errorUnread().unread,2);
  assert.throws(()=>n.store.errorDetail('events/camera-offline'));
  assert.ok(n.store.value('events/camera-offline'));
 }finally{n.store.close()}
});
test('exact errors collapse across pages and retain the latest detail',()=>{
 const n=make();
 try{
  const error={kind:'video_error',camera:'study',error:'same camera error'};
  n.store.put('events/first',{...error,timestamp:'2026-11-01T01:00:00Z'});
  n.store.put('events/other-camera',{...error,camera:'kitchen'});
  n.store.put('events/other-code',{...error,error_code:500});
  n.store.put('events/latest',{...error,timestamp:'2026-11-01T02:00:00Z',call_id:'latest-call'});
  const one=n.store.errorQuery({limit:1,grouped:true});
  assert.deepEqual(one.records.map(row=>[row.key,row.occurrences]),[['events/latest',2]]);
  assert.equal(n.store.errorDetail(one.records[0].key).call_id,'latest-call');
  const two=n.store.errorQuery({limit:1,grouped:true,before:one.before});
  const three=n.store.errorQuery({limit:1,grouped:true,before:two.before});
  assert.deepEqual([...two.records,...three.records].map(row=>[row.key,row.occurrences]),
   [['events/other-code',1],['events/other-camera',1]]);
  assert.equal(three.has_more,false);
  assert.equal(n.store.errorQuery().records.length,4);
  assert.equal(n.store.errorUnread().unread,4);
 }finally{n.store.close()}
});
test('database commit resumes a saved plan without rerunning the model',async()=>{
 const n=make();n.running=true;let modelCalls=0;
 try{
  const events=observations(n);
  n.models.run=async()=>{modelCalls++;return calls(['finish_archive',{no_changes:false,records:[summary(events.map(event=>event.key))]}])};
  const apply=n.knowledge.apply.bind(n.knowledge);n.knowledge.apply=()=>{throw Error('临时提交中断')};
  await assert.rejects(n.agent.archive(),/临时提交中断/);
  assert(n.store.value('runtime/archive-commit'));
  n.knowledge.apply=apply;
  assert.equal((await n.agent.archive({resumeOnly:true})).events,2);
  assert.equal(modelCalls,1);assert.equal(n.knowledge.read().records.length,1);
 }finally{n.running=false;n.store.close()}
});
test('past observations strengthen a later conclusion without reopening processed events',async()=>{
 const n=make();n.running=true;
 const id='resident-fixture';
 try{
  const record=days=>n.record('life_activity',{at:new Date(Date.now()-days*86400000).toISOString(),
   phase:'instant',subject:'住户',member_id:id,verified_member:true,activity_label:'阅读',activity_context:'晚饭后在书房阅读'});
  const earlier=record(2);
  n.models.run=async()=>calls(['finish_archive',{no_changes:true}]);
  assert.equal((await n.agent.archive()).events,1);
  assert.equal(n.knowledge.read({kind:'person',id}).records.length,0);
  const current=record(0);
  let rounds=0;
  n.models.run=async(_,b)=>{
   if(rounds++===0){
    assert(b.request.messages.some(m=>m.role==='user'&&m.content.includes('related_history')&&!m.content.includes(earlier.key)));
    return calls(['read_context',{category:'archive_history'}]);
   }
   assert(b.request.messages.some(m=>m.role==='tool'&&m.content.includes(earlier.key)));
   return calls(['finish_archive',{records:[{...summary([earlier.key,current.key]),kind:'person',entity_id:id,type:'habit'}]}]);
  };
  assert.equal((await n.agent.archive()).events,1);
  assert.equal(n.knowledge.read({kind:'person',id}).records[0].maturity,'conclusion');
  assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,0);
 }finally{n.running=false;n.store.close()}
});
test('a backlog respects the scheduled batch budget and leaves the next batch pending',async()=>{
 const n=make();n.running=true;let modelCalls=0;
 try{
  n.store.configure('archive',{batchInputTokens:512,maxBatchesPerRun:1});
  for(let i=0;i<3;i++)n.record('transcript',{text:'有独立内容的合成事件'+i+'细节'.repeat(260)});
  n.models.run=async()=>{modelCalls++;return calls(['finish_archive',{no_changes:true}])};
  const first=await n.agent.archive();
  assert.equal(first.batches,1);
  assert.equal(modelCalls,1);
  assert(n.store.eventDb.pending(n.store.lastSeq()).length>0);
 }finally{n.running=false;n.store.close()}
});


test('multi-item merges queue archive work without new events and preserve delete across replicas',async()=>{
 const n=make(),peer=make();n.running=true;
 try{
  const objects=['a','b','c'].map((c,i)=>{
   const id='scene/object/'+c+'/'+c.repeat(24);
   n.store.put('scene/object-index/'+c,{[id]:i+1});
   n.store.put('scene/object-media/'+c.repeat(24)+'/ref',{key:id});
   n.store.put(id,{camera:c,name:'杯子',track_id:c.repeat(24),images:[{jpeg:c,angle:['front','side','top'][i],quality:.8,at_ms:i+1}]});
   return id;
  });
  n.store.put('people/reader/profile',{name:'测试成员'});
  const scene=n.timeline.sceneKnowledge;
  assert.equal(scene.mergeObjects(objects).organization_pending,true);
  assert.equal(scene.objectList().items.length,1);
  assert.equal(scene.objectList().items[0].organization_pending,true);
  const candidate=scene.pendingObjectOrganization();
  assert.equal(candidate.photos.length,3);
  const side=candidate.photos.find(row=>row.angle==='side').id;
  let modelCalls=0;
  n.models.run=async(_,b)=>{
   modelCalls++;
   const prompt=JSON.parse(b.request.messages.find(m=>m.role==='user').content);
   assert.match(JSON.stringify(prompt),/整理这组住户已合并的物品/);
   const finish=b.request.tools.find(t=>t.function.name==='finish_archive').function.parameters.properties;
   assert.deepEqual(Object.keys(finish).sort(),['no_changes','object_organization','summary']);
   return calls(['finish_archive',{no_changes:false,object_organization:{summary:'带把手的杯子。',image_ids:[side]}}]);
  };
  assert.equal((await n.agent.archive()).batches,1);
  assert.equal(modelCalls,1);
  assert.equal(scene.objectList().items[0].jpeg,'b');
  assert.equal(scene.objectList().items[0].organization_pending,false);
  assert.deepEqual(scene.objectDetail(objects[2]).images.map(image=>image.jpeg),['b']);
  assert.equal(scene.objectProfile(objects[2]).records.length,0);
  assert.equal(scene.pendingObjectOrganization(),null);
  const resultKey=candidate.key.replace('object-merge/','object-organized/');
  peer.store.merge([...objects,...['a','b','c'].map(c=>'scene/object-index/'+c),candidate.key,resultKey].map(key=>n.store.op(key)));
  assert.equal(peer.timeline.sceneKnowledge.objectList().items[0].jpeg,'b');
  scene.deleteObject(objects[1]);
  assert.equal(scene.objectList().items.length,0);
  assert.throws(()=>scene.objectDetail(objects[0]),/已删除/);
  peer.store.merge(Object.keys(n.store.prefix('scene/object-hidden/')).map(key=>n.store.op(key)));
  assert.equal(peer.timeline.sceneKnowledge.objectList().total,0);
 }finally{n.running=false;n.store.close();peer.store.close()}
});

test('archive reviews new same-room object cards and commits only model-selected merges',async()=>{
 const n=make();n.running=true;
 try{
  const scene=n.timeline.sceneKnowledge,camera='desk',ids=Array.from({length:13},(_,i)=>'scene/object/'+camera+'/'+i.toString(16).padStart(24,'0'));
  const catalog={};
  for(const [i,id] of ids.entries()){
   const row={camera,name:i?'智能手机':'手机',room_id:'study',position:'书桌',images:[]};
   n.store.put(id,row);catalog[id]=i+1;
  }
  n.store.put('scene/object-index/'+camera,catalog);
  const review=scene.objectDuplicateBatch();
  assert.deepEqual(new Set(review.new_ids),new Set(ids));
  assert.throws(()=>scene.objectDuplicatePlan(review,[{ids:[ids[0],'unoffered'],evidence:'fixture'}]));
  const groups=Array.from({length:6},(_,i)=>({ids:ids.slice(i*2,i*2+2),evidence:'同一段拿放证据'}));
  let rounds=0;
  n.models.run=async(_,b)=>{
   const request=b.request;
   rounds++;
   if(rounds<=22)return calls(['read_archive_object',{ids:ids.slice(0,2)}]);
   assert.deepEqual(request.tools.map(tool=>tool.function.name),['finish_archive']);
   assert.deepEqual(Object.keys(request.tools[0].function.parameters.properties).sort(),
    ['no_changes','object_corrections','object_merges','summary']);
   const proposed=rounds===23?[...groups,{ids:ids.slice(0,2),evidence:'编号重叠'}]:groups;
   return calls(['finish_archive',{object_merges:proposed}]);
  };
  assert.equal((await n.agent.archive({maxBatches:1})).batches,1);
  assert.equal(rounds,24);
  assert.equal(scene.objectList({include_images:false}).total,7);
  assert.equal(scene.objectDuplicateBatch(),null);
  assert(scene.pendingObjectOrganization());
 }finally{n.running=false;n.store.close()}
});

test('archive ignores unrelated fields but still validates evidence and requires a completion decision',async()=>{
 const n=make();n.running=true;let step=0;
 try{
  const [first,second]=observations(n);
  n.models.run=async(_,b)=>{
   assert(!b.request.tools.some(t=>['wiki_shell','write_file'].includes(t.function.name)));
   const finish=b.request.tools.find(t=>t.function.name==='finish_archive').function.parameters.properties;
   assert.deepEqual(Object.keys(finish).sort(),['no_changes','records','relationships','summary']);
   if(step++===0)return calls(['finish_archive',{no_changes:false,updates:[{path:'old.md'},{path:'old.md'}]}]);
   if(step===2)assert(b.request.messages.some(m=>m.role==='tool'&&m.content.includes('空批次')));
   if(step===2)return calls(['finish_archive',{no_changes:false,records:[summary(first.key,'某天晚饭后阅读')]}]);
   assert(b.request.messages.some(m=>m.role==='tool'&&m.content.includes('两天')));
   return calls(['finish_archive',{no_changes:false,records:[{...summary([first.key,second.key]),type:'habit'}],
    object_merges:[],object_corrections:[{id:'outside-batch',action:'remove'}],updates:[{path:'old.md'}]}]);
  };
  const result=await n.agent.archive();
  assert.equal(result.events,2);
  const [record]=n.knowledge.read({origin:'archive'}).records;
  assert.equal(record.body,'晚饭后常在书房阅读');
  assert.deepEqual(record.evidence,[first.key,second.key]);
  assert.equal(n.store.eventDb.pending(n.store.lastSeq()).length,0);
 }finally{n.running=false;n.store.close()}
});
