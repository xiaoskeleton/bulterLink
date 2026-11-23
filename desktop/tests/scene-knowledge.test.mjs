import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureJpeg} from './media-fixtures.mjs';
import {SceneKnowledge} from '../src/scene-knowledge.mjs';

function fixture(){
 const values=new Map();
 return new SceneKnowledge({project:process.cwd(),log:()=>{},domain:{roomId:camera=>'room-'+camera,room:camera=>'测试房间 '+camera},store:{
  value:(key,fallback)=>values.get(key)??fallback,
  op:key=>values.has(key)?{value:values.get(key),clock:''}:null,
  prefix:(prefix,limit=1000)=>Object.fromEntries([...values].filter(([key])=>key.startsWith(prefix)).slice(0,limit)),
  put:(key,value,{deleted}={})=>deleted?values.delete(key):values.set(key,value)
 }});
}
const evidence=(at,key)=>({from_ms:at-1000,to_ms:at,event_key:key,source_device_id:'a',owner_node_id:'owner'});

test('regional visibility retains a revealed item and layout needs separated evidence',()=>{
 const scene=fixture();
 const record=(at,type,visibility,description)=>scene.recordRegions('a',{baseline_updates:[
  {region:'桌下',type,visibility,description,confidence:.99}
 ]},evidence(at,'events/'+at));
 record(1000,'addition','visible','垃圾桶在靠墙桌腿内侧');
 record(2000,'visibility','occluded','椅子归位');
 const [occluded]=scene.summary('a').regions;
 assert.equal(occluded.visibility,'occluded');
 assert.equal(occluded.last_seen.evidence.event_key,'events/1000');
 record(3000,'layout_change','visible','桌子移近门口');
 record(11000,'layout_change','visible','桌子移近门口');
 record(35000,'layout_change','visible','桌子移近门口');
 assert.equal(scene.summary('a').regions[0].layout.evidence.event_key,'events/35000');
});

test('map relationships use evidenced regions and stop when a camera moves',()=>{
 const scene=fixture();
 const metadata=['a','b'].map(id=>({id,pose:0,at:'2026-11-12T02:00:00.000Z'}));
 const cameras=metadata.map(({id})=>({id,regions:[{name:'桌下',bbox_2d:[100,100,450,450]}]}));
 const overlap={a:{id:'a',region:'桌下'},b:{id:'b',region:'桌下'},anchors:['桌腿','插座'],confidence:.99};
 scene.saveMap({},metadata,{cameras,overlaps:[overlap,{...overlap,b:{id:'c',region:'桌下'}}]});
 assert.equal(scene.related('a').length,1);
 scene.observePose('a',{type:'temporary_occlusion',confidence:.99},90000);
 assert.equal(scene.related('a').length,1);
 scene.observePose('a',{type:'camera_repositioned',confidence:.99},100000);
 assert.equal(scene.related('a').length,0);
 scene.settlePose('a',159999);
 assert.equal(scene.node.store.value('scene/pose/a').pending,true);
 scene.settlePose('a',160000);
 assert.equal(scene.node.store.value('scene/pose/a').revision,1);
 assert.equal(scene.related('a').length,0);
});

test('the stable roster builds both camera baselines with a single model request',async()=>{
 const scene=fixture();
 const cameras=['a','b','disabled'].map(id=>({id,online:true,trusted:true,resources:{preview:true,capture:{running:id!=='disabled'}}}));
 const requests=[];
 Object.assign(scene.node,{
  id:'leader',running:true,mesh:{joined:true,leader:'leader',withLease:(_key,work)=>work()},
  domain:{terminals:()=>cameras,preview:async()=>({jpeg:'image',captured_at:'2026-11-12T02:00:00.000Z'})},
  models:{describe:async frames=>{requests.push(frames);return JSON.stringify({cameras:frames.map(({id})=>({
   id,regions:[{name:'桌边',bbox_2d:[100,100,700,500]}]
  }))})}}
 });
 await scene.tick();
 assert.equal(requests.length,0);
 scene.stableSince=Date.now()-61000;
 await scene.tick();
 await scene.tick();
 assert.equal(requests.length,1);
 assert.deepEqual(requests[0].map(f=>f.id),['a','b']);
 assert.equal(scene.summary('b').coverage[0].name,'桌边');
});

