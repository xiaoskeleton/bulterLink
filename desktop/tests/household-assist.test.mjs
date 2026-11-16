import test from 'node:test';
import assert from 'node:assert/strict';
import assist from '../../app/src/main/assets/core/household-assist.js';
import {HouseholdAssist} from '../src/household-assist.mjs';
import {ObjectTracks} from '../src/object-tracks.mjs';
import {parseAnalysis, isUnchangedObservation} from '../src/video-analysis.mjs';

function household() {
  const rows = new Map();
  const store = {
    value: (key, fallback) => rows.get(key) ?? fallback,
    put: (key, value) => rows.set(key, value),
    prefix: key => Object.fromEntries([...rows].filter(([name]) => name.startsWith(key)))
  };
  store.put('people/mei/profile', {name:'小梅',kind:'person'});
  store.put('people/lei/profile', {name:'小雷',kind:'person'});
  const calls = [];
  const terminals = [{id:'node',room_id:'a',online:true,resources:{tts:true}}];
  const node = {id:'node',running:true,store,mesh:{joined:false,live:()=>[]},
    domain:{roomId:()=> 'a',devices:async()=>({devices:[{id:'light.side',name:'边灯',source:'ha'}]})},
    timeline:{sceneKnowledge:{}},inputs:{source:()=>null},
    record: (kind, value)=>({key:'events/'+kind,value}),
    scheduled:{targetResolver:{speakers:()=>terminals,nearby:(_source,speakers)=>speakers[0]},
      deliver:async b=>{calls.push(b);return {accepted:true};}},
    agent:{tool:async (_ctx,name,data)=>{calls.push({name,data});return {done:true};}},
    log:()=>{}};
  return {node,wrap:new HouseholdAssist(node),calls};
}

test('generic visual follow-up uses new evidence, waits for the intended resident and stops after delivery', async () => {
  const {wrap,calls} = household();
  const at = Date.now()-181000;
  const signal={name:'门口箱子',concern:'挡住通道',horizon:'urgent',state:'observed',direct:true,confidence:.98,member_id:'mei'};
  const row=wrap.track(signal,{source:'node',at,evidence:'events/1'});
  assert.ok(row);
  assert.equal(assist.canNotify(row,Date.now()),false);
  const renewed=wrap.track(signal,{source:'node',at:Date.now(),evidence:'events/2'});
  assert.equal(renewed.id,row.id);
  assert.equal(assist.canNotify(renewed,Date.now()),true);
  await wrap.tick();
  assert.equal(calls.length,0);
  wrap.seen('lei','node',Date.now());
  await wrap.tick();
  assert.equal(calls.length,0);
  wrap.seen('mei','node',Date.now());
  await wrap.tick();
  await wrap.tick();
  assert.equal(calls.length,1);
  assert.match(calls[0].message,/^小梅，/);
  assert.equal(wrap.list().tasks[0].status,'notified');
});

test('a linked object sighting can close a task but occlusion cannot', () => {
  const {wrap}=household();
  const at=Date.now()-360000;
  const signal={name:'一盒物品',concern:'处理箱子',horizon:'soon',state:'observed',origin:'speech',direct:true,confidence:.98,member_id:'mei'};
  const task=wrap.track(signal,{source:'node',at,evidence:'events/1'});
  assert.equal(wrap.track({...signal,state:'resolved',direct:false},{source:'node',at:at+1000,evidence:'events/2'}),null);
  const closed=wrap.track({...signal,origin:'vision',task_id:task.id,state:'resolved'},{source:'node',at:at+2000,evidence:'events/3'});
  assert.equal(closed.status,'completed');
  assert.equal(closed.origin,'speech');
  assert.equal(closed.id,task.id);
});

test('voice can be rescued by an aligned active face, while overlapping or contradictory evidence is rejected', () => {
  const window={frames:5,duration_ms:2000};
  const visual={visible:true,speaking:true,synchronized:true,unique:true,confidence:.98,member_id:'mei'};
  assert.deepEqual(assist.speaker({},visual,window),{member_id:'mei',learn:true});
  assert.equal(assist.speaker({member_id:'lei'},visual,window),null);
  assert.equal(assist.speaker({},visual,{...window,overlap:true}),null);
  assert.equal(assist.speaker({}, {...visual,speaking:false},window),null);
});

