package com.xiaoyun.mesh
import android.content.Context
import android.media.*
import com.k2fsa.sherpa.onnx.*
import java.io.File
import org.json.JSONObject
class LocalSpeech(val context:Context){
 @Volatile var asr:OfflineRecognizer?=null
 @Volatile var synthesizer:OfflineTts?=null
 @Volatile var loadedTtsId=""
 @Volatile var nativeTts:NativeTtsClient?=null
 @Volatile var cloudTts:CloudTts?=null
 var beforeLocalTts:((String,Int,Float,String)->Unit)?=null
 var cloudTrace:((String,ByteArray)->Unit)?=null
 var beforeCloudCall:((JSONObject)->((JSONObject)->Unit))?=null
 var onCloudUsage:((JSONObject)->Unit)?=null
 @Volatile var ttsStage="未加载"
 @Volatile var lastCacheHit=false
 val hasTts:Boolean get()=synthesizer!=null||nativeTts?.available==true||cloudTts!=null
 private var loadedAsrId=""
 private var loadedAsrKind=""
 val usesSenseVoice:Boolean get()=synchronized(asrLock){asr!=null&&loadedAsrKind=="asr-sensevoice"}
 private val asrLock=Any();private val ttsLock=Any()
 val root=File(context.filesDir,"models")
 val prefs=context.getSharedPreferences("private",0)
 fun pack(id:String):Pair<File,JSONObject>{require(id.matches(Regex("[A-Za-z0-9_-]{1,80}")));val dir=File(root,"packs/$id");val manifest=File(dir,"pack.json");require(manifest.isFile){"模型包尚未安装：$id"};return dir to JSONObject(manifest.readText())}
 fun path(dir:File,config:JSONObject,key:String,optional:Boolean=false):String{val value=config.optString(key);if(value.isBlank()&&optional)return "";require(value.isNotBlank());val file=File(dir,value).canonicalFile;require(file.path.startsWith(dir.canonicalPath+File.separator)&&file.exists()){ "模型文件缺失：$key" };return file.path}
 val asrModelId:String get()=if(asr==null)""else loadedAsrId.ifBlank{"sensevoice-builtin"}
 fun hasBuiltinAsr():Boolean{
  val dir=File(root,"sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17")
  return listOf("model.int8.onnx","tokens.txt").all{File(dir,it).let{file->file.isFile&&file.length()>0}}
 }
 fun loadAsr(id:String=""){synchronized(asrLock){
  if(asr!=null&&loadedAsrId==id)return
  var asrKind="asr-sensevoice"
  val c=OfflineRecognizerConfig();c.modelConfig=OfflineModelConfig().apply{
   numThreads=2;provider="cpu"
   if(id.isBlank()){
    val base=File(root,"sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17");require(hasBuiltinAsr()){"SenseVoice 模型文件未下载完整"};tokens=File(base,"tokens.txt").path
    senseVoice=OfflineSenseVoiceModelConfig().apply{model=File(base,"model.int8.onnx").path;language="auto";useInverseTextNormalization=true}
   }else{
    val(dir,m)=pack(id);val kind=m.getString("kind");require(kind in listOf("asr-sensevoice","asr-paraformer"));asrKind=kind;val cfg=m.getJSONObject("config");tokens=path(dir,cfg,"tokens")
    if(kind=="asr-paraformer")paraformer=OfflineParaformerModelConfig().apply{model=path(dir,cfg,"model")}
    else senseVoice=OfflineSenseVoiceModelConfig().apply{model=path(dir,cfg,"model");language="auto";useInverseTextNormalization=true}
   }
  }
  asr?.release();asr=null;asr=OfflineRecognizer(config=c);loadedAsrId=id;loadedAsrKind=asrKind
 }}
 fun loadTts(id:String){synchronized(ttsLock){
  if(hasTts&&loadedTtsId==id)return
  val(dir,m)=pack(id);val kind=m.getString("kind");require(kind in listOf("tts-kokoro","tts-qwen-gguf","tts-cosy-mnn"))
  unloadTts();ttsStage="启动中"
  try{if(kind!="tts-kokoro"){
   if(kind=="tts-qwen-gguf")path(dir,m.getJSONObject("config"),"model")
   val runtime=JSONObject(m.toString()).put("runtime_flow_backend",prefs.getString("ttsFlowBackend","cpu"))
   val client=NativeTtsClient(context){ttsStage=it};nativeTts=client;client.load(dir,runtime)
  }else{val cfg=m.getJSONObject("config");val c=OfflineTtsConfig();c.model=OfflineTtsModelConfig().apply{numThreads=2;provider="cpu";kokoro=OfflineTtsKokoroModelConfig().apply{model=path(dir,cfg,"model");voices=path(dir,cfg,"voices");tokens=path(dir,cfg,"tokens");lexicon=cfg.getJSONArray("lexicons").let{a->(0 until a.length()).joinToString(","){i->path(dir,JSONObject().put("file",a.getString(i)),"file")}};dictDir=path(dir,cfg,"dictDir",true);dataDir=path(dir,cfg,"dataDir",true);lang=cfg.optString("lang","zh")}};val rules=cfg.optJSONArray("ruleFsts");if(rules!=null)c.ruleFsts=(0 until rules.length()).joinToString(","){i->path(dir,JSONObject().put("file",rules.getString(i)),"file")};synthesizer=OfflineTts(config=c)}
  loadedTtsId=id;ttsStage="正常"
  }catch(e:Throwable){unloadTts();ttsStage="异常：${e.message}";throw e}
 }}
 fun activateCloud(){if(cloudTts!=null&&loadedTtsId=="mimo-cloud-tts")return;unloadTts();val c=CloudTts(context,{v->onCloudUsage?.invoke(v)},{body->beforeCloudCall?.invoke(body)?:{_:JSONObject->Unit}},{id,body->cloudTrace?.invoke(id,body)});require(c.configured()){"尚未配置MiMo密钥"};cloudTts=c;loadedTtsId="mimo-cloud-tts";ttsStage="正常";prefs.edit().putString("ttsEngine","mimo").putString("activeTtsPack","").commit()}
 fun load(skipMissingAsr:Boolean=false):JSONObject{val at=System.nanoTime();val activeAsr=prefs.getString("activeAsrPack","").orEmpty();if(!prefs.getBoolean("localReleased."+activeAsr.ifBlank{"sensevoice-builtin"},false)&&
    (!skipMissingAsr||if(activeAsr.isBlank())hasBuiltinAsr() else File(root,"packs/$activeAsr/pack.json").isFile))loadAsr(activeAsr);val desired=prefs.getString("activeTtsPack","")!!;if(prefs.getString("ttsEngine","")=="mimo")activateCloud()else if(desired.isNotBlank()&&!prefs.getBoolean("localReleased.$desired",false)&&File(root,"packs/$desired/pack.json").isFile)loadTts(desired);return JSONObject().put("asr",asr!=null).put("tts",hasTts).put("tts_pack",loadedTtsId).put("load_ms",(System.nanoTime()-at)/1000000)}
 fun recognize(samples:FloatArray,rate:Int=16000):String=synchronized(asrLock){val model=asr?:throw Exception("ASR未加载");val stream=model.createStream();try{stream.acceptWaveform(samples,rate);model.decode(stream);model.getResult(stream).text}finally{stream.release()}}
 fun synthesize(text:String,sid:Int=0,speed:Float=1f,useCache:Boolean=true):com.k2fsa.sherpa.onnx.GeneratedAudio=synchronized(ttsLock){try{
  check(hasTts){"尚未选择本地TTS模型，请在模型管理中安装并激活"}
  val cache=File(context.filesDir,"tts-cache").apply{mkdirs()}
  val key=java.security.MessageDigest.getInstance("SHA-256").digest((loadedTtsId+"|"+prefs.getString("ttsFlowBackend","cpu")+"|$sid|$speed|"+text).toByteArray()).joinToString(""){"%02x".format(it)}
  val file=File(cache,"$key.wav");lastCacheHit=false
  if(useCache&&file.isFile){try{val wave=WaveReader.readWave(file.path);require(wave.samples.isNotEmpty()&&wave.samples.all{it.isFinite()});lastCacheHit=true;file.setLastModified(System.currentTimeMillis());return@synchronized GeneratedAudio(wave.samples,wave.sampleRate)}catch(_:Exception){file.delete()}}
  if(cloudTts==null)beforeLocalTts?.invoke(text,sid,speed,loadedTtsId)
  val audio=if(cloudTts!=null){ttsStage="云端合成中";val a=cloudTts!!.generate(text,sid);ttsStage="正常";a}else if(nativeTts!=null){require(speed==1f){"此手机模型暂不支持语速调整"};nativeTts!!.synthesize(text,sid)}else synthesizer!!.generate(text,sid,speed)
  try{WaveIO.write(file,audio.samples,audio.sampleRate);var bytes=0L;var count=0;for(f in cache.listFiles().orEmpty().sortedByDescending{it.lastModified()}){bytes+=f.length();count++;if(bytes>32*1024*1024||count>128)f.delete()}}catch(_:Exception){}
  audio
 }catch(e:Throwable){ttsStage="异常：${e.message}";throw e}}
 var onCaption:((String,Long)->Unit)?=null
 var outputEnabled:()->Boolean={true}
 private val speechEpoch=java.util.concurrent.atomic.AtomicInteger()
 fun cancelSpeech(){speechEpoch.incrementAndGet();cloudTts?.close()}
 fun chime(){val rate=24000;val samples=FloatArray((rate*.15).toInt()){i->val t=i.toDouble()/rate;val attack=minOf(1.0,t/.004);(attack*kotlin.math.exp(-t*27)*(.16*kotlin.math.sin(2*Math.PI*1568*t)+.045*kotlin.math.sin(2*Math.PI*3136*t))).toFloat()};play(samples,rate)}
 data class PreparedSpeech(val audio:GeneratedAudio,val generationMs:Long,val cached:Boolean,val speedApplied:Boolean=true)
 var onSegment:((String,Long,String,String)->Unit)?=null
 var onSegmentEnd:((String)->Unit)?=null
 var onPlayback:((Boolean,Int)->Unit)?=null
 fun speak(text:String,sid:Int=0,speed:Float=1f,session:String=""):JSONObject{
  val ticket=speechEpoch.incrementAndGet();val playbackId=java.util.UUID.randomUUID().toString();val started=System.currentTimeMillis();val parts=text.split(Regex("(?<=[，。！？!?；;,])")).filter{it.isNotBlank()}.flatMap{it.chunked(36)};val metrics=org.json.JSONArray();var firstAudio=0L
  fun prepare(part:String):java.util.concurrent.FutureTask<PreparedSpeech>{val task=java.util.concurrent.FutureTask{val at=System.currentTimeMillis();val owner=MeshService.node;if(owner!=null){val response=owner.route("tts",JSONObject().put("text",part));val bytes=android.util.Base64.decode(response.getString("samples"),android.util.Base64.DEFAULT);val buffer=java.nio.ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN);val audio=GeneratedAudio(FloatArray(bytes.size/4){buffer.float},response.getInt("rate"));PreparedSpeech(audio,System.currentTimeMillis()-at,response.optBoolean("cache_hit"),response.optBoolean("speed_applied",true))}else{val audio=synthesize(part,sid,speed);PreparedSpeech(audio,System.currentTimeMillis()-at,lastCacheHit,loadedTtsId!="mimo-cloud-tts")}};Thread(task,"speech-prepare").apply{isDaemon=true;start()};return task}
  if(parts.isEmpty())return JSONObject().put("segments",metrics)
  var pending=prepare(parts[0])
  try{for(index in parts.indices){if(ticket!=speechEpoch.get())break;val ready=pending.get();if(ticket!=speechEpoch.get())break;if(index+1<parts.size)pending=prepare(parts[index+1]);val audio=ready.audio;val playbackSpeed=if(!ready.speedApplied)speed.coerceIn(.5f,2f)else 1f;val duration=(audio.samples.size*1000L/audio.sampleRate/playbackSpeed).toLong();if(firstAudio==0L){firstAudio=System.currentTimeMillis()-started;onPlayback?.invoke(true,ticket)};val segment="$playbackId:$index";onSegment?.invoke(parts[index],duration,segment,session);val playAt=System.currentTimeMillis();try{onCaption?.invoke(parts[index],duration);play(audio.samples,audio.sampleRate,playbackSpeed){ticket==speechEpoch.get()}}finally{onSegmentEnd?.invoke(segment)};metrics.put(JSONObject().put("generation_ms",ready.generationMs).put("audio_ms",duration).put("playback_ms",System.currentTimeMillis()-playAt).put("cache_hit",ready.cached))}}
  finally{onPlayback?.invoke(false,ticket);if(ticket!=speechEpoch.get())pending.cancel(true)}
  return JSONObject().put("first_audio_ms",firstAudio).put("elapsed_ms",System.currentTimeMillis()-started).put("segments",metrics)
 }
 fun play(samples:FloatArray,rate:Int,playbackSpeed:Float=1f,keepPlaying:()->Boolean={true}){if(!outputEnabled())return;val pcm=ShortArray(samples.size){(samples[it].coerceIn(-1f,1f)*32767).toInt().toShort()};val track=AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()).setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()).setBufferSizeInBytes(maxOf(pcm.size*2,4096)).setTransferMode(AudioTrack.MODE_STATIC).build();try{track.write(pcm,0,pcm.size);if(playbackSpeed!=1f)track.playbackParams=android.media.PlaybackParams().setSpeed(playbackSpeed).setPitch(1f);track.play();val until=System.currentTimeMillis()+(pcm.size*1000L/rate/playbackSpeed).toLong()+200;while(System.currentTimeMillis()<until&&outputEnabled()&&keepPlaying()&&!Thread.currentThread().isInterrupted)Thread.sleep(25)}finally{track.stop();track.release()}}
 fun test():JSONObject{val r=load();val at=System.nanoTime();val audio=synthesize("你好小云，今天天气怎么样。");val ttsMs=(System.nanoTime()-at)/1000000;WaveIO.write(File(context.filesDir,"test-results/speech-sample.wav"),audio.samples,audio.sampleRate);val samples=FloatArray((audio.samples.size*16000L/audio.sampleRate).toInt()){audio.samples[(it.toLong()*audio.sampleRate/16000).toInt().coerceAtMost(audio.samples.size-1)]};val start=System.nanoTime();return r.put("recognized",recognize(samples)).put("tts_ms",ttsMs).put("asr_ms",(System.nanoTime()-start)/1000000).put("audio_seconds",audio.samples.size.toDouble()/audio.sampleRate).put("played",false).put("native_pss_kb",android.os.Debug.getPss())}
 fun unloadTts(){cloudTts?.close();cloudTts=null;nativeTts?.close();nativeTts=null;synchronized(ttsLock){synthesizer?.release();synthesizer=null;loadedTtsId="";ttsStage="未加载"}}
 fun unloadAsr(){synchronized(asrLock){asr?.release();asr=null;loadedAsrId="";loadedAsrKind=""}}
 fun close(){cancelSpeech();cloudTts?.close();nativeTts?.close();unloadAsr();unloadTts()}
}
