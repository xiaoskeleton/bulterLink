import test from 'node:test';
import assert from 'node:assert/strict';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {Attention} from '../src/attention.mjs';
import {receiveIOSClip} from '../src/ios-capture.mjs';
import {HouseholdAssist} from '../src/household-assist.mjs';
import {Agent} from '../src/agent.mjs';

import {attentionPlan} from './attention-fixtures.mjs';
const reply=content=>({choices:[{message:{content}}]});
function fixture(){
 const data=new Map();let seq=0;
 const node={id:'camera',project:process.cwd(),running:true,store:{value:(k,f)=>data.get(k)?.value??f,prefix:p=>Object.fromEntries([...data].filter(([k])=>k.startsWith(p)).map(([k,o])=>[k,o.value])),put:(k,value)=>{const o={key:k,value,clock:String(++seq)};data.set(k,o);return o},op:k=>data.get(k)},domain:{terminals:()=>[{id:'camera'},{id:'second'},{id:'third'}]},models:{run:async()=>reply(JSON.stringify(attentionPlan())),describe:async()=> '正常'},record:(kind,value)=>node.store.put('events/'+(++seq),{kind,...value}),log:()=>{}};
 node.assistantName=()=> '管家';node.emit=()=>{};node.attention=new Attention(node);
 return node;
}

test('generated plans enforce bounds, finite labels, uncertainty and restricted actions',()=>{
 const p=rules.attentionPlan(JSON.stringify(attentionPlan()));assert.equal(p.frameCount,3);
 for(const patch of [{intervalSeconds:0},{intervalSeconds:NaN},{frameCount:7},{durationMinutes:121},{unknownLabel:'正常以外'}])assert.throws(()=>rules.attentionPlan({...p,...patch}));
 assert.throws(()=>rules.attentionPlan({...p,results:[...p.results,{...p.results[0]}]}));
 assert.throws(()=>rules.attentionPlan({...p,results:p.results.map(r=>({...r,steps:[{type:'ha',text:'关灯'}]}))}));
 assert.throws(()=>rules.attentionDecision(p,{},'正常，因为没有异常',1000));
 const prompt=rules.attentionCheckPrompt(p);assert(prompt.length<1000);assert(!prompt.includes('tools'));assert(prompt.includes('证据不足'));
});

test('sampling requires distinct fresh captures and decisions confirm, cool down and preserve uncertainty',()=>{
 const p=attentionPlan();const frames=[0,1000,2000,3000].map(time=>({time}));
 assert.deepEqual(rules.attentionFrames(frames,p,3000,-1).map(f=>f.time),[0,2000,3000]);
 assert.equal(rules.attentionFrames([{time:3000},{time:3000}],p,3000,0).length,0);
 assert.equal(rules.attentionFrames(frames,p,10000,0).length,0);
 let state=rules.attentionDecision(p,{},'异常',1000);assert.equal(state.steps.length,0);
 state=rules.attentionDecision(p,state,'异常',4000);assert.equal(state.steps.length,2);
 state=rules.attentionDecision(p,state,'异常',7000);assert.equal(state.steps.length,0);
 state=rules.attentionDecision(p,state,'遮挡',10000);assert.equal(state.uncertain,true);assert.equal(state.count,1);
 state=rules.attentionDecision(p,state,'异常',13000);assert.equal(state.steps.length,0);
 state=rules.attentionDecision(p,state,'异常',35000);assert.equal(state.steps.length,2);
 assert.equal(rules.videoAttentionScale([{triggerMode:'quick_check',sensitivityMultiplier:10}]),1);
});

