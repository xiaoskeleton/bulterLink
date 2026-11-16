import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {HomeNode} from '../src/node.mjs';
import {Media} from '../src/media.mjs';
const project=path.resolve(import.meta.dirname,'../..');
const create=async(root)=>{const n=new HomeNode({project,root:root||fs.mkdtempSync(path.join(project,'desktop/data/tests/source-')),secret:randomBytes(32).toString('hex')});await n.start({join:false,loadModels:false});return n};
test('Refresh replaces the same tab lease, stale page cannot release it, permission reservation never advertises active capture',async()=>{
 const n=await create();try{const m=n.media;
  m.heartbeat({claim:true,client_id:'tab-a',page_id:'old'});
  assert.equal(m.captureStatus().camera,false);assert.equal(m.captureStatus().microphone_active,false);
  m.heartbeat({claim:true,client_id:'tab-a',page_id:'refreshed'});
  assert.equal(m.heartbeat({release:true,client_id:'tab-a',page_id:'old'}).released,false);
  assert.throws(()=>m.heartbeat({client_id:'tab-a',page_id:'old'}),e=>e.code==='capture_stale');
  assert.throws(()=>m.heartbeat({claim:true,client_id:'tab-b',page_id:'other'}),e=>e.code==='capture_busy');
  m.heartbeat({release:true,client_id:'tab-a',page_id:'refreshed'});
  assert(m.heartbeat({claim:true,client_id:'tab-b',page_id:'other'}).ok);
 }finally{await n.close()}
});
test('Two cameras in the same room have separate durable history, survive a processor restart, and ignore mismatched source records',async()=>{
 let n=await create();const root=n.root,requests=[];
 const install=node=>{node.models.describe=async(frames,prompt)=>{const context=JSON.parse(prompt.slice(prompt.indexOf('{"camera":')));requests.push(context);return JSON.stringify({summary:'观察 '+context.camera,changes:['模拟变化'],risks:[],rule_matches:[]})}};
 const observe=async(node,id)=>{const m=new Media(node,id),end=Date.now();m.lastFrame={time:end};m.frames=async()=>({frames:[0,1,2,3].map(i=>({time_ms:end-3000+i*1000,jpeg:Buffer.from([255,216,255,217]).toString('base64')}))});await m.analyze([])};
 try{
  n.store.put('rooms/study',{id:'study',name:'书房'});
  for(const id of ['camera-a','camera-b']){n.store.put('room-assignments/'+id,{room_id:'study'});n.store.put('terminal-labels/'+id,{device_id:id,name:id==='camera-a'?'mate30':'暗影精灵'})}
  n.knowledge.confirm({title:'感知纠错',body:'住户确认的纠错样本',quote:'这次看错了',source:'perception'});
  n.store.fileWrite('memory/perception-corrections.md','归档未确认的推测');
  install(n);await observe(n,'camera-a');await observe(n,'camera-b');
  assert.equal(requests[0].previous,undefined);assert.equal(requests[1].previous,undefined);assert.equal(requests[0].room,requests[1].room);
  assert.equal(requests[0].corrections,'住户确认的纠错样本');
  await n.close();n=await create(root);install(n);await observe(n,'camera-a');
  assert.equal(requests[2].camera,'camera-a');assert.equal(requests[2].previous.analysis.caption,'观察 camera-a');assert(requests[2].elapsed_seconds>=0);
  n.store.put('observations/latest/camera-a',{camera:'camera-b',at:new Date().toISOString(),analysis:{summary:'不能混入的另一台摄像头'}});await observe(n,'camera-a');assert.equal(requests[3].previous,undefined);
  const before=n.id;await n.command('terminal.rename',{name:'暗影精灵'});assert.equal(n.id,before);assert.equal(n.state().name,'暗影精灵');assert.equal(n.resources().name,'暗影精灵');
 }finally{await n.close()}
});
test('Recording uploads resume after process restart, recover old index-only sessions and commit only after the final marker',async()=>{
 let n=await create();const root=n.root,session='restart-upload',started_ms=Date.now();
 const send=(seq,data,final=false)=>n.media.recordChunk(Buffer.from(data),{session,started_ms,ended_ms:started_ms+seq*2000,seq,final});
 try{
  send(0,'header');const first=Object.values(n.store.prefix('recordings/index/'+n.id+'/'))[0];
  await n.close();n=await create(root);send(1,'block-one');
  assert.equal(Object.values(n.store.prefix('recordings/index/'+n.id+'/'))[0].complete,false);
  // Pre-upgrade sessions had durable recording indexes but no session metadata.
  n.media.jobs.clear();n.store.setMeta('recording-session:'+session,null);send(2,'block-two');
  const full=path.join(root,'recordings',first.file);fs.appendFileSync(full,'uncommitted-partial-write');
  send(3,'block-three');send(4,'',true);assert(send(4,'',true).duplicate);
  assert.equal(fs.readFileSync(full,'utf8'),'headerblock-oneblock-twoblock-three');
  const final=Object.values(n.store.prefix('recordings/index/'+n.id+'/'))[0];assert(final.complete);
  assert.throws(()=>send(3,'corrupt-duplicate'),/不一致/);
 }finally{await n.close()}
});
