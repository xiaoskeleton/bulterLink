import assert from 'node:assert/strict';
import test from 'node:test';
import core from '../../app/src/main/assets/core/home-video-batch.js';
import sampling from '../../app/src/main/assets/core/video-sampling.js';
import suppression from '../../app/src/main/assets/core/keyframe-suppression.js';
import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import {parseHomeVideoReports,videoReviewWindows} from '../src/harness-video-review.mjs';
import {cameraEvidence} from '../src/camera-evidence.mjs';
import {reviewPreview, ffmpeg} from '../src/video-tools.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import path from 'node:path';

const {HomeVideoBatch, DEFAULT_INTERVAL} = core;
const luma = Array(64 * 36).fill(100);
const frame = (id, at, camera = 'camera-1', pose = 1, signature = luma) =>
 ({id, at, camera, pose, signature, room: '书房', device: 'Mate 30', original: 'original/' + id, before: 'before/' + id});

test('repeated motion suppresses a camera locally and recovers after quiet', () => {
 const gate=new suppression.KeyframeSuppression((before,after,width,mask,earlier,changed)=>{
  for(let row=0;row<3;row++)changed.fill(1,row*width,row*width+8);
  return .06;
 });
 const input={pose:1,signature:luma,threshold:.02};
 const first=gate.inspect('living',{...input,at:1000});
 assert.equal(first.keep,true);
 gate.accept(first);
 const second=gate.inspect('living',{...input,at:2000,before:luma});
 assert.equal(second.keep,true);
 gate.accept(second);
 assert.equal(gate.inspect('living',{...input,at:3000,before:luma}).keep,false);
 assert.equal(gate.inspect('bedroom',{...input,at:3000,before:luma}).keep,true);
 assert.equal(gate.inspect('living',{...input,at:4000,before:luma,priority:true}).keep,true);
 assert.equal(gate.inspect('living',{...input,at:180000,before:luma}).keep,true);
});

test('whole-home capacity counts only distinct camera/pose representatives', () => {
 const queue = new HomeVideoBatch();
 for (let i = 0; i < 14; i++) queue.add(frame('frame-' + i, i, 'camera-' + i));
 queue.add(frame('later', 50, 'camera-1'));
 assert.equal(queue.ready(50), null);
 queue.add(frame('new-pose', 5, 'camera-1', 2));
 const batch = queue.claim('b1', 51);
 assert.equal(batch.reason, 'capacity');
 assert.equal(batch.frames.length, 15);
 const firstPose = batch.frames.find(row => row.id === 'frame-1');
 assert.deepEqual(firstPose.occurrences.map(row => row.at), [1, 50]);
 assert.equal(firstPose.occurrences[1].original, 'original/later');
 assert.equal(firstPose.occurrences[1].before, 'before/later');
 assert.ok(!('signature' in firstPose));
 assert.deepEqual(batch.frames.map(row => row.at), batch.frames.map(row => row.at).sort((a,b) => a-b));
});

test('claims and restored oversized batches preserve remaining frames without exceeding the image limit', () => {
 const old = new HomeVideoBatch(undefined,{limit:20});
 for(let i=0;i<23;i++)old.add(frame('frame-'+i,i,'camera-'+i));
 const allGroups=structuredClone(old.groups);
 const batch=old.claim('legacy',25);
 assert.equal(batch.frames.length,20);
 assert.equal(old.groups.length,3);
 const legacy={...old.snapshot(),pendingGroups:allGroups,groups:[],pending:{...batch,
  frames:allGroups.map(({representative,occurrences})=>({...representative,occurrences}))}};
 const restored=new HomeVideoBatch(legacy);
 assert.equal(restored.pending.frames.length,15);
 assert.equal(restored.groups.length,8);
 restored.complete('legacy');
 const rest=restored.claim('remainder',DEFAULT_INTERVAL+30);
 assert.deepEqual(rest.frames.map(f=>f.at),[15,16,17,18,19,20,21,22]);
});

test('confirmed changes accumulate into one file-backed batch across the inline limit and restart',()=>{
 const queue=new HomeVideoBatch();
 for(let i=0;i<17;i++){
  const id='change-'+i;
  queue.add({...frame(id,i),window:{id,reason:'event_change_check'},tiles:[{id,at:i,original:id+'.jpg'}]},i);
 }
 const batch=queue.claim('file-batch',3000);
 assert.equal(batch.localEvidence,true);
 assert.equal(batch.frames.length,17);
 assert.equal(queue.groups.length,0);
 const restored=new HomeVideoBatch(JSON.parse(JSON.stringify(queue.snapshot())));
 assert.deepEqual(restored.pending,batch);
 assert.equal(restored.requeue(batch.id),true);
 assert.deepEqual(restored.claim('retry',3001).frames,batch.frames);
});

