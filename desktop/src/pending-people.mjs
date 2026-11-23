import {randomUUID} from 'node:crypto';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const idleMs=300000, maxTracks=16, maxLinks=240;
const fields=['event_operations','activities'];
const label=row=>String(row?.subject||row?.name||'').trim();

export class PendingPeople{
 constructor(store){this.store=store;this.tracks=new Map();this.timer=null;this.current=[];this.operations=new Map()}
 prune(){
  const now=Date.now();
  for(const [id,track] of this.tracks)if(track.expires<=now)this.tracks.delete(id);
  this.current=this.current.filter(entry=>entry.profile||this.tracks.has(entry.track.id));
  for(const [op,track] of this.operations)if(!this.tracks.has(track.id))this.operations.delete(op);
  clearTimeout(this.timer);
  if(this.tracks.size)this.timer=setTimeout(()=>this.prune(),Math.max(1,Math.min(...[...this.tracks.values()].map(t=>t.expires))-now)).unref();
 }
 context(at,pose){
  this.prune();
  return [...this.tracks.values()].filter(t=>!t.closed&&t.pose===pose&&at>=t.at&&at-t.at<=90000)
   .sort((a,b)=>b.at-a.at).slice(0,8).map(t=>({id:t.id,at_ms:t.at,bbox_2d:t.box,label:t.label}));
 }
 advance(analysis,at,pose,originalLabels=[]){
  this.prune();this.current=[];this.operations.clear();
  const rows=analysis.sightings||[];
  const interrupted=analysis.occupancy==='empty'||analysis.invalid_frame===true||
   ['camera_repositioned','camera_rotated'].includes(analysis.scene_comparison?.type)||analysis.lens_obstruction?.coverage>=.5;
  const plan=rules.pendingPersonPlan([...this.tracks.values()],rows,at,pose,interrupted);
  for(const id of plan.closed){const track=this.tracks.get(id);if(track)track.closed=true}
  for(const {index,id,box} of plan.matches){
   const row=rows[index];
   const profile=row.member_id&&this.store.value('people/'+row.member_id+'/profile');
   let track=this.tracks.get(id);
   if(profile?.kind==='person'&&!['removed','merged'].includes(profile.status)&&track){
    this.resolve(track,profile);this.tracks.delete(id);
    this.current.push({index,track,profile,labels:[originalLabels[index],label(row),track.label]});
   }else if(!row.member_id){
    if(!track){
     if(this.tracks.size>=maxTracks)this.tracks.delete([...this.tracks.values()].sort((a,b)=>a.at-b.at)[0].id);
     track={id:'U'+randomUUID().replaceAll('-','').slice(0,12),links:new Map(),events:new Set()};
     this.tracks.set(track.id,track);
    }
    Object.assign(track,{at,pose,box,label:label(row),expires:Date.now()+idleMs});
    this.current.push({index,track,labels:[originalLabels[index],track.label]});
   }
  }
  for(const field of fields)for(const op of analysis[field]||[]){
   if(!op||typeof op!=='object')continue;
   const hint=op.pending_person_id;delete op.pending_person_id;
   if(op.member_id)continue;
   const same=this.current.filter(entry=>hint?entry.track.id===hint:
    (label(op)&&entry.labels.includes(label(op)))||(op.event_id&&entry.track.events.has(op.event_id)));
   if(same.length!==1)continue;
   const {track,profile}=same[0];
   if(profile){op.member_id=profile.id;op.subject=profile.name}
   else this.operations.set(op,track);
  }
  this.prune();
 }
 rememberObservation(key){
  for(const {index,track,profile} of this.current)if(!profile)this.add(track,key+'#'+index,{key,index});
 }
 rememberEvent(op,key,id){
  const track=this.operations.get(op);
  if(!track)return;
  if(id){track.events.add(id);if(track.events.size>maxLinks)track.events.delete(track.events.values().next().value)}
  this.add(track,key,{key});
 }
 add(track,token,link){
  track.links.set(token,link);
  if(track.links.size>maxLinks)track.links.delete(track.links.keys().next().value);
 }
 resolve(track,profile){
  for(const {key,index} of track.links.values()){
   const original=this.store.value(key);
   if(!original)continue;
   const record=structuredClone(original);
   const row=index===undefined?record:record.analysis?.sightings?.[index];
   if(!row||row.member_id)continue;
   row.member_id=profile.id;
   if(index===undefined){row.subject=profile.name;row.verified_member=true}
   else{row.name=profile.name;row.identity_basis='resolved_pending_track'}
   this.store.put(key,record);
  }
 }
}
