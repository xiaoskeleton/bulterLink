package com.xiaoyun.mesh
import org.json.*
import java.io.File
import java.nio.*
import java.util.concurrent.Executors

/** Isolated emulator acceptance. Natural public recordings, generated samples, no real household controls. */
class PipelineChecks(val node:MeshNode){
 fun audio(language:String):FloatArray{val bytes=File(node.app.filesDir,"public-$language.pcm").readBytes();val b=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);return FloatArray(bytes.size/2){b.short/32768f}}
 fun resample(samples:FloatArray,rate:Int):FloatArray=FloatArray((samples.size*16000L/rate).toInt()){val p=it.toDouble()*rate/16000;val i=p.toInt().coerceAtMost(samples.size-1);val f=(p-i).toFloat();samples[i]*(1-f)+samples[minOf(i+1,samples.size-1)]*f}
 fun run():JSONObject{
 require(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"此套件仅在隔离模拟器中运行"}
 node.speech.load();node.speakers.load();val zh=audio("zh");val en=audio("en");val asr=JSONArray()
 for(lang in listOf("zh","yue","en")){val a=audio(lang);val at=System.nanoTime();asr.put(JSONObject().put("language",lang).put("text",node.speech.recognize(a)).put("elapsed_ms",(System.nanoTime()-at)/1000000).put("audio_seconds",a.size/16000.0))}
 val speech=JSONArray();val line="你好，我是小云。你可以慢慢说，我在听。有需要的时候，随时叫我。"
 for(voice in listOf(3,10,17,40)){val at=System.nanoTime();val generated=node.speech.synthesize(line,voice);val elapsed=(System.nanoTime()-at)/1000000;val file=File(node.app.filesDir,"test-results/kokoro-voice-$voice.wav");WaveIO.write(file,generated.samples,generated.sampleRate);val recognized=node.speech.recognize(resample(generated.samples,generated.sampleRate));val peak=generated.samples.maxOf{kotlin.math.abs(it)};speech.put(JSONObject().put("voice",voice).put("text",line).put("recognized",recognized).put("generation_ms",elapsed).put("seconds",generated.samples.size.toDouble()/generated.sampleRate).put("peak",peak.toDouble()).put("file",file.name).put("played",false))}
 val a="fixture-natural-speaker-a";val b="fixture-natural-speaker-b"
 for((id,name)in listOf(a to "公开测试发言人甲",b to "公开测试发言人乙"))node.route("member.create",JSONObject().put("memberId",id).put("name",name).put("details","隔离模拟器的公开音频测试身份，不是真实家庭成员"))
 node.speakers.enroll(a,"公开测试发言人甲",zh.copyOfRange(0,52800),"fixture-public-zh")
 node.speakers.enroll(b,"公开测试发言人乙",en.copyOfRange(0,52800),"fixture-public-en")
 val heldout=JSONArray();for((id,original)in listOf(a to zh,b to en)){val part=original.copyOfRange(52800,original.size);val result=node.speakers.identify(node.speakers.embedding(part));heldout.put(JSONObject().put("expected",id).put("identified",result).put("correct",result.optString("member_id")==id).put("enrollment_seconds",3.3).put("heldout_seconds",part.size/16000.0))}
 val mixed=zh+FloatArray(19200)+en+FloatArray(19200)+zh;val at=System.nanoTime();val diarized=node.speakers.transcribe(mixed);val diarizationMs=(System.nanoTime()-at)/1000000
 val unknownAudio=node.speech.synthesize("这是一个没有录入声纹的测试声音。",40);val unknown=node.speakers.identify(node.speakers.embedding(resample(unknownAudio.samples,unknownAudio.sampleRate)))
 val workers=Executors.newFixedThreadPool(3);val start=System.nanoTime();val jobs=listOf(workers.submit<String>{node.speech.recognize(zh)},workers.submit<String>{node.speech.synthesize("这是并行运行的语音模型测试。",3).samples.size.toString()},workers.submit<String>{node.speakers.identify(node.speakers.embedding(en)).optString("member_id")});val concurrent=JSONArray();try{for(job in jobs)concurrent.put(job.get())}finally{workers.shutdown()}
 return JSONObject().put("emulator",true).put("tts_pack",node.speech.loadedTtsId).put("public_asr",asr).put("tts_samples",speech).put("speaker_heldout",heldout).put("unregistered_voice",unknown).put("diarization",diarized).put("diarization_ms",diarizationMs).put("concurrent_ms",(System.nanoTime()-start)/1000000).put("concurrent_results",concurrent).put("native_pss_kb",android.os.Debug.getPss()).put("physical_controls",0).put("cross_microphone_tested",false)
 }
}
