import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {HomeNode} from '../src/node.mjs';
import {addEcho, finishSegment, matchesEcho, relevantPlayback} from '../src/speech-echo.mjs';

const project = path.resolve(import.meta.dirname,'../..');
test('coordinator prefers a continuing conversation, preserves different commands and handles coordinator loss on the next wake', async () => {
 const nodes=[];
 for(const id of ['a-coordinator','b-new-wake','c-continuing']){
  const root=fs.mkdtempSync(path.join(project,'desktop/data/tests/coordination203-'));
  fs.writeFileSync(path.join(root,'node-id'),id);
  nodes.push(new HomeNode({project,root,secret:'synthetic-coordination-secret-203'}));
 }
 try{
  for(const node of nodes){
   node.running=true;
   for(const peer of nodes)if(peer!==node){
    node.mesh.members.add(peer.id);
    node.mesh.peers.set(peer.id,{id:peer.id,url:peer.id,trusted:true,seenAt:Date.now(),resources:{voice_coordination:1}});
   }
   node.crypto.call=(url,_path,body)=>nodes.find(p=>p.id===url).mesh.vote({...body,_sender:node.id});
  }
  const [coordinator, fresh, continuing]=nodes, now=Date.now();
  const lower=fresh.mesh.claimVoice('小云，家里的空气质量怎么样',now,'mic-1',3);
  await delay(45);
  const higher=continuing.mesh.claimVoice('家里的空气质量怎么样',now+200,'mic-2',4);
  const independent=fresh.mesh.claimVoice('小云关闭客厅电视',now+200,'mic-1',0);
  assert.deepEqual(await Promise.all([lower,higher,independent]),[false,true,true]);
  assert.equal(await fresh.mesh.claimVoice('小云，家里的空气质量怎么样',now+300,'mic-1',7),false);
  for(const node of [fresh,continuing])node.mesh.peers.delete(coordinator.id);
  const later=Date.now()+6000;
  assert.deepEqual(await Promise.all([fresh.mesh.claimVoice('小云打开客厅电视',later,'mic-1',2),continuing.mesh.claimVoice('小云打开客厅电视',later,'mic-2',0)]),[true,false]);
 }finally{for(const node of nodes)await node.close()}
});

test('end events are segment and sender scoped and retain the echo tail, even when reordered',()=>{
 const refs=[],now=Date.now();
 addEcho(refs,'今天下午会下雨',now,4000,now,false,null,{source:'phone',segment:'1',session:'turn'});
 addEcho(refs,'记得带伞',now+500,4000,now,false,null,{source:'phone',segment:'2',session:'turn'});
 addEcho(refs,'另一台的播报',now,4000,now,false,null,{source:'other',segment:'1'});
 finishSegment(refs,'phone','1',now+600,now);
 finishSegment(refs,'phone','3',now+1000,now);
 addEcho(refs,'这句话提前结束',now+900,4000,now,false,null,{source:'phone',segment:'3'});
 assert.deepEqual(relevantPlayback(refs,now+1100,now+1200,'turn',()=>false).map(r=>r.segment),['2']);
 assert.deepEqual(relevantPlayback(refs,now+1100,now+1200,'other-turn',id=>id==='other').map(r=>r.source),['other']);
 assert(matchesEcho(refs,'这句话提前结束',now+1100,now+1200));
 assert(!matchesEcho(refs,'小云打开净化器',now+1100,now+1200));
 assert(!matchesEcho(refs,'记得带伞另一台的播报',now+1100,now+1200));
});