test('text-only creation generates plans, saves no manual sensitivity and cancels in-flight planning',async()=>{
 const n=fixture();let calls=0;n.models.run=async(kind,b)=>{calls++;assert.equal(kind,'model');assert.equal(b._stage,'fast');assert.equal(b.request.messages.length,1);assert.equal(b.request.tools,undefined);return reply(JSON.stringify(attentionPlan()))};
 const {id,configuration}=await n.attention.save({text:'留意目标状态',camera:'camera'});
 assert.equal(calls,1);assert.equal(configuration.triggerMode,'quick_check');assert.equal(configuration.sensitivityMultiplier,undefined);assert.equal(configuration.plan.intervalSeconds,3);
 assert.equal(n.store.value('runtime/attention/'+id).status,'watching');
 await assert.rejects(n.attention.save({text:'x',durationMinutes:NaN}),/120分钟/);
 await n.attention.save({text:'第二机位',camera:'second'});
 await assert.rejects(n.attention.save({text:'第三机位',camera:'third'}),/2个机位/);
 let finish;n.models.run=()=>new Promise(resolve=>{finish=resolve});
 const pending=n.attention.save({attentionId:'pending',text:'关注目标',camera:'camera'});n.attention.stop('pending');finish(reply(JSON.stringify(attentionPlan())));
 await assert.rejects(pending,/已停止/);assert.equal(n.store.value('config/attention/pending'),undefined);
});

test('stationary footage is checked on cadence; missing footage does not become normal',async()=>{
 const n=fixture();const saved=await n.attention.save({text:'静止关注',camera:'camera'}),id=saved.id;
 let at=Date.now(),calls=0;const clock=Date.now;Date.now=()=>at;
 // Single frame keeps this integration test independent of image encoding, while the sampling tests cover montages.
 const task={...saved.configuration,plan:{...saved.configuration.plan,frameCount:1}};n.store.put('config/attention/'+id,task);
 n.attention.check=async(_id,_task,frames)=>{calls++;assert.equal(frames.length,1)};
 try{
  n.attention.sample('camera',{time:at,jpeg:'capture',score:0});assert.equal(calls,0);
  at+=2999;n.attention.sample('camera',{time:at,jpeg:'capture',score:0});assert.equal(calls,0);
  at+=1;n.attention.tick();assert.equal(calls,1);
  await new Promise(resolve=>setImmediate(resolve));
  at+=10000;n.attention.tick();assert.equal(calls,1);const runtime=n.store.value('runtime/attention/'+id);assert.equal(runtime.status,'no_frames');assert.equal(runtime.label,'');assert.equal(runtime.count,0);
 }finally{Date.now=clock}
});

test('quick model requests stay small, invalid outputs do not run workflows and stopped replies are discarded',async()=>{
 const n=fixture(),saved=await n.attention.save({text:'关注状态',camera:'camera'}),task=saved.configuration,id=saved.id;
 let calls=0;n.models.describe=async(frames,prompt,options)=>{calls++;assert.equal(frames.length,1);assert.equal(options.maxTokens,32);assert.deepEqual(options.references,[]);assert.equal(options.structuredVideo,false);assert.equal(options.keyframeMontage,false);return '正常'};
 const frames=[{time:Date.now(),jpeg:'encoded-frame'}];
 await n.attention.check(id,task,frames,Date.now()+3000);assert.equal(calls,1);assert.equal(n.store.value('runtime/attention/'+id).label,'正常');
 n.models.describe=async()=> '正常\n额外解释';await assert.rejects(n.attention.check(id,task,frames,Date.now()+3000),/约定标签/);
 let finish;n.models.describe=()=>new Promise(resolve=>{finish=resolve});
 const pending=n.attention.check(id,task,frames,Date.now()+3000);n.attention.stop(id);finish('异常');await pending;
 assert.equal(n.store.value('runtime/attention/'+id).label,'正常');assert.equal(Object.keys(n.store.prefix('assist/followups/')).length,0);
});

test('review rejection blocks later notification and attention review forbids speaking',async()=>{
 const n=fixture(),saved=await n.attention.save({text:'复核变化后提醒'}),task=saved.configuration,id=saved.id;
 task.plan.results[1].confirmations=1;task.plan.results[1].steps=[{type:'review',text:'确认变化'},{type:'notify',text:'请查看变化'}];
 n.models.describe=async()=> '异常';n.agent={run:async b=>{assert.equal(b._attention_review,true);return {reply:'未确认'}}};
 await n.attention.check(id,task,[{time:Date.now(),jpeg:'capture'}],Date.now()+3000);
 assert.equal(Object.keys(n.store.prefix('assist/followups/')).length,0);
 const guard=await Agent.prototype.callTool.call({n,tools:()=>[]},{attentionReview:true,receipts:[]},'speak',{text:'不应播报'},'denied');assert.match(JSON.stringify(guard),/只允许读取证据/);
});

