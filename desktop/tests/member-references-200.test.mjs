import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import{HomeNode}from'../src/node.mjs';import{visionRequest}from'../src/model-policy.mjs';
const make=()=>new HomeNode({project:path.resolve('.'),root:fs.mkdtempSync(path.resolve('desktop/data/tests/references200-')),secret:'isolated-member-reference200-no-family-key'});
const photo='synthetic-photo-bytes';
test('clip-local IDs only resolve against actually attached reference sheets',async()=>{
 const {resolveVideoMemberReferences}=await import('../src/video-analysis.mjs');
 const a={changes:[{member_id:'P1'},{member_id:'old-id'},{subject:'已知姓名'}],
  sightings:[{member_id:'member-b'}],activities:[{member_id:'P2',co_participants:[{member_id:'P1'},{member_id:'P4'}]}],
  rule_matches:[{member_id:'P5'}]};
 resolveVideoMemberReferences(a,['member-a','member-b']);
 assert.deepEqual(a.changes,[{member_id:'member-a'},{member_id:''},{subject:'已知姓名'}]);
 assert.equal(a.sightings[0].member_id,'member-b');
 assert.deepEqual(a.activities,[{member_id:'member-b',co_participants:[{member_id:'member-a'},{member_id:''}]}]);
 assert.equal(a.rule_matches[0].member_id,'');
 assert.equal(resolveVideoMemberReferences({sightings:[{member_id:'P1'}]}).sightings[0].member_id,'');
});
test('video description attaches cached multi-angle member sheets and metadata without putting images into logs',async()=>{const n=make();n.running=true;let fetches=0,sheets=0;try{n.store.put('people/person/profile',{id:'person',name:'测试成员'});for(let i=0;i<6;i++)n.store.put('people/person/media/p'+i,{id:'p'+i,type:'image/jpeg',asset_owner_id:n.id});n.store.put('people/person/appearance',{media_id:'p3'});n.domain.assetRead=async()=>{fetches++;return{data:photo}};n.models.memberReferences.sheet=async photos=>{sheets++;assert.equal(photos.length,5);return{data:'synthetic-sheet',photo_count:5}};n.models.run=async(_,b)=>{const r=visionRequest(b.request,b._media,{model:'test-video',inputs:['video','image']});const content=r.messages[0].content;assert.equal(content.filter(c=>c.type==='video_url').length,1);assert.equal(content.filter(c=>c.type==='image_url').length,1);assert(content.some(c=>c.text?.includes('名称=测试成员')));return{choices:[{message:{content:'{"changes":[]}'}}]}};for(let i=0;i<2;i++)await n.models.describe([{jpeg:'frame'}],'模拟片段',{video:{data:'video'},onMedia:media=>assert.deepEqual(media.member_reference_ids,['person'])});assert.equal(fetches,5);assert.equal(sheets,1);const audit=Object.values(n.store.prefix('events/')).find(v=>v.kind==='vision_references');assert.equal(audit.members[0].photo_count,5);assert.equal(audit.members[0].photo_ids[0],'p3');assert(!JSON.stringify(audit).includes('synthetic-sheet'));n.store.put('people/person/media/p1',null,{deleted:true});await n.models.describe([{jpeg:'frame'}],'模拟片段',{video:{data:'video'}});assert.equal(sheets,2);}finally{n.running=false;n.store.close()}});
test('inline primary survives an offline photo owner; unavailable members never silently vanish from audit',async()=>{const n=make();try{n.store.put('people/person/profile',{id:'person',name:'测试成员'});n.store.put('people/person/media/p',{id:'p',type:'image/jpeg',asset_owner_id:'offline'});n.store.put('people/person/appearance',{media_id:'p',data:photo});n.models.memberReferences.sheet=async()=>({data:'sheet',photo_count:1});const r=await n.models.memberReferences.build();assert.equal(r.members.length,1);assert.equal(r.members[0].photo_count,1);n.store.put('people/person/appearance',{media_id:'p'});const unavailable=await n.models.memberReferences.build();assert.equal(unavailable.members.length,0);assert.equal(unavailable.unavailable.length,1);}finally{n.store.close()}});

