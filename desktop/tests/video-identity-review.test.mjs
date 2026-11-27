import test from 'node:test';
import assert from 'node:assert/strict';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {reviewVideoObjects} from '../src/video-identity-review.mjs';

test('object review ignores the identities of both named and unknown people',async()=>{
 let calls=0;
 const node={models:{async describe(_frames,prompt,options){
   calls++;
   assert.deepEqual(options.references,[]);
   assert.match(prompt,/object-1/);
   return '{"matches":[{"index":1,"id":"P2","confidence":0.99},{"index":2,"id":"object-1","confidence":0.5}]}';
  }},log(_,message){throw Error(message)}};
 const original=[{kind:'person',member_id:'a',confidence:.84},{kind:'person',name:'身份未确认人员',confidence:.95}];
 const analysis={sightings:[...structuredClone(original),{kind:'object',name:'水杯',object_id:'object-1',identity:'existing',confidence:.7}]};
 await reviewVideoObjects(node,analysis,[{jpeg:'frame'}],'camera',[],{hints:{nearby_catalog:[{id:'object-1',name:'水杯'}]}});
 assert.equal(calls,1);
 assert.deepEqual(analysis.sightings.slice(0,2),original);
 assert.equal(analysis.sightings[2].object_id,undefined);
 assert.deepEqual(analysis.sightings[2].possible_identity,{id:'object-1',confidence:.5});
 await reviewVideoObjects(node,{sightings:original},[{jpeg:'frame'}],'camera',[],{hints:{}});
 assert.equal(calls,1);
});

test('a continuing event preserves its unique people and objects unless a change is evidenced',()=>{
 const offered=[{id:'event-a',camera:'next-camera',member_id:'known',objects:[{id:'cup-a',name:'水杯'}]}];
 const base={sightings:[{kind:'person',member_id:'different',confidence:.91},
  {kind:'object',name:'水杯',visible:true,identity:'new',confidence:.94}],event_operations:[{action:'update',event_id:'event-a'}]};
 const continued=structuredClone(base);
 rules.applyVideoEventContinuity(continued,offered,'next-camera');
 assert.equal(continued.sightings[0].member_id,'different');
 assert.equal(continued.sightings[1].object_id,'cup-a');
 assert.deepEqual(rules.continuingVideoObjects(continued.event_operations[0],offered[0].objects,[{id:'cup-b',name:'水杯'}]),offered[0].objects);
 const changed=structuredClone(base);
 Object.assign(changed.event_operations[0],{person_changed:true,member_id:'different',replaced_object_ids:['cup-a']});
 rules.applyVideoEventContinuity(changed,offered,'next-camera');
 assert.equal(changed.sightings[1].object_id,undefined);
 assert.deepEqual(rules.continuingVideoObjects(changed.event_operations[0],offered[0].objects,[{id:'cup-b',name:'水杯'}]),[{id:'cup-b',name:'水杯'}]);
});

test('a remote event cannot rename a local person or close from an unrelated view',()=>{
 const event={id:'event-a',camera:'living-room',member_id:'other'};
 const op={action:'update',event_id:event.id};
 const local={kind:'person',member_id:'resident',confidence:.91};
 const analysis={sightings:[local],event_operations:[op]};
 rules.applyVideoEventContinuity(analysis,[event],'study');
 assert.equal(local.member_id,'resident');
 assert.equal(rules.videoEventInView(op,event,'study',[local]),false);
 const arrival={kind:'person',member_id:'other',confidence:.91,person_track:'entered'};
 assert.equal(rules.videoEventInView(op,event,'study',[arrival]),true);
 assert.equal(rules.videoEventInView({...op,action:'end'},event,'study',[arrival]),false);
});

test('ambiguous head boxes and off-frame object boxes are removed without discarding identity',()=>{
 const body=[470,190,580,330];
 const analysis={sightings:[{kind:'person',member_id:'known',confidence:.95,bbox_2d:body,person_bbox_2d:body,frame_no:1},
  {kind:'object',confidence:.95,object_id:'example',bbox_2d:[120,200,150,250],frame_no:4,frame_offset_ms:1500}]};
 rules.validateVideoGeometry(analysis,[0,1500,3000]);
 assert.equal(analysis.sightings[0].bbox_2d,undefined);
 assert.equal(analysis.sightings[0].member_id,'known');
 assert.equal(analysis.sightings[1].bbox_2d,undefined);
 assert.equal(analysis.sightings[1].object_id,'example');
});

test('video geometry binds frames by number and derives the exact timestamp',()=>{
 const bounds=[100,200,300,450];
 const analysis={sightings:[{kind:'object',bbox_2d:bounds,frame_no:2,frame_offset_ms:60},
  {kind:'object',bbox_2d:bounds,frame_offset_ms:500}]};
 rules.validateVideoGeometry(analysis,[500,620]);
 assert.deepEqual(analysis.sightings[0].bbox_2d,bounds);
 assert.equal(analysis.sightings[0].frame_offset_ms,620);
 assert.equal(analysis.sightings[1].bbox_2d,undefined);
});

test('main analysis names are accepted without checking faces, and unknown people stay unknown',()=>{
 const roster={caregiver:'奶奶',other:'其他家人'};
 const body=[320,280,480,680];
 const analysis={sightings:[{kind:'person',name:'奶奶',confidence:.72,frame_no:1,bbox_2d:body,person_bbox_2d:body},
   {kind:'person',name:'身份未确认人员',confidence:.95}],
  event_operations:[{event_id:'feeding',action:'update',detail:'奶奶继续喂奶。'}]};
 rules.acceptVideoModelPeople(analysis,roster);
 rules.validateVideoGeometry(analysis,[0]);
 assert.equal(analysis.sightings[0].member_id,'caregiver');
 assert.equal(analysis.sightings[0].bbox_2d,undefined);
 assert.equal(analysis.sightings[1].member_id,undefined);
 assert.equal(analysis.event_operations[0].member_id,'caregiver');
 const anchors=rules.videoEventActorAnchors(analysis,[{id:'feeding',member_id:'other',camera:'living'}],'living',roster);
 rules.restoreVideoEventActors(analysis,anchors.anchors);
 assert.equal(analysis.event_operations[0].member_id,'caregiver');
 assert.equal(analysis.event_operations[0].person_changed,true);
 const ambiguous={event_operations:[{action:'update',detail:'其他家人站在一旁，奶奶继续喂奶。'}]};
 rules.acceptVideoModelPeople(ambiguous,roster);
 assert.equal(ambiguous.event_operations[0].member_id,undefined);
});

test('previous context preserves scene history without feeding back an ungrounded name',async()=>{
 const {briefPreviousAnalysis}=await import('../src/video-analysis.mjs');
 const previous=briefPreviousAnalysis({caption:'婴幼儿甲躺在床上，乙坐在桌前。',
  sightings:[{name:'婴幼儿甲',member_id:'unsafe',kind:'person',position:'床上',identity_basis:'identity_review'},
   {name:'乙',member_id:'valid',kind:'person',position:'桌前',identity_basis:'face'}]});
 assert.equal(previous.caption,'身份未确认人员躺在床上，乙坐在桌前。');
 assert.equal(previous.sightings[0].member_id,undefined);
 assert.equal(previous.sightings[1].member_id,'valid');
 const row={kind:'person',member_id:'valid',identity_basis:'event_continuity',person_track:'continued',
  confidence:.94,view_angle:'side',frame_no:1,person_bbox_2d:[100,150,350,680]};
 assert.equal(rules.videoAppearanceCandidate(row),true);
 assert.equal(rules.videoAppearanceCandidate({...row,person_track:'entered'}),false);
});
