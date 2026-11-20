import { test } from 'node:test';
import assert from 'node:assert/strict';
import mesh from '../../app/src/main/assets/core/mesh-rules.js';

const home = {transport:'wifi',subnet:'192.168.1.0/24',gateway:'192.168.1.1',ssid:'Home'};
const elsewhere = {...home,subnet:'192.168.50.0/24',gateway:'192.168.50.1',ssid:'Elsewhere'};

test('losing LAN IPv4 or seeing a different network pauses an established terminal', () => {
 for(const current of [null,elsewhere,{...home,ssid:'Other Wi-Fi'},{...home,gateway:'192.168.1.254'}]){
  assert.deepEqual(mesh.networkEnvironment(home,current,false),{phase:'confirm',approved:home,repairing:false});
 }
 assert.equal(mesh.networkEnvironment(home,{...home,ssid:''},false).phase,'ready');
});

test('repair mode holds the old approval until it returns or the user confirms a usable new network', () => {
 assert.deepEqual(mesh.networkEnvironment(home,null,false,'repair'),{phase:'repair',approved:home,repairing:true});
 assert.equal(mesh.networkEnvironment(home,elsewhere,true).phase,'repair');
 assert.equal(mesh.networkEnvironment(home,null,true,'change').phase,'repair');
 assert.deepEqual(mesh.networkEnvironment(home,home,true),{phase:'ready',approved:home,repairing:false});
 assert.deepEqual(mesh.networkEnvironment(home,elsewhere,true,'change'),{phase:'ready',approved:elsewhere,repairing:false});
});

test('an upgraded terminal with no saved network does not silently approve a connection after IPv4 loss', () => {
 assert.equal(mesh.networkEnvironment(null,home,false).phase,'ready');
 assert.equal(mesh.networkEnvironment(null,null,false).phase,'confirm');
 assert.equal(mesh.networkEnvironment(null,home,false,'',true).phase,'confirm');
 assert.equal(mesh.networkEnvironment(null,home,true).phase,'repair');
 assert.equal(mesh.networkEnvironment(null,home,false,'change',true).phase,'ready');
});

test('desktop detects changes while running, only accepts local confirmation, and preserves data', async () => {
 const [{mkdtempSync},{resolve},{randomBytes},{HomeNode},{createServers}] = await Promise.all([
  import('node:fs'),import('node:path'),import('node:crypto'),import('../src/node.mjs'),import('../src/server.mjs')
 ]);
 const project = resolve(import.meta.dirname,'../..');
 const node = new HomeNode({project,root:mkdtempSync(resolve(project,'desktop/data/tests/network-')),secret:randomBytes(32).toString('hex'),meshPort:0});
 const next = {...elsewhere,transport:'lan',ssid:''};
 const original = {...home,transport:'lan',ssid:''};
 let lan = original;
 const servers = await createServers(node,{meshHost:'127.0.0.1',uiPort:0,meshPort:0,watchNetwork:true,readNetwork:()=>lan});
 const waitFor = async predicate => {
  for(let attempt=0;attempt<90&&!predicate();attempt++)await new Promise(r=>setTimeout(r,50));
  assert(predicate());
 };
 try {
  await node.start({join:false,loadModels:false});
  node.store.put('terminal-labels/'+node.id,{name:'原资料'});
  const guard = node.networkEnvironment;
  assert.deepEqual(node.store.meta('approved-household-network').approved,original);
  lan = null;
  await waitFor(()=>guard.status.phase==='confirm'&&!node.running);
  const endpoint = 'http://127.0.0.1:'+servers.mesh.address().port;
  const remote = await fetch(endpoint+'/state',{method:'POST'});
  assert.equal(remote.status,503);
  await assert.rejects(node.command('desktop.join',{}),/暂停/);
  await node.command('network.environment.confirm',{decision:'repair',revision:guard.status.revision});
  lan = next;
  await waitFor(()=>guard.status.current?.subnet===next.subnet);
  assert.equal(guard.status.phase,'repair');
  assert.equal(node.running,false);
  assert.equal((await node.command('state')).network_environment.phase,'repair');
  await assert.rejects(node.command('network.environment.confirm',{decision:'change',revision:guard.status.revision-1}),/重新确认/);
  node.mesh.addPeer({url:'http://192.168.1.9:18890'});
  await node.command('network.environment.confirm',{decision:'change',revision:guard.status.revision});
  assert.equal(node.running,true);
  assert.equal(node.mesh.peers.size,0);
  assert.deepEqual(node.store.meta('approved-household-network').approved,next);
  assert.equal(node.store.value('terminal-labels/'+node.id).name,'原资料');
  lan = original;
  await waitFor(()=>guard.status.phase==='confirm'&&!node.running);
  lan = next;
  await waitFor(()=>guard.status.phase==='ready'&&node.running);
 } finally {await servers.close();}
});

test('same LAN survives a transient gateway lookup gap and switching Wi-Fi to Ethernet',()=>{
 const wired={...home,transport:'ethernet'};
 assert.equal(mesh.networkEnvironment(home,wired,false).phase,'ready');
 assert.equal(mesh.networkEnvironment(home,{...home,gateway:''},false).phase,'ready');
 assert.equal(mesh.networkEnvironment(home,{...home,gateway:'192.168.1.254'},false).phase,'confirm');
});