test('notifications require a present resident and become undeliverable after edit, stop or lost coverage',async()=>{
 const n=fixture(),saved=await n.attention.save({text:'异常时提醒'}),task=saved.configuration,id=saved.id,at=Date.now();
 n.scheduled={targetResolver:{speakers:()=>[{id:'camera',resources:{}}],nearby:()=>({id:'camera'})}};
 n.assist=new HouseholdAssist(n);n.store.put('people/resident/profile',{kind:'person',name:'家人'});
 n.store.put('runtime/attention/'+id,{label:'异常',status:'watching',checked_at:at});
 const notice=rules.attentionNotice(id,task,'异常','疑似异常，请查看',at,'evidence');
 assert.equal(n.assist.recipient(notice),null);n.assist.seen('resident','camera',at);assert.equal(n.assist.recipient(notice).id,'resident');
 n.store.put('runtime/attention/'+id,{label:'',status:'no_frames',checked_at:at});assert.equal(n.assist.recipient(notice),null);
 n.store.put('runtime/attention/'+id,{label:'异常',status:'watching',checked_at:at});n.attention.stop(id);assert.equal(n.assist.recipient(notice),null);
});

test('authenticated iPhone attention captures bypass full video/harness analysis',async()=>{
 const now=Date.now(),received=[];
 const n={mesh:{members:new Set(['iphone']),live:()=>[{id:'iphone',resources:{platform:'ios'}}]},attention:{sample:(camera,frame)=>received.push({camera,frame})}};
 const result=await receiveIOSClip(n,{reason:'attention_quick',start_ms:now-1,end_ms:now,frames:[{time_ms:now,jpeg:'/9j/real-capture-placeholder'}]},'iphone');
 assert.equal(result.quick_check,true);assert.equal(received.length,1);assert.equal(received[0].camera,'iphone');
 await assert.rejects(receiveIOSClip(n,{reason:'attention_quick'},'unknown'),/认证/);
});

test('viewer routing outranks creator room, fallback pushes stay silent, and local monitoring obeys its own switch',()=>{
 const task={camera:'camera',camera_terminal:'camera',creator_member_id:'resident',plan:attentionPlan()};
 const terminals=['camera','viewer-a','viewer-b','room-a'].map(id=>({id,online:true,room_id:id==='room-a'?'living':'elsewhere',resources:{attention_notifications:1}}));
 const at=10000,presence=[{member_id:'resident',source:'room-a',room_id:'living',at:9000}];
 const viewers=['viewer-a','viewer-b','camera'].map(terminal=>({terminal,cameras:['camera'],at:9000,expiresAt:12000}));
 assert.deepEqual(rules.attentionNotificationTargets(task,viewers,terminals,presence,at).map(t=>[t.id,t.reason,t.speak]),[['viewer-a','watching',true],['viewer-b','watching',true]]);
 assert.deepEqual(rules.attentionNotificationTargets(task,[],terminals,presence,at),[{id:'room-a',speak:true,reason:'creator_room'}]);
 assert(rules.attentionNotificationTargets(task,[],terminals,[],at).every(t=>t.reason==='broadcast'&&!t.speak&&t.id!=='camera'));
 task.plan.localReminder=true;
 assert.deepEqual(rules.attentionNotificationTargets(task,viewers,terminals,presence,at).at(-1),{id:'camera',speak:true,reason:'local'});
 assert.deepEqual(rules.monitorViewer('browser',['camera','camera'],'viewer-a',at).cameras,['camera']);
 assert.throws(()=>rules.monitorViewer('../bad',[],'viewer-a',at));
 assert.equal(rules.attentionNotificationTargets({...task,plan:{localReminder:false}},viewers,terminals,presence,20000).some(t=>t.reason==='watching'),false);
});

