import test from 'node:test';
import assert from 'node:assert/strict';
import {Domain} from '../src/domain.mjs';
import {HomeNode} from '../src/node.mjs';
import {mkdtempSync} from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';

test('dashboard layout migrates once and each terminal writes only to local storage',()=>{
 let legacy={rooms:{study:{order:['light.study','air'],hidden:[]}}};
 function terminal(){
  const local=new Map();
  return new Domain({store:{
   meta:(key,fallback)=>local.get(key)??fallback,
   value:()=>structuredClone(legacy),
   setMeta:(key,value)=>local.set(key,value)
  }});
 }
 const phone=terminal(),pc=terminal();
 assert.deepEqual(phone.dashboardLayout(),pc.dashboardLayout());
 phone.saveDashboardLayout({room_id:'study',order:['air','light.study','air'],hidden:['light.study']});
 assert.deepEqual(phone.dashboardLayout().rooms.study,{order:['air','light.study'],hidden:['light.study']});
 assert.deepEqual(pc.dashboardLayout().rooms.study,{order:['light.study','air'],hidden:[]});
 legacy={rooms:{}};
 assert.equal(pc.dashboardLayout().rooms.study.order[0],'light.study');
 phone.saveDashboardLayout({room_id:'study',order:['light.living','air'],hidden:[],extras:['light.living','light.living']});
 assert.deepEqual(phone.dashboardLayout().rooms.study,{order:['light.living','air'],hidden:[],extras:['light.living']});
 assert.equal(pc.dashboardLayout().rooms.study.extras,undefined);
 phone.saveDashboardLayout({room_id:'study',order:['air'],hidden:[],extras:[]});
 assert.equal(phone.dashboardLayout().rooms.study.extras,undefined);
 assert.throws(()=>phone.saveDashboardLayout({room_id:'study',order:[null],hidden:[]}),/排布无效/);
});

test('dashboard renders a cold local inventory without waiting for peer devices',async()=>{
 const project=path.resolve(import.meta.dirname,'../..');
 const root=mkdtempSync(path.join(project,'desktop/data/tests/dashboard-fast-'));
 const node=new HomeNode({project,root,secret:randomBytes(32).toString('hex')});
 node.running=true;
 let completePeer, requests=0;
 node.mesh.live=()=>[{id:'fixture-peer',resources:{}}];
 node.mesh.command=()=>{requests++;return new Promise(resolve=>{completePeer=resolve})};
 node.xiaomi.list=()=>[{did:'local-light',name:'本地灯'}];
 try{
  const snapshot=await node.domain.route('dashboard.snapshot');
  assert.equal(requests,1);
  assert(snapshot.devices.some(device=>device.did==='local-light'));
  assert(!snapshot.devices.some(device=>device.did==='remote-sensor'));
  completePeer({devices:[{did:'remote-sensor',name:'远端传感器'}]});
  await node.domain.loading;
  assert((await node.domain.route('dashboard.snapshot')).devices.some(device=>device.did==='remote-sensor'));
 }finally{completePeer?.({devices:[]});await node.close()}
});
