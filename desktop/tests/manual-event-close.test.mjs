import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {HomeNode} from '../src/node.mjs';import {closeOpenHouseholdEvents} from '../src/manual-event-close.mjs';

test('manual closure ends active events at their last observation and is idempotent',async()=>{
 const project=path.resolve('.'),root=fs.mkdtempSync(path.resolve(project,'desktop/data/tests/manual-closure-'));
 const n=new HomeNode({project,root,secret:'synthetic-closure-fixture-at-least-32'});
 try{
  const timestamp=Date.parse('2026-11-28T10:00:00Z'),id='a'.repeat(32),stillAfter='b'.repeat(32);
  const row={kind:'life_activity',id,phase:'start',state:'active',subject:'Resident',activity_label:'Reading',
   started_ms:timestamp-10000,observed_ms:timestamp,at:new Date(timestamp).toISOString(),camera:'camera'};
  n.store.put('events/'+row.at+'/start',row);
  n.store.put('life/active/camera/reading',row);
  n.store.put('life/event-current/'+id+'/camera',row);
  n.store.put('events/'+new Date(timestamp+5000).toISOString()+'/later',{...row,id:stillAfter,observed_ms:timestamp+5000,at:new Date(timestamp+5000).toISOString()});
  const result=await closeOpenHouseholdEvents(n.store,timestamp+4000);
  assert.equal(result.closed,1);
  assert.equal(n.store.value('life/event-ended/'+id).observed_ms,timestamp);
  assert.equal(n.store.value('life/active/camera/reading').state,'ended');
  assert.equal(n.store.value('life/event-ended/'+stillAfter),undefined);
  const projected=n.store.eventDb.activities({kind:'life_activity',from:new Date(timestamp-20000).toISOString()}).records.find(r=>r.activity_id===id);
  assert.equal(projected.ended_ms,timestamp);
  assert.equal(projected.closure_reason,'manual');
  assert.equal((await closeOpenHouseholdEvents(n.store,timestamp+4000)).closed,0);
 }finally{await n.close()}
});