test('complete side profiles register a stranger and can continue across a turn away',async()=>{
 const {observeNewMembers,acceptVideoPeople}=await import('../src/observed-members.mjs');
 const {VideoPersonTrack}=await import('../src/video-person-track.mjs');
 const n=make(),track=new VideoPersonTrack(),camera=n.id,pose=3;
 const jpeg=Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,128)]).toString('base64');
 const frame={jpeg,time_ms:Date.now()};
 const side={kind:'person',name:'侧脸人员',member_identity:'new',head_view:'side',confidence:.58,visible:true,
  bbox_2d:[130,170,310,430],person_bbox_2d:[100,150,440,900],frame_offset_ms:0};
 const back={...side,head_view:'rear',confidence:.97};
 const cutOff={...side,bbox_2d:[0,170,310,430]};
 const unknown={...side,head_view:undefined};
 const watermark={...side,head_view:"rear_oblique",bbox_2d:[85,30,164,172]};
 const incorrectCrop={...side,bbox_2d:[420,245,610,480],person_bbox_2d:[400,220,680,920]};
 const pet={...side,kind:'pet',name:'小狗',confidence:.89};
 let reviews=0;
 n.models.describe=async(crops,prompt,options)=>{
  assert(crops.every(crop=>crop.jpeg&&crop.jpeg!==frame.jpeg));
  if(reviews===0)assert.deepEqual(options.references,[]);
  else assert.equal(options.referenceCamera,camera);
  assert.match(prompt,/陌生人候选照/);
  reviews++;
  return reviews===1?'{"accepted":[1]}':'{"accepted":[]}';
 };
 try{
  const a={sightings:[back,cutOff,unknown,side]};
  await observeNewMembers(n,a,[frame],camera,frame.time_ms,{track,pose});
  await observeNewMembers(n,{sightings:[pet,watermark]},[frame],camera,frame.time_ms);
  assert.equal(reviews,1);
  await observeNewMembers(n,{sightings:[incorrectCrop]},[frame],camera,frame.time_ms);
  assert.equal(reviews,2);
  assert.equal(incorrectCrop.member_id,undefined);
  assert.equal(watermark.member_id,undefined);
  for(const row of [back,cutOff,unknown,pet])assert.equal(row.member_id,undefined);
  assert.match(side.member_id,/^observed-/);
  assert.equal(n.store.value('people/'+side.member_id+'/profile').status,'observed');
  const portrait=n.store.value('people/'+side.member_id+'/appearance');
  assert(portrait?.file&&fs.existsSync(path.join(n.root,'members',side.member_id,'images',portrait.file)));
  const next={jpeg,time_ms:frame.time_ms+4000};
  const prior=track.candidates(next.time_ms,pose,()=>true);
  assert.equal(prior[0].face_anchored,false);
  const turned={kind:'person',name:side.name,member_id:side.member_id,person_track:'continued',confidence:.95,
   visible:true,person_bbox_2d:[105,155,445,901],frame_offset_ms:0};
  acceptVideoPeople(n,{sightings:[turned]},[next],[],{track,pose,prior});
  assert.equal(turned.member_id,side.member_id);
  assert.equal(turned.identity_basis,'video_model');
  const later={...side,member_id:side.member_id,confidence:.94};
  delete later.member_identity;
  acceptVideoPeople(n,{sightings:[later]},[next],[side.member_id],{track,pose,prior:[]});
  assert.equal(later.identity_basis,'video_model');
 }finally{n.store.close()}
});

