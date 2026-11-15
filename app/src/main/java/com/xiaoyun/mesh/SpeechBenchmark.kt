package com.xiaoyun.mesh
import org.json.*
import java.io.File
import java.nio.*
class SpeechBenchmark(val node:MeshNode){
 fun run():JSONObject{node.speech.load();val out=JSONObject();for(lang in listOf("zh","yue","en")){val raw=File(node.app.filesDir,"public-$lang.pcm").readBytes();val b=ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);val samples=FloatArray(raw.size/2){b.short/32768f};val at=System.nanoTime();out.put(lang,JSONObject().put("text",node.speech.recognize(samples)).put("seconds",samples.size/16000.0).put("elapsed_ms",(System.nanoTime()-at)/1000000))};val voices=JSONArray();for(id in listOf(0,10,30,66,100,140)){val at=System.nanoTime();val a=node.speech.synthesize("小云，打开空气净化器。",id);val samples=FloatArray((a.samples.size*16000L/a.sampleRate).toInt()){a.samples[(it.toLong()*a.sampleRate/16000).toInt().coerceAtMost(a.samples.size-1)]};val text=node.speech.recognize(samples);voices.put(JSONObject().put("voice",id).put("recognized",text).put("elapsed_ms",(System.nanoTime()-at)/1000000));WaveIO.write(File(node.app.filesDir,"test-results/voice-$id.wav"),a.samples,a.sampleRate)};return out.put("synthetic_tts_roundtrip",voices).put("played",false)}
}
