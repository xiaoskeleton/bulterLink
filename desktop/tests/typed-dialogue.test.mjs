import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {HomeNode} from '../src/node.mjs';

test('typed agent uses the selected member and keeps answer speech as written dialogue',async()=>{
 const node=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/typed-')),secret:'isolated-typed-dialogue-test-credentials'});
 node.running=true;
 node.store.put('people/resident/profile',{id:'resident',kind:'person',name:'测试成员'});
 node.speech=async()=>assert.fail('typed dialogue queued physical speech');
 node.agent.compress=()=>{};
 const requestId='b37cf067-f3b5-4f7d-bdc4-c563a45fb680',progress=[];
 node.emit=event=>{if(event.type==='text_conversation_progress')progress.push(event)};
 let step=0;
 node.models.run=async(kind,{request})=>{
  const user=JSON.parse(request.messages.find(m=>m.role==='user').content);
  assert.equal(user.input_type,'typed');
  assert.equal(user.speaker.member_id,'resident');
  if(++step===1)return {choices:[{message:{role:'assistant',tool_calls:[{id:'a',type:'function',function:{name:'speak',arguments:JSON.stringify({text:'我看过了，暂时找不到。'})}}]}}]};
  return {choices:[{message:{role:'assistant',content:'{"reply":""}'}}]};
 };
 try{
  const result=await node.domain.route('agent',{text:'我的手机在哪儿',member_id:'resident',text_request_id:requestId});
  assert.equal(result.reply,'我看过了，暂时找不到。');
  const turn=Object.values(node.store.prefix('dialogue/'))[0];
  assert.equal(turn.reply,result.reply);
  assert.equal(turn.text_request_id,requestId);
  assert.deepEqual(progress,[{type:'text_conversation_progress',request_id:requestId,text:result.reply}]);
  assert.equal(turn.speaker.name,'测试成员');
  assert.equal(turn.speaker.identity_basis,'text_selection');
 }finally{node.running=false;node.store.close()}
});


test('voice continuation requires an affirmative flag before any tool or reply',async()=>{
 const node=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/typed-')),secret:'isolated-voice-continuation-fixture'});
 node.running=true;node.agent.compress=()=>{};
 node.speech=async()=>assert.fail('未获执行许可的语音触发了播报');
 const reply=(content,tool_calls)=>({choices:[{message:{role:'assistant',content,tool_calls}}]});
 const speak=[{id:'a',type:'function',function:{name:'speak',arguments:JSON.stringify({text:'不应播报'})}}];
 const emitted=[];node.emit=event=>emitted.push(event.type);
 try{
  let calls=0;
  node.models.run=async(_kind,{request})=>{
   calls++;assert.equal(request.tool_choice,'none');assert.equal(request.tools,undefined);
   return reply('{"is_instruction":false}');
  };
  assert.equal((await node.agent.run({text:'还是不，他跑到门外查的。',continuation:true})).ignored,true);
  assert.equal(calls,1);
  node.models.run=async()=>reply('{"is_instruction":true}',speak);
  assert.equal((await node.agent.run({text:'旁边的人在聊天',continuation:true})).ignored,true);
  node.models.run=async()=>reply('这段像旁人之间的对话，我没有回答。');
  assert.equal((await node.agent.run({text:'旁边的人在聊天',continuation:true})).ignored,true);
  node.models.run=async(_kind,{request})=>request.tool_choice==='none'?reply('{"is_instruction":true}'):reply('{"reply":"","ignored":true}',speak);
  assert.equal((await node.agent.run({text:'门外呢？',continuation:true})).ignored,true);
  assert(!emitted.includes('cue'));
  node.models.run=async(_kind,{request})=>request.tool_choice==='none'?reply('{"is_instruction":true}'):reply('{"reply":"我听到了，你要查门外的情况。"}');
  assert.equal((await node.agent.run({text:'门外呢？',continuation:true})).reply,'我听到了，你要查门外的情况。');
 }finally{node.running=false;node.store.close()}
});
