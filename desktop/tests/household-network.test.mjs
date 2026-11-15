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