test('mapping reviews obscured regions using recent same-pose evidence and preserves current visibility',async()=>{
 const scene=fixture();
 const at=Date.parse('2026-11-12T02:00:00.000Z');
 const event=(seconds,key,analysis)=>({key:'events/'+key,node:'camera-owner',value:{
  started_ms:at+seconds*1000-2000,ended_ms:at+seconds*1000,
  frames:[{time_ms:at+seconds*1000-1000}],analysis
 }});
 const regional={changes:[{location:'书房桌下',change:'椅子挪开'}]};
 scene.node.store.eventQuery=()=>[
  event(-5,'unrelated',{changes:[{location:'门边',change:'经过'}]}),
  event(-10,'revealed',regional),
  event(-20,'move',{scene_comparison:{type:'camera_repositioned'},...regional}),
  event(-30,'old-pose',regional)
 ];
 const calls=[];
 scene.node.domain={route:async(_operation,data)=>{
  calls.push(data.event_key);
  return {jpeg:data.event_key};
 }};
 let reviews=0;
 scene.node.models={describe:async(frames)=>{
  reviews++;
  assert.deepEqual(frames.map(x=>x.jpeg),['current','events/revealed']);
  return JSON.stringify({reveals:[
   {candidate_id:1,description:'看见垃圾桶',confidence:.98},
   {candidate_id:999,description:'无来源',confidence:1}
  ]});
 }};
 const current={id:'a',at:new Date(at).toISOString(),pose:1,jpeg:'current'};
 scene.node.store.put('scene/pose/a',{revision:1});
 const result={cameras:[{id:'a',regions:[{name:'桌下',bbox_2d:[100,100,450,450],visibility:'occluded'}]}]};
 const reveals=await scene.reviewOcclusions([current],result,{a:{}});
 const {jpeg,...metadata}=current;
 scene.saveMap({},[metadata],result,reveals);
 const [area]=scene.summary('a').coverage;
 assert.equal(reviews,1);
 assert.deepEqual(calls,['events/revealed']);
 assert.equal(area.visibility,'occluded');
 assert.equal(area.historical_reveal.description,'看见垃圾桶');
 assert.equal(area.historical_reveal.event_key,'events/revealed');
});

test('object crops keep original provenance and replace only a clearer angle',async()=>{
 const scene=fixture();
 const jpeg=fixtureJpeg();
 const archive=(at,camera,angle,quality,offset=500,anchors=[])=>scene.archive(camera,{sightings:[
  {kind:'object',name:'遥控器',position:'书桌左侧',visible:true,confidence:.96,view_angle:angle,crop_quality:quality,bbox_2d:[200,200,450,450],frame_offset_ms:offset}
 ]},[{time_ms:at-500,jpeg}],{...evidence(at,'events/'+at),source_device_id:camera},anchors);
 await archive(2000,'a','front',.70);
 const prior=scene.objectList().items[0];
 const anchors=[{object_id:'old',name:'遥控器',archive_key:prior.id,box:[200,200,450,450]}];
 await archive(3000,'a','front',.69,500,anchors);
 await archive(4000,'a','front',.90,500,anchors);
 await archive(5000,'b','side',.85);
 await archive(6000,'b','top',.95,999);
 const refs=scene.references('遥控器',['a','b']);
 assert.deepEqual(refs.map(x=>[x.camera,x.angle,x.evidence.event_key]),[['a','front','events/4000'],['b','side','events/5000']]);
 assert.ok(refs.every(x=>Buffer.from(x.jpeg,'base64').subarray(0,2).toString('hex')==='ffd8'));
 assert.equal(scene.references('钥匙',['a','b']).length,0);
});

test('one confirmed first-frame item keeps its identity despite a new label from the model',async()=>{
 const scene=fixture();
 const jpeg=fixtureJpeg();
 const bounds=[200,200,450,450];
 const row={kind:'object',name:'鼠标',room_position:'书桌左侧',visible:true,confidence:.97,view_angle:'front',
  crop_quality:.9,bbox_2d:bounds,frame_offset_ms:500,identity:'new',identity_evidence:'桌面上发现鼠标'};
 const archive=(at,sightings,anchors=[],hints)=>scene.archive('a',{sightings},[{time_ms:at-500,jpeg}],evidence(at,'events/'+at),anchors,hints);
 await archive(2000,[row]);
 const original=scene.objectList().items[0];
 const anchors=[{object_id:'original',name:'鼠标',archive_key:original.id,box:bounds}];
 await archive(3000,[{...row,room_position:'笔记本旁边的桌面'}],anchors,{first_at_ms:2500});
 assert.equal(scene.objectList().items.length,1);
 assert.equal(scene.objectList().items[0].id,original.id);
 await archive(4000,[{...row,room_position:'桌面另一端',bbox_2d:[580,210,750,470]}],anchors,{first_at_ms:3500});
 assert.equal(scene.objectList().items.length,2);
});

test('new objects require a physical location and compare neighboring camera catalogs before insertion',async()=>{
 const scene=fixture();
 scene.node.domain={roomId:()=> 'study',room:()=> '书房'};
 const jpeg=fixtureJpeg();
 const sight=(name,position,bbox_2d)=>({kind:'object',name,room_position:position,visible:true,confidence:.97,view_angle:'front',
  crop_quality:.9,bbox_2d,frame_offset_ms:500});
 const archive=(camera,at,...sightings)=>scene.archive(camera,{sightings},[{time_ms:at-500,jpeg}],evidence(at,'events/'+at));
 await archive('a',2000,sight('杯子','画面左侧',[200,200,450,450]));
 assert.equal(scene.objectList().items.length,0);
 await archive('a',3000,sight('吊灯','天花板窗边',[100,100,350,340]));
 await archive('b',4000,sight('悬挂式吊灯','天花板窗边',[450,100,690,340]));
 assert.equal(scene.objectList().items.length,1);
 const chandelier=scene.objectList().items[0];
 assert.equal(chandelier.room_id,'study');
 assert.equal(chandelier.position,'天花板窗边');
 scene.node.store.put('scene/pose/a',{revision:2});
 await archive('a',5000,sight('吊灯','天花板窗边',[500,400,650,530]));
 assert.equal(scene.objectList().items.length,1);
 await archive('a',6000,sight('吊灯','天花板门边',[700,100,900,340]));
 assert.equal(scene.objectList().items.length,2);
 await archive('a',7000,sight('杯子','书桌左侧',[180,450,320,640]));
 await archive('b',8000,sight('黄色杯子','书桌左侧',[300,470,430,650]));
 assert.equal(scene.objectList().items.filter(r=>r.name.includes('杯')).length,1);
});

