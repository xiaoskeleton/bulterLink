const zoneMs=8*3600000,minuteMs=60000;
const local=time=>new Date(time+zoneMs);
const day=time=>local(time).toISOString().slice(0,10);
const minute=time=>local(time).getUTCHours()*60+local(time).getUTCMinutes();
const hhmm=value=>[Math.floor((value%1440)/60),value%60].map(n=>String(n).padStart(2,'0')).join(':');
const ref=r=>({ref:r.source_key,at:r.at,room:r.room});
const anySeed=(rows,seed)=>rows.some(row=>seed.has(row.source_key));
function representative(rows){
 const byDay=new Map();
 for(const row of rows)byDay.set(day(row.time),row);
 return [...byDay.values()].sort((a,b)=>b.time-a.time).slice(0,3).map(ref);
}
export function contextSamples(rows,seed,label){
 const valid=rows.filter(row=>row.verified_member===true&&row.confidence>=.9&&label(row))
  .map(row=>({...row,time:Date.parse(row.at),label:label(row),partners:Array.isArray(row.co_participants)?row.co_participants.slice(0,4):[]}))
  .filter(row=>Number.isFinite(row.time));
 const current=valid.filter(row=>seed.has(row.source_key));
 const labels=new Set(current.map(row=>row.label)),partners=new Set(current.flatMap(row=>row.partners.map(p=>p.member_id)));
 const relevant=row=>Number(labels.has(row.label))+Number(row.partners.some(p=>partners.has(p.member_id)));
 const distinct=new Set(),groups=new Map(),out=[];
 for(const row of valid.filter(r=>r.activity_context||r.partners.length)
  .sort((a,b)=>Number(seed.has(b.source_key))-Number(seed.has(a.source_key))||relevant(b)-relevant(a)||b.time-a.time)){
  const group=JSON.stringify([day(row.time),row.label,row.partners.map(p=>p.member_id).sort()]);
  const signature=JSON.stringify([group,row.room,row.activity_context||'']);
  if(distinct.has(signature))continue;
  distinct.add(signature);
  if(!groups.has(group))groups.set(group,[]);
  groups.get(group).push({...ref(row),activity:row.label,phase:row.phase,context:row.activity_context||'',co_participants:row.partners});
 }
 // Give observations from different dates and groups space before including same-day variants.
 for(let round=0;out.length<6;round++){
  const before=out.length;
  for(const samples of groups.values()){
   if(samples[round])out.push(samples[round]);
   if(out.length===6)break;
  }
  if(out.length===before)break;
 }
 return out;
}
export function behaviorEvidence(rows,seed,label){
 const valid=rows.filter(row=>row.verified_member===true&&row.confidence>=.9&&label(row))
  .map(row=>({...row,time:Date.parse(row.at),label:label(row)})).filter(row=>Number.isFinite(row.time)).sort((a,b)=>a.time-b.time);
 const starts=valid.filter(row=>row.phase==='start'),ends=new Map(valid.filter(row=>row.phase==='end'&&row.activity_id).map(row=>[row.activity_id,row]));
 const observedDays=new Set(starts.map(row=>day(row.time))).size;
 const groups=new Map(),intervals=[];
 for(const row of starts){
  const group=groups.get(row.label)||[];
  if(group.length&&row.time-group.at(-1).time<3*minuteMs)continue;
  group.push(row);groups.set(row.label,group);
  const end=ends.get(row.activity_id);
  if(end?.label===row.label&&end.time>row.time&&end.time-row.time<=4*3600000)intervals.push({start:row,end});
 }
 const frequency=[],timing=[];
 for(const [activity,group] of groups){
  if(!anySeed(group,seed))continue;
  const days=new Set(group.map(row=>day(row.time))).size;
  if(days<3)continue;
  frequency.push({activity,observed_days:days,person_observed_days:observedDays,observed_episodes:group.length,samples:representative(group)});
  const sorted=group.map(row=>({row,minute:minute(row.time)})).sort((a,b)=>a.minute-b.minute);
  const ring=[...sorted,...sorted.map(x=>({...x,minute:x.minute+1440}))];
  let best;
  for(let i=0;i<sorted.length;i++){
   const rows=[],start=ring[i].minute;
   let end=start;
   for(let j=i;j<i+sorted.length&&ring[j].minute-start<=90;j++){rows.push(ring[j].row);end=ring[j].minute}
   const count=new Set(rows.map(row=>day(row.time))).size;
   if(!best||count>best.count||count===best.count&&end-start<best.end-best.start)best={count,start,end,rows};
  }
  if(best.count>=3&&best.count/days>=.6)timing.push({activity,window_local:[hhmm(best.start),hhmm(best.end)],wraps_midnight:best.end>=1440,observed_days:best.count,activity_observed_days:days,samples:representative(best.rows)});
 }
 const pairs=new Map();
 for(let i=0;i<intervals.length;i++)for(let j=i+1;j<intervals.length;j++){
  const a=intervals[i],b=intervals[j];
  if(b.start.time>=a.end.time)break;
  if(a.start.label===b.start.label||Math.min(a.end.time,b.end.time)-b.start.time<20000)continue;
  const activities=[a.start.label,b.start.label].sort(),key=JSON.stringify(activities),date=day(b.start.time);
  const pair=pairs.get(key)||{activities,days:new Map(),pending:false};
  const evidence=[a.start,a.end,b.start,b.end];
  const seeded=anySeed(evidence,seed);
  if(!pair.days.has(date)||seeded)pair.days.set(date,{date,events:evidence.map(ref)});
  pair.pending||=seeded;
  pairs.set(key,pair);
 }
 const overlap=[...pairs.values()].filter(p=>p.pending&&p.days.size>=3).map(p=>({activities:p.activities,observed_days:p.days.size,
  samples:[...p.days.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3)}));
 const top=items=>items.sort((a,b)=>b.observed_days-a.observed_days).slice(0,2);
 return {frequency:top(frequency),timing:top(timing),overlap:top(overlap)};
}
