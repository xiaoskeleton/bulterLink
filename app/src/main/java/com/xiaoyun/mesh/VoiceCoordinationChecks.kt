package com.xiaoyun.mesh

import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

internal class VoiceCoordinationChecks(private val node:MeshNode){
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  node.start()
  val now=System.currentTimeMillis()
  fun offer(input:String,quality:Int,phrase:String,started:Long):JSONObject{
   val hash=java.security.MessageDigest.getInstance("SHA-256").digest(phrase.toByteArray()).joinToString(""){"%02x".format(it)}
   return JSONObject().put("owner",node.id).put("_sender",node.id).put("request_id",UUID.randomUUID().toString())
    .put("input_device",input).put("quality",quality).put("fingerprint",hash).put("normalized",phrase).put("started_ms",started)
  }
  val a=offer("simulated-a",0,"检查书房空气质量",now)
  val b=offer("simulated-b",7,"检查书房空气质量",now+200)
  val c=offer("simulated-c",0,"关闭客厅电视",now+200)
  val first=node.pool.submit<JSONObject>{node.voiceArbiter.offer(a)}
  Thread.sleep(45)
  val second=node.pool.submit<JSONObject>{node.voiceArbiter.offer(b)}
  val distinct=node.pool.submit<JSONObject>{node.voiceArbiter.offer(c)}
  require(!first.get(3,TimeUnit.SECONDS).optBoolean("granted"))
  require(second.get(3,TimeUnit.SECONDS).optBoolean("granted"))
  require(distinct.get(3,TimeUnit.SECONDS).optBoolean("granted"))
  val echo=SpeechEcho()
  echo.addAt("今天下午会下雨",now,4000,source="phone",segment="first",session="turn")
  echo.addAt("记得带伞",now+500,4000,source="phone",segment="second",session="turn")
  echo.finishSegment("phone","first",now+600)
  require(echo.playing(now+650,now+700).map{it.segment}==listOf("second"))
  echo.finishSegment("phone","late",now+1000)
  echo.addAt("这句话提前结束",now+900,4000,source="phone",segment="late")
  require(echo.playing(now+1050,now+1100).none{it.segment=="late"})
  require(echo.matches("这句话提前结束",now+1050,now+1100))
  require(!echo.matches("小云打开净化器",now+1050,now+1100))
  return JSONObject().put("continuation_wins",true).put("same_node_two_mics",true).put("distinct_command_preserved",true).put("ordered_playback",true).put("echo_tail",true)
 }
}
