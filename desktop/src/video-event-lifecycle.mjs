import {digest} from './crypto.mjs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const prefix='events/household-lifecycle/';
const priorities=['low','normal','high'];
const text=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';

const current='life/event-current/';
const reviewed='life/event-reviewed/';
const ended='life/event-ended/';

function active(store,at){
 const latest=new Map();
 for(const row of Object.values(store.prefix(current,256))){
  if(row.observed_ms>at||row.observed_ms<at-86400000||store.value(ended+row.id))continue;
  const old=latest.get(row.id);
  if(!old||row.observed_ms>old.observed_ms||row.observed_ms===old.observed_ms&&row.camera>old.camera)latest.set(row.id,row);
 }
 return [...latest.values()];
}

export function activeVideoEvents(store,camera,at,reviewIds=[]){
 const focus=new Set(reviewIds);
 const rows=active(store,at).sort((a,b)=>Number(b.camera===camera)-Number(a.camera===camera)||Number(focus.has(b.id))-Number(focus.has(a.id))||b.observed_ms-a.observed_ms);
 const local=rows.filter(row=>row.camera===camera),remote=rows.filter(row=>row.camera!==camera);
 return [...local.slice(0,8),...remote.slice(0,Math.max(4,12-local.length)),...local.slice(8,12)].slice(0,12).map(row=>({
  id:row.id,title:row.activity_label,subject:rules.renderVideoPersonText(row,'subject')||row.subject,detail:rules.renderVideoPersonText(row,'activity_context'),importance:row.importance,
  ...(/^U[a-f0-9]{12}$/.test(rules.videoPersonMarker(row.subject))?{pending_person_id:rules.videoPersonMarker(row.subject)}:{}),
  ...(row.member_id?{member_id:row.member_id}:{}),...(row.event_objects?.length?{objects:row.event_objects.slice(0,8)}:{}),
  ...(row.co_participants?.length?{co_participants:row.co_participants}:{}),
  ...(row.evidence?.event_key?{last_evidence_key:row.evidence.event_key,last_evidence_at_ms:row.observed_ms}:{}),
  camera:row.camera,room:row.room,started_ms:row.started_ms,last_seen_ms:row.observed_ms,review_interval_s:rules.videoReviewInterval(row.review_interval_s)
 }));
}

export function dueVideoEventReviews(store,camera,at,temporary=false){
 const rows=active(store,at).filter(row=>row.camera===camera);
 return rules.openVideoEventReview(rows,camera,at,store.value(reviewed+camera)?.at,temporary);
}

export function markVideoEventReview(store,camera,at){
 store.put(reviewed+camera,{at});
}

export function readVideoEvent(store,{id,before='',limit=24,source_key}){
 if(!/^[a-f0-9]{32}$/.test(id||''))throw Error('无效的家庭事件 ID');
 const stem=prefix+id+'/',count=Math.min(100,Math.max(1,Math.trunc(Number(limit)||24)));
 const ceiling=stem.slice(0,-1)+'0';
 if(before&&(!before.startsWith(stem)||before>=ceiling))throw Error('无效的事件游标');
 const rows=store.statement('SELECT k,json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? ORDER BY k DESC LIMIT ?')
  .all(stem,before||ceiling,count+1);
 if(!rows.length&&!before&&typeof source_key==='string'&&source_key.startsWith('events/')){
  const anchor=store.value(source_key);
  if(anchor?.kind==='life_activity'&&anchor.id===id&&anchor.at){
   const history=store.statement("SELECT k,json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? AND json_extract(json,'$.value.kind')='life_activity' AND json_extract(json,'$.value.id')=? ORDER BY k DESC LIMIT ?")
    .all('events/'+new Date((anchor.started_ms||Date.parse(anchor.at))-86400000).toISOString(),'events/'+new Date(Date.parse(anchor.at)+86400000).toISOString(),id,count);
   return {id,nodes:history.map(row=>JSON.parse(row.json).value),before:'',legacy:true};
  }
 }
 const selected=rows.slice(0,count);
 return {id,nodes:selected.map(row=>JSON.parse(row.json).value),before:rows.length>count?selected.at(-1).k:''};
}

