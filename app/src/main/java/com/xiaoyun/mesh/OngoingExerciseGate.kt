package com.xiaoyun.mesh

import org.json.JSONObject

/** The visual model determines activity continuity. This gate schedules the next review. */
class OngoingExerciseGate {
 private val reviewIntervals=longArrayOf(12000,24000,48000,60000)
 private var lastAnalyzedEnd=0L
 private var confirmations=0
 private var lastSpikeReview=0L
 @Volatile private var highUntil=0L
 var compactReview=false
  private set

 fun reset(){lastAnalyzedEnd=0;confirmations=0;compactReview=false;highUntil=0;lastSpikeReview=0}

 fun thresholdScale(at:Long)=if(at<highUntil).5 else 1.0

 fun shouldAnalyze(start:Long,end:Long,peak:Double,needsEveryClip:Boolean):Boolean {
  compactReview=false
  if(start<highUntil||needsEveryClip||start-lastAnalyzedEnd>60000){confirmations=0;return true}
  if(confirmations<2)return true
  if(peak>=.10&&(lastSpikeReview==0L||end-lastSpikeReview>=reviewIntervals.first())){
   lastSpikeReview=end;return true
  }
  compactReview=true
  return end-lastAnalyzedEnd>=reviewIntervals[(confirmations-2).coerceAtMost(reviewIntervals.lastIndex)]
 }

 fun inconclusive(end:Long){lastAnalyzedEnd=end}

 fun analyzed(analysis:JSONObject?,end:Long,routineUpdatesOnly:Boolean=false,highPriority:Boolean=false){
  lastAnalyzedEnd=end
  if(highPriority)highUntil=maxOf(highUntil,end+60000)
  val safe=routineUpdatesOnly&&analysis!=null&&
   (analysis.optJSONArray("risks")?.length()?:0)==0&&analysis.optJSONObject("possible_incident")==null&&
   analysis.optJSONObject("deep_analysis")?.optBoolean("needed")!=true
  confirmations=if(safe)(confirmations+1).coerceAtMost(reviewIntervals.size+1) else 0
  if(!safe)lastSpikeReview=0
 }
}
