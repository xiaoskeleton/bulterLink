import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {HomeNode} from '../src/node.mjs';
import {PendingPeople} from '../src/pending-people.mjs';
import {applyVideoEvents} from '../src/video-event-lifecycle.mjs';
import {clearUnverifiedVideoPeople} from '../src/observed-members.mjs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const person=(name,box,member_id)=>({kind:'person',name,person_bbox_2d:box,visible:true,confidence:.95,member_id});
const box=[400,180,565,770];
const close=[418,190,584,765];
const make=()=>new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/pending-person-')),secret:'isolated-pending-person-testing-secret'});
const frame=at=>({time_ms:at,jpeg:Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,150)]).toString('base64')});

test('a reviewed bystander cannot take over a continuing event when the actor’s face does not pass verification',()=>{
 const camera='nursery',event={id:'feeding',camera,member_id:'caregiver'};
 const analysis={sightings:[person('奶奶',box,'caregiver'),person('身份未确认人员',close,'bystander')],
  event_operations:[{action:'update',event_id:event.id,member_id:'caregiver',
   detail:'奶奶继续喂奶，一名穿灰色衣服的人站在旁边。'}]};
 const {anchors}=rules.videoEventActorAnchors(analysis,[event],camera,{caregiver:'奶奶'});
 clearUnverifiedVideoPeople(analysis,[{id:'caregiver',alias:'P1',profile:{name:'奶奶'}}]);
 assert.equal(analysis.sightings[0].member_id,'');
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
  assert.ok(sample?.jpeg);
  assert.equal(sample.input_device_id,camera);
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
