import visual from '../../app/src/main/assets/core/visual-gate.js';

export const WINDOW_MAX=15*60*1000;
export const WINDOW_QUIET=30000;
const ROLL=3000;
const BUCKET=3000;

export function chooseWindowFrames(frames,start,end){
 const chosen=[];
 for(let i=0;i<9;i++){
  const low=start+(end-start)*i/9;
  const high=start+(end-start)*(i+1)/9;
  const candidates=frames.filter(frame=>frame.at>=low&&(i===8?frame.at<=high:frame.at<high));
  const peak=Math.max(.03,...candidates.map(frame=>frame.score));
  let best=null;
  for(const frame of candidates){
   const novelty=chosen.length?Math.min(...chosen.map(previous=>
    visual.visualScore(previous.signature,frame.signature,64))):.25;
   const score=.6*frame.score/peak+.4*Math.min(1,novelty/.25);
   const distinct=novelty>=.03;
   if(!best||Number(distinct)>Number(best.distinct)||distinct===best.distinct&&score>best.score)
    best={frame,score,distinct};
  }
  if(best)chosen.push(best.frame);
 }
 return chosen;
}

export class MotionWindow {
 constructor({id,flowId=id,seed,start=seed.at-ROLL,local=false}){
  this.id=id;this.flowId=flowId;this.seed=seed;this.start=start;this.local=local;
  this.lastMotion=seed.at;this.lastSeen=seed.at;this.buckets=new Map();
 }

 static restore(value){
  const result=new MotionWindow(value);
  result.lastMotion=value.lastMotion;
  result.lastSeen=value.lastSeen;
  result.buckets=new Map(value.buckets);
  return result;
 }

 snapshot(){
  return {id:this.id,flowId:this.flowId,seed:this.seed,start:this.start,local:this.local,
   lastMotion:this.lastMotion,lastSeen:this.lastSeen,buckets:[...this.buckets]};
 }

 observe(at,score,threshold){
  if(at<this.lastSeen)return;
  if(this.local&&at-this.lastSeen>3000)this.lastMotion=at;
  this.lastSeen=at;
  if(score>=threshold)this.lastMotion=at;
 }

 sample(frame){
  if(frame.at<this.start||frame.at>this.start+WINDOW_MAX)return false;
  const id=Math.floor((frame.at-this.start)/BUCKET);
  const current=this.buckets.get(id);
  if(current&&current.score>=frame.score)return false;
  this.buckets.set(id,frame);
  return true;
 }

 boundary(now){
  if(now-this.lastSeen>=WINDOW_QUIET&&(!this.local||this.lastSeen<this.lastMotion+WINDOW_QUIET)){
   if(this.local)return {end:this.lastSeen,reason:'no_feed'};
   if(this.lastMotion+WINDOW_QUIET<this.start+WINDOW_MAX)
    return {end:this.lastMotion+WINDOW_QUIET,reason:'no_candidates'};
  }
  if(this.lastSeen>=this.start+WINDOW_MAX)return {end:this.start+WINDOW_MAX,reason:'duration'};
  if(this.local&&this.lastSeen-this.lastMotion>=WINDOW_QUIET)
   return {end:this.lastMotion+WINDOW_QUIET,reason:'quiet'};
  if(!this.local&&now>=this.start+WINDOW_MAX)return {end:this.start+WINDOW_MAX,reason:'duration'};
  return null;
 }

 result(boundary){
  const tiles=chooseWindowFrames([...this.buckets.values()],this.start,boundary.end);
  return {...this.seed,id:this.id,at:tiles.at(-1)?.at??this.seed.at,original:tiles[0]?.original??this.seed.original,
   window:{id:this.id,flow_id:this.flowId,start_ms:this.start,end_ms:boundary.end,reason:boundary.reason},
   tiles:tiles.length?tiles.map(({signature,...frame})=>frame):[{
    id:this.seed.id,at:this.seed.at,original:this.seed.original,score:0
   }]};
 }
}
