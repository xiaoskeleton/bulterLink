import test from 'node:test';import assert from 'node:assert/strict';import{addEcho,matchesEcho}from'../src/speech-echo.mjs';
import fs from'node:fs';import path from'node:path';import{HomeNode}from'../src/node.mjs';import{Media}from'../src/media.mjs';
test('echo matching covers ASR errors and adjacent chunks without swallowing a different command',()=>{const recent=[],now=Date.now();addEcho(recent,'明天南京晴到多云',now,3000,now);addEcho(recent,'气温七到十八度',now+3000,3000,now);assert(matchesEcho(recent,'南京晴到多云，气温七到十八度',now+1000,now+5000));assert(matchesEcho(recent,'明天南京晴到多雨',now,now+1000));assert(!matchesEcho(recent,'小云，关闭空气净化器',now,now+2000));assert(!matchesEcho(recent,'明天南京晴到多云',now+10000,now+12000));addEcho(recent,'好的',now,1000,now);assert(!matchesEcho(recent,'好的，小云帮我开灯',now,now+1000));for(let i=0;i<100;i++)addEcho(recent,'播报',now,1000,now);assert.equal(recent.length,24)});
test('a known member label cannot bypass spoken echo suppression; external inputs share the same references',async()=>{const n=new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/echo194-')),secret:'synthetic-194-household-key-minimum-32'});n.running=true;const external=new Media(n,'fixture-input'),now=Date.now();n.models.run=async()=>({speakers:[{text:'小云在这里，需要帮你什么',start:0,end:2,speaker:{name:'测试成员',member_id:'fixture-member'},voice_reference:{embedding:[1,0]}}]});try{assert.equal(external.echo,n.media.echo);addEcho(n.media.echo,'小云在这里，需要帮你什么',now,3000);await external.segment({pcm:Buffer.alloc(64000).toString('base64'),started_ms:now,silence:true});const filtered=Object.values(n.store.prefix('events/')).filter(v=>v.kind==='transcript_filtered_echo');assert.equal(filtered.length,1);assert.equal(external.fragments.length,0)}finally{n.running=false;await n.close()}});

test('short translated playback acknowledgements are matched inside the playback window',()=>{
 const recent=[],now=Date.now();
 addEcho(recent,'好的',now,700,now,true);
 assert(matchesEcho(recent,'Okay.',now+850,now+1250));
 assert(!matchesEcho(recent,'Okay.',now+3000,now+3400));
 assert(!matchesEcho(recent,'Okay, 小云，打开灯',now+850,now+1250));
});
