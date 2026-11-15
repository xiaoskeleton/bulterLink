import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {HomeNode} from '../src/node.mjs';
import {createServers} from '../src/server.mjs';
import {MeshCrypto} from '../src/crypto.mjs';
import {publicAgentUrl,lanAgentProtocol} from '../src/cloud-agent.mjs';

test('trusted LAN Agent discovers current interfaces and manages Wiki outside any dispatched task',async()=>{
 const project=path.resolve('.'),root=fs.mkdtempSync(path.resolve('desktop/data/tests/lan-agent-'));
 const node=new HomeNode({project,root,secret:'isolated-lan-agent-family-secret',meshPort:19894});
 node.running=true;
 const server=await createServers(node,{uiPort:19934});
 try{
  const invite=node.agentGateway.invite({name:'LAN fixture',stages:['deep']});
  const register=await fetch(server.url+'/agent-gateway/v1/register',{method:'POST',
   headers:{Authorization:'Bearer '+invite.invitation,'Content-Type':'application/json'},
   body:JSON.stringify({scope:'lan',endpoint:'https://192.168.1.10/xiaoyun',model:'fixture',apiKey:'isolated-key'})});
  assert.equal(register.status,200);
  const enrolled=await register.json();
  assert.equal(enrolled.protocol,lanAgentProtocol);
  const access=node.lanAgentManagement.access(enrolled.id,'127.0.0.1');
  const crypto=new MeshCrypto(access.key),url=new URL(access.url);
  const call=(operation,data={})=>crypto.call(url.origin,url.pathname,{operation,data}).then(r=>r.result);
  const schema=await crypto.call(url.origin,url.pathname+'/manifest',{});
  assert.ok(schema.result.operations.includes('file.write'));
  assert.ok(schema.result.schemas['file.read'].parameters.properties.offset);
  const file='内网管理夹具.md';
  assert.equal((await call('file.write',{path:file,text:'fixture',expected_clock:''})).ok,true);
  const first=await call('file.read',{path:file,limit:3});
  assert.equal(first.text,'fix');
  assert.equal((await call('file.read',{path:file,offset:first.next_offset})).text,'ture');
  assert.equal((await call('file.write',{path:file,text:'changed',expected_clock:first.clock})).ok,true);
  await assert.rejects(call('private.configure',{}));
  node.modelGateways.remove({id:enrolled.id});
  await assert.rejects(call('file.read',{path:file}),/401/);
  assert.equal(publicAgentUrl('https://172.16.31.5/agent',true),'https://172.16.31.5/agent');
  assert.throws(()=>publicAgentUrl('https://8.8.8.8/agent',true));
 }finally{await server.close();}
});
