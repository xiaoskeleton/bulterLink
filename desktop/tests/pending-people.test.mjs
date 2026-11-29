import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {HomeNode} from '../src/node.mjs';
import {PendingPeople} from '../src/pending-people.mjs';
import {applyVideoEvents} from '../src/video-event-lifecycle.mjs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const person=(name,box,member_id)=>({kind:'person',name,person_bbox_2d:box,visible:true,confidence:.95,member_id});
const box=[400,180,565,770];
const close=[418,190,584,765];
const make=()=>new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/pending-person-')),secret:'isolated-pending-person-testing-secret'});
const frame=at=>({time_ms:at,jpeg:Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,150)]).toString('base64')});

test('a named bystander cannot take over a continuing event',()=>{
 const camera='nursery',event={id:'feeding',camera,member_id:'caregiver'};
 const analysis={sightings:[person('奶奶',box,'caregiver'),person('身份未确认人员',close,'bystander')],
  event_operations:[{action:'update',event_id:event.id,member_id:'caregiver',
   detail:'奶奶继续喂奶，一名穿灰色衣服的人站在旁边。'}]};
 const {anchors}=rules.videoEventActorAnchors(analysis,[event],camera,{caregiver:'奶奶'});
 assert.equal(analysis.sightings[0].member_id,'caregiver');
 rules.restoreVideoEventActors(analysis,anchors);
 rules.attachVideoObservationPerson(analysis,1,{id:'bystander',member_id:'bystander',label:'身份未确认人员'});
 const op=analysis.event_operations[0];
 assert.equal(op.member_id,'caregiver');
 assert.equal(op.detail,'[[p:caregiver]]继续喂奶，一名穿灰色衣服的人站在旁边。');
 assert.equal(rules.videoPendingEventMatch({...op,subject:'身份未确认人员'},'','U1',['身份未确认人员'],['feeding'],false),false);
 assert.equal(rules.videoPendingEventMatch(op,'U1','U1',[],[],false),true);
 const change={event_operations:[{action:'update',event_id:event.id,person_changed:true,member_id:'new-caregiver'}]};
 const changed=rules.videoEventActorAnchors(change,[event],camera,{caregiver:'奶奶'});
 assert.deepEqual(changed.anchors,{});
 rules.restoreVideoEventActors(change,anchors);
 assert.equal(change.event_operations[0].member_id,'new-caregiver');
 assert.deepEqual(rules.videoEventActorAnchors(analysis,[event],'another-camera',{caregiver:'奶奶'}).anchors,{});
});

