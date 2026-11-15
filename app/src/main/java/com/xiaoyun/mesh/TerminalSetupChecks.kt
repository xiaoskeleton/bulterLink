package com.xiaoyun.mesh
import org.json.*
class TerminalSetupChecks(val node:MeshNode){fun run(phase:String):JSONObject{
 require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
 if(phase=="restart"){require(!node.terminals.captureDesired().getBoolean("audio")&&!node.capture.enabled()&&!node.prefs.getBoolean("microphoneDesired",true)&&!node.microphone.running&&!node.capture.running);return JSONObject().put("passed",true).put("audio_video_off_survive_restart",true)}
 node.prefs.edit().putBoolean("familySetupComplete",false).remove("modelKey").putStringSet("members",setOf(node.id)).commit();require(node.onboarding.required())
 require(runCatching{node.onboarding.finish(JSONObject().put("mode","join").put("name","测试终端").put("invitation","bad"))}.isFailure)
 node.onboarding.finish(JSONObject().put("mode","create").put("name","测试终端").put("familyName","模拟家庭"));require(!node.onboarding.required());require(node.prefs.getString("familySetupStep","")=="room")
 val a=VoiceSimilarity.normalize("小云，帮我关闭空气净化器");val b=VoiceSimilarity.normalize("小云关闭空气进化器");require(VoiceSimilarity.matches(a,b,.84));require(!VoiceSimilarity.matches(a,VoiceSimilarity.normalize("打开空气净化器"),.84));require(!VoiceSimilarity.matches(a,VoiceSimilarity.normalize("不要关闭空气净化器"),.84))
 val other="synthetic-speaker-device";node.prefs.edit().putStringSet("members",setOf(node.id,other)).commit();val time=System.currentTimeMillis()
 fun vote(text:String,owner:String,at:Long):JSONObject{val hash=java.security.MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString(""){"%02x".format(it)};return node.voiceArbiter.vote(JSONObject().put("fingerprint",hash).put("normalized",text).put("owner",owner).put("request_id",java.util.UUID.randomUUID().toString()).put("started_ms",at))}
 require(vote(a,node.id,time).getBoolean("granted"));require(!vote(b,other,time+400).getBoolean("granted"));require(vote(a,node.id,time+800).getBoolean("granted"));require(vote(b,other,time+10000).getBoolean("granted"))
 node.prefs.edit().putString("familySetupStep","done").putStringSet("members",setOf(node.id)).commit();node.terminals.capture(JSONObject().put("device",node.id).put("audio",false).put("video",false));require(!node.capture.enabled()&&!node.terminals.captureDesired().getBoolean("audio"))
 return JSONObject().put("passed",true).put("create_join_validation",true).put("similar_voice_dedup",true).put("opposite_actions_preserved",true).put("off_state_persisted",true).put("paid_calls",0)
}}
