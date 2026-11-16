import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {fixtureVideo} from './media-fixtures.mjs';
import {screenMask} from '../src/screen-mask.mjs';
import {visualScore} from '../src/visual-gate.mjs';
import {videoFrame} from '../src/video-tools.mjs';
import {RoutineCare} from '../src/routine-care.mjs';

test('television-only motion is excluded while motion outside the configured rectangle still triggers',()=>{
 const width=64,height=36;
 const mask=screenMask(width,height,[.25,.25,.5,.5]);
 const previous=Buffer.alloc(width*height,90);
 const screen=Buffer.from(previous);
 for(let i=0;i<screen.length;i++)if(mask[i])screen[i]=210;
 assert.ok(visualScore(previous,screen,width)>.02);
 assert.equal(visualScore(previous,screen,width,mask),0);
 for(let y=10;y<23;y++)for(let x=2;x<10;x++)screen[y*width+x]=180;
 assert.ok(visualScore(previous,screen,width,mask)>.02);
 assert.equal(screenMask(width,height,[0,0,1,1]),null);
 const rotated=screenMask(8,8,[0,0,.25,.5],90);
 assert.equal(rotated[7*8],1);
 assert.equal(rotated[0],0);
});

function jpegSize(bytes){
 for(let pos=2;pos+8<bytes.length;){
  if(bytes[pos]!==255)throw Error('Invalid JPEG');
  const marker=bytes[pos+1],length=bytes.readUInt16BE(pos+2);
  if(marker===0xc0||marker===0xc2)return{width:bytes.readUInt16BE(pos+7),height:bytes.readUInt16BE(pos+5)};
  pos+=length+2;
 }
 throw Error('JPEG has no SOF');
}
test('detail crop uses source recording dimensions and does not upscale the source',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'detail-crop-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=fixtureVideo(path.join(root,'detail.mp4'));
 const frame=await videoFrame(process.cwd(),file,.7,[.25,.25,.25,.25]);
 assert.deepEqual(jpegSize(Buffer.from(frame,'base64')),{width:160,height:120});
 assert.throws(()=>videoFrame(process.cwd(),file,.7,[.9,.9,.2,.2]),/无效/);
});

test('routine deviation requires separate days and answers follow the actual speaker',async()=>{
 let now=Date.parse('2026-11-01T10:00:00+08:00');
 const kv=new Map([
  ['people/a/profile',{name:'甲',kind:'person'}],['people/a/care',{level:'occasional'}],
  ['people/b/profile',{name:'乙',kind:'person'}]
 ]);
 const events=[],speech=[];
 const node={store:{value:k=>kv.get(k),put:(k,v)=>kv.set(k,v)},record:(kind,value)=>events.push({kind,value}),speech:async body=>{speech.push(body);return{job_id:'ok'}}};
 const care=new RoutineCare(node,()=>now),from={room:'书房',room_id:'study'};
 const step=(roomId,room)=>care.observe({member_id:'a',name:'甲',observed_ms:now,room_id:roomId,room,evidence:{event_key:'events/'+now}},from);
 const next=()=>now+=86400000;
 for(let i=0;i<5;i++){step('living','客厅');next()}
 step('balcony','阳台');
 step('balcony','阳台');
 assert.equal(care.pending('a'),null);
 next();step('balcony','阳台');
 const question=care.pending('a');
 assert.match(question.text,/书房.*阳台/);
 assert.notEqual(question.evidence.event_key,question.previous_evidence.event_key);
 assert.equal(await care.speak({member_id:'a',name:'甲',utterances:[{speaker:{member_id:'b',name:'乙'},text:'开灯'}]},'fixture','s'),null);
 assert.equal((await care.speak({member_id:'a',name:'甲'},'fixture','s')).job_id,'ok');
 assert.equal(speech.length,1);
 assert.equal(await care.speak({member_id:'a',name:'甲'},'fixture','s'),null);
 const group={member_id:'a',name:'甲',utterances:[{speaker:{member_id:'b',name:'乙'},text:'对'}]};
 assert.equal(care.voiceAnswer(group,'[标签] 对','s'),false);
 group.utterances[0].speaker={member_id:'a',name:'甲',identity_basis:'连续声纹相似度关联（非重新确认身份）'};
 assert.equal(care.voiceAnswer(group,'[标签] 对','s'),false);
 delete group.utterances[0].speaker.identity_basis;
 assert.equal(care.voiceAnswer(group,'[标签] 对','other'),false);
 assert.equal(care.voiceAnswer(group,'[标签] 对','s'),true);
 assert.equal(events[0].kind,'resident_note');
 assert.match(events[0].value.note,/本人语音确认/);
 assert.equal(care.pending('a'),null);
});

