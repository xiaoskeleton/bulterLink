import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import{randomBytes}from'node:crypto';import{voiceAnchor,normalizeVoice}from'../src/voice-similarity.mjs';import{speechReadable}from'../src/speech-text.mjs';import{HomeNode}from'../src/node.mjs';
const project=path.resolve(import.meta.dirname,'../..');
test('muted terminal keeps microphone and video preferences and delivers speech as a caption',async()=>{
 const root=fs.mkdtempSync(path.join(project,'desktop/data/tests/mute-terminal-'));
 const node=new HomeNode({project,root,secret:randomBytes(32).toString('hex')});
 node.running=true;
 node.store.configure('terminal_capture',{nodes:{[node.id]:{audio:true,video:true}}});
 node.capture.reconcile=()=>assert.fail('sound toggle must not restart capture');
 const savedOutput=node.output;
 let stopped=false;
 node.output={stop(){stopped=true},cue(){assert.fail('muted terminal played a cue')},play(){assert.fail('muted terminal played audio')}};
 node.tts=()=>assert.fail('muted terminal requested synthesis');
 const captions=[];
 node.events.on('event',event=>{if(event.type==='caption')captions.push(event.text)});
 try{
  const result=await node.domain.route('terminal.capture',{device:node.id,sound:false});
  assert.deepEqual(result.desired,{audio:true,video:true,sound:false});
  assert(stopped);
  assert.equal((await node.domain.route('speech.cue')).played,false);
  const job=await node.speech({text:'已静音。只显示字幕。',_conversation:'fixture'});
  await node.speechJobs.get(job.job_id).finished;
  assert.equal(node.speechStatus(job).status,'done');
  assert.deepEqual(captions,['已静音。只显示字幕。']);
  await node.domain.route('terminal.capture',{device:node.id,sound:true});
  assert(node.soundEnabled());
 }finally{node.output=savedOutput;await node.close()}
});
test('Actual paired-microphone failure: identical wake question with different trailing noise chooses one owner without discarding context',async()=>{const rows=(tail,start)=>[{text:'小云小云，家里的空气质量怎么样？',start_ms:start,speaker:{conversation_voice_id:'local-origin'},is_initiator_voice:true},{text:tail,start_ms:start+2600,speaker:{conversation_voice_id:'local-noise'},is_initiator_voice:false}],a=rows('恭喜。',1000),b=rows('把东西。',2023),x=voiceAnchor(a,'小云','',0),y=voiceAnchor(b,'小云','',0);assert.equal(normalizeVoice(x.text),normalizeVoice(y.text));assert.equal(x.started,1000);assert.equal(y.started,2023);assert.equal(a.length,2);assert.equal(b[1].text,'把东西。');const n=new HomeNode({project,root:fs.mkdtempSync(path.join(project,'desktop/data/tests/dedup191-')),secret:randomBytes(32).toString('hex')});try{n.mesh.members.add('microphone-a');n.mesh.members.add('microphone-b');const request=(owner,claim)=>({owner,request_id:owner,fingerprint:'a'.repeat(64),normalized:normalizeVoice(claim.text),started_ms:Date.now()+claim.started});assert(n.mesh.voiceVote(request('microphone-a',x)).granted);assert(!n.mesh.voiceVote(request('microphone-b',y)).granted)}finally{await n.close()}});
test('Standalone wake + fragmented command and multi-speaker followup retain an intelligible acoustic anchor',()=>{const rows=[{text:'小云',start_ms:1000,speaker:{conversation_voice_id:'short'}},{text:'帮我打开空气净化器',start_ms:1800,speaker:{conversation_voice_id:'long'}},{text:'电视声音',start_ms:3000,speaker:{conversation_voice_id:'tv'}}];assert.equal(voiceAnchor(rows,'小云','',0).text,'小云 帮我打开空气净化器');assert.equal(voiceAnchor(rows.slice(1),'小云','',0).text,'帮我打开空气净化器')});
test('Speech ranges are readable words while dates, decimals and ordinary hyphenated names stay intact',()=>{assert.equal(speechReadable('最低2～4℃，最高17-19°C。'),'最低2到4摄氏度，最高17到19摄氏度。');assert.equal(speechReadable('零下范围-4~-2℃，单点-3℃。'),'零下范围零下4到零下2摄氏度，单点零下3摄氏度。');assert.equal(speechReadable('2026-11-10，PM2.5为4，Wi-Fi。'),'2026-11-10，PM2.5为4，Wi-Fi。');assert.equal(speechReadable('建议多穿——夜里很冷~'),'建议多穿，夜里很冷');const p=fs.readFileSync(path.join(project,'app/src/main/assets/group-dialogue-prompt.txt'),'utf8');assert(p.includes('2到4摄氏度'))});
test('Two simultaneous microphones use the same voter order and only one wins, including wake-only input',async()=>{const nodes=[];for(const id of ['a-coordinator','b-microphone','c-microphone']){const root=fs.mkdtempSync(path.join(project,'desktop/data/tests/claim191-'));fs.writeFileSync(path.join(root,'node-id'),id);nodes.push(new HomeNode({project,root,secret:'synthetic191-household-secret-0123456789'}))}try{for(const n of nodes){for(const peer of nodes)if(peer!==n){n.mesh.members.add(peer.id);n.mesh.peers.set(peer.id,{id:peer.id,url:peer.id,trusted:true,seenAt:Date.now()})}n.crypto.call=async(url,path,b)=>{await new Promise(r=>setTimeout(r,2));return nodes.find(n=>n.id===url).mesh.vote(b)}}const [b,c]=nodes.slice(1);let results=await Promise.all([b.mesh.claimVoice('小云，家里的空气质量怎么样？',Date.now()),c.mesh.claimVoice('小云，家里的空气质量怎么样？',Date.now()+1000)]);assert.equal(results.filter(Boolean).length,1);results=await Promise.all([b.mesh.claimVoice('小云',Date.now()+8000),c.mesh.claimVoice('小云',Date.now()+9000)]);assert.equal(results.filter(Boolean).length,1)}finally{for(const n of nodes)await n.close()}});
