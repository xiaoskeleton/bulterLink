import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import http from 'node:http';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {HomeNode} from '../src/node.mjs';

test('a single authorized terminal can write HA and Xiaomi devices and run device rules',async()=>{
 const received=[];
 const server=http.createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  received.push({path:req.url,body:JSON.parse(Buffer.concat(chunks))});
  res.writeHead(200,{'Content-Type':'application/json'}).end('[]');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const project=resolve(import.meta.dirname,'../..');
 const node=new HomeNode({project,root:mkdtempSync(resolve(project,'desktop/data/tests/device-direct-')),
  secret:randomBytes(32).toString('hex'),privateConfig:{haUrl:'http://127.0.0.1:'+server.address().port,haToken:'fixture'}});
 try{
  node.running=true;
  for(let i=0;i<4;i++)node.mesh.members.add('offline-'+i);
  assert.equal(node.mesh.live().length,0);
  const command={path:'services/light/turn_off',body:{entity_id:'light.fixture'},operationId:'manual-ha'};
  await node.command('ha',command);
  assert.equal((await node.command('ha',command)).deduplicated,true);
  assert.equal(received.length,1);

  node.xiaomi.manual=[{did:'fixture'}];
  const writes=[];
  node.xiaomi.request=async(route,data)=>{writes.push({route,data});return {result:[{code:0}]}};
  node.xiaomi.refreshFields=async()=>{};
  const miio={did:'fixture',operationId:'manual-miio',method:'set_properties',
   params:[{did:'fixture',siid:2,piid:1,value:false}]};
  await node.command('miio',miio);
  assert.equal((await node.command('miio',miio)).deduplicated,true);
  assert.equal(writes.length,1);

  const rule={id:'ha-fixture',condition:'测试',action:{type:'ha',domain:'light',service:'turn_on',entity_id:'light.fixture'}};
  await node.command('rules.save',rule);
  await node.agent.executeRule(rule,{},'event-fixture');
  assert.deepEqual(received.map(event=>event.path),['/api/services/light/turn_off','/api/services/light/turn_on']);
  assert.equal(node.store.db.prepare('SELECT COUNT(*) AS count FROM action_votes').get().count,0);
  await assert.rejects(node.mesh.execute('coordination-fixture',{},()=>({ok:true})),/多数持久预留/);
 }finally{
  await node.close();
  await new Promise(resolve=>server.close(resolve));
 }
});
