
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Agent} from '../src/agent.mjs';
import {TaskMedia,filterTaskMedia,mediaBox} from '../src/task-media.mjs';
import {wav} from '../src/cloud-speech.mjs';

const project=fileURLToPath(new URL('../../',import.meta.url));
const call=(name,args={})=>({id:name,type:'function',function:{name,arguments:JSON.stringify(args)}});
const ctx=()=>({mode:'task',session:'test-session',turn:'test-turn',text:'测试',receipts:[],input:'test'});
function agentWith(messages){
 const requests=[],effects=[];
 const node={private:{},project,root:path.join(project,'test-results'),running:true,id:'test',assistantName:()=> '小云',record(){},
  models:{run:async(_kind,b)=>{requests.push(b);return {choices:[{message:messages.shift()}]}}},
  store:{value:(_,d)=>d}};
 const agent=new Agent(node);
 agent.tool=async(_ctx,name,args)=>{effects.push([name,args]);return {found:true}};
 return {agent,requests,effects};
}

test('one task session can continue from first tool result without delegation',async()=>{
 const f=agentWith([{role:'assistant',tool_calls:[call('query_household_events',{query:'测试'})]},
  {role:'assistant',tool_calls:[call('find_object',{query:'遥控器'})]},
  {role:'assistant',content:'{"reply":"处理完成","ignored":false}'}]);
 const result=await f.agent.cloudLoop(ctx(),'{"request":"找遥控器"}');
 assert.equal(result.reply,'处理完成');
 assert.deepEqual(f.requests.map(r=>r._stage),['task','task','task']);
 assert.deepEqual(f.effects.map(x=>x[0]),['query_household_events','find_object']);
 assert(!f.requests[0].request.tools.some(t=>t.function.name==='delegate'));
});
test('camera evidence and its references appear in the next model request only',async()=>{
 const f=agentWith([{role:'assistant',tool_calls:[call('read_camera',{camera:'study',question:'谁在书房？'})]},
  {role:'assistant',tool_calls:[call('read_entity_profile',{kind:'person',name:'测试成员'})]},
  {role:'assistant',content:'{"reply":"处理完成","ignored":false}'}]);
 const image='data:image/jpeg;base64,camera-fixture';
 f.agent.tool=async(_ctx,name)=>name==='read_camera'?
  {data:{camera:'study'},images:[image],visualReferences:[{type:'text',text:'fixture-member-reference'}]}:{found:true};
 await f.agent.cloudLoop(ctx(),'{"request":"看看书房现在有谁"}');
 const requests=f.requests.map(r=>JSON.stringify(r.request.messages));
 assert.deepEqual(requests.map(r=>r.includes(image)),[false,true,false]);
 assert.deepEqual(requests.map(r=>r.includes('fixture-member-reference')),[false,true,false]);
 assert.match(requests[0],/read_entity_profile/);
 assert.match(requests[0],/query_household_events/);
 assert.match(requests[2],/"camera/);
});

test('ignore ends a model turn silently before any co-issued tool executes',async()=>{
 const f=agentWith([{role:'assistant',tool_calls:[call('set_device_power'),call('ignore_input')]}]);
 assert.deepEqual(await f.agent.cloudLoop(ctx(),'{"request":"环境杂音"}'),{reply:'',ignored:true});
 assert.deepEqual(f.effects,[]);
 assert.equal(f.requests.length,1);
});
test('artifact playback waits for introduction, then plays the unmodified audio',async()=>{
 const sequence=[];
 let endIntro;
 const done=new Promise(resolve=>{endIntro=resolve});
 const n={id:'test',media:{},speech:async b=>{sequence.push(['intro',b.text]);return {job_id:'intro'}},
  speechJobs:new Map([['intro',{finished:done}]]),speechStatus:()=>({status:'done'}),
  emit:e=>sequence.push(['ui',e.kind]),output:{play:async audio=>sequence.push(['pcm',audio.rate])}};
 const media=new TaskMedia(n);
 const a=media.save('audio',wav(Buffer.alloc(32000)).toString('base64'));
 const pending=media.play(a,'这是原声。',{session:'s',input:'test'});
 await Promise.resolve();
 assert.deepEqual(sequence,[['intro','这是原声。']]);
 endIntro();
 await pending;
 assert.deepEqual(sequence,[['intro','这是原声。'],['ui','audio'],['pcm',16000]]);
 assert(n.media.taskReplay.end>Date.now());
});
test('models receive only supported raw attachments, and bounding boxes reject invalid coordinates',()=>{
 const r={messages:[{role:'user',content:[{type:'text',text:'证据'},{type:'input_audio',input_audio:{data:'sample'}},{type:'video_url',video_url:{url:'sample'}}]}]};
 assert.deepEqual(filterTaskMedia(r,['video']).messages[0].content.map(x=>x.type),['text','video_url','text']);
 assert.equal(r.messages[0].content.length,3);
 assert.deepEqual(mediaBox([10,20,300,400]),[10,20,300,400]);
 assert.equal(mediaBox([300,20,10,400]),undefined);
});

test('deep visual review plays one progress cue before the review begins',async()=>{
 const f=agentWith([{role:'assistant',tool_calls:[call('find_object',{query:'遥控器'})]},
  {role:'assistant',tool_calls:[call('review_event_detail',{event_key:'test'})]},
  {role:'assistant',content:'{"reply":"找到了"}'}]);
 let endCue;
 const spoken=[];
 f.agent.n.speech=async b=>{spoken.push(b.text);return {job_id:'deep-cue'}};
 f.agent.n.speechJobs=new Map([['deep-cue',{finished:new Promise(resolve=>{endCue=resolve})}]]);
 const pending=f.agent.cloudLoop({...ctx(),voice:true},'{"request":"找遥控器"}');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(spoken,['稍等，我找找']);
 assert.deepEqual(f.effects,[]);
 endCue();
 await pending;
 assert.deepEqual(spoken,['稍等，我找找']);
 assert.deepEqual(f.effects.map(([name])=>name),['find_object','review_event_detail']);
});
