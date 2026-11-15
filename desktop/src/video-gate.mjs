import {visualScore} from './visual-gate.mjs';

export class ReviewedFrameGate {
 reference=null;
 candidate=null;
 reset(){this.reference=null;this.candidate=null}
 remember(frame){
  if(frame?.luma?.length!==2304||frame.time<=(this.reference?.time||0))return;
  this.reference={time:frame.time,luma:frame.luma};
  this.candidate=null;
  return true;
 }
 score(frame,threshold,mask,{maxSampleGap=1500}={}){
  if(!this.reference||frame.luma?.length!==2304||frame.time<=this.reference.time)return 0;
  const difference=visualScore(this.reference.luma,frame.luma,64,mask);
  if(difference<threshold){this.candidate=null;return 0}
  const candidate=this.candidate;
  if(!candidate||frame.time-candidate.last>maxSampleGap||(maxSampleGap===1500&&frame.score>=threshold)||
    visualScore(candidate.frame.luma,frame.luma,64,mask)>=threshold){
   this.candidate={frame,last:frame.time};
   return 0;
  }
  candidate.last=frame.time;
  return frame.time-candidate.frame.time>=3000?difference:0;
 }
}

// Local-only gate: start at the first changed frame, never periodically submit static footage.
export class VideoClipGate{
 constructor(){this.last=0;this.previous=null;this.reset()}
 reset(){this.frames=[];this.start=0;this.motion=0;this.candidates=[];this.before=null}
 push(frame,cfg={},attention=false){
  const t=frame.time;
  if(t<=this.last)return null;
  if(this.last&&t-this.last>2000)this.reset();
  const previous=this.previous,threshold=cfg.changeThreshold??.02;
  const max=Math.min(4000,Math.max(333,(cfg.clipSeconds??4)*1000));
  this.last=t;this.previous=frame;
  const moving=frame.score>=threshold;
  if(!this.frames.length){
   if(!moving){this.candidates=[];this.before=null;return null}
   if(!this.candidates.length&&previous&&previous.score<threshold&&t-previous.time<=500)this.before=previous;
   this.candidates.push(frame);
   if(this.candidates.length<2)return null;
   this.frames=this.before&&t-this.before.time<=max?[this.before,...this.candidates]:this.candidates;
   this.start=this.frames[0].time;
   this.motion=t;
   this.candidates=[];this.before=null;
   return null;
  }
  const quiet=Math.max(333,(cfg.settleSeconds??1)*1000);
  if(moving)this.motion=t;
  const end=Math.min(t,this.start+max);if(t<=end)this.frames.push(frame);
  if(t-this.start<max&&t-this.motion<quiet)return null;
  const result={frames:this.frames.filter(f=>f.time<=end),start:this.start,end,threshold,endedByQuiet:t-this.motion>=quiet,reason:attention?'attention_visual_change':'visual_change'};
  this.reset();if(t>end&&moving)this.candidates=[frame];
  return result;
 }
}

const reviewIntervals=[12000,24000,48000,60000];

export class OngoingExerciseGate {
 lastAnalyzedEnd=0;
 confirmations=0;
 compactReview=false;
 highUntil=0;
 lastSpikeReview=0;

 reset(){this.lastAnalyzedEnd=0;this.confirmations=0;this.compactReview=false;this.highUntil=0;this.lastSpikeReview=0}

 thresholdScale(at){return at<this.highUntil?.5:1}

 shouldAnalyze(start,end,peak,needsEveryClip){
  this.compactReview=false;
  if(start<this.highUntil||needsEveryClip||start-this.lastAnalyzedEnd>60000){this.confirmations=0;return true}
  if(this.confirmations<2)return true;
  if(peak>=.10&&(!this.lastSpikeReview||end-this.lastSpikeReview>=reviewIntervals[0])){
   this.lastSpikeReview=end;return true;
  }
  this.compactReview=true;
  return end-this.lastAnalyzedEnd>=reviewIntervals[Math.min(this.confirmations-2,reviewIntervals.length-1)];
 }

 inconclusive(end){this.lastAnalyzedEnd=end}

 analyzed(analysis,end,lowUpdatesOnly,highPriority=false){
  this.lastAnalyzedEnd=end;
  if(highPriority)this.highUntil=Math.max(this.highUntil,end+60000);
  const safe=lowUpdatesOnly===true&&!analysis?.risks?.length&&
   !analysis?.possible_incident&&!analysis?.deep_analysis?.needed;
  this.confirmations=safe?Math.min(this.confirmations+1,reviewIntervals.length+1):0;
  if(!safe)this.lastSpikeReview=0;
 }
}
