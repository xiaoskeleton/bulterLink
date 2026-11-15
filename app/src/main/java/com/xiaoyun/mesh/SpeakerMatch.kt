package com.xiaoyun.mesh
import org.json.JSONObject
object SpeakerMatch{
 fun threshold(config:JSONObject?):Double=(config?.optDouble("speakerMatchThreshold",.60)?:.60).takeIf{it.isFinite()&&it in .5.. .9}?:.60
 fun accepts(score:Double,runner:Double?,threshold:Double)=score>=threshold&&(runner==null||score-runner>=.05)
 fun suggests(score:Double,runner:Double?,support:Int,seconds:Double=0.0)=runner!=null&&((score>=.34&&score-runner>=.18&&support>=2)||(score>=.38&&score-runner>=.24)||(seconds>=1.5&&score>=.36&&score-runner>=.14))
 fun displayName(speaker:JSONObject?):String{
  val candidate=speaker?.optString("candidate_name").orEmpty()
  if(speaker?.optString("member_id").isNullOrBlank()&&candidate.isNotBlank())return "疑似$candidate"
  return speaker?.optString("name").orEmpty().ifBlank{"未知用户"}
 }
 fun checks():JSONObject{require(threshold(null)==.60);require(accepts(.62,null,.60));require(!accepts(.59,null,.60));require(!accepts(.64,.62,.60));require(!accepts(.62,null,.65));return JSONObject().put("default_threshold",.60).put("close_candidates_rejected",true).put("below_threshold_rejected",true)}
}
