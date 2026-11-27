import {entitiesFor} from '../src/entity-relations.mjs';
import {activeVideoEvents,applyVideoEvents,readVideoEvent,videoObservationEvents} from '../src/video-event-lifecycle.mjs';
import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import{VideoClipGate,OngoingExerciseGate}from'../src/video-gate.mjs';import{parseAnalysis,videoPromptContext}from'../src/video-analysis.mjs';import{HomeNode}from'../src/node.mjs';
test('local gate skips a minute of static footage, starts at first changed frame, ends after settling and caps at four seconds',()=>{const g=new VideoClipGate();for(let t=1000;t<61000;t+=333)assert.equal(g.push({time:t,score:0}),null);assert.equal(g.push({time:62000,score:.1}),null);assert.equal(g.push({time:62333,score:.1}),null);assert.equal(g.push({time:62666,score:0}),null);assert.equal(g.push({time:63000,score:0}),null);const c=g.push({time:63333,score:0});assert.equal(c.start,62000);assert.equal(c.end,63333);assert(c.frames.every(f=>f.time>=62000));const moving=new VideoClipGate();let clips=[];for(let t=1000;t<=15000;t+=333){const c=moving.push({time:t,score:.5});if(c)clips.push(c)}assert(clips.length>=3);assert(clips.every(c=>c.end-c.start<=4000));assert(clips.every(c=>c.frames.every(f=>f.time>=c.start&&f.time<=c.end)))});
test('video risk/control fields and static captions never enter archive, but raw database observations remain accessible',async()=>{const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/video173-')),secret:'test-only-video-household-secret-173'});try{const marker='RISK_CONTROL_SECRET_NOT_FOR_ARCHIVE';const a={schema_version:2,caption:marker,changes:[{subject:'猫',change:'跳到桌子上',location:'桌面',risk:marker}],possible_incident:{kind:marker},risks:[{evidence:marker}],deep_analysis:{needed:true,reason:marker},rule_matches:[{id:marker}]};n.record('video_observation',{camera:'cameraA',analysis:a,observation:JSON.stringify(a)});n.record('video_observation',{camera:'cameraA',analysis:{...a,changes:[]}});n.record('video_observation',{camera:'cameraA',observation:'invalid JSON '+marker});n.record('incident',{evidence:marker});await n.store.eventDb.start();const rows=n.store.eventDb.query({kind:'scene'}).records;assert.equal(rows.length,1);assert(rows[0].text.includes('跳到桌子上'));assert(!JSON.stringify(rows).includes(marker));assert(n.store.value(rows[0].source_key).observation.includes(marker));assert.equal(n.store.eventDb.query({kind:'incident'}).records.length,0);assert.throws(()=>parseAnalysis('not json'));assert.throws(()=>parseAnalysis('{}'));assert.equal(parseAnalysis(JSON.stringify(a)).schema_version,2)}finally{n.store.close()}});
test('actual media dispatch bypasses legacy sixty-second interval, includes only triggered slice, and keeps slow-cloud queue bounded',async()=>{const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/videoqueue173-')),secret:'test-only-video-household-secret-173'});n.running=true;const m=n.media;let requests=0,release;const snapshots=[];m.audioWindow.slice=(from,to)=>{const a={meta:{from_ms:from,to_ms:to},wav:"frozen-queued-audio"};snapshots.push(a);return a};try{n.store.configure('video',{enabled:true,intervalSeconds:60});n.models.describe=async(frames,prompt,options)=>{requests++;assert(snapshots.includes(options.audio));assert(frames.length<=4);assert(frames.every(f=>f.time_ms>=start));if(requests===1)await new Promise(r=>release=r);return JSON.stringify({changes:[],risks:[],rule_matches:[]})};const start=Date.now()-50000,jpeg=Buffer.from([255,216,255,217]).toString('base64');for(let i=0;i<150;i++){m.frame({time_ms:start+i*333,score:i<10?0:.5,jpeg});assert(m.clipQueue.length<=2)}for(let i=0;i<100&&!requests;i++)await new Promise(r=>setTimeout(r,10));assert.equal(requests,1);assert(m.clipQueue.length>0);const captured=snapshots.length;release();while(m.analysisBusy||m.clipQueue.length)await new Promise(r=>setTimeout(r,5));assert(requests>=2);assert.equal(snapshots.length,captured);assert.equal(n.store.eventDb.query({kind:'scene'}).records.length,0)}finally{release?.();n.running=false;await n.close()}});

test('sparse video output accepts no-change, events and safety-only payloads',()=>{
 assert.deepEqual(parseAnalysis('{"no_change":true}'),{no_change:true,schema_version:2,event_operations:[]});
 const operation={action:'instant',importance:'low',detail:'Observed'};
 assert.deepEqual(parseAnalysis(JSON.stringify({event_operations:[operation]})).event_operations,[operation]);
 assert.deepEqual(parseAnalysis(JSON.stringify(operation)).event_operations,[operation]);
 assert.deepEqual(parseAnalysis(JSON.stringify([operation,{...operation,detail:'Another observed event'}])).event_operations,
  [operation,{...operation,detail:'Another observed event'}]);
 assert.throws(()=>parseAnalysis('{"frame_offset_ms":0,"bbox_2d":[1,2,3,4]}'));
 const risk={kind:'fall',evidence:'Visible fall',confidence:.99,direct_visual_evidence:true};
 const match={rule_id:'door',matches:false,confidence:.98};
 assert.deepEqual(parseAnalysis(JSON.stringify({risks:[risk],rule_matches:[match]})).risks,[risk]);
 assert.deepEqual(parseAnalysis(JSON.stringify({changes:[],possible_incident:risk,risks:[risk]})).risks,[risk]);
 assert.throws(()=>parseAnalysis('{"changes":"invalid"}'));
 assert.equal(parseAnalysis('timestamp\n```json\n[{"no_change":true}]\n```').no_change,true);
 assert.throws(()=>parseAnalysis('[{"no_change":true},{"no_change":true}]'));
});

test('wire context keeps populated rules, active watch tasks, identities, object anchors and scene evidence',()=>{
 const input={camera:'study-cam',room:'书房',frame_offsets_ms:[0,300],previous:{camera:'study-cam',at:'prior',analysis:{caption:'正在喝水',changes:[],activities:[{type:'drink_water',member_id:'p1'}]}},elapsed_seconds:0,guidance:'',temporary:[{id:'watch'}],rules:[{id:'risk'}],ongoing:{member_context:[{id:'p1'}]},corrections:'',first_frame_objects:{nearby_catalog:[{id:'cup'}]},regional_baseline:{coverage:[{region:'书桌'}]},screen_calibration_requested:true,scene_reference:{image_attached:true}};
 const wire=JSON.parse(videoPromptContext(structuredClone(input)));
 for(const k of ['camera','room','frame_offsets_ms','elapsed_seconds','temporary','rules','ongoing','first_frame_objects','regional_baseline','screen_calibration_requested','scene_reference'])assert.deepEqual(wire[k],input[k],k);
 assert.deepEqual(wire.previous,{at:'prior',analysis:{caption:'正在喝水',activities:[{type:'drink_water',member_id:'p1'}]}});
 assert.equal(wire.guidance,undefined);assert.equal(wire.corrections,undefined);
});

test('only explicit model continuity defers review; spikes and live tasks bypass it',()=>{
 const gate=new OngoingExerciseGate();
 const continuation={activity_transition:'continuing',changes:[{change:'任意新措辞'}]};
 gate.analyzed(continuation,4000,true);gate.analyzed(continuation,8000,true);
 assert.equal(gate.shouldAnalyze(9000,13000,.05,false),false);
 assert.equal(gate.shouldAnalyze(9000,13000,.10,false),true);
 assert.equal(gate.compactReview,false);
 assert.equal(gate.shouldAnalyze(16000,20000,.05,false),true);
 assert.equal(gate.compactReview,true);
 for(const result of [{activity_transition:'changed'},{activity_transition:'uncertain'},{},{...continuation,risks:[{}]}]){
  gate.analyzed(continuation,20000,true);gate.analyzed(continuation,24000,true);gate.analyzed(result,28000,result.risks?.length>0);
  assert(gate.shouldAnalyze(28000,32000,.05,false));
 }
 gate.analyzed(continuation,32000,true);gate.analyzed(continuation,36000,true);
 assert(gate.shouldAnalyze(36000,40000,.05,true));
});

test('repeated motion during a confirmed low-priority meal and a malformed reply do not restart high-frequency review',()=>{
 const gate=new OngoingExerciseGate();
 gate.analyzed({},4000,true);
 gate.analyzed({},8000,true);
 assert.equal(gate.shouldAnalyze(9000,13000,.129,false),true);
 gate.inconclusive(13000);
 assert.equal(gate.shouldAnalyze(14000,18000,.159,false),false);
 assert.equal(gate.shouldAnalyze(21000,25000,.159,false),true);
 gate.analyzed({},25000,false,true);
 assert.equal(gate.shouldAnalyze(26000,30000,.05,false),true);
});

test('an external camera produces an observation while its original recording is still unavailable',async()=>{
 const project=path.resolve('.');
 const node=new HomeNode({project,root:fs.mkdtempSync(path.resolve('desktop/data/tests/external-vision-')),secret:'test-only-external-vision-secret'});
 const camera='external-camera';
 node.running=true;
 try{
  node.store.configure('inputs',{sources:[{id:camera,videoUrl:'http://127.0.0.1:19031/camera.mjpg'}]});
  node.store.configure('pipeline',{stages:{vision:[{model:'qwen3.8-omni-flash',inputs:['image','video']}]}});
  const {Media}=await import('../src/media.mjs');
  const media=new Media(node,camera);
  const start=Date.now()-4000,end=start+2000;
  const jpeg=Buffer.from([255,216,255,217]).toString('base64');
  node.models.describe=async(frames,prompt,{video,onMedia})=>{
   assert.equal(video,null);
   assert.ok(frames.length>=2);
   onMedia({type:'keyframes',audio_present:false});
   return JSON.stringify({caption:'客厅画面',changes:[],risks:[],rule_matches:[]});
  };
  await media.analyze([],{start,end,frames:[{time:start,jpeg,score:.1},{time:end,jpeg,score:.1}]});
  assert.equal(media.previousObservation()?.analysis?.caption,'客厅画面');
 }finally{
  node.running=false;
  await node.close();
 }
});


test('an authenticated iPhone enters the shared analysis pipeline with its own camera identity',async()=>{
 const node=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/ios-vision-')),secret:'synthetic-phone-test-secret-123456789'});
 const sender='iphone-test',start=Date.now()-3500,end=start+2000;
 const jpeg=Buffer.from([255,216,255,217]).toString('base64');
 const clip={start_ms:start,end_ms:end,frames:[start,end].map(time_ms=>({time_ms,jpeg,score:.1}))};
 node.running=true;
 try{
  node.store.configure('video',{enabled:true});
  node.store.configure('pipeline',{stages:{vision:[{model:'qwen3.8-omni-flash',inputs:['image','video']}]}});
  node.mesh.peers.set('http://127.0.0.1:18800',{id:sender,seenAt:Date.now(),trusted:true,resources:{platform:'ios'}});
  node.models.describe=async(frames,prompt,{video,onMedia})=>{
   assert.equal(video,null);
   assert.equal(frames.length,2);
   onMedia({type:'frames',audio_present:false});
   return JSON.stringify({caption:'iPhone 采集画面',changes:[],risks:[],rule_matches:[]});
  };
  await assert.rejects(node.resource('capture.ios.clip',clip,sender),/在线认证/);
  node.mesh.members.add(sender);
  await assert.rejects(node.resource('capture.ios.clip',{...clip,frames:[...clip.frames].reverse()},sender),/画面帧无效/);
  assert.deepEqual(await node.resource('capture.ios.clip',clip,sender),{accepted:true});
  assert.deepEqual(await node.resource('capture.ios.clip',clip,sender),{accepted:false});
  await node.iosCapture.get(sender).job;
  const observation=node.store.value('observations/latest/'+sender);
  assert.equal(observation.source_device_id,sender);
  assert.equal(observation.analysis.caption,'iPhone 采集画面');
 }finally{
  node.running=false;
  await node.close();
 }
});

test('desk activity survives quiet breaks and daily greetings expire per member',()=>{
 const gate=new OngoingExerciseGate();
 const desk={activity_transition:'continuing',changes:[{subject:'甲',member_id:'one',change:'抬起右手触碰眼镜边缘'}],activities:[{subject:'甲',member_id:'one',type:'other',status:'active',confidence:.95}]};
 gate.analyzed(desk,4000,true);gate.analyzed(desk,8000,true);
 assert.equal(gate.shouldAnalyze(10000,12000,.05,false),false);
 assert.equal(gate.shouldAnalyze(16000,20000,.04,false),true);
 assert.equal(gate.shouldAnalyze(20000,24000,.16,false),true);
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/video-routine-')),secret:'test-only-routine-household-secret-275'});
 try{
  n.store.put('people/one/profile',{kind:'person'});n.store.put('people/two/profile',{kind:'person'});
  const rule={id:'greet',condition:'每天首次见面',oncePerDay:true,perPerson:true};
  const bucket=n.agent.videoRuleBucket(rule);
  n.store.put('rule-runs/greet/one',{bucket});assert.deepEqual(n.agent.pendingVideoRule(rule)[0].eligible_member_ids,['two']);
  n.store.put('rule-runs/greet/two',{bucket});assert.deepEqual(n.agent.pendingVideoRule(rule),[]);
  n.store.configure('video',{changeThreshold:.02,cameras:{desk:{changeThreshold:.07,clipSeconds:3}}});
  n.store.configure('video',{cameras:{desk:{changeThreshold:null}}},{patch:true});
  assert.deepEqual(n.store.value('config/video').cameras.desk,{clipSeconds:3});
 }finally{n.store.close()}
});


test('one clip maintains multiple events across cameras and retains every evidence node',()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/video-lifecycle-')),secret:'test-only-video-lifecycle-household-secret'});
 const clip={camera:'study',start:1000,end:5000};
 const action=(action,title,detail,event_id,importance='low')=>({action,title,detail,event_id,importance});
 try{
  assert.equal(applyVideoEvents(n,{event_operations:[{...action('create','学习','坐在桌前'),object_ids:['book','unknown']},action('create','猫活动','跳上椅子'),{...action('instant','喝水','喝了一口水'),offset_ms:1000,end_offset_ms:2100,object_ids:['book']}]},clip,'events/video/one',[],[{id:'book',track_id:'tracked-book',name:'书'}]).routineUpdatesOnly,false);
  const observationKey='events/video/one';
  n.store.put(observationKey,{kind:'video_observation',started_ms:clip.start,ended_ms:clip.end,analysis:{event_operations:[action('create','学习','坐在桌前'),action('create','猫活动','跳上椅子'),{action:'instant',offset_ms:1000,end_offset_ms:2100}]}});
  const instant=videoObservationEvents(n.store,observationKey).nodes.find(row=>row.phase==='instant');
  assert(instant);
  assert.deepEqual([instant.started_ms,instant.ended_ms,instant.evidence.event_key],[2000,3100,observationKey]);
  assert.deepEqual(readVideoEvent(n.store,{id:instant.id}).nodes,[instant]);
  assert.deepEqual(instant.event_objects.map(item=>item.id),['tracked-book']);
  const other={camera:'hall',start:6000,end:10000};
  const offered=activeVideoEvents(n.store,other.camera,other.end);
  assert(!offered.some(row=>row.id===instant.id));
  assert.equal(offered.length,2);assert(offered.every(row=>row.camera==='study'));
  const study=offered.find(row=>row.title==='学习').id,cat=offered.find(row=>row.title==='猫活动').id;
  const observations={sightings:[{kind:'object',object_id:'tracked-book',confidence:.93}],
   event_operations:[action('update','','带书来到走廊继续阅读',study),action('update','','走过走廊',cat)]};
  assert.equal(applyVideoEvents(n,observations,other,'events/video/two',offered).routineUpdatesOnly,false);
  assert.equal(activeVideoEvents(n.store,'hall',10000).find(row=>row.id===study).camera,'hall');
  assert.equal(activeVideoEvents(n.store,'hall',10000).find(row=>row.id===cat).camera,'study');
  const last={camera:'hall',start:11000,end:15000};
  assert.equal(applyVideoEvents(n,{event_operations:[action('end','','离开桌前并收起书本',study),action('create','猫活动','在门边停留',undefined,'normal')]},last,'events/video/three',activeVideoEvents(n.store,last.camera,last.end)).routineUpdatesOnly,false);
  assert.deepEqual(activeVideoEvents(n.store,'study',16000).map(row=>row.importance),['low','normal']);
  n.store.put('events/video/three',{kind:'video_observation',started_ms:last.start,ended_ms:last.end,analysis:{event_operations:[{action:'end',event_id:study},{action:'create'}]}});
  assert.deepEqual(videoObservationEvents(n.store,'events/video/three').nodes.map(row=>[row.phase,row.importance]),[['end','low'],['start','normal']]);
  const page=readVideoEvent(n.store,{id:study,limit:2});
  assert.deepEqual(page.nodes.map(row=>[row.phase,row.camera,row.started_ms]),[['end','hall',5000],['update','hall',5000]]);
  assert.equal(readVideoEvent(n.store,{id:study,before:page.before}).nodes[0].evidence.event_key,'events/video/one');
  assert.deepEqual(entitiesFor({},page.nodes[0]).filter(entity=>entity.kind==='object').map(entity=>entity.id),['tracked-book']);
 }finally{n.store.close()}
});


test('continued medium priority events enter backoff, while new or high priority events do not',()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/video-medium-')),secret:'test-only-video-medium-priority-secret'});
 const gate=new OngoingExerciseGate();
 const camera='hall';
 const apply=(end,op)=>{
  const analysis={event_operations:[{title:'在客厅照看婴儿',detail:'继续在椅子旁照看婴儿',...op}]};
  const offered=activeVideoEvents(n.store,camera,end);
  const result=applyVideoEvents(n,analysis,{camera,start:end-4000,end},'events/video/medium-'+end,offered);
  gate.analyzed(analysis,end,result.routineUpdatesOnly,result.highPriority);
  return result;
 };
 try{
  assert.equal(apply(4000,{action:'create',importance:'normal'}).routineUpdatesOnly,false);
  const [{id}]=activeVideoEvents(n.store,camera,5000);
  assert.equal(apply(8000,{action:'update',event_id:id,importance:'normal'}).routineUpdatesOnly,true);
  assert.equal(apply(12000,{action:'update',event_id:id,importance:'normal'}).routineUpdatesOnly,true);
  assert.equal(gate.shouldAnalyze(13000,17000,.05,false),false);
  assert.equal(gate.shouldAnalyze(13000,17000,.05,true),true);
  const critical=apply(18000,{action:'update',event_id:id,importance:'high'});
  assert.equal(critical.routineUpdatesOnly,false);
  assert.equal(critical.highPriority,true);
  assert.equal(gate.shouldAnalyze(19000,23000,.05,false),true);
 }finally{n.store.close()}
});

test('monitor matches leave cadence alone and high importance temporarily halves the frame threshold',()=>{
 const gate=new OngoingExerciseGate();
 const matching={rule_matches:[{matches:true}]};
 gate.analyzed(matching,4000,true);gate.analyzed(matching,8000,true);
 assert(!gate.shouldAnalyze(9000,13000,.05,false));
 gate.analyzed({},14000,false,true);
 assert.equal(gate.thresholdScale(73999),.5);
 assert(gate.shouldAnalyze(15000,19000,.01,false));
 assert.equal(gate.thresholdScale(74000),1);
 gate.reset();assert.equal(gate.thresholdScale(15000),1);
});

test('format correction continues the original multimodal exchange on the selected route',async()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/vision-followup-')),secret:'synthetic-vision-followup-test-only'});
 try{
  const invalid='{"bbox_2d":[1,2,3,4]}',calls=[];
  n.models.run=async(kind,body)=>{
   calls.push(structuredClone(body));
   return {_route:{index:1,provider:n.id,model:'synthetic'},choices:[{message:{content:calls.length===1?invalid:'{"no_change":true}'}}]};
  };
  const reply=await n.models.describe([{jpeg:'synthetic'}],'原始提示',{references:[],structuredVideo:true,validateReply:parseAnalysis});
  assert.equal(reply,'{"no_change":true}');
  assert.equal(calls.length,2);
  assert.equal(calls[1]._vision_route.index,1);
  const {revision,...original}=calls[1]._media;
  assert.deepEqual(original,calls[0]._media);
  assert.equal(revision.reply,invalid);
  assert.match(revision.instruction,/bbox_2d/);
  const {visionRequest}=await import('../src/model-policy.mjs');
  const messages=visionRequest(calls[1].request,calls[1]._media,{inputs:['image']}).messages;
  assert.deepEqual(messages.map(m=>m.role),['user','assistant','user']);
  assert.equal(messages[1].content,invalid);
 }finally{n.store.close()}
});

test('a recently observed activity gets one review when the camera settles without another motion clip',async()=>{
 const at=Date.now(),camera='living-room';
 const store={
  prefix:key=>key==='life/event-current/'?{one:{id:'one',camera,observed_ms:at-6000}}:{},
  value:key=>key==='observations/latest/'+camera?{camera,at:new Date(at-6000).toISOString(),analysis:{occupancy:'present'}}:null
 };
 const {Media}=await import('../src/media.mjs');
 const {prototype}=Media;
 const media={n:{store},sourceId:camera,baseline:{quietSince:at-3200},clipQueue:[],ring:[{time:at-3700},{time:at}],previousObservation:prototype.previousObservation};
 assert.equal(prototype.activitySettledClip.call(media,at)?.reason,'activity_settled');
 assert.equal(prototype.activitySettledClip.call(media,at+31000),null);
});

test('tail comparison waits for a persistent stable change and cancels transient changes',async()=>{
 const {ReviewedFrameGate}=await import('../src/video-gate.mjs');
 const gate=new ReviewedFrameGate(),threshold=.02;
 const old=Buffer.alloc(2304,100),changed=Buffer.from(old);
 for(let y=8;y<20;y++)for(let x=44;x<52;x++)changed[y*64+x]=180;
 gate.remember({time:1000,luma:old});
 const score=(time,luma,score=0)=>gate.score({time,luma,score},threshold);
 assert.equal(score(2000,changed,.08),0);
 assert.equal(score(2400,old),0);
 assert.equal(score(5400,old),0);
 assert.equal(score(6000,changed,.08),0);
 for(let t=6500;t<9000;t+=500)assert.equal(score(t,changed),0);
 assert.ok(score(9000,changed)>=threshold);
 gate.remember({time:9000,luma:changed});
 assert.equal(score(12000,changed),0);
});

test('external snapshots can confirm persistent change across a slow sample gap',async()=>{
 const {Media}=await import('../src/media.mjs');
 const {ReviewedFrameGate}=await import('../src/video-gate.mjs');
 const camera='sparse-camera',at=60000,original=Buffer.alloc(2304,100),changed=Buffer.from(original);
 for(let y=5;y<27;y++)for(let x=22;x<51;x++)changed[y*64+x]=180;
 const gate=new ReviewedFrameGate();
 gate.remember({time:1000,luma:original});
 const media={sourceId:camera,n:{inputs:{source:id=>id===camera?{}:null}},reviewedFrameGate:gate,
  clipGate:{reset(){}},clipQueue:[],ring:[]};
 const observe=(time,luma)=>{
  const frame={time,luma,score:.06};
  media.ring.push(frame);
  return Media.prototype.reviewedFrameClip.call(media,frame,.02,null);
 };
 assert.equal(observe(at,changed),null);
 assert.equal(observe(at+5000,original),null);
 assert.equal(observe(at+10000,changed),null);
 const clip=observe(at+15000,changed);
 assert.equal(clip.reason,'stable_change_since_review');
 assert.equal(clip.end-clip.start,4000);
 assert.deepEqual(clip.frames.map(frame=>frame.time),[at+15000]);
});
