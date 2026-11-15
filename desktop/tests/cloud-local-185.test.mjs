import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {HomeNode} from '../src/node.mjs';import {createServers} from '../src/server.mjs';
test('household cloud grants stay private, preserve existing grants, and cloud calls use own endpoint',async()=>{
 const root=fs.mkdtempSync(path.resolve('desktop/data/tests/cloud185-')),n=new HomeNode({project:path.resolve('.'),root,secret:'isolated-cloud-local-test-185-key',privateConfig:{qwenKey:'synthetic-own-grant'}});n.running=true;
 try{
  n.mesh.live=()=>[{id:'paired',trusted:true}];assert.throws(()=>n.cloudCredentials.export({requester:'stranger'}));assert.equal(n.cloudCredentials.export({requester:'paired'}).credentials.qwen,'synthetic-own-grant');
  n.mesh.resource=async()=>({credentials:{qwen:'must-not-replace',deepseek:'synthetic-new-grant'}});await n.cloudCredentials.tick();assert.equal(n.private.qwenKey,'synthetic-own-grant');assert.equal(n.private.deepseekKey,'synthetic-new-grant');assert(!JSON.stringify(n.store.prefix('')).includes('synthetic-own-grant'));
  const route={kind:'cloud',node:'paired',model:'qwen3.8-flash',credential:'qwen',url:'https://example.invalid'},routes=[route,{...route,node:'other'}];n.store.put('config/pipeline',{stages:{fast:routes}});let cloudCalls=0,peerCalls=0;
  n.mesh.resource=async()=>{peerCalls++;throw Error('Cloud must run here')};n.models.cloud=async()=>{cloudCalls++;return{model:route.model,choices:[]}};
  const result=await n.models.run('model',{request:{messages:[]}});assert.equal(result._route.provider,n.id);assert.equal(peerCalls,0);assert.equal(cloudCalls,1);
  n.models.cloud=async()=>{cloudCalls++;throw Error('simulated cloud failure')};await assert.rejects(n.models.run('model',{request:{messages:[]}}));assert.equal(cloudCalls,2,'duplicate source does not repeat same cloud model');assert.equal(peerCalls,0);
  let packed;n.models.run=async(kind,b)=>{packed=b;return{choices:[{message:{content:'ok'}}]}};await n.models.describe([{jpeg:'synthetic-large-frame'}],'question',{video:{data:'synthetic-video'},references:[{image_url:{url:'synthetic-reference'}}]});assert.equal(typeof packed.request.messages[0].content,'string');assert.equal(packed._media.frames.length,1);
 }finally{n.running=false;n.store.close()}
});
test('authenticated media transport accepts a 5MB envelope while ordinary and unauthenticated requests stay restricted',async()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/media185-')),secret:'isolated-media-budget-test-185-key',meshPort:0});
 const server=await createServers(n,{uiPort:0,meshPort:0});try{
  const address='http://127.0.0.1:'+server.mesh.address().port,body={capability:'synthetic-probe',payload:{padding:'x'.repeat(3_900_000)}};
  const post=(endpoint,auth=true)=>fetch(address+endpoint,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+n.crypto.token}:{})},body:JSON.stringify(n.crypto.seal(body,endpoint))});
  const accepted=await post('/resource');assert.equal(accepted.status,200);assert(n.crypto.open(await accepted.json(),'/resource').error);
  assert.equal((await post('/state')).status,400);assert.equal((await post('/resource',false)).status,401);
 }finally{await server.close()}
});
