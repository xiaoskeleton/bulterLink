package com.xiaoyun.mesh
import org.json.JSONObject
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/** Auditions return immediately; even a slow local model does not block the control page. */
class TtsTrials(val node:MeshNode){
 private val busy=AtomicBoolean(false)
 @Volatile private var latest="{}"
 fun status()=JSONObject(latest)
 fun begin(b:JSONObject):JSONObject{
  val text=b.optString("text","你好，我是小云。你可以慢慢说，我在听。有需要的时候，随时叫我。")
  require(text.length in 1..200)
  require(busy.compareAndSet(false,true)){"上一条试听仍在生成，可停止模型后重试"}
  val job=java.time.Instant.now().toString().replace(':','-')
  latest=JSONObject().put("id",job).put("status","合成中").put("model",node.speech.loadedTtsId).put("started_at",System.currentTimeMillis()).toString()
  node.pool.submit{val at=System.nanoTime();try{
   val c=node.store.get("config/tts")?.optJSONObject("value")?:JSONObject()
   val audio=node.speech.synthesize(text,b.optInt("voice",c.optInt("speaker",0)),1f,useCache=false)
   val ms=(System.nanoTime()-at)/1000000
   val file=File(node.app.filesDir,"tts-trials/$job.wav");WaveIO.write(file,audio.samples,audio.sampleRate)
   latest=status().put("status","播放中").put("generation_ms",ms).put("seconds",audio.samples.size.toDouble()/audio.sampleRate).put("file",file.name).toString()
   if(b.optBoolean("play",true)){node.speech.onCaption?.invoke(text,audio.samples.size*1000L/audio.sampleRate);node.speech.play(audio.samples,audio.sampleRate)}
   latest=status().put("status","完成").put("played",b.optBoolean("play",true)).toString()
  }catch(e:Throwable){latest=status().put("status","异常").put("error",e.message?:e.javaClass.simpleName).toString()}finally{busy.set(false);node.record("tts_trial",status());node.publish(JSONObject().put("type","changed").put("key","tts_trial"))}}
  return status()
 }
}
