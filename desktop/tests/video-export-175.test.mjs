import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import{spawnSync}from'node:child_process';import{HomeNode}from'../src/node.mjs';import{exportVideoWindow}from'../src/video-window.mjs';import{ffmpeg}from'../src/video-tools.mjs';
import {fixtureVideo} from './media-fixtures.mjs';
test('PC exports the requested original-rate time range and removes audio when disabled',async()=>{
 const project=path.resolve('.');
 const n=new HomeNode({project,root:fs.mkdtempSync(path.resolve('desktop/data/tests/videoexport175-')),secret:'synthetic-video-export-household-175'});
 n.running=true;
 try{
  const file='synthetic-original.mp4';
  const source=fixtureVideo(path.join(n.root,'recordings',file));
  const started=Date.now()-10000;
  n.store.put('recordings/index/'+n.id+'/'+file,{
   file,device:n.id,owner_node_id:n.id,started_ms:started,ended_ms:started+4000,bytes:fs.statSync(source).size,complete:true
  });
  for(const audio of [true,false]){
   n.store.configure('video',{audioAnalysis:audio});
   const clip=await exportVideoWindow(n,n.id,started+500,started+3500);
   assert.equal(clip.ended_ms-clip.started_ms,3000);
   const output=path.join(n.root,'tmp',audio?'with-audio.mp4':'without-audio.mp4');
   fs.writeFileSync(output,Buffer.from(clip.data,'base64'));
   const result=spawnSync(ffmpeg(project),['-hide_banner','-i',output,'-progress','pipe:1','-f','null','-'],{
    encoding:'utf8',windowsHide:true
   });
   assert.equal(result.status,0,result.stderr);
   assert.equal(/Audio:/.test(result.stderr),audio,result.stderr);
   // The first or last frame can fall on a trim boundary. Allow up to two 30 fps frames.
   const frames=[...result.stdout.matchAll(/^frame=(\d+)/gm)].map(match=>Number(match[1]));
   assert.ok(Math.abs(Math.max(...frames)-90)<=2,result.stdout);
   const seconds=Number(result.stderr.match(/Duration: 00:00:(\d+\.\d+)/)?.[1]);
   assert.ok(Math.abs(seconds-3)<=2/30,result.stderr);
  }
 }finally{n.running=false;n.store.close()}
});

test('a growing capture can be exported before its file timestamp reaches the analysis window',async()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/live-video-window-')),secret:'synthetic-live-video-window-test-only'});
 try{
  const file='live-fixture.mp4';
  fixtureVideo(path.join(n.root,'recordings',file));
  const camera='external-camera',started_ms=Date.now()-4000;
  let scanned=0;
  n.inputs.feeds.set(camera,{recording:true,scan:()=>scanned++,liveRecording:()=>({file,started_ms,ended_ms:Date.now()})});
  const clip=await exportVideoWindow(n,camera,started_ms+500,started_ms+3500);
  assert.equal(scanned,1);
  assert.equal(clip.video_present,true);
  assert.equal(clip.ended_ms-clip.started_ms,3000);
 }finally{n.inputs.feeds.clear();n.store.close()}
});