test('a main-analysis name does not require a valid face crop',async()=>{
 const {acceptVideoPeople}=await import('../src/observed-members.mjs');
 const n=make(),id='fixture-known';
 try{
  n.store.put('people/'+id+'/profile',{id,kind:'person',status:'family',name:'家庭成员'});
  const sighting={kind:'person',name:'家庭成员',member_id:id,confidence:.85,bbox_2d:[470,190,580,330]};
  acceptVideoPeople(n,{sightings:[sighting]},[],[id]);
  assert.equal(sighting.member_id,id);
  assert.equal(sighting.identity_basis,'video_model');
  const uncertain={...sighting,confidence:.84};
  acceptVideoPeople(n,{sightings:[uncertain]},[],[id]);
  assert.equal(uncertain.member_id,id);
 }finally{n.store.close()}
});

test('continued anonymous sightings reach portrait review without a nomination',async()=>{
 const {observeNewMembers}=await import('../src/observed-members.mjs');
 const n=make(),start=Date.now();
 const jpeg=Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,150)]).toString('base64');
 const row={kind:'person',name:'匿名人员',visible:true,confidence:.9,person_track:'continued',
  bbox_2d:[570,160,650,380],frame_offset_ms:0};
 const a={sightings:[row]};
 let calls=0;
 n.models.describe=async(_frames,prompt,options)=>{
  calls++;
  if(calls===2||calls===4){
   assert.match(prompt,/需先排除已有成员/);
   assert.equal(options.referenceCamera,n.id);
   assert.equal(options.references,undefined);
   return calls===2?'{"accepted":[],"usable":[]}':'{"accepted":[],"usable":[1]}';
  }
  assert.match(prompt,/"check_unmatched":true/);
  assert.deepEqual(options.references,[]);
  assert.throws(()=>options.validateReply('[{"frame_index":4,"unmatched":true}]'),/顶层必须是对象/);
  const candidate={candidate:1,frame:1,view:'side',box:[580,165,640,245],body:[570,160,650,380]};
  assert.doesNotThrow(()=>options.validateReply(JSON.stringify({selections:[candidate]})));
  return JSON.stringify({selections:[candidate]});
 };
 try{
  await observeNewMembers(n,a,[{jpeg,time_ms:start}],n.id,start);
  assert.equal(row.member_id,undefined);
  await observeNewMembers(n,a,[{jpeg,time_ms:start+1000}],n.id,start+1000);
  assert.equal(calls,2);
  await observeNewMembers(n,a,[{jpeg,time_ms:start+60000}],n.id,start+60000);
  assert.equal(calls,4);
  assert.match(row.member_id,/^observed-/);
  assert.equal(row.member_identity,'new');
  assert.equal(n.store.value('people/'+row.member_id+'/appearance').portrait_verified,false);
 }finally{n.store.close()}
});

test('a usable distant face that cannot be distinguished from a known person stays anonymous',async()=>{
 const {observeNewMembers}=await import('../src/observed-members.mjs');
 const n=make(),start=Date.now();
 const frame={time_ms:start,jpeg:Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,170)]).toString('base64')};
 const row={kind:'person',name:'待确认',visible:true,confidence:.85,member_identity:'new',
  head_view:'side',bbox_2d:[420,250,475,345],frame_offset_ms:0};
 n.store.put('people/known/profile',{id:'known',kind:'person',status:'family'});
 n.store.put('people/known/appearance',{media_id:'first'});
 let distinct=[];
 n.models.describe=async(_frames,prompt,options)=>{
  assert.match(prompt,/需先排除已有成员/);
  assert.equal(options.referenceCamera,n.id);
  return JSON.stringify({accepted:[],usable:[1],distinct});
 };
 try{
  await observeNewMembers(n,{sightings:[row]},[frame],n.id,start);
  assert.equal(row.member_id,undefined);
  distinct=[1];
  await observeNewMembers(n,{sightings:[row]},[frame],n.id,start);
  assert.match(row.member_id,/^observed-/);
 }finally{n.store.close()}
});

