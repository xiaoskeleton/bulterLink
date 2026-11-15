package com.xiaoyun.mesh
import android.content.*
import android.os.*
import com.k2fsa.sherpa.onnx.GeneratedAudio
import com.k2fsa.sherpa.onnx.WaveReader
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

/** The native engines live in a disposable process, so Stop releases every native allocation. */
class NativeTtsClient(context:Context,val stage:(String)->Unit):AutoCloseable{
 private val app=context.applicationContext
 private val thread=HandlerThread("tts-replies").apply{start()}
 private val sequence=AtomicInteger()
 private class Pending{val done=CountDownLatch(1);var result:Bundle?=null}
 private val pending=ConcurrentHashMap<Int,Pending>()
 private val connected=CountDownLatch(1)
 @Volatile private var remote:Messenger?=null
 @Volatile private var closed=false
 @Volatile private var workerPid=0
 @Volatile var available=false
  private set
 private val replies=Messenger(object:Handler(thread.looper){override fun handleMessage(m:Message){val data=m.data;if(m.what==2){stage(data.getString("stage","")!!);return};pending[m.arg1]?.let{it.result=data;it.done.countDown()}}})
 private fun fail(){for(p in pending.values){p.result=Bundle().apply{putString("error","语音进程已停止或异常退出")};p.done.countDown()};connected.countDown()}
 private val connection=object:ServiceConnection{
  override fun onServiceConnected(name:ComponentName,binder:IBinder){remote=Messenger(binder);connected.countDown()}
  override fun onServiceDisconnected(name:ComponentName){available=false;remote=null;fail();stage(if(closed)"已停止"else"异常：语音进程退出")}
  override fun onBindingDied(name:ComponentName){onServiceDisconnected(name)}
  override fun onNullBinding(name:ComponentName){onServiceDisconnected(name)}
 }
 init{require(app.bindService(Intent(app,NativeTtsService::class.java),connection,Context.BIND_AUTO_CREATE)){"无法启动本地语音进程"}}
 private fun call(op:String,data:Bundle=Bundle()):Bundle{
  check(!closed){"语音已停止"};connected.await();check(!closed)
  val service=remote?:throw Exception("语音进程未连接");val id=sequence.incrementAndGet();val p=Pending();pending[id]=p
  try{data.putString("op",op);service.send(Message.obtain(null,1,id,0).apply{this.data=data;replyTo=replies});p.done.await();val result=p.result?:throw Exception("语音进程没有返回结果");result.getString("error")?.let{throw Exception(it)};return result}finally{pending.remove(id)}
 }
 fun load(directory:File,manifest:JSONObject){workerPid=call("hello").getInt("pid");call("load",Bundle().apply{putString("directory",directory.path);putString("manifest",manifest.toString())});available=true}
 fun synthesize(text:String,voice:Int):GeneratedAudio{
  val result=call("synthesize",Bundle().apply{putString("text",text);putInt("voice",voice)})
  val file=File(result.getString("file")!!).canonicalFile
  require(file.path.startsWith(File(app.cacheDir,"native-tts").canonicalPath+File.separator))
  try{val wave=WaveReader.readWave(file.path);require(wave.samples.isNotEmpty()&&wave.samples.all{it.isFinite()});return GeneratedAudio(wave.samples,wave.sampleRate)}finally{file.delete()}
 }
 override fun close(){if(closed)return;closed=true;available=false;fail();if(workerPid>0&&workerPid!=android.os.Process.myPid())android.os.Process.killProcess(workerPid);try{app.unbindService(connection)}catch(_:Exception){};app.stopService(Intent(app,NativeTtsService::class.java));thread.quitSafely();remote=null;stage("已停止")}
}