test('automatic reviews and retries observe the five-minute interval even after restart',()=>{
 const queue=new HomeVideoBatch(undefined,{limit:1});
 queue.add(frame('first',1000));
 const first=queue.startReview('first-batch',1000);
 assert.equal(first.id,'first-batch');
 queue.add(frame('later',2000));
 const restored=new HomeVideoBatch(JSON.parse(JSON.stringify(queue.snapshot())),{limit:1});
 assert.equal(restored.startReview('too-soon',300999),null);
 assert.deepEqual(restored.startReview('retry',301000),first);
 restored.complete(first.id);
 restored.trigger({id:'priority',kind:'critical',at:301001});
 assert.equal(restored.startReview('still-too-soon',600999),null);
 const next=restored.startReview('next',601000);
 assert.equal(next.reason,'critical');
 assert.deepEqual(next.frames.map(row=>row.id),['later']);
});

test('closed windows roll a thirty-second merge wait capped by the oldest window',()=>{
 const windowFrame=(id,at,camera)=>({...frame(id,at,camera),window:{id}});
 const queue=new HomeVideoBatch();
 queue.add(windowFrame('a',1,'room-a'),1000);
 assert.equal(queue.ready(30999),null);
 queue.add(windowFrame('b',2,'room-b'),29000);
 assert.equal(queue.ready(31000),null);
 assert.equal(queue.ready(59000),'window_wait');
 const saved=new HomeVideoBatch(JSON.parse(JSON.stringify(queue.snapshot())));
 assert.equal(saved.claim('mixed',59000).frames.length,2);

 const long=new HomeVideoBatch();
 long.add(windowFrame('old',10,'room-a'),1000);
 long.add(windowFrame('recent',20,'room-a'),DEFAULT_INTERVAL-1000);
 assert.equal(long.ready(DEFAULT_INTERVAL),null);
 assert.equal(long.ready(DEFAULT_INTERVAL+1000),'interval');
});

test('local movement keeps its own frame, while duplicate-only windows still expire', () => {
 const queue = new HomeVideoBatch();
 const changed = [...luma];
 for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) changed[y * 64 + x] = 150;
 queue.add(frame('a', 1));
 queue.add(frame('b', 2, 'camera-1', 1, changed));
 queue.add(frame('c', 3));
 assert.equal(queue.ready(DEFAULT_INTERVAL), null);
 const batch = queue.claim('window', DEFAULT_INTERVAL + 1);
 assert.equal(batch.frames.length, 2);
 assert.equal(batch.frames[0].occurrences.length, 2);
});

test('pending batches survive restore and new user input preserves queued evidence', () => {
 const queue = new HomeVideoBatch();
 queue.add(frame('a', 1));
 queue.trigger({id:'review',kind:'review',at:2});
 const sent = queue.claim('before-interrupt', 2);
 const restored = new HomeVideoBatch(JSON.parse(JSON.stringify(queue.snapshot())));
 restored.add(frame('later', 3));
 restored.trigger({id:'ask',kind:'user',at:4});
 assert.deepEqual(restored.pending, sent);
 assert.equal(restored.claim('busy', 4), null);
 assert.equal(restored.complete('wrong'), false);
 assert.equal(restored.complete('before-interrupt'), true);
 assert.equal(restored.claim('next', 4).frames[0].id, 'later');
});

test('an interrupted batch can merge with arrivals before it is claimed again', () => {
 const queue = new HomeVideoBatch(undefined, {limit:2});
 queue.add(frame('a', 1));
 queue.add(frame('b', 2, 'camera-2'));
 assert.equal(queue.claim('interrupted', 3).frames.length, 2);
 queue.add(frame('repeat', 4));
 queue.trigger({id:'question',kind:'user',at:5});
 assert.equal(queue.requeue('interrupted'), true);
 const merged = queue.claim('resumed', 6);
 assert.equal(merged.reason, 'user');
 assert.deepEqual(merged.frames[0].occurrences.map(row => row.id), ['a','repeat']);
 assert.equal(merged.frames[1].id, 'b');
 assert.equal(queue.requeue('interrupted'), false);
});

