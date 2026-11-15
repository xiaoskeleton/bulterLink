package com.xiaoyun.mesh
import org.json.JSONObject
import java.util.concurrent.TimeUnit
class VoiceTest(val node:MeshNode){
 @Volatile var until=0L
 fun configure(b:JSONObject):JSONObject{
  if(!b.optBoolean("enabled",true)){until=0;node.route("microphone.stop",JSONObject());return JSONObject().put("testing",false)}
  val seconds=b.optInt("seconds",300);require(seconds in 30..1800)
  node.route("microphone.start",JSONObject().put("testing",true));node.prefs.edit().putBoolean("microphoneDesired",false).apply()
  until=System.currentTimeMillis()+seconds*1000L;val expected=until
  node.scheduler.schedule({if(until==expected){until=0;node.route("microphone.stop",JSONObject());node.record("voice_test_finished",JSONObject().put("test",true))}},seconds.toLong(),TimeUnit.SECONDS)
  node.record("voice_test_started",JSONObject().put("test",true).put("until",until));return JSONObject().put("testing",true).put("until",until).put("input_device_id",node.id)
 }
}