test('a confirmed or declined observation suppresses new prompts for the same route',()=>{
 let now=Date.parse('2026-10-10T10:00:00+08:00');
 const values=new Map([['people/a/profile',{name:'甲',kind:'person'}],['people/a/care',{level:'frequent'}]]);
 const n={store:{value:k=>values.get(k),put:(k,v)=>values.set(k,v)},record(){}};
 const care=new RoutineCare(n,()=>now),from={room:'书房',room_id:'study'};
 function day(room){
  care.observe({member_id:'a',name:'甲',observed_ms:now,room_id:room,room,evidence:{event_key:'events/'+now}},from);
  now+=86400000;
 }
 for(let i=0;i<10;i++)day('客厅');
 day('阳台');day('阳台');
 const initial=care.pending('a');
 assert.ok(initial);
 assert.equal(care.answer('a','denied',{question:initial.id}).accepted,true);
 day('客厅');day('客厅');day('阳台');
 assert.equal(care.pending('a'),null);
 assert.equal(values.get('life/care-question/a').status,'denied');
});

test('routine care restores different-day evidence from synced journey events',async()=>{
 const {Store}=await import('../src/store.mjs');
 const {mkdtempSync}=await import('node:fs');
 const {randomUUID}=await import('node:crypto');
 const store=new Store(mkdtempSync(path.resolve('desktop/data/tests/care-journey-')),'viewer');
 const now=Date.parse('2026-11-08T10:00:00+08:00'),day=86400000;
 try{
  store.put('people/a/profile',{name:'甲',kind:'person'});
  store.put('people/a/care',{level:'frequent'});
  const seed=(offset,room,from='study',peer='camera-a')=>{
   const when=new Date(now+offset*day).toISOString(),id=randomUUID();
   store.merge([{id,node:peer,key:'events/'+when+'/'+id,clock:String(now+offset*day).padStart(16,'0')+':1:'+peer,
    value:{kind:'life_journey',at:when,member_id:'a',subject:'甲',room_id:room,room:room==='living'?'客厅':'阳台',
     previous_room_id:from,previous_room:'书房',evidence:{event_key:'events/end-'+id},first_evidence:{event_key:'events/start-'+id}}}]);
   return id;
  };
  for(let i=-6;i<=-2;i++)seed(i,'living');
  const second=seed(-1,'balcony','study','camera-b');
  seed(-1,'balcony','other-study','camera-a');
  seed(0,'balcony','study','camera-a');
  const care=new RoutineCare({store,record(){}},()=>now);
  care.observe({member_id:'a',name:'甲',observed_ms:now,room_id:'balcony',room:'阳台',evidence:{event_key:'events/today'}},
   {room:'书房',room_id:'study',evidence:{event_key:'events/today-start'}});
  const pending=care.pending('a');
  assert.equal(pending.previous_evidence.event_key,'events/end-'+second);
  assert.equal(pending.previous_route_start_evidence.event_key,'events/start-'+second);
  assert.equal(pending.evidence.event_key,'events/today');
 }finally{store.close()}
});