test('a usable portrait opens a stranger profile while supplementary upgrades are paused',async()=>{
 const {observeNewMembers}=await import('../src/observed-members.mjs');
 const {VideoPersonTrack}=await import('../src/video-person-track.mjs');
 const n=make(),track=new VideoPersonTrack(),start=Date.now();
 const frame=(shade,time_ms)=>({time_ms,jpeg:Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,shade)]).toString('base64')});
 const row={kind:'person',name:'匿名人员',visible:true,confidence:.95,member_identity:'new',
  head_view:'side',bbox_2d:[140,170,310,430],person_bbox_2d:[125,155,435,860],frame_offset_ms:0};
 const a={sightings:[row]},first=frame(100,start);
 let calls=0;
 n.models.describe=async()=>{
  calls++;
  return calls===1?'{"accepted":[],"usable":[1]}':'{"accepted":[1],"usable":[]}';
 };
 try{
  await observeNewMembers(n,a,[first],n.id,start,{track,pose:3});
  const id=row.member_id,stem='people/'+id+'/';
  assert.match(id,/^observed-/);
  assert.equal(n.store.value(stem+'appearance').portrait_verified,false);
  assert.equal(track.candidates(start+3000,3,()=>true)[0].member_id,id);
  const next=frame(230,start+3000);
  const later={...row,member_identity:undefined,head_view:'three_quarter',person_track:'continued'};
  await observeNewMembers(n,{sightings:[later]},[next],n.id,next.time_ms);
  assert.equal(calls,1);
  later.identity_basis='observed_head';
  await observeNewMembers(n,{sightings:[later]},[next],n.id,next.time_ms);
  assert.equal(calls,1);
  assert.equal(later.member_id,id);
  assert.equal(n.store.value(stem+'appearance').portrait_verified,false);
  assert.equal(n.store.value(stem+'appearance').media_id,'first');
  assert(!n.domain.media(id).some(item=>item.supplemental));
  assert.equal(n.store.value(stem+'profile').first_seen_ms,start);
 }finally{n.store.close()}
});

test('paused supplementary photos are retained without reading, promoting, or archiving',async()=>{
 const n=make(),id='fixture-member',at=Date.now();
 const source='person-appearance/pending/'+id+'/side/'+at;
 const jpeg=Buffer.from('example photograph').toString('base64');
 n.store.put('people/'+id+'/profile',{id,kind:'person',name:'测试成员'});
 n.store.put(source,{at,jpeg,pose:'side',input_device_id:'fixture-camera'});
 try{
  assert.throws(()=>n.personAppearance.assets({memberId:id,pose:'side',at,action:'promote'}),/已暂停/);
  assert.deepEqual(n.personAppearance.assets({memberId:id}).items,[]);
  assert.deepEqual(n.personAppearance.recentReferences([id],'fixture-camera',at),[]);
  assert.equal(await n.personAppearance.archive(),false);
  assert.equal(n.store.value(source).jpeg,jpeg);
 }finally{n.store.close()}
});

