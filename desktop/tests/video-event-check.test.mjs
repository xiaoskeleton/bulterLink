import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import VideoClipGate from '../../app/src/main/assets/core/video-clip-gate.js';
import {HarnessVideoReview} from '../src/harness-video-review.mjs';
import {receiveIOSClip} from '../src/ios-capture.mjs';
import {fixtureJpeg} from './media-fixtures.mjs';

test('the event gate samples one fixed window and preserves a short peak and the quiet tail',()=>{
 const gate=new VideoClipGate(),policy={quickCheck:true,clipSeconds:1,settleSeconds:.333};
 const frames=[
  [0,0],[300,.1],[600,.03],[900,.85],[1000,.83],[1300,.4],
  [1800,.6],[2300,0],[2800,0],[3100,0],[3300,0],[3600,.7]
 ];
 const clips=frames.map(([offset,score])=>gate.push({time:10000+offset,score},policy)).filter(Boolean);
 assert.equal(clips.length,1);
 const [clip]=clips;
 assert.equal(clip.start,10300);
 assert.equal(clip.end,13300);
 assert.deepEqual(clip.frames.map(frame=>frame.time),[10300,10900,11800,13300]);
 assert.equal(clip.frames[3].score,0);
 assert.equal(gate.start,13600);
});

test('the coordinator sends only binary positives to the Agent queue and carries the previous tail',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'butler-event-check-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const camera='camera-1',rows=[],requests=[],meta=new Map(),values=new Map();
 values.set('config/video',{enabled:true});
 values.set('life/event-current/event/camera-1',{
  id:'event',camera,activity_label:'整理餐桌',observed_ms:Date.now()-60000
 });
 const answers=['0','可能发生了变化','1','0'];
 const n={id:'host',root,project:process.cwd(),running:true,private:{harnessActive:true,harnessVideo:true},
  mesh:{members:new Set([camera]),live:()=>[{id:camera,resources:{platform:'ios'}}]},
  inputs:{source:()=>null},domain:{room:()=>'',terminalName:()=>camera},
  householdHarness:{available:()=>true},
  store:{value:(key,fallback)=>values.get(key)??fallback,prefix:prefix=>
   Object.fromEntries([...values].filter(([key])=>key.startsWith(prefix))),
   meta:(key,fallback)=>meta.get(key)??fallback,setMeta:(key,value)=>meta.set(key,value),
   put:(key,value)=>values.set(key,value)},
  record:(kind,value)=>rows.push({kind,...value}),
  models:{describe:async (images,prompt,options)=>{
   requests.push({images,prompt,options});
   options.onMedia({call_id:'call-'+requests.length,usage:{total_tokens:143}});
   return answers.shift();
  }}
 };
 n.harnessVideo=new HarnessVideoReview(n);
 const first=Date.now()-14000,shot=fixtureJpeg();
 const offer=async (index,ios=false)=>{
  const start=first+index*3500,end=start+3000;
  const frames=[0,700,1450,2950].map((offset,i)=>({time:start+offset,jpeg:shot,score:i===3?0:.7}));
  const body={camera,start_ms:start,end_ms:end,reason:'event_change_check',quick_check:true};
  const result=ios?await receiveIOSClip(n,{...body,frames:frames.map(({time,...frame})=>({...frame,time_ms:time}))},camera):
   await n.harnessVideo.ingest({...body,frames});
  assert.deepEqual(result,{accepted:true});
  await Promise.all(n.harnessVideo.changeChecks.get(camera)?.values()||[]);
  return frames;
 };
 const initial=await offer(0);
 assert.equal(requests[0].images.length,1);
 assert.deepEqual(requests[0].options.references,[]);
 assert.equal(requests[0].options.maxTokens,8);
 assert.equal(requests[0].options.directVision,true);
 assert.match(requests[0].prompt,/整理餐桌/);
 assert.equal(n.harnessVideo.queue.groups.length,0);
 const baseline=meta.get('video-event-check-baseline:'+camera);
 assert.equal(baseline.time,initial.at(-1).time);
 await offer(1);
 assert.equal(rows.at(-1).status,'error');
 assert.deepEqual(meta.get('video-event-check-baseline:'+camera),baseline);
 assert.equal(n.harnessVideo.queue.groups.length,0);
 const positive=await offer(2,true);
 assert.equal(requests[2].images.length,2);
 assert.equal(requests[2].images[0].jpeg,baseline.jpeg);
 assert.match(requests[2].prompt,/第一张单图是上一轮尾帧/);
 const [group]=n.harnessVideo.queue.groups;
 assert.deepEqual(group.representative.tiles.map(tile=>tile.at),positive.map(frame=>frame.time));
 assert.ok(group.representative.tiles.every(tile=>existsSync(path.join(root,'frames',tile.original))));
 assert.equal(n.harnessVideo.queue.ready(group.receivedAt+2999),null);
 assert.equal(n.harnessVideo.queue.ready(group.receivedAt+3000),'event_change');
 values.set('scene/pose/'+camera,{revision:1});
 await offer(3);
 assert.equal(requests[3].images.length,1);
 assert.deepEqual(rows.map(row=>row.status),['ok','error','ok','ok']);
 assert.equal(n.harnessVideo.queue.groups.length,1);
});