test('synced pending history survives a restart and resolves across camera positions',async()=>{
 const n=make(),peer=make(),at=Date.now(),camera=n.id;
 const pending=new PendingPeople(n,camera);
 const op={action:'create',importance:'low',title:'阅读',subject:'沙发旁的人',detail:'正在阅读',offset_ms:0};
 const analysis={sightings:[{...person(op.subject,box),view_angle:'side',frame_no:1,frame_offset_ms:0}],event_operations:[op]};
 try{
  pending.advance(analysis,at,1);
  assert.equal(Object.values(n.store.prefix('people/')).length,0);
  const observation=n.record('video_observation',{at:new Date(at).toISOString(),analysis,camera});
  pending.rememberObservation(observation.key);
  applyVideoEvents(n,analysis,{camera,start:at-100,end:at,room:'客厅'},observation.key,[],[]);
  await pending.flush([frame(at)],at);
  const context=pending.context(at+3000,1).tracks;
  assert.equal(context.length,1);
  const first=Object.values(n.store.prefix('events/household-lifecycle/'))[0];
  const update={action:'update',importance:'low',event_id:first.id,detail:'仍在阅读',offset_ms:0};
  const next={sightings:[person('身份待确认',close)],event_operations:[update]};
  pending.advance(next,at+3000,1);
  const latest=n.record('video_observation',{at:new Date(at+3000).toISOString(),analysis:next,camera});
  pending.rememberObservation(latest.key);
  applyVideoEvents(n,next,{camera,start:at+2900,end:at+3000,room:'客厅'},latest.key,[{id:first.id}],[],pending);
  await pending.flush();
  const [eventKey]=Object.keys(n.store.prefix('events/household-lifecycle/'));
  assert.equal(n.store.value(eventKey).member_id,'');
  assert.match(n.store.value(observation.key).analysis.event_operations[0].subject,/^\[\[p:U[a-f0-9]{12}\]\]$/);
  peer.store.merge(n.store.page().ops);
  const remote=new PendingPeople(peer,peer.id);
  const modelContext=remote.context(at+5000,2);
  assert.deepEqual(modelContext.imageIds,[context[0].id]);
  assert.equal(modelContext.tracks[0].same_view,false);
  peer.store.put('people/person-1/profile',{id:'person-1',kind:'person',name:'确认人员',status:'family'});
  const matched={...person('确认人员',[105,220,250,800],'person-1'),pending_person_id:context[0].id,
   pending_person_confidence:.89,pending_person_evidence:'人物的轮廓、眼镜与连续动作均吻合'};
  remote.advance({sightings:[{...matched}]},at+5000,2,[],modelContext.imageIds);
  assert.equal(peer.store.value(eventKey).member_id,'');
  remote.advance({sightings:[{...matched,pending_person_confidence:.90}],scene_comparison:{type:'camera_rotated'}},
   at+5000,2,[],modelContext.imageIds);
  await remote.flush();
  n.store.merge(peer.store.page().ops);
  assert.equal(n.store.value(eventKey).member_id,'person-1');
  const resolved=n.store.value(observation.key).analysis.event_operations[0];
  assert.equal(resolved.subject,'[[p:person-1]]');
  assert.equal(resolved.member_id,'person-1');
  assert.equal(n.store.value(observation.key).analysis.sightings[0].member_id,'person-1');
  const sample=n.store.value('person-appearance/pending/person-1/side/'+at);
  assert.equal(sample,undefined);
  assert.equal(Object.values(n.store.prefix('life/event-current/'))[0].subject,'[[p:person-1]]');
  assert.equal(pending.context(at+5000,1).tracks.length,0);
 }finally{n.store.close();peer.store.close()}
});

test('a pending actor cannot inherit an identity already visible in the same recording',()=>{
 const n=make(),at=Date.now(),member={id:'person-1',name:'已确认人员',kind:'person',status:'family'};
 try{
  const analysis={sightings:[person('待确认人员',box),person(member.name,[60,155,250,770],member.id)]};
  const record=n.record('video_observation',{at:new Date(at).toISOString(),analysis,camera:n.id});
  assert.equal(PendingPeople.attribute(n.store,{key:record.key,index:0},member,'U123456789abc'),true);
  assert.equal(n.store.value(record.key).analysis.sightings[0].member_id,undefined);
  assert.equal(n.store.value(record.key).analysis.sightings[1].member_id,member.id);
 }finally{n.store.close()}
});

test('an offered ongoing event can preserve its only actor across a larger position change',async()=>{
 const n=make(),at=Date.now(),pending=new PendingPeople(n,n.id);
 try{
  const op={action:'create',importance:'low',title:'看电视',subject:'暂未识别',detail:'开始看电视',offset_ms:0};
  const analysis={sightings:[person(op.subject,box)],event_operations:[op]};
  pending.advance(analysis,at,1);
  const record=n.record('video_observation',{analysis,at:new Date(at).toISOString(),camera:n.id});
  pending.rememberObservation(record.key);
  applyVideoEvents(n,analysis,{camera:n.id,start:at-100,end:at,room:'客厅'},record.key,[],[],pending);
  await pending.flush();
  const id=pending.context(at+5000,1).tracks[0].id;
  const event=Object.values(n.store.prefix('life/event-current/'))[0];
  const resumed={sightings:[{...person('暂未识别',[690,260,820,520]),person_track:'continued'}],event_operations:[{action:'update',event_id:event.id}]};
  pending.advance(resumed,at+180000,1,[],[],[{id:event.id,camera:n.id}]);
  await pending.flush();
  assert.equal(Object.values(n.store.prefix('internal/pending-person/state/')).length,1);
  assert.equal(pending.context(at+181000,1).tracks[0].id,id);
 }finally{n.store.close()}
});