test('detail review resolves the recording owner, passes only the requested image and rejects out-of-window times',async()=>{
 const {HouseholdTimeline}=await import('../src/household-timeline.mjs');
 const at=Date.now(),eventKey='events/fixture-source';
 let sourceRequest;
 const n={
  id:'viewer',
  domain:{route:async()=>null},
  store:{value:(key,fallback)=>fallback,op:k=>k===eventKey?{node:'owner',value:{kind:'video_observation',camera:'camera',started_ms:at-4000,ended_ms:at}}:null},
  mesh:{resource:async(id,cap,b)=>{assert.equal(id,'owner');assert.equal(cap,'life.detail.frame');sourceRequest=b;return{jpeg:'crop',at_ms:b.at_ms,source_device_id:'camera'}}},
  models:{memberReferences:{build:async()=>({references:[]})},run:async(stage,b)=>{
   assert.equal(stage,'vision');
   assert.equal(b._media.kind,'images');
   assert.deepEqual(b._media.frames.map(f=>f.jpeg),['crop']);
   const content=sourceRequest.region?'在这张图里看不清钥匙':'{"review":"可能是黑色小物体","bbox_2d":[125,225,375,575]}';
   return {choices:[{message:{content}}]};
  }}
 };
 const t=new HouseholdTimeline(n);
 n.timeline=t;
 const region=[.1,.2,.3,.4];
 await assert.rejects(t.detail({event_key:eventKey,at_ms:at+1}),/不在事件范围/);
 const result=await t.reviewDetail({event_key:eventKey,question:'这是钥匙吗',region});
 assert.deepEqual(sourceRequest,{source_device_id:'camera',at_ms:at-2000,region});
 assert.match(result.review,/看不清/);
 const full=await t.reviewDetail({event_key:eventKey,question:'定位黑色小物体'});
 assert.deepEqual(full.suggested_region,[.1,.2,.3,.4]);
 assert.equal(full.at_ms,result.at_ms);
 const {detailReviewResult}=await import('../src/video-analysis.mjs');
 assert.deepEqual(detailReviewResult('{"review":"不确定","region":[0.8,0.2,0.4,0.3]}',true),{review:'不确定'});
 assert.deepEqual(detailReviewResult('{"review":"不确定","region":null}',true),{review:'不确定'});
 assert.deepEqual(detailReviewResult('{"review":"目标","bbox_2d":[658,331,720,412]}',true).suggested_region,[.633,.306,.112,.131]);
});

test('audio review forwards to the recording owner and keeps media and voice embeddings out of the agent receipt',async()=>{
 const {HomeNode}=await import('../src/node.mjs');
 const {evidencePcm}=await import('../src/audio-evidence.mjs');
 const bytes=Buffer.alloc(48);
 bytes.write('RIFF');bytes.writeUInt32LE(40,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);
 bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(16000,24);bytes.writeUInt16LE(16,34);
 bytes.write('data',36);bytes.writeUInt32LE(4,40);bytes.writeInt16LE(750,44);
 assert.deepEqual(evidencePcm(bytes,'sample.wav'),bytes.subarray(44));
 assert.throws(()=>evidencePcm(bytes.subarray(0,47),'sample.wav'),/PCM16/);
 const result=await HomeNode.prototype.reviewAudio.call({
  id:'local',inputs:{source:()=>true,ownerId:()=> 'current-owner'},
  mesh:{resource:async(owner,capability,request)=>{
   assert.equal(owner,'historic-owner');assert.equal(capability,'audio.review');
   assert.deepEqual(request,{file:'sample.pcm',source_device_id:'microphone'});
   return{owner_node_id:owner,source_device:'microphone',text:'测试原话',speakers:[
    {text:'测试原话',start:0,end:1,speaker:{name:'甲'},voice_reference:{embedding:[1,2,3]}}
   ]};
  }}
 },{device:'microphone',owner_node_id:'historic-owner',file:'sample.pcm'});
 assert.equal(result.text,'测试原话');
 assert.equal(result.owner_node_id,'historic-owner');
 assert.equal(result.source_device_id,'microphone');
 assert.deepEqual(result.speakers,[{text:'测试原话',start:0,end:1,speaker:{name:'甲',member_id:''},overlap:false}]);
 assert(!JSON.stringify(result).includes('embedding'));
});

