import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {HomeNode} from '../src/node.mjs';
import {createServers} from '../src/server.mjs';

test('whole Agent registers, reads and writes through the originating peer, and fails over when its host goes offline', async () => {
 const make=meshPort=>{
  const root=fs.mkdtempSync(path.resolve('desktop/data/tests/agent-gateway-'));
  const node=new HomeNode({root,project:path.resolve('.'),secret:'test-agent-gateway-isolated-family-secret',meshPort});
  node.running=true;
  node.crypto.sender=node.id;
  return node;
 };
 const host=make(19891), source=make(19893);
 const server=await createServers(host,{uiPort:19931});
 const origin=await createServers(source,{uiPort:19933});
 for(const [a,b] of [[host,source],[source,host]]){
  a.mesh.rememberMembers([b.id]);
  a.mesh.addPeer({id:b.id,url:'http://127.0.0.1:'+b.meshPort,trusted:true,seenAt:Date.now(),resources:b.resources()}).trusted=true;
 }
 async function post(endpoint, credential, data={}) {
  return fetch(server.url+'/agent-gateway/v1/'+endpoint,{method:'POST',
   headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify(data)});
 }
 const invite=host.agentGateway.invite({name:'Test Agent',stages:['deep']});
 const enrollment=await post('register',invite.invitation);
 const worker=await enrollment.json();
 const token=worker.id+'.'+worker.token;
 const other=host.agentGateway.register({name:'Other Agent',stages:['deep']});
 const otherToken=other.id+'.'+other.token;
 try {
  assert.equal(enrollment.status,200);
  assert.equal(worker.manifest.skills.length,2);
  assert.equal((await post('register',invite.invitation)).status,401);
  assert.equal((await post('claim',worker.id+'.'+'0'.repeat(64))).status,401);
  await post('claim',token);
  const route=host.agentGateway.catalog().find(item=>item.id===worker.id);
  source.store.configure('pipeline',{stages:{deep:[route,{kind:'self'}]}});
  source.store.put('wiki/网关夹具.md','old');
  source.domain.devices=async()=>({devices:[]});
  const pending=source.agent.run({mode:'deep',text_input:true,text:'Use the test tools'});
  pending.catch(()=>{});
  let job;
  for(let attempt=0;attempt<150&&!job;attempt++){
   ({job}=await (await post('claim',token)).json());
   if(!job)await wait(20);
  }
  assert.ok(job,JSON.stringify([...source.models.circuits]));
  assert.equal((await post('complete',otherToken,{id:job.id,reply:'wrong worker'})).status,400);
  assert.equal((await post('tool',token,{id:job.id,call_id:'denied',name:'unknown',arguments:{}})).status,400);
  const read={id:job.id,call_id:'read-1',name:'read_file',arguments:{path:'网关夹具.md'}};
  const receipt=await (await post('tool',token,read)).json();
  assert.equal((receipt.data??receipt).text,'old');
  const write={id:job.id,call_id:'write-1',name:'write_file',arguments:{path:'网关夹具.md',text:'new',expected_clock:(receipt.data??receipt).clock}};
  assert.equal((await post('tool',token,write)).status,200);
  assert.equal((await post('tool',token,write)).status,200);
  assert.equal((await post('complete',token,{id:job.id,reply:'done'})).status,200);
  const result=await pending;
  assert.equal(result.reply,'done');
  assert.equal(result.receipts.filter(row=>row.tool==='write_file').length,1);
  assert.equal(source.store.fileRead('网关夹具.md').text,'new');
  assert.equal(host.store.fileRead('网关夹具.md').exists,false);
  assert.equal((await post('complete',token,{id:job.id,reply:'duplicate'})).status,400);
  source.mesh.peers.clear();
  source.models.cloud=async()=>({choices:[{message:{role:'assistant',content:'fallback'}}]});
  assert.equal((await source.models.run('model',{_stage:'deep',request:{messages:[]}}))._route.fallback,true);
  host.agentGateway.remove(worker.id);
  assert.equal((await post('claim',token)).status,401);
 } finally {
  await Promise.all([server.close(),origin.close()]);
 }
});






