import test from 'node:test';
import assert from 'node:assert/strict';
import {applyVideoEvents} from '../src/video-event-lifecycle.mjs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {CameraMotionZones, measureMotionZones, ReviewedFrameGate} from '../src/video-gate.mjs';

const zones=[
 {role:'activity',name:'沙发',bbox_2d:[490,320,810,650]},
 {role:'suppress',name:'电视',bbox_2d:[90,120,305,420]},
];
const event={id:'activity-a',member_id:'one'};
const body=[540,350,710,570];

test('the local weighted gate filters screen motion and preserves a concentrated event change',()=>{
 const baseline=Buffer.alloc(2304,100);
 const layout=rules.buildMotionLayout(zones,[{bbox_2d:body},{bbox_2d:zones[1].bbox_2d}]);
 const tail=rules.motionZoneThresholds(.02,true);
 assert.equal(tail.global,.18);
 assert.equal(tail.event,.62);
 assert.equal(rules.motionZoneThresholds(.02,false).event,.22);
 const tv=Buffer.from(baseline),person=Buffer.from(baseline),movement=Buffer.from(baseline);
 for(let y=4;y<14;y++)for(let x=6;x<19;x++)tv[y*64+x]=160;
 const actor=layout.areas.find(area=>area.role==='event');
 for(const pixel of actor.cells.slice(0,Math.ceil(actor.cells.length*.20)))person[pixel]=160;
 assert.ok(measureMotionZones(baseline,tv,layout,tail).score<tail.global);
 assert.ok(measureMotionZones(baseline,person,layout,tail).score<tail.global);
 for(const pixel of actor.cells)movement[pixel]=160;
 for(let y=14;y<27;y++)for(let x=28;x<55;x++)movement[y*64+x]=160;
 assert.ok(measureMotionZones(baseline,movement,layout,tail).score>=tail.global);
 assert.ok(measureMotionZones(baseline,person,layout,rules.motionZoneThresholds(.02,false)).score<tail.global);
 const guard=new ReviewedFrameGate();
 guard.remember({time:1000,luma:baseline});
 const zoneMeasure=(old,now)=>measureMotionZones(old,now,layout,tail);
 for(const time of [1100,2100,3100])assert.equal(guard.score({time,luma:movement,score:0},tail.global,null,{zoneMeasure}),0);
 assert.ok(guard.score({time:4100,luma:movement,score:0},tail.global,null,{zoneMeasure})>=tail.global);
});

test('a stale open event gets a ten minute review only on its current camera',()=>{
 const now=2_000_000;
 const events=[
  {id:'ongoing',camera:'study',last_seen_ms:now-600_000},
  {id:'recent',camera:'study',last_seen_ms:now-599_999},
  {id:'transferred',camera:'hall',last_seen_ms:now-900_000},
 ];
 assert.deepEqual(rules.openVideoEventReview(events,'study',now,0),['ongoing']);
 assert.deepEqual(rules.openVideoEventReview(events,'study',now,now-599_999),[]);
 assert.deepEqual(rules.openVideoEventReview(events,'study',now,now-600_000),['ongoing']);
});

test('refresh tracks from each reviewed frame, retain last verified location briefly and clear on end or camera move',()=>{
 const box=(bbox_2d,object_id)=>({kind:object_id?'object':'person',object_id,member_id:'one',confidence:.95,
  frame_no:2,frame_offset_ms:500,bbox_2d,person_bbox_2d:bbox_2d});
 const moved=[630,350,795,565],cup=[450,410,530,500];
 const active={...event,objects:['cup']};
 const zonesState=new CameraMotionZones();
 const poseKey='scene/pose/cam',values={[poseKey]:{revision:1},'scene/household':{cameras:{cam:{pose:1,motion_regions:zones}}}};
 const store={value:(key,fallback)=>values[key]||fallback};
 zonesState.layout(store,'cam',5000);
 zonesState.update({sightings:[box(body),box(cup,'cup')]},[active],5000,5500);
 assert.equal(zonesState.layout(store,'cam',5500).areas.filter(area=>area.role==='event').length,2);
 zonesState.update({sightings:[box(moved)]},[active],5900,6400);
 assert.deepEqual(zonesState.tracks.find(row=>row.target==='actor').bbox_2d,moved);
 assert.equal(zonesState.tracks.find(row=>row.target==='cup').at,5500);
 assert.deepEqual(zonesState.tracks.find(row=>row.target==='cup').bbox_2d,cup);
 zonesState.update({sightings:[]},[{...event,closed:true}],6500,7000);
 assert.equal(zonesState.layout(store,'cam',7000).areas.filter(area=>area.role==='event').length,0);
 zonesState.update({sightings:[box(body)]},[event],7100,7600);
 values[poseKey]={revision:1,pending:true};
 assert.equal(zonesState.layout(store,'cam',7600),null);
});

test('video event and observation text use resident-facing language',()=>{
 const original='对比上一送审尾帧，当前画面客厅中央区域已无人物活动，身份未确认人员离开该视野。';
 const result=rules.normalizeVideoPublicText({caption:original,event_operations:[
  {title:'从沙发起身',detail:'一人起身离开沙发。由于 ongoing_events 未匹配，登记事件。'}]});
 assert.equal(result.caption,'客厅中央现在没人。');
 assert.equal(result.event_operations[0].detail,'一人起身离开沙发。');
});

test('a stationary object offered only in the nearby catalogue can be linked during a continuing event',()=>{
 const rows=new Map(),store={
  value(key){return rows.get(key)},
  prefix(prefix){return Object.fromEntries([...rows].filter(([key])=>key.startsWith(prefix)))},
  put(key,value){rows.set(key,value)},
 };
 const node={id:'pc',store},clip={start:1000,end:1500,camera:'cam',room:'客厅'};
 applyVideoEvents(node,{event_operations:[{action:'create',title:'看电视',detail:'在沙发上看电视',importance:'low'}]},
  clip,'events/create',[]);
 const current=()=>[...rows.entries()].find(([key])=>key.startsWith('life/event-current/'))[1];
 const id=current().id,screen={id:'archive-tv',track_id:'known-tv',name:'壁挂电视'};
 applyVideoEvents(node,{event_operations:[{action:'update',event_id:id,detail:'继续看壁挂电视',importance:'low',object_ids:['archive-tv']}]},
  {...clip,start:2000,end:2500},'events/update',[{id}],[screen]);
 assert.deepEqual(current().event_objects,[{id:'known-tv',name:'壁挂电视'}]);
 applyVideoEvents(node,{event_operations:[{action:'update',event_id:id,detail:'继续看电视',importance:'low'}]},
  {...clip,start:3000,end:3500},'events/next',[{id}],[screen]);
 assert.deepEqual(current().event_objects,[{id:'known-tv',name:'壁挂电视'}]);
});
