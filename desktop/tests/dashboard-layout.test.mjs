import test from 'node:test';
import assert from 'node:assert/strict';
import {Domain} from '../src/domain.mjs';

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
