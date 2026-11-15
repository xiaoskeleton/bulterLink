import {behaviorEvidence,contextSamples} from './behavior-evidence.mjs';
const dayMs=86400000;
const maxSpan=60*60000;
const boundaries=new Set(['return_home','exit_home','go_to_bed']);
const observedDay=time=>new Date(time+8*3600000).toISOString().slice(0,10);
export const behaviorLabels=Object.freeze({
 return_home:'回家',exit_home:'出门',drink_water:'喝水',drink:'喝饮品',bathroom_visit:'进出卫生间',
 listen_music:'听音乐',go_to_bed:'准备睡觉',leave_bed:'起床',brush_teeth:'刷牙',
 eat_meal:'吃饭',exercise:'运动',study:'学习',watch_tv:'看电视'
});
export function activityLabel(row){
 if(Object.hasOwn(behaviorLabels,row.activity))return behaviorLabels[row.activity];
 return row.activity==='other'&&typeof row.activity_label==='string'?row.activity_label.trim().slice(0,60):'';
}
const activityKey=row=>row.activity==='other'?'other:'+activityLabel(row).toLowerCase():row.activity;
export function habitSequences(rows,seedKeys){
 const starts=rows.filter(r=>r.phase==='start'&&activityLabel(r)&&r.verified_member===true&&r.confidence>=.9)
  .map(r=>({...r,activity:activityKey(r),label:activityLabel(r),time:Date.parse(r.at)})).filter(r=>Number.isFinite(r.time)).sort((a,b)=>a.time-b.time);
 const activities=[];
 for(const r of starts){
  const old=activities.at(-1);
  if(old&&r.activity===old.activity&&r.time-old.time<3*60000)continue;
  activities.push(r);
 }
 const anchorDays=new Map(),patterns=new Map();
 for(const action of activities){
  if(!anchorDays.has(action.activity))anchorDays.set(action.activity,new Set());
  anchorDays.get(action.activity).add(observedDay(action.time));
 }
 function add(actions){
  const types=actions.map(r=>r.activity),elapsed=actions.at(-1).time-actions[0].time;
  if(elapsed>maxSpan||new Set(types).size!==types.length||actions.some((r,i)=>i>0&&r.time<=actions[i-1].time))return;
  const key=types.join('>'),date=observedDay(actions[0].time);
  const pattern=patterns.get(key)||{key,types,steps:actions.map(action=>action.label),days:new Map(),pending:false};
  const seeded=actions.some(r=>seedKeys.has(r.source_key)),old=pattern.days.get(date);
  if(!old||(seeded&&!old.seeded)||seeded===old.seeded&&elapsed<old.elapsed){
   pattern.days.set(date,{date,elapsed,seeded,minutes:Math.round(elapsed/60000),events:actions.map(r=>({ref:r.source_key,at:r.at,room:r.room}))});
  }
  pattern.pending||=seeded;
  patterns.set(key,pattern);
 }
 for(let i=0;i<activities.length;i++){
  for(let j=i+1;j<=i+2&&j<activities.length;j++){
   if(j===i+2&&boundaries.has(activities[i+1].activity))break;
   add([activities[i],activities[j]]);
   if(boundaries.has(activities[j].activity))continue;
   const k=j+1;
   if(k<activities.length)add([activities[i],activities[j],activities[k]]);
   if(j===i+1&&k+1<activities.length&&!boundaries.has(activities[k].activity))add([activities[i],activities[j],activities[k+1]]);
  }
 }
 const eligible=[...patterns.values()].filter(p=>p.pending&&p.days.size>=3&&p.days.size*2>=anchorDays.get(p.types[0]).size);
 return eligible.filter(p=>!eligible.some(other=>other.types.length>p.types.length&&other.types[0]===p.types[0]&&
  [...p.days.keys()].every(day=>other.days.has(day))&&p.types.every((type,i)=>i===0||other.types.indexOf(type)>other.types.indexOf(p.types[i-1]))))
  .sort((a,b)=>b.days.size-a.days.size||b.steps.length-a.steps.length||a.key.localeCompare(b.key)).slice(0,4)
   .map(p=>({steps:p.steps,observed_days:p.days.size,anchor_observed_days:anchorDays.get(p.types[0]).size,
   samples:[...p.days.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3).map(({date,minutes,events})=>({date,minutes,events}))}));
}
export function archiveBehavior(events,eventDb,now=Date.now()){
 const members=new Map();
 for(const e of events){
  if(e.kind!=='life_activity'||!['start','end','context'].includes(e.phase)||!e.person_id||e.verified_member!==true||!(e.confidence>=.9)||!activityLabel(e))continue;
  if(!members.has(e.person_id))members.set(e.person_id,{name:e.person,refs:new Set()});
  members.get(e.person_id).refs.add(e.source_key);
 }
 const from=new Date(now-21*dayMs).toISOString(),sequences=[],observations=[];
 for(const [person_id,person] of [...members].slice(0,8)){
  const rows=eventDb.activityHistory(person_id,from),who={person_id,person:person.name};
  if(sequences.length<4)for(const sequence of habitSequences(rows,person.refs)){
   sequences.push({...who,...sequence});
   if(sequences.length>=4)break;
  }
  if(observations.length<2){
   const evidence=behaviorEvidence(rows,person.refs,activityLabel);
   const context_samples=contextSamples(rows,person.refs,activityLabel);
   if(context_samples.length||Object.values(evidence).some(items=>items.length))observations.push({...who,...evidence,context_samples});
  }
  if(sequences.length>=4&&observations.length>=2)break;
 }
 return {sequences,observations};
}