export function videoObservationEvents(store,key){
 const row=typeof key==='string'&&key.startsWith('events/')?store.value(key):null;
 if(row?.kind!=='video_observation'||!Array.isArray(row.analysis?.event_operations))return {nodes:[]};
 const suffix=digest(key).slice(0,16),nodes=[];
 for(const [i,operation] of row.analysis.event_operations.slice(0,16).entries()){
  const id=['create','instant'].includes(operation?.action)?digest(`${key}:${i}`).slice(0,32):operation?.event_id;
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))continue;
  const offsets=[operation.offset_ms];
  if(operation.action==='create'&&Number.isFinite(operation.end_offset_ms))offsets.push(operation.end_offset_ms);
  for(const [index,offset] of offsets.entries()){
   const at=Number.isFinite(offset)?Math.round(row.started_ms+Math.max(0,Math.min(row.ended_ms-row.started_ms,offset))):row.ended_ms;
   if(!Number.isFinite(at))continue;
   const timestamp=new Date(at).toISOString(),tail='-'+suffix+(index?'-end':'');
   const stem=prefix+id+'/';
   const node=store.value(stem+timestamp+tail)??store.value(stem+timestamp.replace('.000Z','Z')+tail);
   if(node&&!nodes.some(item=>item.id===node.id&&item.phase===node.phase))nodes.push(node);
  }
 }
 return {nodes};
}

