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

export {default as VideoClipGate} from '../../app/src/main/assets/core/video-clip-gate.js';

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
