import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudAgentSession,publicAgentUrl} from '../src/cloud-agent.mjs';

test('public Agent keeps control of its turn and receives a tool receipt from the current device', async ()=>{
 let ran=0;
 const tools=[{type:'function',function:{name:'read_file'}}];
 const tool={type:'tool',name:'read_file',call_id:'a',arguments:{path:'总览.md'}};
 const result=await cloudAgentSession({
  model:'synthetic',stage:'deep',request:{messages:[],tools},
  execute:async()=>{ran++;return {text:'file text'};},
  send:async(endpoint,body)=>{
   if(endpoint==='start'){assert.equal(body.skills.length,2);return {id:'task-1'};}
   if(!body.tool_result)return tool;
   assert.equal(body.tool_result.receipt.text,'file text');
   return {type:'done',reply:'read by agent'};
  }
 });
 assert.equal(result.reply,'read by agent');
 assert.equal(ran,1);
 assert.throws(()=>publicAgentUrl('https://127.0.0.1/agent'));
 assert.throws(()=>publicAgentUrl('https://[::1]/agent'));
 assert.throws(()=>publicAgentUrl('https://name.internal/agent'));
 assert.equal(publicAgentUrl('https://example.com/agent/'),'https://example.com/agent');
});

test('after a tool has started a broken connection cannot replay the turn on a fallback model', async ()=>{
 await assert.rejects(cloudAgentSession({
  model:'synthetic',stage:'deep',request:{messages:[],tools:[{function:{name:'write_file'}}]},
  execute:async()=>({ok:true}),
  send:async(endpoint,body)=>{
   if(endpoint==='start')return {id:'task-2'};
   if(!body.tool_result)return {type:'tool',name:'write_file',call_id:'write',arguments:{}};
   throw Error('connection lost');
  }
 }),error=>error.agentActionsStarted===true);
});