test('an in-flight Agent leaves positive windows queued, then consumes a single chronological batch from local files',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'butler-video-backlog-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const meta=new Map(),batches=[],seen=[];
 const n={id:'host',root,project:process.cwd(),running:true,private:{harnessActive:true,harnessVideo:true},
  inputs:{source:()=>null,feeds:new Map()},domain:{room:()=>'',terminalName:camera=>camera},
  store:{value:(key,fallback)=>key==='config/harness_video'?{limit:4}:fallback,
   prefix:()=>({}),meta:(key,fallback)=>meta.get(key)??fallback,setMeta:(key,value)=>meta.set(key,value),put:()=>{}},
  timeline:{sceneKnowledge:{context:()=>null}},
  agent:{active:false,tools:()=>[]},
  models:{memberReferences:{build:async()=>({members:[],references:[]})}},
  modelLimits:{trip:()=>null,reserve:async()=>({}),finish:async()=>{}},
  record:(kind,value)=>{if(kind==='video_error')throw Error(value.error);},
  householdHarness:{available:()=>true,model:()=> 'fixture',run:async (_lane,{content,call})=>{
   assert.equal(content.filter(part=>part.type==='image').length,0);
   assert.match(content[0].text,/read_video_batch_frames/);
   const batch=review.queue.pending;
   batches.push(batch);
   await assert.rejects(call('read_video_batch_frames',{start_frame:10}),/顺序/);
   let start=1;
   while(start){
    const page=await call('read_video_batch_frames',{start_frame:start});
    assert.equal(page.images.length,1);
    seen.push(...page.data.frames);
    start=page.data.next_frame;
   }
   return {reason:'end_turn',text:JSON.stringify({reports:batch.frames.map(frame=>({
    camera:frame.camera,window_id:frame.window.id,analysis:{no_change:true}
   }))})};
  }}
 };
 const review=new HarnessVideoReview(n);
 review.running=Promise.resolve();
 const start=Date.now()-20000,jpeg=fixtureJpeg();
 for(let i=0;i<5;i++){
  const at=start+i*100;
  const camera='camera-'+i;
  const frames=[0,600,1600,2900].map(offset=>({time:at+offset,jpeg}));
  review.enqueueChange(camera,{start:at,end:at+3000},'window-'+i,0,frames);
 }
 review.tick();
 assert.equal(batches.length,0);
 assert.equal(review.queue.groups.length,5);
 review.running=null;
 review.tick();
 await review.running;
 assert.equal(batches.length,1);
 assert.equal(batches[0].frames.length,5);
 assert.equal(batches[0].localEvidence,true);
 assert.equal(review.queue.pending,null);
 assert.equal(seen.length,20);
 assert.deepEqual(seen.map(frame=>frame.frame_no),Array.from({length:20},(_,i)=>i+1));
 assert.deepEqual(seen.map(frame=>frame.at_ms),seen.map(frame=>frame.at_ms).sort((a,b)=>a-b));
});
