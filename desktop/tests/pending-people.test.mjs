import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {HomeNode} from '../src/node.mjs';
import {PendingPeople} from '../src/pending-people.mjs';
import {applyVideoEvents} from '../src/video-event-lifecycle.mjs';

const person=(name,box,member_id)=>({kind:'person',name,person_bbox_2d:box,visible:true,confidence:.95,member_id});
const box=[400,180,565,770];
const close=[418,190,584,765];

test('anonymous observations and lifecycle records acquire the same member ID when resolved',()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/pending-person-')),secret:'isolated-pending-person-testing-secret'});
 const pending=new PendingPeople(n.store),at=Date.now(),camera=n.id;
 const op={action:'create',importance:'low',title:'阅读',subject:'沙发旁的人',detail:'正在阅读',offset_ms:0};
 const analysis={sightings:[person(op.subject,box)],event_operations:[op]};
 try{
  pending.advance(analysis,at,1);
  const context=pending.context(at+3000,1);
  assert.equal(context.length,1);
  assert.equal(Object.values(n.store.prefix('people/')).length,0);
  const observation=n.record('video_observation',{at:new Date(at).toISOString(),analysis,camera});
  pending.rememberObservation(observation.key);
  applyVideoEvents(n,analysis,{camera,start:at-100,end:at,room:'客厅'},observation.key,[],[],pending);
  const [eventKey]=Object.keys(n.store.prefix('events/household-lifecycle/'));
  assert.equal(n.store.value(eventKey).member_id,'');
  assert(!JSON.stringify(n.store.value(observation.key)).includes(context[0].id));
  n.store.put('people/person-1/profile',{id:'person-1',kind:'person',name:'确认人员',status:'family'});
  pending.advance({sightings:[person('确认人员',close,'person-1')]},at+5000,1);
  assert.equal(n.store.value(eventKey).member_id,'person-1');
  assert.equal(n.store.value(observation.key).analysis.sightings[0].member_id,'person-1');
  assert.equal(Object.values(n.store.prefix('life/event-current/'))[0].subject,'确认人员');
  assert.equal(pending.context(at+5000,1).length,0);
 }finally{n.store.close()}
});

test('ambiguous overlapping people cannot inherit each other’s pending history and stale tracks expire',()=>{
 const store={value(){return null}};
 const pending=new PendingPeople(store),at=Date.now();
 pending.advance({sightings:[person('未知人员',box)]},at,1);
 const [{id}]=pending.context(at,1);
 pending.advance({sightings:[person('甲',close),person('乙',[410,182,578,780])]},at+1000,1);
 assert(!pending.context(at+1000,1).some(track=>track.id===id));
 const entry=pending.tracks.get(id);
 entry.expires=Date.now()-1;
 pending.context(at+2000,1);
 assert(!pending.tracks.has(id));
});
