package com.xiaoyun.mesh
import org.json.*
class ExternalInputChecks(val node:MeshNode){
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val id="emulator-stream-"+java.util.UUID.randomUUID();val before=node.capture.status();val feed=ExternalFeed(node,JSONObject().put("id",id).put("name","模拟器内部生成样本").put("videoUrl","fixture://video").put("audioUrl","fixture://audio").put("transcribe",false).put("analyse",false))
  try{val deadline=System.currentTimeMillis()+10000;while(System.currentTimeMillis()<deadline){feed.tick();if((feed.status().optJSONObject("capture")?.optLong("audio_samples",0)?:0)>80)break;Thread.sleep(100)};val status=feed.status();require(feed.running){status.toString()};require(status.getJSONObject("capture").getLong("video_samples")>10&&status.getJSONObject("capture").getLong("audio_samples")>10){status.toString()};val frames=feed.window(System.currentTimeMillis()-5000,System.currentTimeMillis());require(frames.size in 5..18);require(feed.frame(false).getString("camera")==id);feed.close()
   val segments=node.capture.recordings.list().getJSONArray("segments");val segment=(0 until segments.length()).map{segments.getJSONObject(it)}.first{it.optString("device")==id};val tracks=node.capture.recordings.inspect(segment.getString("file")).getJSONArray("tracks");require((0 until tracks.length()).any{tracks.getJSONObject(it).getString("mime")=="video/avc"});require((0 until tracks.length()).any{tracks.getJSONObject(it).getString("mime")=="audio/mp4a-latm"});return JSONObject().put("passed",true).put("syntheticGeneratedInsideEmulator",true).put("networkUsed",false).put("cameraOrMicrophoneUsedByFixture",false).put("credentialUsed",false).put("sourceIdentityPreserved",true).put("gateFrames",frames.size).put("status",status).put("tracks",tracks).put("local_capture_before",before).put("local_capture_after",node.capture.status())
  }finally{feed.close()}
 }
}
