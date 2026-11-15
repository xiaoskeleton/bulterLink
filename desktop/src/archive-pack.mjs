import {archiveView,estimateTokens} from './event-tokens.mjs';
// Lossless for the existing bounded excerpts. Only identical scene observations are grouped.
export function archivePack(events){
 const sources=[],people=[],rows=[],sourceMap=new Map(),personMap=new Map(),previous=new Map();
 const index=(map,table,value)=>{const k=JSON.stringify(value);if(!map.has(k)){map.set(k,table.length);table.push(value)}return map.get(k)};
 for(const e of [...events].sort((a,b)=>a.at.localeCompare(b.at)||a.source_key.localeCompare(b.source_key))){
  const v=archiveView(e),s=index(sourceMap,sources,{id:v.device,room:v.room||'',room_id:v.room_id||''}),p=index(personMap,people,{id:v.person_id||'',name:v.person||'未知用户'}),key=s+':'+p+':'+(e.entities||[]).map(x=>x.kind+':'+x.id+':'+x.role).sort().join(','),at=Date.parse(v.at),old=previous.get(key);
  if(v.kind==='scene'&&!v.excerpt_truncated&&old&&old.text===v.text&&old.truncated===!!v.excerpt_truncated&&at-old.at>=0&&at-old.at<=600000){const row=rows[old.row];row[6]={...row[6],count:(row[6]?.count||1)+1,until:v.at,last_ref:v.ref};old.at=at;continue}
  const row=[v.at,v.kind,s,p,v.text,v.ref],metadata={};
  if(v.excerpt_truncated)metadata.excerpt_truncated=true;
  if(e.entities?.length&&['object_interaction','operation','scene','life_activity','life_journey'].includes(v.kind))metadata.entities=e.entities.slice(0,8).map(({kind,id,name,role})=>({kind,id,name,role}));
  if(v.kind==='life_activity')metadata.verified_member=e.verified_member===true&&Boolean(e.person_id);
  if(Object.keys(metadata).length)row[6]=metadata;
  rows.push(row);
  if(v.kind==='scene')previous.set(key,{text:v.text,at,row:rows.length-1,truncated:!!v.excerpt_truncated});
 }
 return{format:'family_archive_v2',sources,people,columns:['at','kind','source_index','person_index','text','ref','metadata'],rows,source_events:events.length};
}

export function addProfileEvidence(packed,events,eventDb,budget){
 const targets=new Map();
 for(const e of events){
  for(const entity of e.entities||[]){
   if(!['person','object','device','room'].includes(entity.kind)||!entity.id)continue;
   targets.set(entity.kind+':'+entity.id,entity);
  }
 }
 const seen=new Set(events.map(e=>e.source_key)),accepted=[];
 const past=[];
 for(const entity of [...targets.values()].slice(0,8)){
  const records=eventDb.query({entities:[{kind:entity.kind,id:entity.id}],from:new Date(Date.now()-21*86400000).toISOString(),limit:36}).records;
  const days=new Map();
  for(const row of records){
   if(seen.has(row.source_key)||!['life_activity','life_journey','object_interaction','scene','operation','resident_note'].includes(row.kind))continue;
   const day=row.day||row.at.slice(0,10);
   if(!days.has(day))days.set(day,[]);
   if(days.get(day).length<2)days.get(day).push(row);
  }
  past.push([...days.values()].flat().slice(0,8));
 }
 for(let i=0;i<8&&accepted.length<32;i++)for(const rows of past){
  const row=rows[i];
  if(!row||seen.has(row.source_key)||accepted.length>=32)continue;
  const excerpt=archiveView(row);
  const compact={...excerpt,text:excerpt.text.slice(0,240),entities:(row.entities||[]).slice(0,8).map(({kind,id})=>({kind,id}))};
  (packed.profile_observations??=[]).push(compact);
  if(estimateTokens(JSON.stringify(packed))>budget){packed.profile_observations.pop();if(!packed.profile_observations.length)delete packed.profile_observations;return accepted}
  accepted.push(row);seen.add(row.source_key);
 }
 return accepted;
}

export function addArchiveBehavior(packed,behavior,budget){
 const groups=[['behavior_sequences',behavior.sequences],['behavior_observations',behavior.observations]];
 // Keep complete candidates with their evidence links, interleaving sequences and contextual observations.
 for(let i=0;i<Math.max(...groups.map(([,items])=>items.length));i++){
  for(const [key,items] of groups){
   if(i>=items.length)continue;
   const accepted=packed[key]??=[];
   accepted.push(items[i]);
   if(estimateTokens(JSON.stringify(packed))>budget)accepted.pop();
   if(!accepted.length)delete packed[key];
  }
 }
 return packed;
}
