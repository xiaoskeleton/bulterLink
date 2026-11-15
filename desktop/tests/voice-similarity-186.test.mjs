import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {HomeNode} from '../src/node.mjs';import {digest} from '../src/crypto.mjs';import {normalizeVoice,similarVoice} from '../src/voice-similarity.mjs';
test('microphones arbitrate near-identical transcripts but retain opposite operations, distinct values and later repeats',()=>{
 const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/voice186-')),secret:'synthetic-voice-dedup-test-186-key'});try{
  n.mesh.members.add('other');const a=normalizeVoice('小云，帮我关闭空气净化器。'),b=normalizeVoice('小云关闭空气进化器');assert(similarVoice(a,b,.84));assert(!similarVoice(a,normalizeVoice('打开空气净化器'),.84));assert(!similarVoice(normalizeVoice('打开客厅电视'),normalizeVoice('打开餐厅电视'),.84));assert(!similarVoice(normalizeVoice('不要关闭空气净化器'),a,.84));assert(!similarVoice(normalizeVoice('空调调到26度'),normalizeVoice('空调调到28度'),.84));
  const now=Date.now(),vote=(text,owner,started)=>n.mesh.voiceVote({fingerprint:digest(text),normalized:text,owner,request_id:crypto.randomUUID(),started_ms:started});assert(vote(a,n.id,now).granted);assert.equal(vote(b,'other',now+400).granted,false);assert(vote(a,n.id,now+800).granted);assert(vote(b,'other',now+10000).granted);
 }finally{n.store.close()}
});