test('wire payload retains source geometry and a portrait preview is letterboxed to 960×540', async () => {
 const root = path.join(import.meta.dirname, '..', '..');
 const directory = mkdtempSync(path.join(root, 'desktop', 'home-video-preview-test-'));
 try {
  const file = path.join(directory, 'original.ppm');
  writeFileSync(file, Buffer.concat([Buffer.from('P6\n20 40\n255\n'), Buffer.alloc(20 * 40 * 3, 200)]));
  const queue = new HomeVideoBatch(undefined, {limit:1});
  queue.add({...frame('a', 1), original:file, width:20, height:40});
  const [representative] = queue.claim('preview', 2).frames;
  const image = await reviewPreview(root, representative.original);
  const pixels = execFileSync(ffmpeg(root), ['-v','error','-i','pipe:0','-f','rawvideo','-pix_fmt','gray','pipe:1'],
   {input:image, windowsHide:true, maxBuffer:600000});
  assert.equal(pixels.length, 960 * 540);
  assert.ok(pixels[270 * 960 + 20] < 20);
  assert.ok(pixels[270 * 960 + 480] > 160);
  assert.deepEqual([representative.width, representative.height], [20,40]);
  const observed = {
   n:{project:root,inputs:{source:()=>({room:'书房',name:'Mate 30'})}},
   cameraFrames:async ({from})=>{
    const at=Date.parse(from);
    return {frames:at===1500?[]:[{time_ms:at+19,jpeg:image.toString('base64')}]};
   }
  };
  const result=await cameraEvidence(observed,{camera:'mate30',mode:'fixed',from_ms:1000,to_ms:2000,count:3});
  assert.deepEqual(result.missing_at_ms,[1500]);
  assert.deepEqual(result.frames.map(row=>[row.device,row.requested_at_ms,row.captured_at_ms]),
   [['Mate 30',1000,1019],['Mate 30',2000,2019]]);
 } finally {
  rmSync(directory, {recursive:true, force:true});
 }
});

test('range sampling has an inclusive schedule and retains the most informative available changes', () => {
 const fixed=sampling.samplingPlan({mode:'fixed',from_ms:1000,to_ms:5000,count:9},0);
 assert.deepEqual(fixed.times,[1000,1500,2000,2500,3000,3500,4000,4500,5000]);
 assert.deepEqual(sampling.samplingPlan({mode:'point',at_ms:'current'},1234).times,[1234]);
 const candidates=[0,2,7,7,8].map((signature,index)=>({signature:[signature],identity:index,requested_at_ms:index}));
 assert.deepEqual(sampling.selectChanges(candidates,2,(a,b)=>Math.abs(a[0]-b[0])).map(row=>row.requested_at_ms),[1,2]);
 assert.throws(()=>sampling.samplingPlan({mode:'fixed',from_ms:0,to_ms:100,count:13},0));
});

test('daily archive opens at 03:00 in Shanghai, survives leader changes and retries failures', () => {
 const due=Date.parse('2026-11-28T03:00:00+08:00');
 assert.equal(meshRules.dailyArchiveDue(due-1,0,0),false);
 assert.equal(meshRules.dailyArchiveDue(due,0,0),true);
 assert.equal(meshRules.dailyArchiveDue(due+1000,0,due),false);
 assert.equal(meshRules.dailyArchiveDue(due+15*60000,0,due),true);
 assert.equal(meshRules.dailyArchiveDue(due+3600000,due+1000,due),false);
 assert.equal(meshRules.dailyArchiveDue(due+86400000,due+1000,due),true);
});

test('two windows from the same camera require independent event results',()=>{
 const windows=videoReviewWindows({at:9000,signals:[{camera:'bedroom'}],frames:[
  {...frame('first',2000,'living'),window:{id:'w1',start_ms:1000,end_ms:3000}},
  {...frame('second',8000,'living'),window:{id:'w2',start_ms:7000,end_ms:9000}}
 ]});
 assert.deepEqual(windows,[{window_id:'w1',camera:'living',start_ms:1000,end_ms:3000},
  {window_id:'w2',camera:'living',start_ms:7000,end_ms:9000},{window_id:'live:bedroom',camera:'bedroom',start_ms:9000,end_ms:9000}]);
 const report=(window_id,camera='living')=>({camera,window_id,analysis:{no_change:true}});
 const reports=[report('w1'),report('w2'),report('live:bedroom','bedroom')];
 assert.deepEqual(parseHomeVideoReports(JSON.stringify({reports}),windows).reports,reports);
 for(const bad of [reports.slice(1),[report(),...reports.slice(1)],[report('w2'),...reports.slice(1)]]){
  assert.throws(()=>parseHomeVideoReports(JSON.stringify({reports:bad}),windows),/窗口/);
 }
});
