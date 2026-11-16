import test from 'node:test';
import assert from 'node:assert/strict';
import {HouseholdRecords} from '../src/household-records.mjs';

test('profile tools find people, page targeted titles and read one bounded body',async()=>{
 const rows=new Map([
  ['people/one/profile',{name:'测试成员',bio:'登记简介',embedding:[1,2,3]}],
  ['people/two/profile',{name:'另一位成员'}]
 ]);
 const store={put:(k,v)=>rows.set(k,v),value:k=>rows.get(k),statement:()=>({iterate:(start,end)=>
  [...rows].filter(([k])=>k>=start&&k<end).map(([k,value])=>({k,json:JSON.stringify({value})}))}),prefix:p=>Object.fromEntries([...rows].filter(([k])=>
  p==='people/%/profile'?/^people\/[^/]+\/profile$/.test(k):k.startsWith(p)))};
 const knowledge=new HouseholdRecords({store,timeline:{sceneKnowledge:{}}});
 knowledge.confirm({kind:'person',id:'one',title:'爱好',body:'打球'.repeat(1100),quote:'我爱打球'});
 knowledge.confirm({kind:'person',id:'one',title:'作息',body:'六点起床',quote:'我六点起'});
 const directory=await knowledge.lookup({kind:'person',query:'成员',limit:1});
 assert.equal(directory.entities.length,1);assert.equal(directory.has_more,true);
 const page=await knowledge.lookup({kind:'person',name:'测试成员',query:'打球'});
 assert.equal(page.id,'one');assert.equal(page.entity.bio,'登记简介');assert.equal(page.entity.embedding,undefined);
 assert.equal(page.records.length,1);assert.equal(page.records[0].body,undefined);
 const {record_id}=page.records[0];
 const result=await knowledge.lookup({kind:'person',id:'one',record_id});
 assert.equal(result.record.body.length,2000);assert.equal(result.has_more,true);
 const last=await knowledge.lookup({kind:'person',id:'one',record_id,offset:result.next_offset});
 assert.equal(last.record.body.length,200);assert.equal(last.has_more,false);
 await assert.rejects(knowledge.lookup({kind:'person',id:'two',record_id}));
});

test('object search asks the object index for metadata without fetching images',async()=>{
 const store={};const node={store,timeline:{sceneKnowledge:{objectList:args=>{
  assert.deepEqual(args,{query:'遥控器',offset:6,limit:6,include_images:false});
  return {items:[{id:'scene/object/cam/key',name:'遥控器',category:'电子产品'}],has_more:false,next_offset:12};
 }}}};
 assert.equal((await new HouseholdRecords(node).lookup({kind:'object',name:'遥控器',offset:6})).entities[0].category,'电子产品');
});
