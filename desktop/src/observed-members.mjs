import {desktopPython} from './desktop-platform.mjs';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {box,crop} from './scene-knowledge.mjs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const key=id=>'people/'+id+'/profile';
const active=p=>p?.status==='observed';
const displayName=(kind,number)=>(kind==='pet'?'陌生宠物':'陌生人')+' '+number;
const portraitAttempts=new WeakMap();
const anonymousChecks=new WeakMap();

function facePortrait(project,jpeg){
 return new Promise(resolve=>{
  const worker=spawn(desktopPython(project),[path.join(project,'desktop/src/observed-face.py')],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  let image='';
  const timer=setTimeout(()=>worker.kill(),5000);
  worker.stdout.on('data',part=>{image+=part;if(image.length>300000)worker.kill()});
  worker.stdin.on('error',()=>{});
  worker.once('error',()=>{clearTimeout(timer);resolve(null)});
  worker.once('close',code=>{clearTimeout(timer);resolve(code===0?image.trim()||null:null)});
  worker.stdin.end(Buffer.from(jpeg,'base64'));
 });
}

export function numberObservedMembers(store,kind){
 const rows=Object.values(store.prefix('people/%/profile',4096))
  .filter(p=>p.kind===kind&&p.id?.startsWith('observed-'))
  .sort((a,b)=>(a.first_seen_ms||0)-(b.first_seen_ms||0)||a.id.localeCompare(b.id));
 let highest=Math.max(0,...rows.map(p=>Number.isSafeInteger(p.observed_number)?p.observed_number:0));
 const used=new Set();
 for(const profile of rows){
  let number=profile.observed_number;
  if(!Number.isSafeInteger(number)||number<1||used.has(number))number=++highest;
  used.add(number);
  const name=active(profile)?displayName(kind,number):profile.name;
  if(number!==profile.observed_number||name!==profile.name)
   store.put(key(profile.id),{...profile,observed_number:number,name});
 }
 return highest+1;
}

export function observedMemberOrder(store,profiles,camera,at=Date.now()){
 return profiles.filter(([,p])=>!['merged','removed'].includes(p.status)).sort(([a,p],[b,q])=>{
  const score=(k,profile)=>{
   if(!active(profile))return 1e16;
   const id=profile.id||k.split('/')[1];
   return (store.value('life/member-location/'+id+'/'+camera)?.observed_ms>=at-1800000?1e15:0)
    + Math.max(profile.first_seen_ms||0,...Object.values(store.prefix('life/member-location/'+id+'/',16)).map(row=>row.observed_ms||0));
  };
  return score(b,q)-score(a,p);
 });
}

const completeHeadViews=new Set(['front','three_quarter','side','rear_oblique']);
function observedHeadBox(row){
 const bounds=row.bbox_2d;
 if(!completeHeadViews.has(row.head_view)||!rules.observedHeadBounds(bounds))return null;
 return box(bounds);
}

async function selectPortraits(node, rows, frames, start, anonymous) {
 if (!rows.length) return [];
 const sample=rules.portraitFrameIndices(frames.length).map(index=>frames[index]);
 const hints=rows.map((row,index)=>({candidate:index+1, clothing:String(row.clothing||'').slice(0,100),
  position:String(row.position||'').slice(0,100), nearby_ms:row.frame_offset_ms, rough_body:row.person_bbox_2d||row.bbox_2d,
  ...(anonymous.has(row)?{check_unmatched:true,label:String(row.name||'').slice(0,100)}:{})}));
 const prompt=readFileSync(path.join(node.project,'app/src/main/assets/portrait-selection-prompt.txt'),'utf8')
  +'\n'+JSON.stringify({frame_offsets_ms:sample.map(frame=>frame.time_ms-start),hints});
 try {
  const answer=await node.models.describe(sample,prompt,{
   references:[],maxTokens:420,keyframeMontage:false,
   validateReply:reply=>{
    const error=rules.observedPortraitFormatError(reply,rows.length,sample.length);
    if(error)throw Error(error);
   }});
  return rules.observedPortraitSelections(answer,rows.length,sample.length).map(pick=>{
   const row=rows[pick.candidate-1];
   return {row,frame:sample[pick.frame-1],region:box(anonymous.has(row)?rules.anonymousPortraitCrop(pick.box):pick.box),
    selectedHead:{bbox_2d:pick.box,head_view:pick.view,person_bbox_2d:pick.body}};
  });
 } catch(error) {
  node.log('observed_portrait_selection',error.message);
  return [];
 }
}

async function verifyPortraits(node, crops, camera, anonymous) {
 if (!crops.length) return {accepted:[],usable:[],distinct:[]};
 const compare=crops.flatMap((candidate,index)=>anonymous.has(candidate.row)?[index+1]:[]);
 const prompt = readFileSync(path.join(node.project, 'app/src/main/assets/portrait-verification-prompt.txt'), 'utf8')
  +(compare.length?readFileSync(path.join(node.project, 'app/src/main/assets/portrait-distinct-prompt.txt'), 'utf8')+
   '\n需先排除已有成员和陌生档案的候选编号：'+compare.join('、'):'');
 try {
  const answer = await node.models.describe(crops.map(candidate => ({jpeg:candidate.jpeg})), prompt,
   {...(compare.length?{referenceCamera:camera}:{references:[]}),maxTokens:compare.length?180:80,keyframeMontage:false});
  return rules.reviewObservedPortraits(answer,crops.length);
 } catch (error) {
  node.log('observed_portrait_review', error.message);
  return {accepted:[],usable:[],distinct:[]};
 }
}

function writePortraitMedia(node,id,camera,frame,jpeg,mediaId,details={}){
 const file=mediaId+'.jpg',dir=path.join(node.root,'members',id,'images'),bytes=Buffer.from(jpeg,'base64');
 mkdirSync(dir,{recursive:true});
 writeFileSync(path.join(dir,file),bytes);
 const meta={id:mediaId,content_sha256:hash(bytes),member_id:id,file,type:'image/jpeg',asset_owner_id:node.id,input_device_id:camera,
  captured_at:new Date(frame.time_ms).toISOString(),...details};
 node.store.put('people/'+id+'/media/'+mediaId,meta);
 return meta;
}

export async function saveObservedPersonPhoto(node,id,camera,frame,avatarId,head,body,view,supplemental=false){
 const region=box(rules.portraitBodyBounds(body,head));
 const bodyPhoto=region?await crop(node.project,Buffer.from(frame.jpeg,'base64'),region):null;
 return writePortraitMedia(node,id,camera,frame,bodyPhoto||frame.jpeg,avatarId+'-body',
  {portrait_role:'body',avatar_media_id:avatarId,portrait_view:view,supplemental,...(bodyPhoto?{}:{original_frame:true})});
}

async function savePortrait(node,id,camera,frame,jpeg,mediaId,verified,head,body,view,supplemental=false){
 const meta=writePortraitMedia(node,id,camera,frame,jpeg,mediaId,
  verified===undefined?{}:{portrait_verified:verified,portrait_view:view,portrait_role:'avatar'});
 if(verified!==undefined)await saveObservedPersonPhoto(node,id,camera,frame,mediaId,head,body,view,supplemental);
 if(!supplemental||rules.preferObservedAvatar(node.store.value('people/'+id+'/appearance'),view)){
  node.store.put('people/'+id+'/appearance',{...meta,media_id:mediaId});
 }
}

export async function observeNewMembers(node,analysis,frames,camera,start,tracking,portraitFrames=frames){
 for(const row of analysis.sightings||[]){
  const profile=row?.member_id&&node.store.value(key(row.member_id));
  if(profile&&profile.kind===row.kind&&!['merged','removed'].includes(profile.status))row.name=profile.name;
 }
 const candidates=[], nominations=[], crops=[];
 const reviewFrames=[...new Map(portraitFrames.map(frame=>[frame.time_ms,frame])).values()].sort((a,b)=>a.time_ms-b.time_ms);
 const attempts=portraitAttempts.get(node)||new Map();
 portraitAttempts.set(node,attempts);
 for(const [id,until] of attempts)if(start>=until)attempts.delete(id);
 const additions=(analysis.sightings||[]).filter(x=>x&&['person','pet'].includes(x.kind)&&x.member_identity==='new'&&!x.member_id);
 const upgrades=(analysis.sightings||[]).filter(row=>row?.member_id&&!attempts.has(row.member_id)&&
  rules.canImproveObservedPortrait(row,node.store.value(key(row.member_id)),node.store.value('people/'+row.member_id+'/appearance'),node.domain.media(row.member_id)));
 for(const row of [...additions,...upgrades].slice(0,4)){
  const person=row.kind==='person';
  if(row.frame_offset_ms<0||!Number.isFinite(row.frame_offset_ms)||!Number.isFinite(row.confidence)||
   row.confidence<(person?0:.9)||row.confidence>1||row.visible===false)continue;
  if(person&&!row.member_id&&reviewFrames.length>1){
   if(completeHeadViews.has(row.head_view))nominations.push(row);
   continue;
  }
  const region=person?observedHeadBox(row):box(row.bbox_2d);
  if(!region)continue;
  const target=start+row.frame_offset_ms;
  const frame=frames.reduce((best,f)=>!best||Math.abs(f.time_ms-target)<Math.abs(best.time_ms-target)?f:best,null);
  if(frame&&Math.abs(frame.time_ms-target)<=400)crops.push({row,frame,region});
 }
 const perCamera=anonymousChecks.get(node)||new Map();
 anonymousChecks.set(node,perCamera);
 const anonymous=new Set();
 if(reviewFrames.length&&analysis.occupancy!=='empty'&&start>=(perCamera.get(camera)||0)){
  for(const row of (analysis.sightings||[]).filter(rules.canCheckAnonymousPortrait).slice(0,4-crops.length-nominations.length))anonymous.add(row);
  if(anonymous.size)perCamera.set(camera,start+60000);
 }
 crops.push(...await selectPortraits(node,[...nominations,...anonymous],reviewFrames,start,anonymous));
 for(const {row,frame,region,selectedHead} of crops){
  if(!region)continue;
  const jpeg=await crop(node.project,Buffer.from(frame.jpeg,'base64'),region);
  if(!jpeg)continue;
  const fingerprint=hash(Buffer.from(jpeg,'base64'));
  const upgrade=Boolean(row.member_id),id=row.member_id||'observed-'+fingerprint.slice(0,24);
  const appearance=upgrade?node.store.value('people/'+id+'/appearance'):null;
  if(upgrade&&(attempts.has(id)||appearance?.content_sha256===fingerprint))continue;
  if(upgrade)attempts.set(id,start+30000);
  candidates.push({row,person:row.kind==='person',frame,jpeg,fingerprint,id,selectedHead,upgrade});
 }
 const pending=candidates.filter(candidate=>candidate.person&&(candidate.upgrade||!node.store.value(key(candidate.id))));
 const knownPerson=Object.values(node.store.prefix('people/%/profile',200))
  .some(profile=>profile.kind==='person'&&!['removed','merged'].includes(profile.status)&&
   (node.store.value('people/'+profile.id+'/appearance')||node.domain.media(profile.id).some(photo=>photo.type==='image/jpeg')));
 const compare=knownPerson?new Set([...anonymous,...pending.filter(candidate=>!candidate.upgrade).map(candidate=>candidate.row)]):anonymous;
 const {accepted,usable,distinct}=await verifyPortraits(node,pending,camera,compare);
 for(const candidate of candidates){
  const {row,person,frame,jpeg,fingerprint,id,selectedHead,upgrade}=candidate;
  let profile=node.store.value(key(id));
  const index=pending.indexOf(candidate)+1,verified=accepted.includes(index);
  if(upgrade){
   const stem='people/'+id+'/',appearance=node.store.value(stem+'appearance');
   if(verified&&rules.canImproveObservedPortrait(row,profile,appearance,node.domain.media(id))){
    await savePortrait(node,id,camera,frame,jpeg,'portrait-'+fingerprint.slice(0,24),true,row.bbox_2d,row.person_bbox_2d,row.head_view,true);
    const initial=node.store.value(stem+'media/first');
    if(initial?.portrait_verified===false&&initial.enabled!==false&&node.store.value(stem+'appearance')?.media_id!=='first')
     node.store.put(stem+'media/first',{...initial,enabled:false});
    node.emit({type:'changed',key:stem+'appearance'});
   }
   continue;
  }
  if(index&&!verified&&!usable.includes(index))continue;
  if(index&&knownPerson&&compare.has(row)&&!distinct.includes(index))continue;
  if(profile?.status==='removed')continue;
  if(profile?.status==='merged'){
   const visited=new Set([id]);
   while(profile?.status==='merged'&&!visited.has(profile.merged_into)){
    visited.add(profile.merged_into);profile=node.store.value(key(profile.merged_into));
   }
   if(!profile)continue;
  }
  if(profile?.status==='merged'||profile?.status==='removed'||(profile&&profile.kind!==row.kind))continue;
  if(!profile){
   const number=numberObservedMembers(node.store,row.kind);
   profile={id,name:displayName(row.kind,number),observed_number:number,kind:row.kind,
    details:row.kind==='pet'&&typeof row.name==='string'?row.name.trim().slice(0,80):'',status:'observed',first_seen_ms:frame.time_ms,first_camera:camera};
   const visible=selectedHead||row;
   await savePortrait(node,id,camera,frame,jpeg,'first',person?verified:undefined,visible.bbox_2d,visible.person_bbox_2d,visible.head_view);
   node.store.put(key(id),profile);
   node.emit({type:'changed',key:key(id)});
  }
  row.name=profile.name;row.member_id=profile.id;
  if(anonymous.has(row))row.member_identity='new';
  const tracked=selectedHead?{...row,...selectedHead}:row;
  if(selectedHead){
   row.portrait_frame_ms=frame.time_ms;
   const index=frames.findIndex(f=>f.time_ms===frame.time_ms);
   if(index>=0)Object.assign(row,selectedHead,{frame_no:index+1,frame_offset_ms:frame.time_ms-start});
   else for(const key of ['frame_no','frame_offset_ms','bbox_2d','person_bbox_2d','head_view'])delete row[key];
  }
  if(person&&analysis.occupancy!=='empty')tracking?.track.seedObserved(tracked,frame,tracking.pose);
 }
}

export async function verifyVideoPeople(node,analysis,frames,start,references,tracking,reviewed=new Set()){
 const roster=[...new Set([...references,...(tracking?.prior||[]).map(row=>row.member_id),...(tracking?.reidentified||[])])].map(id=>({id,alias:references.includes(id)?'P'+(references.indexOf(id)+1):'',profile:node.store.value(key(id))}))
  .filter(({profile})=>profile?.kind==='person');
 const confirmed=new Set(reviewed),faces=new Set(),observedHeads=new Set();
 const rows=analysis.sightings||[], counts=new Map();
 for(const row of rows)if(row?.kind==='person'&&row.member_id&&row.visible!==false)counts.set(row.member_id,(counts.get(row.member_id)||0)+1);
 for(const row of rows){
  if(row?.kind!=='person'||!row.member_id||row.visible===false||counts.get(row.member_id)>1)continue;
  const profile=node.store.value(key(row.member_id));
  if(reviewed.has(row.member_id)){if(profile)row.name=profile.name;continue}
  if(!Number.isFinite(row.confidence)||row.confidence<.85||row.confidence>1)continue;
  const observedHead=profile?.status==='observed'&&observedHeadBox(row);
  const direct=profile?.kind==='person'&&!['removed','merged'].includes(profile.status)&&analysis.occupancy!=='empty'&&
   rules.trustedVideoPerson(row,counts.get(row.member_id),references);
  const region=observedHead||(direct?box(row.bbox_2d):null);
  if(!region||!Number.isFinite(row.frame_offset_ms)||row.frame_offset_ms<0)continue;
  const target=start+row.frame_offset_ms;
  const frame=frames.reduce((best,f)=>!best||Math.abs(f.time_ms-target)<Math.abs(best.time_ms-target)?f:best,null);
  if(!frame||Math.abs(frame.time_ms-target)>400)continue;
  const candidate=await crop(node.project,Buffer.from(frame.jpeg,'base64'),region);
  if(candidate&&observedHead)observedHeads.add(row.member_id);
  else if(candidate&&await facePortrait(node.project,candidate)){faces.add(row.member_id);confirmed.add(row.member_id);row.identity_basis='face'}
 }
 if(tracking){
  for(const id of tracking.track.update(analysis,frames,start,tracking.pose,tracking.prior,faces,tracking.reidentified||new Set(),observedHeads))confirmed.add(id);
 }
 for(const id of observedHeads)confirmed.add(id);
 clearUnverifiedVideoPeople(analysis,roster.filter(({id})=>!confirmed.has(id)));
}

export function clearUnverifiedVideoPeople(analysis,unverified){
 for(const {id,alias,profile} of unverified){
  const names=[profile.name,alias].filter(Boolean);
  const redact=value=>names.reduce((result,name)=>name===alias?
   result.replace(new RegExp('([（(])\\s*'+alias+'\\s*[）)]','gi'),'').replace(new RegExp('\\b'+alias+'\\b','gi'),'身份未确认人员'):
   result.replaceAll(name,'身份未确认人员'),value);
  function visit(value){
   if(!value||typeof value!=='object')return;
   if(value.member_id===id)value.member_id='';
   for(const [field,item] of Object.entries(value)){
    if(typeof item==='string'&&['caption','summary','name','subject','detail','description','change','title','context','evidence','action_label'].includes(field))value[field]=redact(item);
    else if(typeof item==='object')visit(item);
   }
  }
  visit(analysis);
 }
}

function rebindMemberEventHistory(store,source,target){
 for(const stem of ['events/','life/event-current/','internal/pending-person/resolved/']){
  const end=stem.slice(0,-1)+'0';
  let cursor=stem;
  for(;;){
   const batch=store.statement('SELECT k,json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>? AND k<? AND instr(json,?)>0 ORDER BY k LIMIT 128')
    .all(cursor,end,source.id);
   if(!batch.length)break;
   for(const {k,json} of batch){
    const value=JSON.parse(json).value,before=JSON.stringify(value);
    if(!['life_activity','life_journey','video_observation'].includes(value?.kind)&&!k.startsWith('internal/pending-person/resolved/'))continue;
    rules.replaceVideoMember(value,source.id,{id:target.id,name:target.name,source_name:source.name});
    if(before!==JSON.stringify(value))store.put(k,value);
   }
   cursor=batch.at(-1).k;
  }
 }
}

export async function manageObservedMember(node,id,b){
 const profile=node.store.value(key(id));
 const family=profile?.kind==='person'&&!['observed','removed','merged'].includes(profile.status);
 if(b.action==='remove_family'){
  if(!family||b.confirm!==true)throw Error('请确认删除家人');
  node.store.put(key(id),{...profile,status:'removed'});
 }else if(b.action==='remove'){
  if(!active(profile))throw Error('陌生档案不存在');
  node.store.put(key(id),{...profile,status:'removed'});
  for(const media of node.domain.media(id)){
   await node.domain.memberUpdate({memberId:id,id:media.id,action:'media.remove'});
   if(media.asset_owner_id===node.id&&/^[a-zA-Z0-9_.-]+\.jpg$/.test(media.file))
    rmSync(path.join(node.root,'members',id,'images',media.file),{force:true});
  }
 }else if(b.action==='merge'||b.action==='merge_family'){
  const target=node.store.value(key(b.target)),toFamily=b.action==='merge_family';
  const targetValid=toFamily?target?.kind==='person'&&!['observed','removed','merged'].includes(target.status):active(target);
  if(!(active(profile)||toFamily&&family)||!targetValid||target.id===id||target.kind!==profile.kind)throw Error('请选择另一个可合并的同类档案');
  for(const media of node.domain.media(id).filter(x=>x.type==='image/jpeg')){
   const sample=await node.domain.assetRead({memberId:id,id:media.id,kind:'media'});
   const bytes=Buffer.from(sample.data,'base64'),fingerprint=hash(bytes),sid=fingerprint.slice(0,24);
   if(node.domain.media(target.id).some(x=>x.id===sid||x.content_sha256===fingerprint))continue;
   const dir=path.join(node.root,'members',target.id,'images'),file=sid+'.jpg';
   mkdirSync(dir,{recursive:true});writeFileSync(path.join(dir,file),bytes);
   node.store.put('people/'+target.id+'/media/'+sid,{...media,id:sid,file,content_sha256:fingerprint,member_id:target.id,asset_owner_id:node.id,
    ...(toFamily?{portrait_role:'body',supplemental:true,avatar_media_id:undefined}:{})});
  }
  if(toFamily){
   for(const state of ['pending','approved'])for(const [source,sample] of Object.entries(node.store.prefix('person-appearance/'+state+'/'+id+'/',24))){
    const destination=source.replace('/'+id+'/','/'+target.id+'/');
    if(sample?.jpeg&&!node.store.op(destination))node.store.put(destination,sample);
   }
   const last=node.store.value('person-appearance/last/'+id),destination='person-appearance/last/'+target.id;
   if(last?.jpeg&&last.at>(node.store.value(destination)?.at||0))node.store.put(destination,last);
  }
  node.store.put(key(target.id),{...target,merged_ids:[...new Set([...(target.merged_ids||[]),id,...(profile.merged_ids||[])])]});
  rebindMemberEventHistory(node.store,profile,target);
  node.store.put(key(id),{...profile,status:'merged',merged_into:target.id});
 }else throw Error('无效的档案操作');
 node.emit({type:'changed',key:key(id)});
 return {ok:true};
}