test('object room filters use the latest merged sighting before pagination',()=>{
 const scene=fixture();
 Object.assign(scene.node.domain,{
  rooms:()=>[{id:'study',name:'书房'},{id:'kitchen',name:'厨房'}],
  canonicalRoom:id=>id==='old-kitchen'?'kitchen':id
 });
 const desk='scene/object/a/desk',cupBefore='scene/object/a/cup',cupNow='scene/object/b/cup',unknown='scene/object/b/unknown';
 const {put}=scene.node.store;
 put('scene/object-index/a',{[desk]:100,[cupBefore]:200});
 put('scene/object-index/b',{[cupNow]:300,[unknown]:400});
 put('scene/object-meta/a',{[desk]:{name:'键盘',room:'书房'},[cupBefore]:{name:'玻璃杯',room_id:'study'}});
 put('scene/object-meta/b',{[cupNow]:{name:'杯子',room_id:'old-kitchen',room:'旧厨房'},[unknown]:{name:'手表'}});
 put('scene/object-merge/cup',{refs:[cupBefore,cupNow]});
 const list=(room_id,extra)=>scene.objectList({room_id,include_images:false,limit:1,...extra});
 const kitchen=list('kitchen',{query:'玻璃杯'});
 assert.equal(kitchen.items[0].id,cupNow);
 assert.equal(kitchen.items[0].room,'厨房');
 assert.equal(kitchen.total,1);
 assert.equal(kitchen.has_more,false);
 assert.equal(list('study').items[0].id,desk);
 assert.equal(list('__unassigned__').items[0].id,unknown);
 assert.equal(list('').has_more,true);
});

test('a baseline inventory can archive more than six confirmed objects in one image',async()=>{
 const scene=fixture();
 const at=3000;
 const jpeg=fixtureJpeg();
 const names=['沙发','茶几','台灯','遥控器','杯子','书本','纸巾盒','门垫'];
 const sightings=names.map((name,index)=>{
  const left=(index%4)*230,top=Math.floor(index/4)*360;
  return {kind:'object',name,room_position:'窗旁第'+(index+1)+'区',visible:true,confidence:.95,
   identity:'new',identity_evidence:'当前画面可区分的独立实物',bbox_2d:[left,top,left+200,top+300],frame_offset_ms:0,crop_quality:.9};
 });
 const archived=await scene.archive('a',{sightings},[{time_ms:at,jpeg}],{...evidence(at,'events/inventory'),from_ms:at},
  [],{first_at_ms:at,nearby_catalog:[]},true);
 assert.equal(archived,8);
 assert.deepEqual(scene.objectList({include_images:false}).items.map(item=>item.name).sort(),names.sort());
});

test('archive reframe uses the retained original and preserves the photo ID and event',async()=>{
 const scene=fixture(),jpeg=fixtureJpeg();
 await scene.archive('a',{sightings:[{kind:'object',name:'遥控器',room_position:'书桌左侧',visible:true,confidence:.96,
  view_angle:'front',crop_quality:.92,bbox_2d:[200,200,450,450],frame_no:1,frame_offset_ms:500}]},
 [{time_ms:1500,jpeg}],evidence(2000,'events/box-review'));
 const {id}=scene.objectList().items[0],original=scene.objectDetail(id).images[0];
 const job={key:'archive/object-review/box-fixture',new_ids:[id],candidates:[{id}]};
 const receipt=await scene.objectDuplicateEvidenceSheet(job,[id],true,true);
 assert.equal(receipt.data.photo_id,original.id);
 assert.equal(receipt.images[0],'data:image/jpeg;base64,'+jpeg);
 const bbox_2d=[400,320,660,600],correction={id,action:'reframe',photo_id:original.id,bbox_2d};
 assert.throws(()=>scene.objectDuplicatePlan(job,[],[{...correction,photo_id:'wrong'}]));
 await scene.finishObjectDuplicates(scene.objectDuplicatePlan(job,[],[correction]));
 const updated=scene.objectDetail(id);
 assert.equal(updated.images[0].id,original.id);
 assert.equal(updated.images[0].evidence.event_key,'events/box-review');
 assert.deepEqual(updated.last_seen.box,bbox_2d);
 assert.deepEqual((await scene.objectPhotoOriginal(id,original.id)).box,bbox_2d);
});
