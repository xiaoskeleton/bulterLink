import test from 'node:test';
import assert from 'node:assert/strict';
import cards from '../../app/src/main/assets/core/device-presentation.js';
import {DevicePresentations} from '../src/device-presentation.mjs';

const urn=(type,name)=>'urn:miot-spec-v2:'+type+':'+name+':00000000';
const vacuum={type:urn('device','vacuum'),services:[{
 iid:2,type:urn('service','vacuum'),properties:[
  {iid:1,type:urn('property','status'),format:'uint8',access:['read'],'value-list':[{value:0,description:'Idle'}]},
  {iid:2,type:urn('property','wifi-password'),format:'string',access:['read','write']}
 ],actions:[
  {iid:1,type:urn('action','start-sweep'),in:[]},
  {iid:2,type:urn('action','room-clean'),in:[3]},
  {iid:3,type:urn('action','factory-reset'),in:[]}
 ]
}]};

test('built-in categories use the actual MIoT and HA capabilities',()=>{
 assert.equal(cards.category({spec_type:vacuum.type,name:'设备1'}).kind,'vacuum');
 assert.deepEqual(cards.miotProperties(vacuum).map(c=>c.key),['status']);
 assert.deepEqual(cards.miotActions(vacuum).map(c=>c.key),['start-sweep']);
 const d={source:'ha',id:'cover.living',state:'open',attributes:{supported_features:5,current_position:35}};
 assert.equal(cards.category(d).kind,'curtain');
 const controls=cards.haControls(d);
 assert.deepEqual(controls.filter(c=>c.ha).map(c=>[c.kind,c.ha.service]),[['action','open_cover'],['range','set_cover_position']]);
 assert.equal(cards.haControls({...d,attributes:{device_class:'garage',supported_features:1}}).find(c=>c.ha).detailOnly,true);
});

test('task model can configure only known UI capabilities and its layout is reused',async()=>{
 const input={type:'custom',model:'fixture',controls:[
  {id:'level',key:'level',label:'档位',kind:'range'},
  {id:'unlock',key:'unlock',label:'解锁',kind:'action',detailOnly:true}
 ]};
 const configured={icon:'fan',quick:['level'],detail:['level','unlock']};
 assert.throws(()=>cards.validateProfile({...configured,quick:['unlock']},input),/不支持/);
 assert.throws(()=>cards.validateProfile({...configured,detail:['invented']},input),/不支持/);
 let count=0, stored={};
 const node={store:{value:()=>stored,configure:(_,v)=>{stored=v;}},emit:()=>{},
  models:{run:async(kind,{_stage,request})=>{
   count++;assert.equal(kind,'model');assert.equal(_stage,'task');
   assert.deepEqual(request.tools.map(t=>t.function.name),['configure_device_card']);
   return {choices:[{message:{tool_calls:[{function:{name:'configure_device_card',arguments:JSON.stringify(configured)}}]}}]};
  }}};
 const runtime=new DevicePresentations(node),args={key:'v1-1',input};
 const [a,b]=await Promise.all([runtime.adapt(args),runtime.adapt(args)]);
 assert.deepEqual(a,b);
 assert.deepEqual(a.profile,configured);
 assert.equal(runtime.adapt(args).cached,true);
 assert.equal(count,1);
});
test('translated labels can only reference an advertised control and option',()=>{
 const input=cards.presentationInput({controls:[{id:'mode',key:'mode',label:'Mode',kind:'enum',options:[{id:'0',label:'Standard'}]}]});
 const profile={icon:'fan',quick:['mode'],detail:['mode'],labels:{mode:'风扇模式'},options:{'mode/0':'标准'}};
 const result=cards.validateProfile(profile,input);
 assert.equal(result.labels.mode,'风扇模式');
 assert.equal(result.options['mode/0'],'标准');
 assert.equal(cards.optionLabel('fan_only'),'送风');
 assert.throws(()=>cards.validateProfile({...profile,options:{'mode/1':'错误'}},input),/引用无效/);
});