test('an ambiguous crossing retains the previous trail for a confident match, then expiry removes private data',async()=>{
 const n=make(),pending=new PendingPeople(n,n.id),at=Date.now();
 try{
  pending.advance({sightings:[person('未知人员',box)]},at,1);
  await pending.flush([frame(at)],at);
  const [{id}]=pending.context(at,1).tracks;
  pending.advance({sightings:[person('甲',close),person('乙',[410,182,578,780])]},at+1000,1);
  assert(pending.context(at+1000,1).tracks.some(track=>track.id===id&&!track.same_view));
  const [key]=Object.keys(n.store.prefix('internal/pending-person/state/'+id+'/'));
  const row=n.store.value(key);
  assert(row.expires-at>=86400000);
  n.store.put(key,{...row,expires:Date.now()-60000});
  PendingPeople.maintain(n.store);
  assert.equal(n.store.value(key),undefined);
  assert.equal(Object.keys(n.store.prefix('internal/pending-person/sample/'+id+'/')).length,0);
 }finally{n.store.close()}
});

test('one infant-care event retains a verified caregiver and a temporary helper',async()=>{
 const n=make(),camera=n.id,at=Date.now(),pending=new PendingPeople(n,camera);
 try{
  n.store.put('people/caregiver/profile',{id:'caregiver',kind:'person',name:'奶奶'});
  const op={action:'create',importance:'normal',title:'照顾婴儿',member_id:'caregiver',subject:'奶奶',detail:'抱着婴儿喂奶',
   co_participants:[{member_id:'caregiver',role:'抱婴儿'},{subject:'穿灰衣的人',role:'递奶瓶'},
    {subject:'穿蓝衣的人',role:'  '},{subject:'另一人',role:'整理围兜'}]};
  const analysis={event_operations:[op],sightings:[person('奶奶',box,'caregiver'),
   person('穿灰衣的人',[150,170,300,800]),person('穿蓝衣的人',[700,190,850,800])]};
  const key='events/fixture-joint-care';
  pending.advance(analysis,at,1);
  applyVideoEvents(n,analysis,{start:at,end:at,camera,room:'客厅',room_id:'room'},key,[],[],pending);
  const events=Object.entries(n.store.prefix('events/household-lifecycle/'));
  assert.equal(events.length,1);
  const [savedKey,event]=events[0];
  const temp=event.co_participants[0].pending_person_id;
  assert.match(temp,/^U[a-f0-9]{12}$/);
  assert.deepEqual(event.co_participants,[{name:'穿灰衣的人',role:'递奶瓶',pending_person_id:temp}]);
  await pending.flush();
  const profile={id:'helper',kind:'person',name:'家人甲'};
  n.store.put('people/helper/profile',profile);
  n.store.put('internal/pending-person/resolved/'+temp,{member_id:'helper',expires:at+86400000});
  PendingPeople.maintain(n.store);
  assert.equal(n.store.value(savedKey).member_id,'caregiver');
  assert.deepEqual(n.store.value(savedKey).co_participants,[{name:'家人甲',role:'递奶瓶',member_id:'helper'}]);
 }finally{n.store.close()}
});