test('a television suggestion needs matching evidence from two clips and is cleared on reposition',async()=>{
 const {HouseholdTimeline}=await import('../src/household-timeline.mjs');
 const cache=new Map(),camera='screen-fixture',now=Date.now()-60000;
 const n={id:'pc',store:{value:(k,f)=>cache.get(k)??f,put:(k,v)=>cache.set(k,v)},domain:{room:()=>'',roomId:()=>''},record(){}};
 const t=new HouseholdTimeline(n);
 function clip(at,box,verdict){
  t.observe({camera,ended_ms:at,started_ms:at-2000,screen_probe:true,scene_reference_attached:!!verdict,analysis:{screen_region:{box,visible_edges:true,confidence:.98},scene_comparison:verdict}},'events/'+at);
 }
 assert.equal(t.requestScreen(camera,now),true);
 clip(now,[.1,.2,.4,.3]);
 assert.equal(t.screenSuggestion(camera).suggestion,null);
 assert.equal(t.requestScreen(camera,now+1000),false);
 assert.equal(t.requestScreen(camera,now+20000),true);
 clip(now+20000,[.11,.2,.39,.3]);
 assert.ok(t.screenSuggestion(camera).suggestion);
 clip(now+30000,[.1,.2,.4,.3],{type:'camera_repositioned',confidence:.98});
 assert.equal(t.screenSuggestion(camera).suggestion,null);
});

test('last-seen indexing rejects actual bad labels and historical context excludes raw results',async()=>{
 const {indexableSighting}=await import('../src/household-timeline.mjs');
 const {briefPreviousAnalysis}=await import('../src/video-analysis.mjs');
 assert.equal(indexableSighting('手','person',''),false);
 assert.equal(indexableSighting('浅色墙壁','object',''),false);
 assert.equal(indexableSighting('遥控器','object',''),true);
 assert.equal(indexableSighting('成员甲','person','known-member'),true);
 const previous=briefPreviousAnalysis({caption:'a'.repeat(1000),sightings:[{name:'遥控器',position:'桌面',other:'noise'}],risks:[{secret:'not forwarded'}],rule_matches:[{}],activities:[{type:'watch_tv'}]});
 assert.equal(previous.caption.length,280);
 assert.deepEqual(previous.sightings,[{name:'遥控器',position:'桌面'}]);
 assert.deepEqual(previous.activities,[{type:'watch_tv'}]);
 assert.equal(Object.hasOwn(previous,'risks'),false);
});

test('MP4 audio reporting excludes decoder preroll hidden by the edit list',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'audio-edit-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {mp4Streams}=await import('../src/mp4-streams.mjs');
 const media=mp4Streams(fs.readFileSync(fixtureVideo(path.join(root,'preroll.mp4'),{seconds:3})));
 assert.equal(media.video_present,true);
 assert.equal(media.audio_present,true);
 assert.equal(media.audio_duration_ms,3000);
});

test('review skips media with mismatched provenance and returns the authenticated archive owner',async()=>{
 const {HouseholdTimeline}=await import('../src/household-timeline.mjs');
 const now=Date.now(),history=[];
 const n={id:'viewer',store:{op:()=>({node:'camera-phone',value:{kind:'video_observation',camera:'camera-phone',started_ms:now-4000,ended_ms:now}})},
  transfers:{target:id=>id==='camera-phone'?'archive-pc':null},
  mesh:{resource:async(id,cap,body)=>{history.push([id,cap,body.source_device_id]);if(id==='camera-phone')return{jpeg:'wrong-recording',source_device_id:'wrong-camera',at_ms:body.at_ms};return{jpeg:'recording-crop',source_device_id:body.source_device_id,owner_node_id:id,at_ms:body.at_ms};}}};
 const frame=await new HouseholdTimeline(n).detail({event_key:'events/fixture'});
 assert.equal(frame.jpeg,'recording-crop');
 assert.equal(frame.owner_node_id,'archive-pc');
 assert.deepEqual(history,[['camera-phone','life.detail.frame','camera-phone'],['archive-pc','life.detail.frame','camera-phone']]);
});

