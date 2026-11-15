package com.xiaoyun.mesh
import android.content.Context
import com.k2fsa.sherpa.onnx.GeneratedAudio
import com.k2fsa.sherpa.onnx.WaveReader
import org.json.*
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** Only the requested reply text leaves the phone; ASR and voiceprints remain local. */
class CloudTts(val context:Context,val onUsage:((JSONObject)->Unit)?=null,val beforeCall:((JSONObject)->((JSONObject)->Unit))?=null,val trace:((String,ByteArray)->Unit)?=null):AutoCloseable{
 companion object{val voices=listOf("茉莉","冰糖","苏打","白桦","mimo_default","Mia","Chloe","Milo","Dean")}
 private val prefs=context.getSharedPreferences("private",0)
 @Volatile private var connection:HttpURLConnection?=null
 fun configured()=!prefs.getString("modelKey","").isNullOrBlank()
 fun generate(text:String,voice:Int):GeneratedAudio{
  require(text.length in 1..600&&voice in voices.indices)
  val key=prefs.getString("modelKey","")!!;require(key.isNotBlank()){"尚未配置MiMo密钥"}
  val body=JSONObject().put("model","mimo-v2.5-tts").put("stream",false).put("messages",JSONArray().put(JSONObject().put("role","user").put("content","像朋友聊天，语气温柔自然、亲切放松，停顿自然，不要播音腔。" )).put(JSONObject().put("role","assistant").put("content",text))).put("audio",JSONObject().put("format","wav").put("voice",voices[voice]))
  val settle=beforeCall?.invoke(body)
  val conn=URL("https://api.xiaomimimo.com/v1/chat/completions").openConnection() as HttpURLConnection
  connection=conn;conn.requestMethod="POST";conn.doOutput=true;conn.connectTimeout=15000;conn.readTimeout=0;conn.setRequestProperty("Content-Type","application/json");conn.setRequestProperty("api-key",key)
  val callId=java.util.UUID.randomUUID().toString()
  val wireBody=body.toString().toByteArray(Charsets.UTF_8)
  trace?.invoke(callId,wireBody)
  try{conn.outputStream.use{it.write(wireBody)};val code=conn.responseCode;require(code in 200..299){"MiMo语音接口异常：HTTP $code"};val bytes=conn.inputStream.use{it.readBytes()};require(bytes.size<=12*1024*1024){"云端语音响应过大"};val response=JSONObject(String(bytes,Charsets.UTF_8));settle?.invoke(response.optJSONObject("usage")?:JSONObject());onUsage?.invoke(JSONObject().put("call_id",callId).put("model","mimo-v2.5-tts").put("stage","tts").put("capability","tts").put("status","ok").put("usage",response.optJSONObject("usage")?:JSONObject()));val encoded=response.getJSONArray("choices").getJSONObject(0).getJSONObject("message").getJSONObject("audio").getString("data");val wav=android.util.Base64.decode(encoded,android.util.Base64.DEFAULT);require(wav.size in 45..8000000){"云端未返回有效语音"};val file=File(context.cacheDir,"cloud-tts-${java.util.UUID.randomUUID()}.wav");try{file.writeBytes(wav);val audio=WaveReader.readWave(file.path);require(audio.samples.isNotEmpty()&&audio.samples.all{it.isFinite()}){"云端音频无效"};return GeneratedAudio(audio.samples,audio.sampleRate)}finally{file.delete()}
  }finally{connection=null;conn.disconnect()}
 }
 override fun close(){connection?.disconnect();connection=null}
}
