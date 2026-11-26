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

test('a camera review restarts each local event timer with its own interval',()=>{
 const now=2_000_000;
 const events=[
  {id:'legacy',camera:'study',last_seen_ms:now-600_000},
  {id:'short',camera:'study',last_seen_ms:now-600_000,review_interval_s:5},
  {id:'long',camera:'study',last_seen_ms:now-120_000,review_interval_s:1800},
  {id:'transferred',camera:'hall',last_seen_ms:now-900_000,review_interval_s:600},
 ];
 assert.deepEqual(rules.openVideoEventReview(events,'study',now,0),['legacy','short']);
 assert.deepEqual(rules.openVideoEventReview(events,'study',now,now-10_000),[]);
 assert.deepEqual(rules.openVideoEventReview(events,'study',now+600_000,now),['legacy','short']);
 assert.deepEqual(rules.openVideoEventReview(events,'hall',now,0),['transferred']);
 assert.deepEqual(rules.openVideoEventReview(events,'study',now+5_000,now,true),['short']);
 assert.deepEqual(rules.openVideoEventReview(events,'study',now+5_000,now),[]);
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

test('event updates can change or retain the persisted review interval, and end cancels review',async()=>{
 const {activeVideoEvents,dueVideoEventReviews,markVideoEventReview}=await import('../src/video-event-lifecycle.mjs');
 const {parseAnalysis}=await import('../src/video-analysis.mjs');
 const data=new Map();
 const store={prefix:stem=>Object.fromEntries([...data].filter(([key])=>key.startsWith(stem))),
  value:key=>data.get(key),put:(key,row)=>data.set(key,row)};
 const node={id:'host',store};
 const clip=(end,camera='study')=>({start:end-4000,end,camera});
 const create={action:'create',title:'看电视',detail:'坐在电视前',importance:'low'};
 assert.throws(()=>parseAnalysis(JSON.stringify({event_operations:[create]}),{eventReview:true}),/review_interval_s/);
 assert.doesNotThrow(()=>parseAnalysis(JSON.stringify({event_operations:[{...create,action:'instant'}]}),{eventReview:true}));
 const urgent=JSON.stringify({event_operations:[{...create,review_interval_s:5}]});
 assert.throws(()=>parseAnalysis(urgent,{eventReview:true}),/600/);
 assert.doesNotThrow(()=>parseAnalysis(urgent,{eventReview:true,temporary:true}));
 const apply=(op,end,key,offered=[])=>applyVideoEvents(node,{event_operations:[op]},clip(end),key,offered);
 apply({...create,review_interval_s:600},1_000_000,'events/video/one');
 const [event]=activeVideoEvents(store,'study',1_000_000);
 assert.equal(event.review_interval_s,600);
 assert.deepEqual(dueVideoEventReviews(store,'study',1_600_000),[event.id]);
 markVideoEventReview(store,'study',1_600_000);
 assert.deepEqual(dueVideoEventReviews(store,'study',1_600_001),[]);
 const update={action:'update',event_id:event.id,detail:'仍在看电视',importance:'low'};
 apply({...update,review_interval_s:900},1_600_000,'events/video/two',[event]);
 apply(update,1_660_000,'events/video/three',[event]);
 assert.equal(activeVideoEvents(store,'study',1_660_000)[0].review_interval_s,900);
 assert.deepEqual(dueVideoEventReviews(store,'study',2_559_999),[]);
 assert.deepEqual(dueVideoEventReviews(store,'study',2_560_000),[event.id]);
 apply({...update,action:'end'},2_560_000,'events/video/four',[event]);
 assert.deepEqual(dueVideoEventReviews(store,'study',3_800_000),[]);
});

test('temporary sensitivity inversely scales both gates and preserves old settings',()=>{
 const scale=rules.videoAttentionScale([{thresholdScale:.5},{sensitivityMultiplier:10}]);
 assert.equal(scale,.1);
 for(const tail of [false,true]){
  const normal=rules.motionZoneThresholds(.02,tail);
  const focused=rules.motionZoneThresholds(.02,tail,scale);
  for(const key of Object.keys(normal))assert.ok(Math.abs(focused[key]-normal[key]/10)<1e-12);
 }
 assert.equal(rules.videoAttentionScale([{thresholdScale:.5}]),.5);
});

test('event person templates retain the primary trajectory without relabeling other people',async()=>{
 const row={activity_label:'戴眼镜的男子在客厅走动',activity_context:'男子和另一名男子交谈。'};
 const ref={id:'Uabcdef123456',label:'戴眼镜的男子',display:'戴眼镜的男子'};
 rules.attachVideoPersonText(row,ref,['activity_label','activity_context'],true);
 assert.equal(row.activity_context,'[[p:Uabcdef123456]]和另一名男子交谈。');
 assert.equal(rules.renderVideoPersonText(row,'activity_context'),'戴眼镜的男子和另一名男子交谈。');
 rules.attachVideoPersonText(row,{...ref,member_id:'member-a',name:'肖瑞'},['activity_label','activity_context'],true);
 assert.equal(row.activity_context,'[[p:member-a]]和另一名男子交谈。');
 assert.equal(rules.renderVideoPersonText(row,'activity_context'),'肖瑞和另一名男子交谈。');
 rules.replaceVideoMember(row,'member-a',{id:'member-b',name:'合并后'});
 assert.equal(row.activity_context,'[[p:member-b]]和另一名男子交谈。');
 assert.equal(rules.renderVideoPersonText(row,'activity_context',{'people/member-b/profile':{name:'肖先生'}}),'肖先生和另一名男子交谈。');
});