test('original clip crosses continuous files with sound and rejects a known gap',async()=>{
 const {exportVideoWindow}=await import('../src/video-window.mjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'continuity-test-'));
 const now=Date.now()-10000;
 try{
  fs.mkdirSync(path.join(root,'recordings'));fs.mkdirSync(path.join(root,'tmp'));
  const rows=[];
  for(let i=0;i<2;i++){
   const file='part-'+i+'.mp4';
   fixtureVideo(path.join(root,'recordings',file),{seconds:1.2});
   rows.push({file,started_ms:now+i*1200,ended_ms:now+(i+1)*1200});
  }
  const n={id:'node',root,project:process.cwd(),store:{value:()=>({}),recordingQuery:()=>rows}};
  const clip=await exportVideoWindow(n,'camera',now+800,now+1700);
  assert.equal(clip.source_segments,2);
  assert.equal(clip.source_device_id,'camera');
  assert.equal(clip.owner_node_id,'node');
  assert.equal(clip.audio_present,true);
  assert.equal(clip.started_ms,now+800);
  rows[1].started_ms=now+1600;
  await assert.rejects(exportVideoWindow(n,'camera',now+800,now+1700),/未连续覆盖/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('past archive remains discoverable after the camera storage setting changes',async()=>{
 const {HouseholdTimeline}=await import('../src/household-timeline.mjs');
 const now=Date.now(),calls=[];
 const n={id:'viewer',store:{op:()=>({node:'camera',value:{kind:'video_observation',camera:'camera',started_ms:now-4000,ended_ms:now}})},
  transfers:{target:()=> 'new-archive'},
  domain:{route:async(op,args)=>{
   assert.equal(op,'recordings.list');
   assert.deepEqual(args,{device:'camera',from_ms:now-2000,to_ms:now-2000,limit:24});
   return{segments:[
    {device:'wrong-camera',owner_node_id:'unrelated',complete:true,started_ms:now-5000,ended_ms:now},
    {device:'camera',owner_node_id:'wrong-time',complete:true,started_ms:now+1000,ended_ms:now+5000},
    {device:'camera',owner_node_id:'old-archive',complete:true,started_ms:now-5000,ended_ms:now}
   ]};
  }},
  mesh:{resource:async(id,cap,body)=>{calls.push(id);if(id!=='old-archive')throw Error('原件已转存');return{jpeg:'past-recording',source_device_id:body.source_device_id,at_ms:body.at_ms};}}};
 assert.equal((await new HouseholdTimeline(n).detail({event_key:'events/fixture'})).jpeg,'past-recording');
 assert.deepEqual(calls,['camera','new-archive','old-archive']);
});

test('a usual visit earlier the same day does not hide a later deviation, and the reply links both routes',async()=>{
 const {HouseholdTimeline}=await import('../src/household-timeline.mjs');
 const values=new Map([['people/a/profile',{name:'甲',kind:'person'}],['people/a/care',{level:'occasional'}]]);
 let now=Date.parse('2026-10-10T10:00:00+08:00');
 let note;
 const n={store:{value:k=>values.get(k),put:(k,v)=>values.set(k,v),op:k=>k==='events/answer'?{node:'fixture',value:note}:null},
  record:(kind,value)=>{note={kind,...value,at:new Date(now).toISOString()}}};
 const care=new RoutineCare(n,()=>now);
 function step(room){
  care.observe({member_id:'a',name:'甲',observed_ms:now,room_id:room,room,evidence:{event_key:'events/end-'+now+'-'+room}},
   {room:'书房',room_id:'study',evidence:{event_key:'events/start-'+now+'-'+room}});
 }
 for(let i=0;i<5;i++){step('客厅');now+=86400000}
 step('客厅');step('阳台');step('阳台');
 assert.equal(care.pending('a'),null);
 now+=86400000;step('客厅');step('阳台');
 const question=care.pending('a');
 assert.ok(question);
 assert.equal(care.answer('a','confirmed',{question:question.id}).accepted,true);
 const references=new HouseholdTimeline(n).evidence({event_key:'events/answer'}).related_observations;
 assert.equal(new Set(references.map(x=>x.event_key)).size,4);
 assert.deepEqual(references.map(x=>x.role),['route_start_evidence','evidence','previous_route_start_evidence','previous_evidence']);
 const late=now-86400000+60000;
 care.observe({member_id:'a',name:'甲',observed_ms:late,room_id:'卧室',room:'卧室',evidence:{event_key:'events/delayed-end'}},
  {room:'书房',room_id:'study',evidence:{event_key:'events/delayed-start'}});
 const routine=[...values.entries()].find(([key])=>key.startsWith('life/routines/'))[1];
 const today=new Date(now+8*3600000).toISOString().slice(0,10);
 assert.ok(routine.days.some(x=>x.day===today&&x.room_id==='阳台'));
 assert.ok(routine.days.some(x=>x.evidence.event_key==='events/delayed-end'));
});

test('habits do not count a duplicate day, reversed order, or unclear identity as support',async()=>{
 const {habitSequences}=await import('../src/behavior-sequences.mjs');
 const now=Date.parse('2026-10-12T20:00:00+08:00'), rows=[];
 function row(activity,time,key,verified_member=true){return {activity,at:new Date(time).toISOString(),source_key:key,phase:'start',confidence:.95,verified_member}}
 for(let d=0;d<2;d++){
  const at=now+d*86400000;
  rows.push(row('return_home',at,'home'+d),row('drink_water',at+60000,'drink'+d),row('drink_water',at+80000,'echo'+d));
 }
 const third=now+2*86400000;
 rows.push(row('drink_water',third,'reversed-1'),row('return_home',third+60000,'reversed-2'));
 rows.push(row('drink_water',third+80000,'unclear',false));
 assert.deepEqual(habitSequences(rows,new Set(rows.map(r=>r.source_key))),[]);
});

test('open habit evidence keeps timing, frequency and actual interval overlaps for free-form actions',async()=>{
 const {behaviorEvidence}=await import('../src/behavior-evidence.mjs');
 const {activityLabel}=await import('../src/behavior-sequences.mjs');
 const rows=[];
 const now=Date.parse('2026-10-10T23:55:00+08:00');
 function add(label,day,time,phase){
  rows.push({activity:'other',activity_label:label,at:new Date(now+day*2*86400000+time).toISOString(),source_key:'events/'+label+day+phase,activity_id:label+day,phase,confidence:.95,verified_member:true});
 }
 for(let day=0;day<3;day++){
  const shift=day===1?10*60000:0;
  add('折纸',day,shift,'start');add('听播客',day,shift+2*60000,'start');
  add('折纸',day,shift+12*60000,'end');add('听播客',day,shift+15*60000,'end');
 }
 const seeds=new Set(rows.map(x=>x.source_key));
 const evidence=behaviorEvidence(rows,seeds,activityLabel);
 assert.ok(evidence.frequency.some(x=>x.activity==='折纸'&&x.observed_days===3));
 assert.ok(evidence.timing.some(x=>x.activity==='折纸'&&x.wraps_midnight));
 assert.equal(evidence.overlap[0].observed_days,3);
 assert.equal(evidence.overlap[0].samples[0].events.length,4);
 assert.equal(behaviorEvidence(rows.filter(r=>r.phase==='start'),seeds,activityLabel).overlap.length,0);
});

test('archive input preserves earlier free-form context and actual co-participation',async()=>{
 const {HouseholdTimeline}=await import('../src/household-timeline.mjs');
 const {archiveBehavior}=await import('../src/behavior-sequences.mjs');
 const kv=new Map([['people/a/profile',{name:'甲',kind:'person'}],['people/b/profile',{name:'乙',kind:'person'}]]);
 const rows=[];
 const n={id:'fixture',store:{value:k=>kv.get(k),put:(k,v)=>kv.set(k,v)},domain:{room:()=> '客厅',roomId:()=> 'living'},
  record:(kind,value)=>rows.push({kind,phase:value.phase,activity:value.type,activity_label:value.activity_label,at:value.at,room:value.room,
   source_key:'events/'+rows.length,person_id:value.member_id,person:value.subject,verified_member:value.verified_member,confidence:value.confidence,activity_context:value.activity_context,co_participants:value.co_participants})};
 const t=new HouseholdTimeline(n),now=Date.now()-60000;
 function observe(at,companions,context='下雨时在客厅桌旁拼图'){
  t.observe({camera:'fixture-camera',started_ms:at-3000,ended_ms:at,analysis:{activities:[
   {type:'other',action_label:'拼图',status:'active',subject:'甲',member_id:'a',confidence:.96,context,co_participants:companions}
  ]}},'events/video-'+at);
 }
 const good={member_id:'b',name:'乙',evidence:'帮着拼了两块'},unknown={member_id:'x',name:'丙',evidence:'在画面边缘'};
 observe(now-86400000,[]);
 observe(now-86400000+4000,[good,unknown]);
 observe(now,[good,unknown]);
 assert.equal(rows.length,3);
 assert.equal(rows[1].phase,'context');
 assert.deepEqual(rows[1].co_participants,[good]);
 const result=archiveBehavior([rows.at(-1)],{activityHistory:id=>{assert.equal(id,'a');return rows}});
 assert.equal(result.sequences.length,0);
 const context=result.observations[0].context_samples;
 assert.ok(context.some(x=>x.ref===rows[1].source_key&&x.co_participants[0].name==='乙'));
 assert.ok(context.some(x=>x.ref===rows[2].source_key&&x.context.includes('下雨')));
 const {contextSamples}=await import('../src/behavior-evidence.mjs');
 const different={...rows[1],source_key:'events/other-context',activity_context:'改到窗边，结束前一起把拼图收好',phase:'end'};
 const duplicate={...different,source_key:'events/replayed-context'};
 const variants=contextSamples([...rows,different,duplicate],new Set([different.source_key]),()=> '拼图');
 assert.equal(variants[0].ref,different.source_key);
 assert.equal(variants[0].phase,'end');
 assert.ok(variants.some(x=>x.ref===rows[1].source_key));
 assert.equal(variants.filter(x=>x.context===different.activity_context).length,1);
 observe(now+4000,[good],'改到窗边拼图');
 assert.equal(rows.length,3);
 observe(now+31000,[good],'改到窗边拼图');
 observe(now+62000,[good],'改到窗边拼图。');
 assert.equal(rows.length,4);
 assert.equal(rows.at(-1).phase,'context');
 assert.equal(rows.at(-1).activity_context,'改到窗边拼图');
});

test('external camera can prompt from a paired same-room terminal after two recent clips',async()=>{
 const {HouseholdTimeline}=await import('../src/household-timeline.mjs');
 const values=new Map([['people/a/profile',{name:'甲',kind:'person'}],['people/a/care',{level:'frequent'}]]);
 const spoken=[],records=[],leases=[];
 const terminals=[
  {id:'camera',room_id:'study',online:true,trusted:true,external:true},
  {id:'offline',room_id:'study',online:false,trusted:true},
  {id:'other-room',room_id:'bedroom',online:true,trusted:true},
  {id:'unknown',room_id:'study',online:true,trusted:false},
  {id:'speaker',room_id:'study',online:true,trusted:true}
 ];
 const node={id:'other-room',inputs:{source:()=>({room:'书房'})},domain:{
   room:(_,room)=>room,roomId:(_,room)=>room==='书房'?'study':'',terminals:()=>terminals
  },store:{value:key=>values.get(key),put:(key,value)=>values.set(key,value),prefix:key=>Object.fromEntries([...values].filter(([k])=>k.startsWith(key)))},
  mesh:{withLease:async(key,callback)=>{leases.push(key);return callback()}},
  speech:async body=>{spoken.push(body);return {job_id:'queued'}},record:(kind,body)=>records.push({kind,body}),log:(_,message)=>assert.fail(message)};
 const timeline=new HouseholdTimeline(node),now=Date.now();
 const search={type:'searching',status:'active',subject:'甲',member_id:'a',target:'钥匙',confidence:.98};
 const observe=(end,analysis,ref)=>timeline.observe({camera:'camera',started_ms:end-2000,ended_ms:end,analysis},ref);
 observe(now-14000,{activities:[search],sightings:[{name:'钥匙',kind:'object',position:'画面中央偏左',confidence:.98}]},'events/first-search');
 assert.equal(spoken.length,0);
 observe(now-9000,{activities:[search]},'events/second-search');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(timeline.find({query:'钥匙'}).latest.position_scope,'frame_only');
 assert.equal(spoken.length,0);
 observe(now-3000,{activities:[search],sightings:[{name:'钥匙',kind:'object',position:'桌角',frame_position:'画面左下',confidence:.98}]},'events/third-search');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(spoken.length,1);
 assert.equal(spoken[0]._input_device,'speaker');
 assert.match(spoken[0].text,/桌角/);
 assert.equal(timeline.find({query:'钥匙'}).latest.frame_position,'画面左下');
 assert.equal(spoken[0]._task.object.event_key,'events/third-search');
 assert.equal(spoken[0]._task.evidence.event_key,'events/third-search');
 assert.deepEqual(leases,['care-search:a']);
 assert.equal(records.find(row=>row.kind==='care_offered').body.output_device,'speaker');
 observe(now-1000,{activities:[search]},'events/fourth-search');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(spoken.length,1);
 assert.equal(timeline.careOutput('camera',''),undefined);
});
