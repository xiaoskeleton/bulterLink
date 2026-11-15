package com.xiaoyun.mesh
import com.k2fsa.sherpa.onnx.*
import org.json.*
import java.io.File

/** Data-only TTS audition in an isolated emulator; never selects a household voice. */
class ZipVoiceChecks(val node:MeshNode,val onlyCase:Int=-1){
 fun run():JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"仅允许隔离模拟器试听"}
  node.speech.unloadTts();node.speakers.close();node.speech.loadAsr()
  val root=File(node.app.filesDir,"zipvoice-test")
  fun path(name:String)=File(root,name).also{require(it.exists()){name}}.path
  val config=OfflineTtsConfig().apply{model=OfflineTtsModelConfig().apply{numThreads=2;provider="cpu";zipvoice=OfflineTtsZipVoiceModelConfig().apply{encoder=path("encoder.int8.onnx");decoder=path("decoder.int8.onnx");vocoder=path("vocos_24khz.onnx");tokens=path("tokens.txt");lexicon=path("lexicon.txt");dataDir=path("espeak-ng-data")}}}
  val start=System.nanoTime();val tts=OfflineTts(config=config);val loadMs=(System.nanoTime()-start)/1000000
  val prompts=File(root,"test_wavs/prompt.txt").readLines().filter{it.isNotBlank()}.associate{val p=it.indexOf(' ');it.substring(0,p) to it.substring(p+1)}
  val cases=listOf(Triple("news-female.wav",4,"你好，我是小云。你可以慢慢说，我在听。有需要的时候，随时叫我。"),Triple("news-female-2.wav",4,"你好，我是小云。你可以慢慢说，我在听。有需要的时候，随时叫我。"),Triple("news-female.wav",8,"你好，我是小云。你可以慢慢说，我在听。有需要的时候，随时叫我。"),Triple("news-female.wav",4,"好的。"))
  val results=JSONArray()
  try{for((index,c) in cases.withIndex()){
   if(onlyCase>=0&&index!=onlyCase)continue
   val reference=WaveReader.readWave(path("test_wavs/${c.first}"))
   val generation=GenerationConfig().apply{referenceAudio=reference.samples;referenceSampleRate=reference.sampleRate;referenceText=prompts.getValue(c.first);numSteps=c.second;speed=1f}
   val at=System.nanoTime();val audio=tts.generateWithConfig(c.third,generation);val elapsed=(System.nanoTime()-at)/1000000
   val peak=audio.samples.maxOf{kotlin.math.abs(it)}
   val gain=if(peak>.95f).95f/peak else 1f
   val file=File(node.app.filesDir,"test-results/zipvoice-$index.wav");WaveIO.write(file,FloatArray(audio.samples.size){audio.samples[it]*gain},audio.sampleRate)
   val recognized=node.speech.recognize(PipelineChecks(node).resample(audio.samples,audio.sampleRate))
   val row=JSONObject().put("file",file.name).put("reference",c.first).put("steps",c.second).put("text",c.third).put("recognized",recognized).put("generation_ms",elapsed).put("audio_seconds",audio.samples.size.toDouble()/audio.sampleRate).put("peak",peak.toDouble()).put("wav_gain",gain.toDouble()).put("native_pss_kb",android.os.Debug.getPss())
   results.put(row);File(node.app.filesDir,"test-results/zipvoice-progress.json").writeText(results.toString(2))
  }}finally{tts.release()}
  return JSONObject().put("emulator",true).put("load_ms",loadMs).put("samples",results).put("phone_modified",false).put("played",false)
 }
}
