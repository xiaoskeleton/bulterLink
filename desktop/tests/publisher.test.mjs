import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {HomeNode} from '../src/node.mjs';

const project=path.resolve(import.meta.dirname,'../..');

test('a verified APK is published in bounded chunks and the reported terminal version completes deployment',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'butlermesh-publish-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const n=new HomeNode({project,root,secret:randomBytes(32).toString('hex')});
 n.running=true;
 try{
  const apk=path.join(root,'synthetic.apk');
  const bytes=Buffer.alloc(300000,0x3c);
  bytes.fill(0x59,262144);
  fs.writeFileSync(apk,bytes);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  n.publisher.verify=()=>{throw Error('APK签名校验失败')};
  assert.throws(()=>n.publisher.publish(apk),/签名校验失败/);
  assert.equal(n.store.value('updates/android/latest'),undefined);
  const expectedVersion=192,verified=[];
  n.publisher.verify=file=>{
   verified.push(file);
   assert.deepEqual(fs.readFileSync(file),bytes);
   return {package:'com.xiaoyun.mesh',version:expectedVersion,bytes:bytes.length,sha256};
  };
  const peer={id:'android-fixture',trusted:true,resources:{platform:'android',app_version:100}};
  n.mesh.live=()=>[peer];
  const calls=[];
  n.mesh.command=async(id,operation)=>{
   assert.equal(id,peer.id);
   calls.push(operation);
   if(operation==='update.check')return {ready:true,version:expectedVersion};
   assert.equal(operation,'update.install');
   return {system_confirmation:true};
  };
  const published=n.publisher.publish(apk,{targets:[peer.id]});
  assert.equal(published.published,true);
  assert.deepEqual(verified,[apk]);
  const key='updates/status/'+published.id+'/'+peer.id;
  for(let i=0;i<100&&n.publisher.busy.size;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(calls,['update.check','update.install']);
  assert.equal(n.store.value(key).state,'等待系统安装确认');
  const metadata=n.publisher.serve({});
  assert.equal(metadata.version,expectedVersion);
  assert.equal(metadata.sha256,sha256);
  for(const offset of [0,262144]){
   const chunk=n.publisher.serve({offset,sha256});
   assert.equal(chunk.offset,offset);
   assert.deepEqual(Buffer.from(chunk.data,'base64'),bytes.subarray(offset,offset+262144));
  }
  assert.throws(()=>n.publisher.serve({offset:-1}),/偏移/);
  assert.throws(()=>n.publisher.serve({offset:0,sha256:'stale'}),/版本已改变/);
  peer.resources.app_version=expectedVersion;
  n.publisher.reconcile();
  assert.equal(n.store.value(key).state,'已完成');
 }finally{await n.close()}
});

test('newest release waits for the active download and old jobs cannot restart it',async()=>{
 const {Publisher}=await import('../src/publisher.mjs');
 const peer={id:'phone',resources:{app_version:364}};
 const old={id:'old',initiator:'pc',release:{version:368},devices:[peer.id],install:false};
 const current={...old,id:'current',release:{version:369}};
 const jobs={old,current};
 const values=new Map();
 const store={prefix:()=>jobs,value:key=>values.get(key),put:(key,value)=>values.set(key,value)};
 const calls=[];
 let reply={checking:true,ready:true,version:368};
 const publisher=Object.create(Publisher.prototype);
 Object.assign(publisher,{n:{id:'pc',emit(){},store,mesh:{live:()=>[peer],peer:()=>peer,
  command:async(_id,op)=>{calls.push(op);return reply}}},active:{version:369},busy:new Set(),
  checkPeers:async()=>{}});
 const key='updates/status/current/phone',oldKey='updates/status/old/phone';
 await publisher.tick();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(values.get(key).state,'等待下载完成');
 await publisher.tick();
 assert.equal(values.get(oldKey).state,'已替换');
 assert.deepEqual(calls,['update.check']);
 values.get(key).at=new Date(0).toISOString();
 reply={ready:true,version:369};
 await publisher.tick();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(values.get(key).state,'已校验');
 await publisher.tick();
 assert.deepEqual(calls,['update.check','update.check']);
});
