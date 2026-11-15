import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import {HomeNode} from '../src/node.mjs';
import {createServers} from '../src/server.mjs';
import {MeshCrypto} from '../src/crypto.mjs';

const project=path.resolve(import.meta.dirname,'../..');
const fresh=()=>randomBytes(32).toString('hex');

test('LAN enrollment exposes only metadata until approval and grants a device-bound invitation',async()=>{
 const familyKey=fresh(),servers=[];
 async function terminal(secret,setupRequired=false){
  const root=fs.mkdtempSync(path.join(project,'desktop/data/tests/lan-enrollment-'));
  const n=new HomeNode({project,root,secret,privateConfig:{familyKey:secret,setupRequired}});
  n.running=true;
  n.mesh.start=()=>{n.mesh.joined=true};
  n.mesh.start();
  const server=await createServers(n,{uiPort:0,meshPort:0,meshHost:'127.0.0.1'});
  servers.push(server);
  return {n,url:'http://127.0.0.1:'+server.mesh.address().port};
 }
 function known(a,b,trusted=false){
  Object.assign(a.n.mesh.addPeer({id:b.n.id,url:b.url}),{trusted,seenAt:Date.now()});
  if(trusted)a.n.mesh.rememberMembers([b.n.id]);
 }
 const post=async(url,operation,data)=>(await fetch(url+'/enrollment/'+operation,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})).json();
 try{
  const home=await terminal(familyKey),reviewer=await terminal(familyKey),guest=await terminal(fresh(),true);
  known(home,reviewer,true);known(reviewer,home,true);known(guest,reviewer);known(guest,home);
  const offline=['offline-fixture-a','offline-fixture-b'];
  home.n.mesh.rememberMembers(offline);reviewer.n.mesh.rememberMembers(offline);
  await assert.rejects(home.n.mesh.withLease('fixture-majority',()=>assert.fail('quorum unexpectedly succeeded')),/未取得家庭多数/);
  home.n.store.configure('household',{name:'隔离测试家庭'});
  assert.equal((await post(guest.url,'info',{})).error,'没有可申请的局域网家庭');
  const discover=await guest.n.enrollment.discover();
  assert.equal(discover.families.length,1);
  const family={...discover.families[0],url:home.url};
  assert.equal(family.family_id.length,24);
  assert(!JSON.stringify(family).includes(familyKey));
  const args={...family,name:'待加入终端'};
  const first=await guest.n.enrollment.request(args);
  assert.equal(first.status,'pending');
  const [pending]=home.n.enrollment.pending();
  assert.equal(pending.code,first.code);
  assert.equal(home.n.mesh.members.has(guest.n.id),false);
  assert.equal((await guest.n.enrollment.poll()).status,'pending');
  const sent=guest.n.store.meta('enrollment:outgoing');
  assert.equal((await post(home.url,'status',{family_id:sent.family_id,proof:fresh()})).status,'expired');
  assert.equal((await post(home.url,'status',{family_id:sent.family_id,proof:sent.proof})).grant,undefined);
  await home.n.enrollment.decide({id:pending.id,decision:'reject'});
  assert.equal((await guest.n.enrollment.poll()).status,'rejected');
  assert.equal(home.n.enrollment.pending().length,0);
  await guest.n.enrollment.request(args);
  const [next]=home.n.enrollment.pending();
  assert.notEqual(next.id,pending.id);
  reviewer.n.store.merge(home.n.store.page(0,128).ops);
  assert.equal(reviewer.n.state('组网').pairing_requests.length,1);
  const decision=await reviewer.n.enrollment.decide({id:next.id,decision:'approve'});
  assert.equal(decision.status,'approved');
  const approved=guest.n.store.meta('enrollment:outgoing');
  const response=await post(home.url,'status',{family_id:approved.family_id,proof:approved.proof});
  assert.equal(response.status,'approved');
  assert(!JSON.stringify(response).includes(familyKey));
  assert.equal(home.n.mesh.members.has(guest.n.id),false);
  reviewer.n.store.merge(home.n.store.page(0,128).ops);
  const client=new MeshCrypto(familyKey),redemption={id:guest.n.id,token:home.n.enrollment.inviteToken(next.id)};
  client.sender=reviewer.n.id;
  await assert.rejects(client.call(home.url,'/join',redemption),/接收申请的终端/);
  client.sender=guest.n.id;
  await assert.rejects(client.call(reviewer.url,'/join',redemption),/接收申请的终端/);
  assert.equal((await guest.n.enrollment.poll()).status,'joined');
  assert.equal((await client.call(home.url,'/join',redemption)).joined,true);
  assert.equal(guest.n.private.setupRequired,false);
  assert.equal(guest.n.crypto.secret,familyKey);
  assert(home.n.mesh.members.has(guest.n.id));
  assert.equal(home.n.enrollment.pending().length,0);
 }finally{await Promise.allSettled(servers.map(s=>s.close()))}
});
