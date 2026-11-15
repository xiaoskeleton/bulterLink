import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import{HomeNode}from'../src/node.mjs';
test('pending Wiki work behind more than one hundred resolved entries is processed without loading old document bodies',async()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/wiki-queue187-')),secret:'synthetic-wiki-queue-test-187-key'});n.running=true;try{
  for(let i=0;i<110;i++)n.store.put('conflicts/wiki/a'+String(i).padStart(3,'0'),{status:'resolved',path:'旧资料.md'});
  const current=n.store.put('wiki/待合并资料.md','当前资料');n.store.put('conflicts/wiki/z-pending',{status:'pending',path:'待合并资料.md',versions:[{id:'a',clock:'0000000000000001:a:a',value:'版本A'},{id:'b',clock:'0000000000000002:b:b',value:'版本B'}]});let calls=0;n.agent.run=async()=>{calls++;return{receipts:[{tool:'write_file',receipt:{saved:true}}]}};await n.agent.mergeWiki();assert.equal(calls,1);assert.equal(n.store.value('conflicts/wiki/z-pending').status,'resolved');assert.equal(n.store.op('wiki/待合并资料.md').id,current.id);
 }finally{n.running=false;n.store.close()}
});
