import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureJpeg} from './media-fixtures.mjs';
import {createKeyframeSheet,selectKeyframes} from '../src/keyframes.mjs';
import {visionRequest} from '../src/model-policy.mjs';
import {VideoClipGate} from '../src/video-gate.mjs';
import {visualScore} from '../src/visual-gate.mjs';

test('concentrated movement triggers the local score while a masked patch stays quiet',()=>{
 const old=Buffer.alloc(64*36,100),current=Buffer.from(old),mask=new Uint8Array(old.length);
 for(let y=6;y<10;y++)for(let x=8;x<12;x++){
  current[y*64+x]=190;
  mask[y*64+x]=1;
 }
 assert.ok(16/old.length<.02);
 assert.ok(visualScore(old,current,64)>.02);
 assert.equal(visualScore(old,current,64,mask),0);
});

test('selection keeps the frame before motion and a brief peak between regular sample times',()=>{
 const gate=new VideoClipGate();
 const scores=[0,.04,.05,.03,.92,.03,.05,0,0,0,0];
 let clip;
 for(const [i,score] of scores.entries())clip=gate.push({time:1000+i*333,score})||clip;
 assert.ok(clip);
 const kept=selectKeyframes(clip.frames);
 assert.ok(kept.length<=4);
 assert.equal(kept[0].time,1000);
 assert.ok(kept.some(f=>f.score===.92));
 assert.equal(kept.at(-1).time,clip.frames.at(-1).time);
});

test('the real JPEG sheet is used only in picture dispatch and audio and references remain separate',async()=>{
 const jpeg=fixtureJpeg();
 const frames=[0,400,900,1700].map(offset_ms=>({jpeg,offset_ms}));
 const sheet=await createKeyframeSheet(process.cwd(),frames);
 assert.ok(sheet,'Keyframe sheets need desktop/.venv with Pillow installed');
 assert.equal(Buffer.from(sheet,'base64').subarray(0,2).toString('hex'),'ffd8');
 const media={kind:'video_clip',prompt:'关键帧',frames,sheet,video:{data:'fixture'},audio:{wav:'fixture'},
  references:[{type:'image_url',image_url:{url:'data:image/jpeg;base64,reference'}}]};
 const pictures=visionRequest({},media,{inputs:['image','audio']}).messages[0].content;
 assert.equal(pictures.filter(x=>x.type==='image_url').length,2);
 assert.equal(pictures.filter(x=>x.type==='input_audio').length,1);
 const native=visionRequest({},media,{inputs:['video','image']}).messages[0].content;
 assert.equal(native.filter(x=>x.type==='video_url').length,1);
 assert.equal(native.filter(x=>x.type==='image_url').length,1);
});

test('pure exposure oscillation no longer starts a clip, but local movement during it still does',()=>{
 const width=64,height=36,start=1000,dim=Buffer.from(Array.from({length:width*height},(_,i)=>42+(i*7)%43));
 const bright=Buffer.from(dim.map(v=>v+48)),moving=Buffer.from(bright);
 for(let y=10;y<15;y++)for(let x=20;x<25;x++)moving[y*width+x]=220;
 const oldGate=new VideoClipGate(),gate=new VideoClipGate();let oldClips=0,newClips=0;
 for(let i=1;i<=36;i++){
  const [previous,current]=i%2?[dim,bright]:[bright,dim];
  if(oldGate.push({time:start+i*333,score:1}))oldClips++;
  if(gate.push({time:start+i*333,score:visualScore(previous,current,width,null,i>1?current:null)}))newClips++;
 }
 assert.ok(oldClips>=2);assert.equal(newClips,0);
 assert.ok(visualScore(dim,moving,width)>.02);
 assert.ok(visualScore(moving,dim,width)>.02);
});

test('structured native video includes explicitly numbered originals before reference images',()=>{
 const content=visionRequest({},{kind:'video_clip',prompt:'check',structured_video:true,
  video:{data:'clip'},frames:[{jpeg:'frame1'},{jpeg:'frame2'}],
  references:[{type:'image_url',image_url:{url:'reference'}}]}, {inputs:['video','image']}).messages[0].content;
 assert.deepEqual(content.flatMap(part=>part.type==='text'&&/^原图 \d+$/.test(part.text)?[part.text]:[]),['原图 1','原图 2']);
 assert.deepEqual(content.filter(part=>part.type==='image_url').map(part=>part.image_url.url),['data:image/jpeg;base64,frame1','data:image/jpeg;base64,frame2','reference']);
 assert.ok(content.some(part=>part.type==='video_url'));
});