export function applyVideoEvents(node,analysis,clip,observationKey,offered,objectCandidates=[],pendingPeople){
 const operations=analysis.event_operations;
 if(!Array.isArray(operations))return {routineUpdatesOnly:false,highPriority:false};
 const available=new Map(active(node.store,clip.end).map(row=>[row.id,row]));
 const objects=new Map(objectCandidates.flatMap(candidate=>[candidate.object_id,candidate.id,candidate.track_id].filter(Boolean).map(id=>[id,{id:candidate.track_id||candidate.id||candidate.object_id,name:candidate.name}])));
 const permitted=new Set(offered.map(row=>row.id)),seen=new Set();
 const motionEvents=[],associationEvents=[];
 let highPriority=false;
 let routineUpdatesOnly=operations.length>0&&operations.length<=16;
 for(const [i,op] of operations.slice(0,16).entries()){
  const action=op?.action,create=action==='create',instant=action==='instant',fresh=create||instant,id=fresh?digest(`${observationKey}:${i}`).slice(0,32):op?.event_id;
  const old=fresh?null:available.get(id);
  const title=text(op?.title,80),detail=text(op?.detail,300);
  const importance=op?.importance??old?.importance;
  if(!['create','instant','update','end'].includes(action)||!priorities.includes(importance)||!detail||
    (fresh?!title:!old||!permitted.has(id)||seen.has(id))){routineUpdatesOnly=false;continue;}
  if(old&&!rules.videoEventInView(op,old,clip.camera,analysis.sightings)){routineUpdatesOnly=false;continue;}
  seen.add(id);
  const observed_ms=Number.isFinite(op.offset_ms)?Math.round(clip.start+Math.max(0,Math.min(clip.end-clip.start,op.offset_ms))):clip.end;
  if(old&&observed_ms<old.observed_ms){routineUpdatesOnly=false;continue;}
  const evidence={event_key:observationKey,source_device_id:clip.camera,owner_node_id:node.id,from_ms:clip.start,to_ms:clip.end};
  pendingPeople?.bindExistingEvent(op,old);
  const member=text(op.member_id,80),profile=member&&node.store.value('people/'+member+'/profile');
  const requested=Array.isArray(op.object_ids)?op.object_ids.slice(0,8):[];
  const event_objects=rules.continuingVideoObjects(op,old?.event_objects||[],requested.map(id=>objects.get(id)).filter(Boolean));
  const endTime=Number.isFinite(op.end_offset_ms)&&op.end_offset_ms>=observed_ms-clip.start&&op.end_offset_ms<=clip.end-clip.start?Math.round(clip.start+op.end_offset_ms):null;
  const phase=instant?'instant':create?'start':action==='end'?'end':'update';
  const continued=rules.replacedVideoPerson(op)?null:old;
  const row={kind:'life_activity',id,phase,activity_label:title||old?.activity_label,type:old?.type||text(op.activity_type,40)||'other',
   subject:profile?.name||text(op.subject,80)||continued?.subject||'',member_id:profile?member:continued?.member_id||'',verified_member:!!profile||continued?.verified_member===true,
   activity_context:detail,importance,event_objects,
   ...(!instant&&action!=='end'&&endTime===null?{review_interval_s:rules.videoReviewInterval(op.review_interval_s,old?.review_interval_s)}:{}),co_participants:continued?.co_participants||[],camera:clip.camera,room:clip.room,room_id:clip.room_id,observed_ms,
   started_ms:old?.started_ms??observed_ms,ended_ms:instant?endTime??observed_ms:action==='end'?observed_ms:null,evidence,first_evidence:old?.first_evidence||evidence,
   at:new Date(observed_ms).toISOString()};
  const ref=pendingPeople?.mention(op)||(row.member_id?{id:'person:'+row.member_id,member_id:row.member_id,name:row.subject,
   label:text(op.subject,80)||row.subject,display:rules.videoPersonDescription((analysis.sightings||[]).find(sighting=>sighting.member_id===row.member_id)||{subject:op.subject},
    rules.renderVideoPersonText(continued||{},'subject'))}:rules.continuedVideoPersonRef(row,continued,text(op.subject,80)));
  rules.attachVideoPersonText(row,ref,['activity_label','activity_context','subject'],!!ref);
  if(ref){row.subject='[[p:'+(ref.member_id||ref.id)+']]';row.person_refs??={};row.person_refs[ref.member_id||ref.id]??=ref;}
  row.co_participants=rules.videoEventCompanions(op,old?.co_participants,analysis.sightings,row);
  rules.attachVideoObjectText(row);
  if(node.store.value(prefix+id+'/'+row.at+'-'+digest(observationKey).slice(0,16))){routineUpdatesOnly=false;continue;}
  const edge=prefix+id+'/'+row.at+'-'+digest(observationKey).slice(0,16);
  node.store.put(edge,row);
  const associationKeys=[edge];
  pendingPeople?.rememberEvent(op,edge,id,row.co_participants);
  if(action==='end')node.store.put(ended+id,{observed_ms,evidence});
  else if(create&&endTime!==null){
   const time=endTime,at=new Date(time).toISOString();
   const edge=prefix+id+'/'+at+'-'+digest(observationKey).slice(0,16)+'-end';
   associationKeys.push(edge);
   node.store.put(edge,{...row,phase:'end',at,observed_ms:time,ended_ms:time});
   pendingPeople?.rememberEvent(op,edge,id,row.co_participants);
   node.store.put(ended+id,{observed_ms:time,evidence});
  }else if(!instant){
   const key=current+id+'/'+digest(clip.camera).slice(0,16);
   if((node.store.value(key)?.observed_ms??-1)<=observed_ms){node.store.put(key,row);associationKeys.push(key);pendingPeople?.rememberEvent(op,key,id,row.co_participants)}
  }
  if(action!=='end')associationEvents.push({row,keys:associationKeys});
  if(!instant)motionEvents.push({id,closed:action==='end'||create&&endTime!==null,member_id:row.member_id,
   pending_person_id:op.pending_person_id,subject:row.subject,person_changed:rules.replacedVideoPerson(op),
   objects:[...requested,...event_objects.map(item=>item.id)],replaced_objects:op.replaced_object_ids});
  highPriority||=importance==='high';
  routineUpdatesOnly&&=rules.videoUpdateAllowsBackoff(action,importance);
 }
 return {routineUpdatesOnly,highPriority,motionEvents,associationEvents};
}
