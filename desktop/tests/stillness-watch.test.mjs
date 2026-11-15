import test from 'node:test';
import assert from 'node:assert/strict';
import {StillnessWatches,rulePath,stillnessPolicy} from '../src/stillness-watch.mjs';
import {isUnchangedObservation,parseAnalysis} from '../src/video-analysis.mjs';

const box=[0,0,500,500],staticLuma=Buffer.alloc(2304,90);
const request={reason:'确认是否起身',seconds:10,motionBudget:.12,bbox_2d:box,event_id:'active-event'};

test('a confirmed target with little regional movement requests one review at the deadline',()=>{
 const closed=[],watches=new StillnessWatches(x=>closed.push(x));
 const outside=Buffer.from(staticLuma);outside.fill(210,1800);
 assert.deepEqual(watches.sample(10000,staticLuma,0),[]);
 watches.arm(parseAnalysis(JSON.stringify({stillness_watch:request})),[],10000,1,null,['active-event']);
 for(let time=11000;time<21000;time+=1000)assert.deepEqual(watches.sample(time,time%2000?staticLuma:outside,1),[]);
 const [review]=watches.sample(21000,staticLuma,1);
 assert.equal(review.cumulative_change,0);
 assert.equal(review.event_id,'active-event');
 assert.equal(closed[0].status,'review_requested');
 assert.equal(isUnchangedObservation({no_change:true,stillness_review:[review]}),false);
 assert.deepEqual(watches.sample(22000,staticLuma,1),[]);
});

test('rise, movement, and insufficient video stop tracking without requesting a review',()=>{
 for(const expected of ['event_resolved','movement_observed','evidence_interrupted']){
  const closed=[],watches=new StillnessWatches(x=>closed.push(x));
  watches.arm({stillness_watch:request},[],10000,1,null,['active-event']);
  watches.sample(11000,staticLuma,1);
  if(expected==='event_resolved')watches.resolve({event_operations:[{action:'end',event_id:'active-event'}]},12000);
  else if(expected==='evidence_interrupted')watches.expire(20000);
  else assert.deepEqual(watches.sample(12000,Buffer.alloc(2304,190),1),[]);
  assert.equal(closed[0].status,expected);
  assert.deepEqual(watches.context(),[]);
 }
});

test('a preset needs a high-confidence match and is stored separately from legacy rules',()=>{
 const watches=new StillnessWatches(),rule={id:'homework',condition:'开始写作业',stillness:stillnessPolicy(request)};
 const decision={rule_id:rule.id,matches:true,confidence:.91,bbox_2d:box};
 watches.arm({rule_matches:[decision]},[rule],10000,0);
 assert.equal(watches.active.size,0);
 watches.arm({rule_matches:[{...decision,confidence:.97}]},[rule],10000,0);
 assert.equal(watches.active.size,1);
 assert.equal(rulePath(rule.id,true),'stillness-rules/homework');
 assert.throws(()=>stillnessPolicy({seconds:2,motionBudget:.12}));
});
