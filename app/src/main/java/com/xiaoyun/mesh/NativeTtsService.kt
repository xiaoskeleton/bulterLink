package com.xiaoyun.mesh
import android.app.Service
import android.content.Intent
import android.os.*
import com.qwen.tts.studio.engine.QwenEngine
import com.cosyvoice.app.*
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.io.File
import java.util.UUID

class NativeTtsService:Service(){
 private val worker=HandlerThread("native-tts-work").apply{start()}
 private val work=Handler(worker.looper)
 private var qwen:QwenEngine?=null
 private var cosy:CosyVoiceStore?=null
 private var spec=JSONObject()
 private val messenger=Messenger(object:Handler(Looper.getMainLooper()){
  override fun handleMessage(message:Message){val reply=message.replyTo?:return;val id=message.arg1;val data=Bundle(message.data)
   fun send(result:Bundle){try{reply.send(Message.obtain(null,1,id,0).apply{this.data=result})}catch(_:Exception){}}
   if(data.getString("op")=="hello"){send(Bundle().apply{putInt("pid",android.os.Process.myPid())});return}
   work.post{try{val out=execute(data){text->try{reply.send(Message.obtain(null,2,id,0).apply{this.data=Bundle().apply{putString("stage",text)}})}catch(_:Exception){}};send(out)}catch(e:Throwable){send(Bundle().apply{putString("error",e.message?:e.javaClass.simpleName)})}}
  }
 })
 override fun onBind(intent:Intent):IBinder=messenger.binder
 private fun execute(b:Bundle,stage:(String)->Unit):Bundle=when(b.getString("op")){
  "load"->{val dir=File(b.getString("directory")!!).canonicalFile;require(dir.path.startsWith(File(filesDir,"models/packs").canonicalPath+File.separator));spec=JSONObject(b.getString("manifest")!!);stage("启动中")
   when(spec.getString("kind")){
    "tts-qwen-gguf"->{val config=spec.getJSONObject("config");val engine=QwenEngine();qwen=engine;engine.setBackendPreference(QwenEngine.BACKEND_CPU);engine.setCpuThreads(4);engine.setProgressCallback{n,_->stage("正在合成 · $n")};check(engine.loadModels(dir.path,config.getString("model"))){engine.getLastError()?:"Qwen模型加载失败"};check(engine.getModelCapabilities()?.supportsNamedSpeakers==true){"需要CustomVoice命名音色模型"}}
    "tts-cosy-mnn"->{cosy=CosyVoiceStore(this,dir);check(cosy!!.modelStatus().ready){"CosyVoice文件不完整"};CosyVoiceRuntime.ensureInitialized(this)}
    else->throw Exception("不支持的本地模型")
   };stage("正常");Bundle().apply{putBoolean("loaded",true)}
  }
  "synthesize"->{val text=b.getString("text")!!;require(text.length in 1..600);val output=File(cacheDir,"native-tts/${UUID.randomUUID()}.wav");output.parentFile!!.mkdirs();stage("预热 / 合成中")
   if(qwen!=null){val voices=spec.getJSONArray("voices");val voice=(0 until voices.length()).map{voices.getJSONObject(it)}.firstOrNull{it.getInt("id")==b.getInt("voice")}?:throw Exception("音色不存在");val result=qwen!!.synthesize(text,params=QwenEngine.NativeParams(languageId=2055,speaker=voice.getString("speaker"),maxAudioTokens=512));check(result.success){result.errorMsg?:"Qwen合成失败"};val samples=result.audio?:throw Exception("模型未生成声音");check(samples.isNotEmpty()&&samples.all{it.isFinite()}){"无效音频"};val peak=samples.maxOf{kotlin.math.abs(it)};check(peak>.00001f){"模型输出静音"};val gain=minOf(1f,.95f/peak);WaveIO.write(output,FloatArray(samples.size){samples[it]*gain},result.sampleRate)
   }else{val store=cosy?:throw Exception("模型未加载");val backend=spec.optString("runtime_flow_backend","cpu");require(backend in listOf("cpu","opencl"));val plan=CosyVoiceRuntime.recommendedHardwarePlan().copy(flowBackend=backend,decision="用户选择 $backend");val options=CosyVoiceSynthesisOptions(hardwarePlan=plan,flowBackend=backend);runBlocking{CosyVoiceRuntime.synthesize(store,text,output,options,onStage={stage(it)})}}
   stage("正常");Bundle().apply{putString("file",output.path)}
  }
  else->throw Exception("未知语音操作")
 }
 override fun onDestroy(){work.post{qwen?.close();runBlocking{if(cosy!=null)CosyVoiceRuntime.close()};worker.quitSafely()};super.onDestroy()}
}