test('stranger enrollment replaces a bad nominated box with a verified crop from a clearer original frame',async()=>{
 const {observeNewMembers}=await import('../src/observed-members.mjs');
 const {box,crop}=await import('../src/scene-knowledge.mjs');
 const {VideoPersonTrack}=await import('../src/video-person-track.mjs');
 const n=make(),tracked=new VideoPersonTrack(),start=Date.now();
 const still=(value,time_ms)=>({time_ms,jpeg:Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,value)]).toString('base64')});
 const first=still(90,start),clear=still(190,start+350),tail=still(60,start+700);
 const bounds=[470,180,620,435],body=[420,160,700,900];
 const expected=await crop(n.project,Buffer.from(clear.jpeg,'base64'),box(bounds));
 const row={kind:'person',member_identity:'new',head_view:'rear_oblique',confidence:.9,visible:true,
  clothing:'测试外套',bbox_2d:[85,30,164,172],person_bbox_2d:[85,30,246,500],frame_offset_ms:0};
 let calls=0;
 n.models.describe=async(images,prompt,options)=>{
  calls++;
  assert.deepEqual(options.references,[]);
  if(calls===1){
   assert.deepEqual(images.map(item=>item.jpeg),[first.jpeg,clear.jpeg,tail.jpeg]);
   assert.match(prompt,/最佳|最适合/);
   return '\n```JSON\n'+JSON.stringify({selections:[{candidate:1,frame:2,view:'side',box:bounds,body}]})+'\n```\n';
  }
  assert.equal(calls,2);
  assert.deepEqual(images.map(item=>item.jpeg),[expected]);
  return '```json\n{"accepted":[1]}\n```';
 };
 try{
  await observeNewMembers(n,{sightings:[row]},[first,tail],n.id,start,{track:tracked,pose:0},[first,clear,tail]);
  assert.equal(calls,2);
  assert.match(row.member_id,/^observed-/);
  assert.equal(row.frame_offset_ms,undefined);
  assert.equal(row.frame_no,undefined);
  assert.equal(row.portrait_frame_ms,clear.time_ms);
  assert.equal(row.bbox_2d,undefined);
  assert.equal(row.person_bbox_2d,undefined);
  const photo=n.store.value('people/'+row.member_id+'/appearance');
  assert.equal(photo.captured_at,new Date(clear.time_ms).toISOString());
  assert.deepEqual(fs.readFileSync(path.join(n.root,'members',row.member_id,'images',photo.file)),Buffer.from(expected,'base64'));
  const bodyPhoto=n.store.value('people/'+row.member_id+'/media/first-body');
  assert.equal(photo.portrait_role,'avatar');
  assert.equal(bodyPhoto.portrait_role,'body');
  assert.equal(bodyPhoto.avatar_media_id,photo.media_id);
  assert.notDeepEqual(fs.readFileSync(path.join(n.root,'members',row.member_id,'images',bodyPhoto.file)),Buffer.from(expected,'base64'));
  assert.equal(tracked.candidates(clear.time_ms+100,0,()=>true)[0].at,clear.time_ms);
 }finally{n.store.close()}
});
test('visual reference text includes basic member facts and bounded confirmed archive material',async()=>{
 const {MemberReferences}=await import('../src/member-references.mjs');
 const profiles={
  'people/one/profile':{id:'one',name:'宝宝甲',kind:'person',details:'刚满月的婴儿'},
  'people/two/profile':{id:'two',name:'宠物乙',kind:'pet',species:'猫',details:'灰白条纹'},
  'people/three/profile':{id:'three',name:'宠物丙',kind:'pet',details:'泰迪狗'}
 };
 const node={
  store:{prefix:key=>key==='people/%/profile'?profiles:{},value(){},op:()=>({})},
  knowledge:{read:({id})=>({records:id==='one'?[
   {type:'summary',title:'核心简介',body:'需要成人抱着移动',confirmed:true},
   {type:'clothing',title:'穿着特点',body:'浅色连体衣',origin:'archive',maturity:'conclusion'},
   {type:'routine',title:'临时现象',body:'临时记录不随图发送',origin:'archive',maturity:'observation'}
  ]:[]})}
 };
 const builder=new MemberReferences(node);
 builder.member=async()=>({photo_count:1,photo_ids:['sample'],data:'YWJj'});
 const result=await builder.build('camera');
 assert.equal(result.references.length,6);
 assert.match(result.references[0].text,/member_id=P1.*宝宝甲/);
 assert.match(result.references[0].text,/刚满月的婴儿/);
 assert.match(result.references[0].text,/需要成人抱着移动/);
 assert.match(result.references[0].text,/浅色连体衣/);
 assert.doesNotMatch(result.references[0].text,/临时记录不随图发送/);
 assert.match(result.references[2].text,/"species":"猫"/);
 assert.match(result.references[4].text,/泰迪狗/);
 assert.equal(result.members[0].core_archive_records,2);
 assert.equal(result.members[0].basic_profile_attached,true);
});

