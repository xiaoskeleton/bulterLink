import {randomUUID} from 'node:crypto';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {box,crop} from './scene-knowledge.mjs';
import {digest} from './crypto.mjs';

const idleMs=86400000, cleanupGrace=30000, maxLinks=240;
const statePrefix='internal/pending-person/state/',samplePrefix='internal/pending-person/sample/',resolvedPrefix='internal/pending-person/resolved/',
 linkPrefix='internal/pending-person/links/',companionLinkPrefix='internal/pending-person/companion-links/';
const fields=['event_operations','activities'];
const label=row=>String(row?.subject||row?.name||'').trim();
const valid=id=>/^U[a-f0-9]{12}$/.test(id||'');

export class PendingPeople{
 constructor(node,camera){
  this.node=node;this.store=node.store;this.camera=camera;this.suffix=digest(camera).slice(0,16);
  this.current=[];this.operations=new Map();
 }
 lookup(at){
  const now=Date.now(),seen=new Map();
  for(const t of Object.values(this.store.prefix(statePrefix,512))){
   if(!valid(t.id)||t.expires<=now||at<t.at||at-t.at>idleMs)continue;
   const old=seen.get(t.id),local=t.camera===this.camera&&!t.closed,oldLocal=old?.camera===this.camera&&!old.closed;
   if(!old||(local!==oldLocal?local:t.at>old.at))seen.set(t.id,t);
  }
  return [...seen.values()].sort((a,b)=>b.at-a.at).slice(0,16);
 }
 context(at,pose){
  const tracks=[],media=[],imageIds=[];
  for(const row of this.lookup(at)){
   if(this.store.value(resolvedPrefix+row.id))continue;
   const local=row.camera===this.camera&&row.pose===pose&&!row.closed&&at-row.at<=90000;
   const sample=this.store.value(samplePrefix+row.id+'/'+digest(row.camera).slice(0,16));
   if(sample?.jpeg&&imageIds.length<2){
    imageIds.push(row.id);
    media.push({type:'text',text:'下一张是临时人物 '+row.id+' 在 '+row.camera+' 的历史参考截图，不是本次现场。'},
     {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+sample.jpeg}});
   }
   if(local||imageIds.includes(row.id))tracks.push({id:row.id,camera:row.camera,at_ms:row.at,bbox_2d:row.box,label:row.label,clothing:row.clothing,
    reference_image:imageIds.includes(row.id),same_view:local});
   if(tracks.length>=8)break;
  }
  return {tracks,media,imageIds};
 }
 advance(analysis,at,pose,originalLabels=[],offeredImages=[],offeredEvents=[]){
  this.current=[];this.operations.clear();
  const rows=analysis.sightings||[];
  this.singlePerson=rows.filter(row=>row?.kind==='person'&&row.visible!==false&&row.person_track!=='left').length===1;
  const interrupted=analysis.occupancy==='empty'||analysis.invalid_frame===true||
   ['camera_repositioned','camera_rotated'].includes(analysis.scene_comparison?.type)||analysis.lens_obstruction?.coverage>=.5;
  const prior=this.lookup(at);
  const validOps=(analysis.event_operations||[]).filter(op=>op&&['update','end'].includes(op.action)&&offeredEvents.some(event=>event.id===op.event_id&&event.camera===this.camera));
  const replaced=validOps.filter(rules.replacedVideoPerson).map(op=>op.event_id);
  const plan=rules.pendingPersonPlan(prior.filter(track=>!track.events?.some(id=>replaced.includes(id))),rows,at,pose,interrupted,this.camera,
   offeredImages,validOps.filter(op=>!replaced.includes(op.event_id)).map(op=>op.event_id));
  for(const id of plan.closed){
   const key=statePrefix+id+'/'+this.suffix,old=this.store.value(key);
   if(old&&!old.closed)this.store.put(key,{...old,closed:true});
  }
  for(const {index,id,box,spatial} of plan.matches){
   const row=rows[index];
   const resolved=id&&this.store.value(resolvedPrefix+id);
   const previous=(!resolved||row.member_id===resolved.member_id)?prior.find(item=>item.id===id):null;
   const member=row.member_id;
   const profile=member&&this.store.value('people/'+member+'/profile');
   let track=previous;
   const nextToSamePerson=!!profile&&rows.some((other,at)=>at!==index&&other?.kind==='person'&&other.visible!==false&&other.member_id===profile.id);
   if(profile?.kind==='person'&&!['removed','merged'].includes(profile.status)&&track&&!nextToSamePerson&&(!resolved||resolved.member_id===profile.id)){
    if(!resolved)this.store.put(resolvedPrefix+id,{member_id:profile.id,expires:Date.now()+2*idleMs});
    this.current.push({index,track,profile,labels:[originalLabels[index],label(row),track.label]});
   }else if(!row.member_id){
    const useId=track?.id||'U'+randomUUID().replaceAll('-','').slice(0,12);
    const old=this.store.value(statePrefix+useId+'/'+this.suffix);
    track={...old,id:useId,camera:this.camera,at,pose,box,label:rules.videoPersonDescription(row,old?.label),closed:false,
     spatial,angle:row.view_angle,clothing:String(row.clothing||'').slice(0,80),offset:row.frame_offset_ms,expires:Date.now()+idleMs,
     links:new Map(),events:new Set([...(old?.events||[]),...(previous?.events||[])])};
    if(!previous){
     const {links,events,offset,...summary}=track;
     this.store.put(statePrefix+useId+'/'+this.suffix,{...summary,events:[]});
    }
    this.current.push({index,track,labels:[originalLabels[index],track.label]});
   }
  }
  for(const entry of this.current){
   const {track,profile,index}=entry;
   rules.attachVideoObservationPerson(analysis,index,{id:track.id,label:entry.labels.find(value=>value&&value!==profile?.name)||track.label,display:track.label,
    ...(profile?{member_id:profile.id,name:profile.name}:{})});
  }
  for(let index=0;index<rows.length;index++){
   const row=rows[index],profile=row?.member_id&&this.store.value('people/'+row.member_id+'/profile');
   if(profile?.kind==='person')rules.attachVideoObservationPerson(analysis,index,{id:profile.id,member_id:profile.id,label:originalLabels[index]||profile.name,name:profile.name});
  }
  for(const row of rows)if(row&&typeof row==='object'){
   delete row.pending_person_id;delete row.pending_person_confidence;delete row.pending_person_evidence;
  }
  for(const field of fields)for(const op of analysis[field]||[]){
   if(!op||typeof op!=='object')continue;
   const hint=op.pending_person_id||Object.keys(op.person_refs||{}).find(valid);delete op.pending_person_id;
   if(op.member_id)continue;
   const same=this.current.filter(entry=>rules.videoPendingEventMatch({...op,subject:label(op)},hint,entry.track.id,
    entry.labels,[...(entry.track.events||[])],this.singlePerson));
   if(same.length!==1)continue;
   const {track,profile}=same[0];
   const ref={id:track.id,label:label(op)||track.label,display:track.label,...(profile?{member_id:profile.id,name:profile.name}:{})};
   rules.attachVideoPersonText(op,ref,['title','detail','subject','description'],true);
   if(profile){op.member_id=profile.id;op.subject='[[p:'+profile.id+']]'}
   else this.operations.set(op,track);
  }
 }
 rememberObservation(key){
  for(const {index,track,profile} of this.current)if(!profile)this.add(track,key+'#'+index,{key,index});
 }
 bindExistingEvent(op,previous){
  if(op.member_id||this.operations.has(op)||!this.singlePerson||this.current.length!==1||previous?.member_id||previous?.camera!==this.camera)return;
  const oldEvidence=previous.evidence,entry=this.current[0];
  if(!oldEvidence?.event_key||!Number.isFinite(oldEvidence.to_ms))return;
  const shard=this.store.value(linkPrefix+entry.track.id+'/'+this.suffix+'/'+oldEvidence.to_ms);
  if(!shard?.links?.some(link=>link.key===oldEvidence.event_key&&Number.isInteger(link.index)))return;
  const oldPeople=this.store.value(oldEvidence.event_key)?.analysis?.sightings?.filter(row=>row?.kind==='person'&&row.visible!==false&&row.person_track!=='left');
  if(oldPeople?.length!==1||oldPeople[0].member_id)return;
  if(entry.profile){op.member_id=entry.profile.id;op.subject=entry.profile.name}
  else this.operations.set(op,entry.track);
 }
 mention(op){
  const track=this.operations.get(op);
  return track?{id:track.id,label:track.label}:null;
 }

 rememberEvent(op,key,id,companions=[]){
  for(const person of companions){
   const entry=this.current.find(entry=>entry.track.id===person.pending_person_id);
   if(entry&&!entry.profile)this.add(entry.track,key+'#companion',{key,companion:true});
  }
  const track=this.operations.get(op);
  if(!track)return;
  if(id){track.events.add(id);if(track.events.size>maxLinks)track.events.delete(track.events.values().next().value)}
  this.add(track,key,{key});
 }
 add(track,token,link){
  track.links.set(token,link);
  if(track.links.size>maxLinks)track.links.delete(track.links.keys().next().value);
 }
 async flush(frames=[],start=0){
  for(const {track,profile} of this.current){
   if(profile)continue;
   const suffix=track.id+'/'+this.suffix,state=statePrefix+suffix,sample=samplePrefix+suffix;
   const {links,events,offset,...summary}=track;
   this.store.put(state,{...summary,events:[...events].slice(-maxLinks)});
   const touches=[...links.values()];
   for(const [prefix,companion] of [[linkPrefix,false],[companionLinkPrefix,true]]){
    const selected=touches.filter(link=>Boolean(link.companion)===companion);
    if(selected.length)this.store.put(prefix+suffix+'/'+track.at,{links:selected});
   }
   const old=this.store.value(sample);
   if(!track.spatial||old&&track.at-old.at<60000||!frames.length)continue;
   const target=Number.isFinite(offset)?start+offset:track.at;
   const frame=frames.reduce((best,f)=>!best||Math.abs(f.time_ms-target)<Math.abs(best.time_ms-target)?f:best,null);
   const region=box(track.box);
   if(!region||!frame||Math.abs(frame.time_ms-target)>1200)continue;
   const jpeg=await crop(this.node.project,Buffer.from(frame.jpeg,'base64'),region);
   if(jpeg&&jpeg.length<=40000)this.store.put(sample,{id:track.id,at:track.at,captured_at:frame.time_ms,jpeg,
    angle:track.angle,clothing:track.clothing,input_device_id:this.camera,expires:track.expires+60000});
  }
  if(this.current.some(entry=>entry.profile))PendingPeople.maintain(this.store);
 }
 static maintain(store){
  const now=Date.now();
  const groups=new Map();
  for(const [key,row] of Object.entries(store.prefix(statePrefix,4096))){
   if(!valid(row.id))continue;
   if(!groups.has(row.id))groups.set(row.id,[]);
   groups.get(row.id).push([key,row]);
  }
  for(const [id,rows] of groups){
   const resolved=store.value(resolvedPrefix+id),profile=resolved&&store.value('people/'+resolved.member_id+'/profile');
   const expired=rows.every(([,row])=>row.expires+cleanupGrace<=now);
   if(!expired&&!profile)continue;
   const linked=[linkPrefix,companionLinkPrefix].flatMap(prefix=>Object.entries(store.prefix(prefix+id+'/',50000)));
   if(profile?.kind==='person'&&!['removed','merged'].includes(profile.status)){
    if(rules.personAppearanceSupplementsEnabled()&&profile.status!=='observed')for(const sample of Object.values(store.prefix(samplePrefix+id+'/',16))){
     if(!['side','rear'].includes(sample.angle)||!sample.jpeg||!Number.isSafeInteger(sample.captured_at))continue;
     const key='person-appearance/pending/'+profile.id+'/'+sample.angle+'/'+sample.captured_at;
     if(!store.op?.(key))store.put(key,{at:sample.captured_at,pose:sample.angle,jpeg:sample.jpeg,clothing:sample.clothing,input_device_id:sample.input_device_id});
    }
    for(const [key,row] of linked)if((row.links||[]).map(link=>PendingPeople.attribute(store,link,profile,id)).every(Boolean)){
     store.put(key,null,{deleted:true});
    }
   }
   if(expired){
    for(const [key] of rows)store.put(key,null,{deleted:true});
    for(const [key] of linked)if(store.value(key))store.put(key,null,{deleted:true});
    for(const key of Object.keys(store.prefix(samplePrefix+id+'/',64)))store.put(key,null,{deleted:true});
   }
  }
  for(const prefix of [samplePrefix,resolvedPrefix])for(const [key,row] of Object.entries(store.prefix(prefix,512))){
   if(row.expires+cleanupGrace<=now)store.put(key,null,{deleted:true});
  }
 }
 static attribute(store,{key,index,companion},profile,trackId){
   if(typeof key!=='string'||!(/^(events\/|life\/event-current\/)/.test(key)))return true;
   const original=store.value(key);
   if(!original)return false;
   const record=structuredClone(original);
   if(companion){
    const updated=rules.resolvedVideoEventCompanionRecord(record,trackId,profile);
    if(Object.keys(updated).length)store.put(key,updated);
    return true;
   }
   const row=index===undefined?record:record.analysis?.sightings?.[index];
   if(!row||row.member_id&&row.member_id!==profile.id)return true;
   if(index!==undefined&&record.analysis.sightings.some((other,i)=>i!==index&&other?.kind==='person'&&other.visible!==false&&other.member_id===profile.id))return true;
   const label=row.name||row.subject;
   const ref={id:trackId||'person:'+profile.id,label,member_id:profile.id,name:profile.name};
   if(index===undefined)rules.attachVideoPersonText(record,ref,['activity_label','activity_context','title','text','subject'],true);
   else rules.attachVideoObservationPerson(record.analysis,index,ref);
   row.member_id=profile.id;
   if(index===undefined){row.subject='[[p:'+profile.id+']]';row.verified_member=true}
   else{row.name=profile.name;row.identity_basis='resolved_pending_track'}
   store.put(key,record);
   return true;
 }
}
