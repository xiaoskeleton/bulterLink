import test from 'node:test';
import assert from 'node:assert/strict';
import {ObjectTracks} from '../src/object-tracks.mjs';
import {SceneKnowledge} from '../src/scene-knowledge.mjs';

function memory(){
 const values=new Map();
 return {value:(key,fallback)=>values.get(key)??fallback,op:key=>values.has(key)?{value:values.get(key),clock:''}:null,put:(key,value)=>values.set(key,value),
  prefix:(path,limit=1000)=>Object.fromEntries([...values].reverse().filter(([key])=>key.startsWith(path)).slice(0,limit))};
}
function motion(action,previous_id='',member_id='person'){
 return {name:'杯子',kind:'object',visible:true,position:'桌角',motion:{action,previous_id,member_id,direct:true,single_item:true,confidence:.97}};
}
const evidence=(key,at)=>({event_key:key,to_ms:at});
test('model can reuse a known object after pickup without a pixel match or equal location',async()=>{
 const store=memory(),camera='desk',key='scene/object/desk/'+'a'.repeat(24),track='b'.repeat(24);
 const scene=new SceneKnowledge({store,domain:{roomId:()=> 'study',room:()=> 'Study'}});
 store.put(key,{name:'手机',track_id:track,camera,room_id:'study',position:'桌角',images:[]});
 const row={...motion('pickup'),name:'智能手机',identity:'existing',object_id:key,
  identity_evidence:'从桌角拿起同一部手机',room_position:'人物手中',confidence:.99,
  bbox_2d:[600,600,800,800],frame_offset_ms:500,crop_quality:0};
 const clip={event_key:'events/pickup',from_ms:1000,to_ms:2000};
 await scene.archive(camera,{sightings:[row]},[{time_ms:1500,jpeg:'x'}],clip,[],{nearby_catalog:[{id:key}]});
 assert.equal(store.value(key).position,'人物手中');
 assert.equal(scene.tracks.events(track)[0].action,'pickup');
 await scene.archive(camera,{sightings:[{...row,identity:'uncertain'}]},[{time_ms:2500,jpeg:'x'}],
  {...clip,event_key:'events/uncertain',from_ms:2000,to_ms:3000},[],{nearby_catalog:[{id:key}]});
 assert.equal(scene.tracks.events(track).length,1);
});

test('object motion follows a witnessed carrier into another room and keeps the usage event',()=>{
 const tracks=new ObjectTracks(memory());
 const first=tracks.observe([motion('carry_out')],'k','厨房',evidence('leave',1000)).get(0);
 const linked=tracks.observe([motion('carry_in',first)],'b','卧室',evidence('enter',13000)).get(0);
 assert.equal(linked,first);
 const used=tracks.observe([motion('drink',first)],'b','卧室',evidence('drink',16000)).get(0);
 assert.equal(used,first);
 assert.equal(tracks.events(first)[1].previous_room,'厨房');
 assert.deepEqual(tracks.events(first).map(x=>x.action),['drink','carry_in','carry_out']);
});
test('two competing departures, unidentified carriers and duplicate continuation claims do not merge',()=>{
 const tracks=new ObjectTracks(memory());
 const first=tracks.observe([motion('carry_out')],'k','厨房',evidence('leave-a',1000)).get(0);
 tracks.observe([motion('carry_out')],'k','厨房',evidence('leave-b',2000));
 const unresolved=tracks.observe([motion('carry_in',first)],'b','卧室',evidence('enter',8000)).get(0);
 assert.notEqual(unresolved,first);
 const unknown=tracks.observe([motion('carry_in',first,'')],'c','客厅',evidence('unknown',8500)).get(0);
 assert.notEqual(unknown,first);
 const claims=tracks.observe([motion('drink',unresolved),motion('use',unresolved)],'b','卧室',evidence('two',9000));
 assert(![...claims.values()].includes(unresolved));
});
test('explicitly merged legacy cards retain one best image per angle and stay searchable',()=>{
 const store=memory(),scene=new SceneKnowledge({store});
 const a='scene/object/k/'+'a'.repeat(24),b='scene/object/b/'+'b'.repeat(24);
 store.put('scene/object-index/k',{[a]:1000});store.put('scene/object-index/b',{[b]:2000});
 store.put(a,{camera:'k',name:'白色杯子',images:[{jpeg:'front',angle:'front',quality:.9,at_ms:1000}]});
 store.put(b,{camera:'b',name:'杯子',images:[{jpeg:'other front',angle:'front',quality:.8,at_ms:2000},{jpeg:'side',angle:'side',quality:.9,at_ms:2000}]});
 assert.equal(scene.objectList({category:'厨房餐饮'}).items.length,2);
 scene.mergeObjects(a,b);
 assert.equal(scene.objectList({category:'厨房餐饮'}).items.length,1);
 assert.deepEqual(scene.objectDetail(b).images.map(row=>row.jpeg).sort(),['front','side']);
});

test('a visually matched cup keeps its track after a gap and a naming variation',()=>{
 const tracks=new ObjectTracks(memory());
 const first=tracks.observe([motion('put_down')],'k','厨房',evidence('down',1000)).get(0);
 const sight={...motion('pickup'),name:'黄色杯子'};
 const next=tracks.observe([sight],'k','厨房',evidence('again',1200000),new Map([[0,{track_id:first}]]));
 assert.equal(next.get(0),first);
 assert.deepEqual(tracks.events(first).map(e=>e.action),['pickup','put_down']);
});