test('low confidence speech can add an independently tagged sample for an enrolled person only', () => {
  const {wrap,node}=household();
  const at=Date.now(),voice={model:'eres2netv2-common',embedding:Array(192).fill(.1)};
  wrap.learnVoice('mei','node',at,at+2200,voice);
  assert.equal(Object.keys(node.store.prefix('people/mei/voice-samples/')).length,0);
  node.store.put('people/mei/voice-samples/manual',{model:voice.model});
  wrap.learnVoice('mei','node',at,at+2200,voice);
  wrap.learnVoice('mei','node',at+1000,at+3200,voice);
  const samples=Object.values(node.store.prefix('people/mei/voice-samples/'));
  assert.equal(samples.filter(s=>s.origin==='audio_visual').length,1);
  assert.equal(samples.find(s=>s.origin==='audio_visual').audio_file,undefined);
});

test('the capture path requests synchronized audio and images and persists only the registered match', async () => {
  const {wrap,node}=household();
  const end=Date.now(),start=end-2300;
  const voice={model:'eres2netv2-common',embedding:Array(192).fill(.1)};
  node.store.put('people/mei/voice-samples/manual',{model:voice.model});
  node.models={
    memberReferences:{build:async()=>({members:[{member_id:'mei'}],references:[]})},
    run: async (kind,input)=>{
      assert.equal(kind,'vision');
      assert.equal(input._media.requireAudio,true);
      assert.ok(Buffer.from(input._media.audio.wav,'base64').toString('utf8',0,4)==='RIFF');
      assert.equal(input._media.frames.length,4);
      const result={member_id:'P1',visible:true,speaking:true,synchronized:true,unique:true,confidence:.99};
      return {choices:[{message:{content:JSON.stringify(result)}}]};
    }
  };
  const result=await wrap.speech({source:'node',text:'上午好',start,end,audio:{name:'未知用户'},voice,
    frames:[0,500,1000,2000].map(ms=>({time:start+ms,jpeg:'/9j/mock'})),
    pcm:Buffer.alloc((end-start)*32).toString('base64')});
  assert.equal(result.speaker.member_id,'mei');
  assert.equal(result.speaker.source,'audio_visual');
  assert.equal(Object.values(node.store.prefix('people/mei/voice-samples/')).filter(s=>s.origin==='audio_visual').length,1);
});

test('a gesture executes only after two explicit confirmations for that person and device', async () => {
  const {wrap,node,calls}=household();
  const signal={member_id:'mei',target_id:'light.side',action:'light_off',source:'node',
    direct:true,staged:true,confidence:.99};
  wrap.seen('mei','node',Date.now());
  wrap.seen('lei','node',Date.now());
  const offer = evidence => wrap.handleGesture({...signal,at:Date.now(),evidence});
  assert.equal(await wrap.handleGesture({...signal,at:Date.now(),evidence:'natural',staged:false}),null);
  for(const evidence of ['first','second']){
    await offer(evidence);
    const pending=wrap.list().gestures[0];
    assert.ok(pending);
    assert.equal(await wrap.voiceAnswer('是','lei','node'),null);
    assert.equal(await wrap.voiceAnswer('确认开灯','mei','node'),null);
    await wrap.answer({id:pending.id,accept:true},'mei','node');
    const key='assist/gestures/'+pending.id;
    node.store.put(key,{...node.store.value(key),last_at:Date.now()-31000});
  }
  await offer('third');
  assert.equal(calls.filter(call=>call.name==='set_device_power').length,3);
  assert.equal(calls.filter(call=>call.kind==='assist_gesture').length,2);
  await wrap.handleGesture({...signal,member_id:'lei',at:Date.now(),evidence:'another'});
  assert.equal(calls.filter(call=>call.kind==='assist_gesture').length,3);
});

test('object origin requires visible entrance from outside, not inventory or room moves', () => {
  const {node}=household(), tracks=new ObjectTracks(node.store);
  const object={kind:'object',name:'包裹',visible:true};
  const evidence={event_key:'events/crossing',from_ms:Date.now()-4000,to_ms:Date.now(),room_id:'a'};
  assert.equal(tracks.observe([object],'node','玄关',evidence).size,0);
  const movement={action:'carry_in',direct:true,single_item:true,confidence:.98};
  tracks.observe([{...object,motion:movement}],'node','玄关',{...evidence,event_key:'events/room'});
  assert.equal(Object.keys(node.store.prefix('scene/object-origins/')).length,0);
  tracks.observe([{...object,motion:{...movement,entry_from_outside:true}}],'node','玄关',evidence);
  assert.deepEqual(Object.values(node.store.prefix('scene/object-origins/')).map(row=>row.event_key),['events/crossing']);
});

test('video schema handling retains structured follow-up information', () => {
  const result=parseAnalysis('{"no_change":true,"household_signals":[{"name":"箱子"}]}');
  assert.equal(isUnchangedObservation(result),false);
});
