import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {PresentationBundle} from '../src/presentation-bundle.mjs';
import {WebDevelopment} from '../src/web-development.mjs';

test('web changes require a screenshot, matching candidate and target confirmation', async () => {
 const root=fs.mkdtempSync(path.resolve('desktop/data/tests/web-development-'));
 try {
  const presentation=new PresentationBundle(root);
  const events=[];
  const node={
   project:path.resolve('.'),id:'desktop',
   store:{value:()=>({allowWebDevelopment:true})},
   agentGateway:{definitions:()=>({worker:{programming:true}})},
   speech:async()=>{},emit:event=>events.push(event)
  };
  const dev=new WebDevelopment(node,presentation);
  const request={messages:[{role:'user',content:JSON.stringify({input_device:{id:'desktop'},request:'修改总控界面',speaker:{member_id:'member'}})}]};
  const {id,base_hash}=await dev.begin('worker',request,'优化总控');
  const {bundle}=dev.source('worker',id);
  bundle.version='fixture-preview';
  bundle.files['desktop.css']=Buffer.from(Buffer.from(bundle.files['desktop.css'],'base64').toString()+'\nbody{background-color:#123456}').toString('base64');
  await assert.rejects(dev.preview('worker',{id,bundle,base_hash}),/PNG/);
  const png=Buffer.alloc(32);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(png);
  png.write('IHDR',12);png.writeUInt32BE(320,16);png.writeUInt32BE(240,20);
  const image=png.toString('base64');
  await assert.rejects(dev.preview('worker',{id,bundle,image,base_hash:'wrong'}),/版本/);
  const {hash}=await dev.preview('worker',{id,bundle,image,base_hash});
  assert.equal(events[0].image,image);
  assert.equal(dev.pendingFor(node.id).hash,hash);
  assert.equal(presentation.status().version,'builtin');
  assert.throws(()=>dev.decision(id,hash,'another-device',true),/不匹配/);
  await assert.rejects(dev.confirmLocal({id,hash:'wrong',approved:true}),/不匹配/);
  assert.equal((await dev.confirmVoice(node.id,{member_id:'other'},'确认发布网页')).ignored,false);
  assert.equal(presentation.status().version,'builtin');
  await dev.confirmLocal({id,hash,approved:true});
  assert.equal(dev.pendingFor(node.id),null);
  assert.equal(presentation.status().version,'fixture-preview');
  await assert.rejects(dev.confirmLocal({id,hash,approved:true}),/过期/);
 } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
