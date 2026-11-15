import {randomUUID} from 'node:crypto';

const validBox=box=>Array.isArray(box)&&box.length===4&&box.every(x=>Number.isInteger(x)&&x>=0&&x<=999)&&box[2]-box[0]>=60&&box[3]-box[1]>=60;

export const rulePath=(id,stillness)=>`${stillness?'stillness-rules':'rules'}/${id}`;
export const monitorRules=store=>[...new Map([...Object.values(store.prefix('rules/')),
 ...Object.values(store.prefix('stillness-rules/'))].map(rule=>[rule.id,rule])).values()];

export function stillnessPolicy(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('静止追踪配置无效');
 const {seconds,motionBudget}=value;
 if(!Number.isInteger(seconds)||seconds<10||seconds>1800||!Number.isFinite(motionBudget)||motionBudget<.01||motionBudget>10)
  throw Error('静止追踪时长应为10至1800秒，累计变化阈值应为0.01至10');
 return {seconds,motionBudget};
}

export class StillnessWatches {
 active=new Map();
 recent=new Map();
 constructor(onClose=()=>{}){this.onClose=onClose}
 reset(reason='monitoring_stopped'){for(const key of this.active.keys())this.close(key,reason,Date.now());}

 close(key,reason,at){
  const w=this.active.get(key);
  this.active.delete(key);
  if(reason!=='monitoring_stopped')this.recent.set(key,at+60000);
  this.onClose({watch_id:w.id,rule_id:key==='automatic'?undefined:key,event_id:w.eventId,
   status:reason,started_ms:w.started||w.armed,ended_ms:at,samples:w.samples});
 }

 context(){return [...this.active.values()].map(w=>({id:w.id,reason:w.reason,bbox_2d:w.box,event_id:w.eventId,member_id:w.memberId}));}

 expire(at){for(const [key,w] of this.active)if(at-(w.last||w.armed)>8000)this.close(key,'evidence_interrupted',at);}

 resolve(analysis,at){
  const ids=new Set(Array.isArray(analysis.stillness_resolved)?analysis.stillness_resolved:[]);
  const ended=new Set((analysis.event_operations||[]).filter(op=>op.action==='end').map(op=>op.event_id).filter(Boolean));
  for(const [key,w] of this.active)if(ids.has(w.id)||w.eventId&&ended.has(w.eventId))this.close(key,'event_resolved',at);
 }

 arm(analysis,rules,at,pose,review,eventIds=[]){
  if(review?.length)return;
  const request=analysis.stillness_watch;
  if(typeof request?.reason==='string'&&request.reason.trim())
   this.add('automatic',request,request.bbox_2d,request.reason,at,pose,undefined,eventIds.includes(request.event_id)?request.event_id:undefined);
  for(const match of analysis.rule_matches||[]){
   const rule=rules.find(r=>r.id===(match?.rule_id||match?.id));
   if(rule?.stillness&&match.matches===true&&match.confidence>=.92&&match.confidence<=1)
    this.add(rule.id,rule.stillness,match.bbox_2d,rule.condition,at,pose,match.member_id,eventIds.includes(match.event_id)?match.event_id:undefined);
  }
 }

 add(key,policy,box,reason,at,pose,memberId,eventId){
  if(!validBox(box)||this.active.has(key)||this.active.size>=4||at<(this.recent.get(key)||0))return;
  try{policy=stillnessPolicy(policy)}catch{return}
  const bounds=[Math.floor(box[0]*64/1000),Math.floor(box[1]*36/1000),Math.ceil(box[2]*64/1000),Math.ceil(box[3]*36/1000)];
  this.active.set(key,{id:randomUUID(),reason:String(reason).slice(0,240),box,bounds,policy,pose,memberId,eventId,armed:at,last:0,total:0,samples:0});
 }

 sample(time,luma,pose,eventEnded=()=>false){
  const due=[];
  for(const [key,w] of this.active){
   if(time<=w.armed||time-w.last<1000)continue;
   if(w.eventId&&eventEnded(w.eventId)){this.close(key,'event_resolved',time);continue}
   if(w.pose!==pose||time-(w.last||w.armed)>8000){this.close(key,'evidence_interrupted',time);continue}
   if(luma?.length!==2304)continue;
   if(!w.pixels){w.pixels=luma;w.started=time;w.last=time;w.samples=1;continue}
   const [l,t,r,b]=w.bounds;
   let changed=0;
   for(let y=t;y<b;y++)for(let x=l;x<r;x++)if(Math.abs(luma[y*64+x]-w.pixels[y*64+x])>25)changed++;
   w.total+=Math.max(0,changed/((r-l)*(b-t))-.01);
   w.pixels=luma;w.last=time;w.samples++;
   if(w.total>=w.policy.motionBudget){this.close(key,'movement_observed',time);continue}
   if(time-w.started<w.policy.seconds*1000||w.samples<3)continue;
   this.close(key,'review_requested',time);
   due.push({id:w.id,rule_id:key==='automatic'?undefined:key,member_id:w.memberId,event_id:w.eventId,reason:w.reason,
    bbox_2d:w.box,started_ms:w.started,ended_ms:time,samples:w.samples,cumulative_change:Number(w.total.toFixed(4)),threshold:w.policy.motionBudget});
  }
  for(const [key,until] of this.recent)if(time>=until)this.recent.delete(key);
  return due;
 }
}