test('Harness sends a member sheet once and resolves known people before saving the window',async()=>{
 const n=make(),at=Date.now();
 try{
  n.store.put('people/caregiver/profile',{id:'caregiver',kind:'person',name:'奶奶'});
  n.store.put('people/helper/profile',{id:'helper',kind:'person',name:'家人甲'});
  const original=path.join(n.root,'frames','fixture.jpg');
  const {execFileSync}=await import('node:child_process');
  const {ffmpeg}=await import('../src/video-tools.mjs');
  execFileSync(ffmpeg(n.project),['-v','error','-f','lavfi','-i','color=c=gray:s=320x240','-frames:v','1','-threads','1',original]);
  n.store.put('person-appearance/last/caregiver',{at:at-1000,clothing:'fixture-clothes',jpeg:fs.readFileSync(original).toString('base64')});
  n.models.memberReferences.build=async(camera)=>{
   assert.equal(camera,undefined);
   return {members:[{member_id:'caregiver'},{member_id:'helper'}],references:[
    {type:'text',text:'P1 奶奶'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,fixture-sheet-one'}},
    {type:'text',text:'P2 家人甲'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,fixture-sheet-two'}}]};
  };
  n.modelLimits.reserve=async()=>null;
  n.householdHarness.run=async(_lane,{preparePrompt})=>{
   const {content,visualReferences}=preparePrompt({lane:{runtime:{}},route:'fixture'});
   assert.deepEqual(visualReferences.filter(item=>item.type==='image').map(item=>item.data),['fixture-sheet-one','fixture-sheet-two']);
   assert(!JSON.stringify(visualReferences).includes('fixture-clothes'));
   assert(content.findIndex(item=>item.type==='text'&&item.text.includes('fixture-clothes'))>content.findIndex(item=>item.type==='image'));
   assert.equal(content.at(-1).type,'image');
   const analysis={sightings:[{...person('奶奶',box,'P1'),frame_no:1},{...person('家人甲',[150,170,300,800],'P2'),frame_no:1}],
    event_operations:[{action:'create',importance:'normal',title:'照顾婴儿',subject:'奶奶',member_id:'P1',review_interval_s:600,detail:'抱婴儿',
     co_participants:[{member_id:'P2',role:'递奶瓶'}]}]};
   return {reason:'end_turn',text:JSON.stringify({reports:[{camera:n.id,window_id:'fixture-window',analysis}]})};
  };
  await n.harnessVideo.review({id:'fixture-batch',at,signals:[],frames:[{camera:n.id,at,device:'测试机位',original:'fixture.jpg',
   window:{id:'fixture-window',start_ms:at,end_ms:at}}]});
  const saved=Object.values(n.store.prefix('events/household-lifecycle/'))[0];
  assert.equal(saved.member_id,'caregiver');
  assert.deepEqual(saved.co_participants,[{name:'家人甲',role:'递奶瓶',member_id:'helper'}]);
  assert(n.media.personTrack.candidates(at,0,()=>true).some(row=>row.member_id==='caregiver'));
 }finally{n.store.close()}
});

test('a later Harness review pairs the original activity frames with current evidence and closes the old event',async()=>{
 const n=make(),camera=n.id,now=Date.now(),first=now-660000;
 try{
  const {execFileSync}=await import('node:child_process');
  const {ffmpeg}=await import('../src/video-tools.mjs');
  const captured='earlier.jpg',current='current.jpg';
  execFileSync(ffmpeg(n.project),['-v','error','-f','lavfi','-i','color=c=gray:s=320x240','-frames:v','1','-threads','1',path.join(n.root,'frames',captured)]);
  fs.copyFileSync(path.join(n.root,'frames',captured),path.join(n.root,'frames',current));
  const source='events/earlier-wiping';
  n.store.put(source,{kind:'video_observation',at:new Date(first).toISOString(),camera,pose_revision:0,frames:[{file:captured,time_ms:first}]});
  applyVideoEvents(n,{event_operations:[{action:'create',title:'擦桌子',subject:'穿浅色衣服的人',detail:'在桌前擦拭',importance:'low'}]},
   {start:first,end:first,camera,room:'客厅'},source,[]);
  const [event]=Object.values(n.store.prefix('life/event-current/'));
  n.models.memberReferences.build=async()=>({members:[],references:[]});
  n.modelLimits.reserve=async()=>null;
  n.householdHarness.run=async(_lane,{preparePrompt})=>{
   const {content}=preparePrompt({lane:{runtime:{}},route:'fixture'});
   const head=JSON.parse(content[0].text.slice(content[0].text.lastIndexOf('\n{"frames":')+1));
   assert.deepEqual(head.cameras[0].open_event_review,[event.id]);
   const images=content.filter(block=>block.type==='image');
   assert.equal(images.length,2);
   assert(content.at(-2).text.includes(event.id));
   const analysis={event_operations:[{action:'end',event_id:event.id,detail:'随后桌前已无人操作，确切时刻未拍到',offset_ms:0}]};
   return {reason:'end_turn',text:JSON.stringify({reports:[{camera,window_id:'live:'+camera,analysis}]})};
  };
  await n.harnessVideo.review({id:'fixture-later',at:now,signals:[{id:'fixture-review',camera,at:now,reason:'open_event_review'}],
   frames:[{camera,at:now,device:'测试机位',original:current}]});
  assert.equal(n.store.value('life/event-ended/'+event.id).observed_ms,now);
  assert.equal(Object.values(n.store.prefix('events/household-lifecycle/')).length,2);
 }finally{n.store.close()}
});
