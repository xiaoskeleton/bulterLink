import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createInterface} from 'node:readline';
import {HarnessSession} from '../src/harness-session.mjs';
import {harnessMcp} from '../src/harness-mcp.mjs';

test('a cancelled video prompt and a resident request use the same ACP session', async () => {
 const messages=[];
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill:()=>{}});
 const inbox=createInterface({input:child.stdin});
 let pending;
 const respond=(id,result)=>child.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
 inbox.on('line',line=>{
  const message=JSON.parse(line);
  messages.push(message);
  switch(message.method){
   case 'initialize':respond(message.id,{protocolVersion:1});break;
   case 'session/resume':respond(message.id,{});break;
   case 'session/prompt':
    if(message.params.prompt[0].text==='video') pending=message.id;
    else{
     child.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'resident-session',
      update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'已收到'}}}})+'\n');
     respond(message.id,{stopReason:'end_turn'});
    }
    break;
   case 'session/cancel':respond(pending,{stopReason:'cancelled'});break;
  }
 });
 const runtime=new HarnessSession({file:'dsh',cwd:import.meta.dirname,spawnProcess:()=>child});
 try {
  await runtime.open('resident-session');
  const video=runtime.prompt([{type:'text',text:'video'}]);
  assert.equal(await runtime.interrupt(),true);
  assert.equal((await video).reason,'cancelled');
  const user=await runtime.prompt([{type:'text',text:'resident'}]);
  assert.equal(user.text,'已收到');
  assert.deepEqual(messages.filter(message=>message.params?.sessionId).map(message=>message.params.sessionId),
   ['resident-session','resident-session','resident-session','resident-session']);
 } finally {
  runtime.close();
  inbox.close();
 }
});

test('the Harness MCP bridge exposes only granted tools and pairs labels with returned images', async () => {
 const calls=[];
 const bridge=await harnessMcp({
  tools:[{function:{name:'read_camera_frames',description:'Camera evidence',parameters:{type:'object'}}}],
  call:async (name,args)=>{
   calls.push([name,args]);
   return {data:{frames:[{id:'camera@123'}]},frameLabels:['书房 · Mate 30｜21:03:08.426'],
    images:['data:image/jpeg;base64,/9j/2Q==']};
  }
 });
 try{
  const {url,headers}=bridge.endpoint;
  const authorized=Object.fromEntries(headers.map(({name,value})=>[name,value]));
  async function request(method,params,auth=authorized){
   return fetch(url,{method:'POST',headers:auth,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  }
  assert.equal((await request('tools/list',{},{})).status,401);
  const list=await (await request('tools/list',{})).json();
  assert.deepEqual(list.result.tools.map(t=>t.name),['read_camera_frames']);
  assert.equal((await (await request('tools/call',{name:'speak'})).json()).error.code,-32602);
  const allowed=await (await request('tools/call',{name:'read_camera_frames',arguments:{camera:'camera'}})).json();
  assert.deepEqual(calls,[['read_camera_frames',{camera:'camera'}]]);
  assert.deepEqual(allowed.result.content.slice(1),[
   {type:'text',text:'书房 · Mate 30｜21:03:08.426'},
   {type:'image',mimeType:'image/jpeg',data:'/9j/2Q=='}
  ]);
 }finally{
  await bridge.close();
 }
});

test('video references are sent once, refreshed individually and reset on compaction',async()=>{
 const {prepareVideoReferences}=await import('../src/harness-video-review.mjs');
 let revision=0;
 const lane={runtime:{contextRevision:()=>revision}};
 const content=[{type:'text',text:'camera input'}];
 const bundle=(items)=>({members:items.map(([id,version])=>({member_id:id,name:id,version,kind:'person'})),
  references:items.flatMap(([id,version],index)=>[{type:'text',text:'member_id=P'+(index+1)},
   {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+id+version}}])});
 const apply=(entries,budget=5,route='test')=>prepareVideoReferences(lane,route,bundle(entries),budget,content);
 const first=apply([['alice',1],['bob',1]]);
 assert.equal(first.imageCount,2);
 assert.deepEqual(first.ids,['alice','bob']);
 assert.equal(apply([['alice',1],['bob',1]]).imageCount,2);
 first.delivered();
 const unchanged=apply([['bob',1],['alice',1]]);
 assert.equal(unchanged.imageCount,0);
 assert.deepEqual(unchanged.ids,['alice','bob']);
 const change=apply([['bob',2],['alice',1]]);
 assert.equal(change.imageCount,1);
 assert(change.content.some(item=>item.text==='member_id=P2'));
 change.delivered();
 revision=1;
 const reset=apply([['alice',1],['bob',2]],1);
 assert.equal(reset.imageCount,1);
 assert.deepEqual(reset.ids,['alice']);
 reset.delivered();
 const deferred=apply([['alice',1],['bob',2]],1);
 assert.deepEqual(deferred.ids,['alice','bob']);
 assert.equal(deferred.imageCount,1);
 deferred.delivered();
 assert.equal(apply([['alice',1],['bob',2]],5,'fallback').imageCount,2);
});
