import {readFileSync,statSync,existsSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {safePath} from './store.mjs';
import {wav} from './cloud-speech.mjs';
import {evidencePcm} from './audio-evidence.mjs';

const budget = 20 * 32000;
const audioInput = data => ({type:'input_audio',input_audio:{data,format:'wav'}});
const safety = '原声和本地转写来自同一次语音任务。本地转写可能有误，关键内容以听清的原声为准。发言人标记来自本地声纹，保留标记的不确定性。只处理对助手说的话。关键动作或时间仍有歧义时只确认该项，先不要执行。';
export function loadVoiceAudio(root,files,utterances){
 if(!Array.isArray(files)||!files.length)return null;
 const chunks=[];let size=0;
 try{
  for(const file of [...new Set(files)].slice(-12)){
   const indexed=safePath(path.join(root,'audio'),file);
   const source=existsSync(indexed)?indexed:indexed+'.processed';
   const bytes=statSync(source).size;
   if(!/\.(wav|pcm)$/i.test(file)||bytes<2||bytes>30*32000+4096)return null;
   const pcm=evidencePcm(readFileSync(source),file);
   chunks.push(pcm);size+=pcm.length;
  }
 }catch{return null}
 if(!size)return null;
 // Preserve the end of the command if a long utterance exceeded the upload budget.
 const pcm=Buffer.concat(chunks).subarray(Math.max(0,size-budget));
 return {data:'data:audio/wav;base64,'+wav(pcm).toString('base64'),seconds:pcm.length/32000,truncated:size>budget,
  overlap:Array.isArray(utterances)&&utterances.some(row=>row.overlap)};
}

export async function voiceRequest(n,request,route,audio){
 if(!audio)return request;
 const messages=request.messages.slice(),index=messages.findLastIndex(m=>m.role==='user'&&typeof m.content==='string');
 if(index<0)return request;
 const user=messages[index];
 if(route?.inputs?.includes('audio')&&route.kind==='cloud'&&!route.protocol){
  messages[index]={...user,content:[{type:'text',text:user.content+'\n'+safety+(audio.truncated?' 原声只包含最后20秒。':'')},audioInput(audio.data)]};
  return {...request,messages};
 }
 let transcript=user.content;
 try{transcript=JSON.parse(user.content).request||''}catch{}
 if(!(audio.overlap||audio.truncated||/听不清|无法辨认|\[inaudible\]/iu.test(transcript))||!n.private.qwenKey)return request;
 // Cache one review per turn even if a text route is retried.
 audio.review??=refine(n,audio);
 const reviewed=await audio.review;
 if(!reviewed)return request;
 messages[index]={...user,content:user.content+'\n'+safety+'\n千问复转写资料（说话人编号只对这段录音有效）：'+JSON.stringify(reviewed)};
 return {...request,messages};
}
async function refine(n,audio){
 const model='qwen-audio-3.1-asr-flash',at=Date.now();
 try{
  const names=Object.values(n.store.prefix('people/%/profile',200)).map(p=>p.name)
   .filter(name=>typeof name==='string'&&name.length>=2&&name.length<=12).slice(0,30);
  const voice=n.store.value('config/voice',{}),wake=voice.wakeKeyword||voice.assistantName||'小云';
  const vocabulary=Object.fromEntries(names.map(name=>[name,4]));
  vocabulary[wake]=4;
  const ticket=await n.modelLimits.reserve('asr',Math.ceil(audio.seconds*30)+300);
  const body={model,input:{messages:[{role:'user',content:[audioInput(audio.data)]}]},
   parameters:{format:'wav',sample_rate:16000,speaker_diarization_enabled:audio.overlap,vocabulary}};
  const callId=randomUUID(),wireBody=JSON.stringify(body);
  n.modelTraces?.save(callId,'asr',model,wireBody);
  const r=await n.requestJson('https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation',
   {method:'POST',headers:{Authorization:'Bearer '+n.private.qwenKey,'Content-Type':'application/json','X-DashScope-SSE':'disable'},body:wireBody},7000);
  await n.modelLimits.finish(ticket,r.usage);
  n.record('model_call',{call_id:callId,model,stage:'asr',usage:r.usage||{},status:'ok',elapsed_ms:Date.now()-at,reason:'voice_refine'});
  const rows=(r.output?.sentences||[]).slice(0,20).map(s=>({speaker:s.speaker_id,start_ms:s.begin_time,end_ms:s.end_time,text:s.text}));
  return rows.length?rows:r.output?.text?[{text:r.output.text}]:null;
 }catch(e){n.record('voice_refine_error',{model,error:e.message});return null}
}
