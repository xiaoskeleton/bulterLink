import {test} from 'node:test';
import assert from 'node:assert/strict';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {VideoAssociation} from '../src/video-association.mjs';
import {visionRequest} from '../src/model-policy.mjs';

const candidates=[{id:'tv',name:'壁挂电视'},{id:'cabinet',name:'电视柜'}];
const row={id:'evt',phase:'update',activity_label:'看电视',activity_context:'继续看壁挂电视',member_id:'mother',
 observed_ms:20000,evidence:{event_key:'old'},event_objects:[]};
const sight=[{kind:'person',member_id:'mother',name:'妈妈',confidence:.96}];
const prefix=rules.videoSharedPrefix('cam','客厅');
const originMessages=[{role:'system',content:prefix},{role:'user',content:[{type:'video_url',video_url:{url:'fixture'}}]},
 {role:'user',content:'本轮任务：视频理解\n主路专用 schema'}];
const trace=Buffer.from(JSON.stringify({request:{messages:originMessages},response:{choices:[{message:{content:'{"event_operations":[]}'}}]}})).toString('base64');
const traceStore={read:()=>({data:trace,total:1,next_offset:1})};
const source={call_id:'fixture',route:{index:0,provider:'pc'}};

test('the complete media and history are shared while each task uses its own schema',()=>{
 const main=visionRequest({}, {kind:'video_clip',video:{data:'clip'},frames:[{jpeg:'f1'}],
  commonPrefix:prefix,videoContext:JSON.stringify({previous:'上一段观察',rules:['主路规则']}),prompt:'主路任务',structuredVideo:true}, {inputs:['video','image']});
 const scope=rules.videoAssociationInput([row],sight,candidates);
 const assoc=rules.videoAssociationRequest(prefix,scope,'关联任务');
 assert.deepEqual(main.messages[0],assoc.messages[0]);
 const branch=rules.videoAssociationMessages({request:main},assoc.messages[1]);
 assert.deepEqual(branch.slice(0,2),main.messages.slice(0,2));
 assert.match(main.messages[1].content[0].text,/上一段观察/);
 assert.doesNotMatch(main.messages[1].content[0].text,/主路规则/);
 assert.equal(main.messages[1].content[1].type,'video_url');
 assert.match(main.messages[2].content,/输出 Schema/);
 assert.match(main.messages[2].content,/主路规则/);
 assert.doesNotMatch(branch[2].content,/主路规则|主路任务|输出 Schema/);
 assert.equal(typeof assoc.messages[1].content,'string');
});

test('association writes the offered TV to the original event, skips unknown refs and skips repeated analysis',async()=>{
 const values=new Map([['edge',row]]);
 const store={value:key=>values.get(key),put:(key,value)=>values.set(key,value)};
 let calls=0;
 const node={id:'pc',store,modelTraces:traceStore,models:{async run(kind){calls++;assert.equal(kind,'vision');return {choices:[{message:{content:
  '{"links":[{"event":"E1","objects":["O1","O99"],"people":["P1"]}]}'}}]};}},log(_,error){assert.fail(error)}};
 const handler=new VideoAssociation(node);
 const keys=['edge'];
 await handler.run(prefix,[{row,keys}],sight,candidates,source);
 assert.deepEqual(values.get('edge').event_objects,[candidates[0]]);
 assert.deepEqual(values.get('edge').co_participants,[]);
 await handler.run(prefix,[{row:{...values.get('edge'),observed_ms:30000},keys}],sight,candidates,source);
 assert.equal(calls,1);
});

test('association sends original video by default, with the exact main messages before its own instructions',async()=>{
 const values=new Map([['edge',row]]);
 let calls=0;
 const node={id:'pc',store:{value:k=>values.get(k),put:(k,v)=>values.set(k,v)},modelTraces:traceStore,
  models:{async run(kind,body){
   calls++;
   assert.equal(kind,'vision');
   assert.deepEqual(body.request.messages.slice(0,2),originMessages.slice(0,2));
   assert.equal(body.request.messages.length,3);
   assert.equal(body.request.messages[2].role,'user');
   assert.doesNotMatch(body.request.messages[2].content,/主路专用/);
   assert.deepEqual(body._vision_route,source.route);
   return {choices:[{message:{content:'{"links":[{"event":"E1","objects":["O1"]}]}'}}]};
  }},log(_,error){assert.fail(error)}};
 await new VideoAssociation(node).run(prefix,[{row,keys:['edge']}],sight,candidates,source);
 assert.equal(calls,1);
 assert.deepEqual(values.get('edge').event_objects,[candidates[0]]);
});