test('background pause invalidates inference, preserves active duration and requires explicit resume',async()=>{
 const n=fixture(),saved=await n.attention.save({text:'后台必须暂停'}),id=saved.id,task=saved.configuration;
 let at=Date.now()+1000;const clock=Date.now;Date.now=()=>at;
 try{
  let finish;n.models.describe=()=>new Promise(resolve=>{finish=resolve});
  const pending=n.attention.check(id,task,[{time:at,jpeg:'frame'}],at+3000);
  const result=n.attention.lifecycle({action:'pause'});assert.equal(result.changed,1);
  const paused=n.store.value('config/attention/'+id);assert.equal(paused.paused,true);const remaining=paused.remaining_ms;
  finish('异常');await pending;assert.equal(n.store.value('runtime/attention/'+id).status,'paused');
  assert.equal(n.attention.focus().tasks.length,1);
  at+=1000000;assert.equal(n.attention.focus().tasks[0].paused,true);
  n.attention.lifecycle({action:'resume',attentionId:id});
  const resumed=n.store.value('config/attention/'+id);assert.equal(resumed.paused,false);assert.equal(resumed.expiresAt,at+remaining);assert.notEqual(resumed.revision,task.revision);
  assert.equal(rules.activeVideoAttention([paused],'camera',at).length,0);
  n.attention.setForeground(false);assert.equal(n.attention.focus().tasks[0].paused,true);n.attention.lifecycle({action:'resume',attentionId:id});assert.equal(n.attention.foreground,true);assert.equal(n.attention.current(id,n.store.value('config/attention/'+id)),true);
  n.attention.lifecycle({action:'stop',attentionId:id});assert.equal(n.attention.focus().tasks.length,0);
 }finally{Date.now=clock}
});

test('token meter uses provider-reported usage and advanced settings preserve totals with revision checks',async()=>{
 const {configureAttention}=await import('../src/attention-delivery.mjs');
 const n=fixture();n.assist={member:id=>id==='resident'?{kind:'person'}:null};
 n.models.run=async()=>({...reply(JSON.stringify(attentionPlan())),usage:{prompt_tokens:100,completion_tokens:200,total_tokens:300}});
 const saved=await n.attention.save({text:'计量测试'}),task=saved.configuration,id=saved.id;
 n.models.describe=async(frames,prompt,options)=>{options.onMedia({usage:{prompt_tokens:718,completion_tokens:15,total_tokens:733}});return '正常'};
 await n.attention.check(id,task,[{time:Date.now(),jpeg:'frame'}],Date.now()+3000);
 assert.deepEqual(n.store.value('runtime/attention/'+id).usage,{input_tokens:818,output_tokens:215,total_tokens:1033,reported_calls:2});
 const configured=configureAttention(n,{attentionId:id,expected_revision:task.revision,creator_member_id:'resident',plan:{...attentionPlan(),intervalSeconds:5,localReminder:true}});
 assert.equal(configured.configuration.plan.intervalSeconds,5);assert.equal(configured.configuration.plan.localReminder,true);assert.equal(configured.configuration.creator_member_id,'resident');
 assert.equal(n.store.value('runtime/attention/'+id).usage.total_tokens,1033);
 assert.throws(()=>configureAttention(n,{attentionId:id,expected_revision:task.revision,plan:attentionPlan()}),/已更新/);
});

test('notification delivery shows the trigger image, keeps push-only fallback silent and deduplicates audio',async()=>{
 const {deliverAttention}=await import('../src/attention-delivery.mjs');
 const n=fixture();let emitted=0,spoken=0;n.emit=event=>{assert.equal(event.type,'attention_notification');assert.equal(event.jpeg,'/9j/image');emitted++};n.speech=async()=>{spoken++;return {job_id:'voice'}};
 const body={delivery_id:'one',id:'task',camera:'camera',monitor_terminal:'other',localReminder:false,label:'异常',text:'疑似变化，请查看。',jpeg:'/9j/image',speak:false};
 await deliverAttention(n,body);assert.equal(emitted,1);assert.equal(spoken,0);
 await deliverAttention(n,{...body,delivery_id:'two',speak:true});await deliverAttention(n,{...body,delivery_id:'two',speak:true});assert.equal(emitted,2);assert.equal(spoken,1);
 const excluded=await deliverAttention(n,{...body,delivery_id:'three',monitor_terminal:'camera',speak:true});assert.equal(excluded.excluded,true);assert.equal(emitted,2);
});
