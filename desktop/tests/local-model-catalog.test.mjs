import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {addSpeechPriority, LocalModels} from '../src/local-models.mjs';
import {normalizePipeline} from '../src/model-identity.mjs';
import {Models} from '../src/models.mjs';
import {HomeNode} from '../src/node.mjs';

const route={id:'moss-transcribe-diarize',model:'moss-transcribe-diarize',node:'desktop',kind:'local'};
const cloud={kind:'cloud',model:'qwen',url:'https://example.com/v1'};

test('installation preserves input-local transcription and existing fallbacks unless explicitly promoted',()=>{
 const pipeline={stages:{asr:[{kind:'local'},{kind:'pool'},cloud]},stagesByNode:{phone:{asr:[{kind:'self'},cloud]}}};
 const fallback=normalizePipeline(addSpeechPriority(pipeline,'asr',route,false));
 assert.deepEqual(fallback.stages.asr,[{kind:'local'},route,{kind:'pool'},{...cloud,scope:'cloud'}]);
 assert.deepEqual(fallback.stagesByNode.phone.asr,[{kind:'self'},route,{...cloud,scope:'cloud'}]);
 const preferred=addSpeechPriority(fallback,'asr',route,true);
 assert.deepEqual(preferred.stages.asr,[route,{kind:'local'},{kind:'pool'},{...cloud,scope:'cloud'}]);
 assert.deepEqual(normalizePipeline(addSpeechPriority({},'tts',route,false)).stages.tts,
  [{kind:'self'},{kind:'peer'},route]);
});

test('catalog marks CUDA models PC-only, validates support before starting an install and pins downloads',async()=>{
 const rows=JSON.parse(readFileSync(new URL('../../app/src/main/assets/local-models.json',import.meta.url)));
 for(const row of rows){
  assert.match(row.source,/^https:\/\//);
  if(row.engine){
   assert.equal(row.requirements.android,null);
   assert.match(row.revision,/^[a-f0-9]{40}$/);
  }
  for(const file of row.files||[]){
   assert.match(file.url,/^https:\/\//);
   assert.match(file.sha256,/^[a-f0-9]{64}$/);
  }
 }
 const catalog=Object.assign(Object.create(LocalModels.prototype),{catalog:rows,jobs:new Map(),n:{running:true}});
 catalog.availability=async()=> '设备不兼容';
 await assert.rejects(catalog.request({id:route.id},true),/设备不兼容/);
 assert.equal(catalog.jobs.size,0);
});

test('peer TTS calls honor the specified local worker even when the host prefers a cloud model',async()=>{
 const route={id:'qwen3-tts-cuda',model:'qwen3-tts-cuda',node:'desktop',kind:'local'};
 const node={
  running:true,store:{value:()=>({})},
  localModels:{run:async(kind,b,chosen)=>{assert.equal(kind,'tts');assert.equal(b.text,'测试');assert.equal(chosen.model,route.model);return {model:chosen.model};}},
 };
 node.models=new Models(node);
 const output=await HomeNode.prototype.resource.call(node,'tts',{text:'测试',_route_spec:route},'phone');
 assert.equal(output.model,route.model);
});

test('a running desktop ASR does not change the status of an unsupported local model',async()=>{
 const rows=JSON.parse(readFileSync(new URL('../../app/src/main/assets/local-models.json',import.meta.url)));
 const catalog=Object.assign(Object.create(LocalModels.prototype),{
  catalog:rows.filter(row=>['sensevoice-builtin','paraformer-zh-int8'].includes(row.id)),
  jobs:new Map(),released:new Set(),n:{models:{asrReady:true}}
 });
 catalog.installed=row=>row.id==='sensevoice-builtin';
 catalog.availability=async row=>row.requirements.desktop?'':'仅支持 Android 端侧运行';
 const {entries}=await catalog.list();
 assert.deepEqual(entries.map(row=>[row.id,row.status]),[
  ['sensevoice-builtin','运行中'],['paraformer-zh-int8','不可用']
 ]);
});
