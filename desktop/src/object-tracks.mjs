import householdAssist from '../../app/src/main/assets/core/household-assist.js';
import {createHash} from 'node:crypto';
import {objectLabel} from './object-identity.mjs';

const prefix = 'scene/object-events/';
const actions = new Set(['pickup','carry_out','carry_in','put_down','drink','use','move']);
const carrying = new Set(['pickup','carry_in','drink','use']);
const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const string = (value, limit=120) => typeof value==='string' ? value.trim().slice(0,limit) : '';
const hash = value => createHash('sha256').update(value).digest('hex').slice(0,24);

export class ObjectTracks {
 constructor(store){ this.store=store; }
 recent(at){
  const events=Object.values(this.store.prefix?.(prefix,96)||{})
   .filter(row=>row.at_ms<=at&&at-row.at_ms<=900000)
   .sort((a,b)=>b.at_ms-a.at_ms||a.id.localeCompare(b.id));
  return [...new Map(events.reverse().map(row=>[row.track_id,row])).values()].sort((a,b)=>b.at_ms-a.at_ms);
 }
 context(camera,at){
  return this.recent(at).filter(row=>row.camera===camera||(row.action==='carry_out'&&at-row.at_ms<=90000))
   .slice(0,8).map(({track_id,name,camera,room,at_ms,action,position,member_id})=>({track_id,name,camera,room,at_ms,action,position,member_id}));
 }
 observe(rows,camera,room,evidence,anchors=new Map(),explicitIdentity=false){
  const at=evidence.to_ms, recent=this.recent(at), used=new Set(), links=new Map();
  for(const [index,row] of rows.slice(0,24).entries()){
   const motion=row?.motion,name=string(row?.name,80),position=string(row?.room_position||row?.position);
   if(row?.kind!=='object'||row.visible!==true||!name||!motion||motion.direct!==true||motion.single_item!==true||
      !actions.has(motion.action)||!(motion.confidence>=.9&&motion.confidence<=1))continue;
   const action=motion.action,member_id=string(motion.member_id,80),from=normalize(motion.from_position);
   const candidates=recent.filter(prior=>{
    const gap=at-prior.at_ms;
    if(gap<=0||objectLabel(prior.name)!==objectLabel(name))return false;
    if(prior.camera!==camera)return action==='carry_in'&&prior.action==='carry_out'&&gap<=90000&&room&&prior.room&&room!==prior.room&&member_id&&member_id===prior.member_id;
    if(carrying.has(prior.action)&&member_id&&member_id===prior.member_id&&gap<=90000&&action!=='carry_in')return true;
    return from&&from===normalize(prior.position)&&['put_down','move'].includes(prior.action)&&['pickup','drink','use','move'].includes(action);
   });
   const claims=rows.filter(item=>item?.motion?.previous_id===motion.previous_id);
   const anchoredTrack=anchors.get(index)?.track_id;
   const anchored=anchoredTrack&&!used.has(anchoredTrack)?
    (recent.find(p=>p.track_id===anchoredTrack)||this.events(anchoredTrack).find(p=>p.at_ms<at)):null;
   const candidate=candidates.length===1?candidates[0]:null;
   const samePosition=from&&from===normalize(candidate?.position);
   const previous=anchored||(!explicitIdentity&&candidate&&!used.has(candidate.track_id)&&
    (claims.length===1&&candidate.track_id===motion.previous_id||
     !motion.previous_id&&samePosition&&candidate.camera===camera)?candidate:null);
   const id=hash(evidence.event_key+':'+index),track_id=previous?.track_id||(anchoredTrack&&!used.has(anchoredTrack)?anchoredTrack:id);
   used.add(track_id);links.set(index,track_id);
   const event={id,track_id,name,camera,room,room_id:evidence.room_id,position,action,member_id,at_ms:at,
    event_key:evidence.event_key,previous_event_key:previous?.event_key,previous_room:previous?.camera!==camera?previous?.room:undefined};
   this.store.put(prefix+track_id+'/'+id,event);
   const originKey='scene/object-origins/'+track_id;
   const origin=evidence.from_ms<at?householdAssist.objectEntry(motion,event,this.store.value?.(originKey)):null;
   if(origin)this.store.put(originKey,origin);
  }
  return links;
 }
 events(id){
  if(!/^[0-9a-f]{24}$/.test(id||''))return [];
  return Object.values(this.store.prefix(prefix+id+'/',24)).sort((a,b)=>b.at_ms-a.at_ms).slice(0,16);
 }
}
