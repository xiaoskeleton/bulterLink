import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {HomeNode} from '../src/node.mjs';
test('temporary pre-sync rooms fold into one unambiguous cloud room without merging independent local rooms or different homes',()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/rooms187-')),secret:'synthetic-legacy-room-test-187-key'});try{
  n.store.put('rooms/legacy',{id:'legacy',name:'卧室',origin:'legacy'});n.store.put('rooms/cloud',{id:'cloud',name:'卧室',origin:'xiaomi',region:'cn',cloud_home_id:'home-one',cloud_room_id:'room-one'});n.store.put('room-assignments/'+n.id,{room_id:'legacy',automatic:true});assert.equal(n.domain.canonicalRoom('legacy'),'cloud');assert.equal(n.domain.roomId(n.id),'cloud');assert.equal(n.domain.rooms().length,1);
  n.store.put('rooms/local',{id:'local',name:'卧室',origin:'local'});assert.equal(n.domain.canonicalRoom('local'),'local');assert.equal(n.domain.rooms().length,2);
  n.store.put('rooms/other-home',{id:'other-home',name:'卧室',origin:'xiaomi',region:'cn',cloud_home_id:'home-two',cloud_room_id:'room-two'});assert.equal(n.domain.canonicalRoom('legacy'),'legacy');assert.equal(n.domain.canonicalRoom('cloud'),'cloud');assert.equal(n.domain.canonicalRoom('other-home'),'other-home');
 }finally{n.store.close()}
});
