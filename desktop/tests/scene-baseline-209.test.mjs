import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {SceneBaseline} from '../src/scene-baseline.mjs';

test('camera retains its baseline through long occlusion, prefers the original frame, and accepts a verified durable layout change',async()=>{
 const root=mkdtempSync(path.join(process.cwd(),'scene-baseline-test-'));
 try{
  const b=new SceneBaseline({root},'fixture'),now=Date.now()-700000;
  const clear=Buffer.from(Array.from({length:2304},(_,i)=>i%64<32?35:180));
  const shifted=Buffer.from(clear.map(x=>x===35?180:35));
  const feed=(luma,from,until,score=0)=>{for(let t=from;t<=until;t+=2000)b.sample({time:now+t,score,jpeg:'sample-'+t},luma)};
  feed(clear,0,16000);
  const original=b.reference();
  assert.ok(original);assert.equal(original.image,null);
  assert.equal((await b.referenceForAnalysis(now+16000,()=>assert.fail('unneeded media read'))).image,null);
  feed(shifted,30000,34000);
  assert.equal(b.reference().captured_at,original.captured_at);assert.ok(b.reference().image);
  assert.equal(b.reference(now+16000).image,null);
  const fallback=await b.referenceForAnalysis(now+34000,async()=>{throw Error('segment pending')});
  assert.equal(fallback.image_source,'sampled_preview');
  const reference=await b.referenceForAnalysis(now+34000,async at=>{
   assert.equal(at,Date.parse(original.captured_at));
   return 'original-jpeg';
  });
  assert.equal(reference.image_source,'original_recording');
  assert.equal((await b.referenceForAnalysis(now+34000,()=>assert.fail('cached media'))).image,'original-jpeg');
  feed(shifted,36000,640000);
  assert.ok(b.reference(now+640000).image);
  b.classify({type:'temporary_occlusion',confidence:1},now+640000);feed(shifted,642000,648000);
  assert.equal(b.reference().captured_at,original.captured_at);
  feed(shifted,650000,662000);
  assert.equal(b.reference().captured_at,original.captured_at);
  b.classify({type:'camera_repositioned',confidence:.95},now+648000);
  feed(shifted,664000,666000);
  assert.notEqual(b.reference().captured_at,original.captured_at);
  assert.equal(b.reference().image,null);
 }finally{rmSync(root,{recursive:true,force:true})}
});

test('calibration uses the room outside the screen and rejects references with a different mask',()=>{
 const root=mkdtempSync(path.join(process.cwd(),'scene-baseline-test-'));
 try{
  const b=new SceneBaseline({root},'fixture'),now=Date.now()-60000,region=[.75,0,.25,1];
  const pixels=(screen,reverse=false)=>Buffer.from(Array.from({length:2304},(_,i)=>{
   const x=i%64;return x>=48?screen:(x<24)!==reverse?20:75;
  }));
  for(let i=0;i<=8;i++)b.sample({time:now+2000*i,score:0,jpeg:'baseline'},pixels(i%2?255:0),region);
  const initial=b.reference();
  assert.equal(initial?.lighting,'dark');
  assert.equal(initial.image,null);
  const reloaded=new SceneBaseline({root},'fixture');
  reloaded.sample({time:now+18000,score:0,jpeg:'new'},pixels(255),region);
  assert.deepEqual(reloaded.reference(),initial);
  reloaded.sample({time:now+20000,score:.2,jpeg:'moved'},pixels(255,true),region);
  assert.equal(reloaded.reference()?.image,'baseline');
  reloaded.sample({time:now+22000,score:0,jpeg:'different mask'},pixels(255),[.74,0,.25,1]);
  assert.equal(reloaded.reference(),null);
 }finally{rmSync(root,{recursive:true,force:true})}
});

test('manual calibration uses stable scene geometry even when local movement resets the automatic gate',()=>{
 const root=mkdtempSync(path.join(process.cwd(),'scene-baseline-test-'));
 try{
  const baseline=new SceneBaseline({root},'fixture'),now=Date.now()-120000;
  const clear=Buffer.from(Array.from({length:2304},(_,i)=>i%64<32?35:180));
  const moved=Buffer.from(clear.map(value=>215-value));
  for(let t=0;t<=16000;t+=2000)baseline.sample({time:now+t,score:0,jpeg:'before-'+t},clear);
  const original=baseline.reference();
  assert.ok(original);
  const request=now+18000;
  for(let t=18000;t<24000;t+=2000){
   const frame=t<22000?clear:moved;
   assert.equal(baseline.sample({time:now+t,score:.08,jpeg:'moving-'+t},frame,null,request),undefined);
  }
  for(const t of [24000,26000])assert.equal(baseline.sample({time:now+t,score:.06,jpeg:'fresh-'+t},moved,null,request),undefined);
  assert.equal(baseline.reference().captured_at,original.captured_at);
  const saved=baseline.sample({time:now+28000,score:.06,jpeg:'fresh'},moved,null,request);
  assert.equal(saved?.at,now+28000);
  assert.equal(baseline.reference().captured_at,new Date(now+28000).toISOString());
 }finally{rmSync(root,{recursive:true,force:true})}
});