test('the last verified appearance is an explicitly dated cell in the formal reference sheet',async()=>{
 const n=make(),id='last-seen-fixture';
 try{
  n.store.put('people/'+id+'/profile',{id,kind:'person',name:'成员',status:'family'});
  n.store.put('people/'+id+'/appearance',{data:'formal-jpeg'});
  n.store.put('person-appearance/last/'+id,{at:1_790_000_000_000,jpeg:'last-jpeg',clothing:'灰色格纹睡衣'});
  n.models.memberReferences.sheet=async photos=>{
   assert.deepEqual(photos,['formal-jpeg','last-jpeg']);
   return {data:'sample',photo_count:2,indices:[0,1]};
  };
  const bundle=await n.models.memberReferences.build('test-camera');
  assert.match(bundle.references[0].text,/第 2 格.*最后所见.*灰色格纹睡衣/);
 }finally{n.store.close()}
});

test('a stranger merges without moving retained photos into the paused supplement',async()=>{
 const {manageObservedMember}=await import('../src/observed-members.mjs');
 const n=make();
 try{
  const source={id:'stranger-fixture',kind:'person',name:'陌生人 1',status:'observed'};
  const target={id:'family-fixture',kind:'person',name:'家人',status:'family'};
  for(const profile of [source,target])n.store.put('people/'+profile.id+'/profile',profile);
  n.store.put('people/'+source.id+'/media/portrait',{id:'portrait',type:'image/jpeg'});
  n.domain.assetRead=async()=>({data:Buffer.from('fixture-jpeg').toString('base64')});
  await manageObservedMember(n,source.id,{action:'merge_family',target:target.id});
  const samples=n.domain.media(target.id);
  assert.equal(samples.length,0);
  assert.equal(n.domain.media(source.id).length,1);
  assert.equal(n.store.value('people/'+source.id+'/profile').merged_into,target.id);
  assert.deepEqual(n.store.value('people/'+target.id+'/profile').merged_ids,[source.id]);
  await assert.rejects(()=>manageObservedMember(n,target.id,{action:'remove_family'}),/确认/);
  await manageObservedMember(n,target.id,{action:'remove_family',confirm:true});
  assert.equal(n.store.value('people/'+target.id+'/profile').status,'removed');
 }finally{n.store.close()}
});

test('last seen updates with clothes and lets an archived event show its photo on demand',async()=>{
 const n=make(),id='clothing-fixture',at=Date.now();
 try{
  n.store.put('people/'+id+'/profile',{id,kind:'person',name:'测试家人',status:'family'});
  const row={kind:'person',member_id:id,identity_basis:'video_model',confidence:.93,
   person_bbox_2d:[110,180,450,870],view_angle:'rear',frame_no:1,frame_offset_ms:0,clothing:'灰色格纹外套'};
  const jpeg=Buffer.concat([Buffer.from('P6\n320 240\n255\n'),Buffer.alloc(320*240*3,120)]).toString('base64');
  const analysis={sightings:[row]};
  await n.personAppearance.save(analysis,[{time_ms:at,jpeg}],at,n.id);
  assert.equal(n.store.value('person-appearance/last/'+id).clothing,row.clothing);
  assert.equal(analysis.changes[0].member_id,id);
  const event=n.record('video_observation',{at:new Date(at).toISOString(),camera:n.id,analysis});
  const proof=n.store.value(analysis.changes[0].photo_ref);
  assert(proof?.jpeg);
  assert.equal(n.knowledge.evidence([event.key]).records[0].image,undefined);
  assert.equal(n.knowledge.evidence([event.key],id).records[0].image.jpeg,proof.jpeg);
  assert.equal(n.knowledge.evidence([event.key],'another-person').records[0].image,undefined);
  const second={sightings:[row]};
  await n.personAppearance.save(second,[{time_ms:at+120000,jpeg}],at+120000,n.id);
  assert.equal(n.store.value('person-appearance/last/'+id).at,at+120000);
  assert.equal(second.changes,undefined);
  assert.equal(Object.keys(n.store.prefix('person-appearance/pending/'+id+'/')).length,0);
 }finally{n.store.close()}
});
