package com.xiaoyun.mesh
import android.graphics.*
import org.json.*
import java.time.Instant
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

class ExternalFeed(val node:MeshNode,val config:JSONObject):VideoFeed{
 override fun videoClip(from:Long,to:Long)=recorder?.videoClip(from,to)?:throw Exception("外部录像编码尚未就绪")
 override val sourceId=config.getString("id");@Volatile private var active=true
 @Volatile private var last:ContinuousCamera.Frame?=null;@Volatile private var preview:ContinuousCamera.Frame?=null;private val frames=java.util.ArrayDeque<ContinuousCamera.Frame>();private val gate=VisualGate();private val screenMask=ScreenMask();private var sampled=0L
 @Volatile override var motionAt=0L;@Volatile override var motionScore=0.0
 override val running get()=active&&last?.let{System.currentTimeMillis()-it.time<5000}==true
 @Volatile var error="";@Volatile private var connection:ExternalConnection?=null;@Volatile var recorder:StreamRecorder?=null
 val audio=if(config.optString("audioUrl").isNotBlank())MicrophoneLoop(node,sourceId,{WavStreamReader(ExternalConnection(node,sourceId,config.getString("audioUrl")))},{bytes,pts->recorder?.pcm(bytes,pts)})else null
 private val observer=VideoObserver(node,this);private val analysing=AtomicBoolean(false);private var audioRetry=0L
 init{if(config.optString("videoUrl").isNotBlank())node.pool.submit{var backoff=1000L;var lastErrorAt=0L;while(node.running&&active){val link=ExternalConnection(node,sourceId,config.getString("videoUrl"));connection=link;try{val input=link.open();var encoded=0L;MjpegFrames.read(input,{node.running&&active}){jpeg->val now=System.currentTimeMillis();if(now-encoded>=65){encoded=now;accept(jpeg,now);error="";backoff=1000}}}catch(e:Exception){if(active&&node.running){error=e.message?:"外部视频源断开";val now=System.currentTimeMillis();if(config.optBoolean("reportDisconnects",true)&&(backoff==1000L||now-lastErrorAt>=900000L)){lastErrorAt=now;node.record("input_error",JSONObject().put("input_device",sourceId).put("error",error).put("retry_in_ms",backoff))};Thread.sleep(backoff);backoff=minOf(300000,backoff*2)}}finally{link.close();recorder?.close();recorder=null}}}}
 private fun accept(jpeg:ByteArray,time:Long){val original=BitmapFactory.decodeByteArray(jpeg,0,jpeg.size)?:throw Exception("外部帧不是可解码JPEG");try{val scale=minOf(1.0,640.0/original.width,480.0/original.height);val width=maxOf(2,(original.width*scale).toInt()/2*2);val height=maxOf(2,(original.height*scale).toInt()/2*2);val bitmap=if(original.width==width&&original.height==height)original else Bitmap.createScaledBitmap(original,width,height,true)
   try{var encoder=recorder;if(encoder==null){encoder=StreamRecorder(node,sourceId,width,height,audio!=null,config.optInt("segmentSeconds",60));recorder=encoder};encoder.frame(bitmap,System.nanoTime()/1000);val previewBytes=ByteArrayOutputStream();bitmap.compress(Bitmap.CompressFormat.JPEG,65,previewBytes);preview=ContinuousCamera.Frame(time,previewBytes.toByteArray())
    if(time-sampled>=320){sampled=time;val gray=Bitmap.createScaledBitmap(bitmap,448,448,true);val pixels=IntArray(448*448);gray.getPixels(pixels,0,448,0,0,448,448);if(gray!==bitmap)gray.recycle();val luma=ByteArray(pixels.size){i->val p=pixels[i];((((p shr 16)and 255)*77+((p shr 8)and 255)*150+(p and 255)*29)shr 8).toByte()};val policy=node.capture.recordings.config();motionScore=gate.score(luma,screenMask.forFrame(node.timeline.effectiveScreenRegion(sourceId,policy.optJSONObject("cameras")?.optJSONObject(sourceId)),0));node.nightSignals.frame(sourceId,luma,motionScore,time);val threshold=policy.optJSONObject("cameras")?.optJSONObject(sourceId)?.optDouble("changeThreshold",policy.optDouble("changeThreshold",.02))?:policy.optDouble("changeThreshold",.02);if(motionScore>=threshold)motionAt=time;val frame=preview!!.copy(score=motionScore);synchronized(this){last=frame;frames.add(frame);while(frames.isNotEmpty()&&time-frames.first.time>75000)frames.removeFirst()}}
   }finally{if(bitmap!==original)bitmap.recycle()}
  }finally{original.recycle()}}
 fun tick(){if(!active)return;if(audio!=null&&!audio.running&&System.currentTimeMillis()>audioRetry){audioRetry=System.currentTimeMillis()+5000;runCatching{audio?.start(config.optBoolean("transcribe",true))}.onFailure{error=it.message?:"外部音频启动失败"}}
  if(config.optBoolean("analyse",true)&&running&&analysing.compareAndSet(false,true))node.pool.submit{try{observer.tick()}catch(e:Exception){node.record("video_error",JSONObject().put("camera",sourceId).put("error",e.message))}finally{analysing.set(false)}}
 }
 @Synchronized override fun window(start:Long,end:Long)=frames.filter{it.time in start..end}.toList()
 @Synchronized override fun frame(persist:Boolean):JSONObject{val image=(if(persist)last else preview)?:throw Exception(error.ifBlank{"外部摄像头正在连接"});require(System.currentTimeMillis()-image.time<5000){"外部画面已中断"};val result=JSONObject().put("camera",sourceId).put("owner_node_id",node.id).put("captured_at",Instant.ofEpochMilli(image.time).toString()).put("clock_basis","received_at_processor").put("jpeg",android.util.Base64.encodeToString(image.jpeg,android.util.Base64.NO_WRAP));if(persist)result.put("file",node.frameStore.save(image.time,image.jpeg,sourceId).name);return result}
 fun latestPreview(after:Long)=preview?.takeIf{running&&it.time>after}
 fun status()=JSONObject().put("id",sourceId).put("name",config.optString("name",sourceId)).put("room",config.optString("room")).put("owner_node_id",node.id).put("online",running||audio?.running==true).put("camera",config.optString("videoUrl").isNotBlank()).put("audio_input",audio!=null).put("microphone_active",audio?.let{it.running&&it.transcribing}==true).put("capture",(recorder?.status()?:JSONObject()).put("state",if(error.isNotBlank())"异常"else if(running)"正常"else"连接中").put("error",error)).put("clock_basis","received_at_processor")
 fun close(){active=false;connection?.close();audio?.stop();audio?.dialogue?.pause();recorder?.close();recorder=null;synchronized(this){frames.clear();preview=null;last=null}}
}

class ExternalInputs(val node:MeshNode){
 val feeds=ConcurrentHashMap<String,ExternalFeed>()
 fun all():List<JSONObject>{val sources=node.store.get("config/inputs")?.optJSONObject("value")?.optJSONArray("sources")?:JSONArray();return (0 until sources.length()).map{sources.getJSONObject(it)}}
 fun configured()=all().filter{it.optBoolean("enabled",true)}
 fun source(id:String)=all().firstOrNull{it.optString("id")==id}
 fun xiaomiCameraNodes():List<JSONObject> = node.peers.values.filter{peer->
  val resources=peer.optJSONObject("resources")
  peer.optBoolean("trusted")&&System.currentTimeMillis()-peer.optLong("seenAt")<8000&&
   resources?.optInt("xiaomi_camera_ingest")==1&&resources.optBoolean("service_running",true)&&
   peer.optString("connection_transport")!="internet"
 }
 private fun xiaomiOwner(source:JSONObject):String{
  val args=JSONArray().put(source).put(JSONArray(xiaomiCameraNodes()))
  return JSONTokener(node.meshKernel.call("xiaomiCameraOwner",args.toString())).nextValue() as? String ?: ""
 }
 fun cameraCommand(operation:String,data:JSONObject):JSONObject{
  val host=xiaomiCameraNodes().minByOrNull{it.optString("id")}
   ?:if(operation=="xiaomi.cameras")return JSONObject().put("cameras",JSONArray()) else throw IllegalStateException("暂无可接入小米摄像头的在线终端")
  return node.http(host.getString("url")+"/command",JSONObject().put("operation",operation).put("data",data),node.key())
 }
 fun owner(source:JSONObject):String{if(source.optString("xiaomiDid").isNotBlank())return xiaomiOwner(source);val preferred=source.optString("processorNode");val loopback=listOf("videoUrl","audioUrl").any{key->runCatching{java.net.URI(source.optString(key)).host in listOf("127.0.0.1","localhost","[::1]")}.getOrDefault(false)};if(loopback&&preferred.isNotBlank())return preferred;return if(preferred.isNotBlank()&&node.cluster.candidates().any{it.first==preferred})preferred else node.cluster.assigned(source.getString("id"))}
 fun tick(){val configs=configured();val mine=configs.filter{owner(it)==node.id}.associateBy{it.getString("id")};for((id,feed)in feeds)if(mine[id]?.toString()!=feed.config.toString()){feeds.remove(id);feed.close()};for((id,config)in mine){val feed=feeds.getOrPut(id){ExternalFeed(node,JSONObject(config.toString()))};feed.tick()}}
 fun credentials(id:String):JSONObject?{localCredentials(id)?.let{return it};for(peer in node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000})try{val reply=node.http(peer.getString("url")+"/resource",JSONObject().put("capability","input.auth").put("payload",JSONObject().put("source",id)),node.key());if(reply.optBoolean("available")){val value=reply.getJSONObject("credentials");synchronized(node.prefs){val all=JSONObject(node.prefs.getString("inputCredentials","{}")!!).put(id,value);node.prefs.edit().putString("inputCredentials",all.toString()).apply()};return value}}catch(_:Exception){};return null}
 fun localCredentials(id:String)=JSONObject(node.prefs.getString("inputCredentials","{}")!!).optJSONObject(id)
 fun authorize(b:JSONObject):JSONObject{val id=b.getString("source");require(source(id)!=null){"音视频源未登记"};val value=localCredentials(id);return JSONObject().put("available",value!=null).apply{if(value!=null)put("credentials",value)}}
 fun ownerId(id:String):String{feeds[id]?.let{return node.id};val config=source(id)?:throw Exception("音视频源不存在或已停用");return owner(config)}
 fun snapshot(id:String,persist:Boolean):JSONObject{require(source(id)?.optBoolean("enabled",true)==true){"音视频源已暂停，可查阅历史记录"};feeds[id]?.let{return it.frame(persist)};val target=ownerId(id);require(target!=node.id){"该源正在连接，尚无可用画面"};val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==target}?:throw Exception("音视频处理终端离线");return node.http(peer.getString("url")+"/resource",JSONObject().put("capability","input.frame").put("payload",JSONObject().put("source",id).put("persist",persist)),node.key())}
 fun status():JSONArray{val out=JSONArray();for(config in all()){val id=config.getString("id");val assigned=owner(config);val local=feeds[id]?.status();val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==assigned};val remote=peer?.optJSONObject("resources")?.optJSONArray("external_inputs");val value=local?:(0 until (remote?.length()?:0)).map{remote!!.getJSONObject(it)}.firstOrNull{it.optString("id")==id}?:JSONObject().put("id",id).put("name",config.optString("name",id)).put("room",config.optString("room")).put("camera",config.optString("videoUrl").isNotBlank()||config.optString("xiaomiDid").isNotBlank()).put("audio_input",config.optString("audioUrl").isNotBlank()).put("online",false);out.put(JSONObject(value.toString()).put("assigned_node_id",assigned).put("enabled",config.optBoolean("enabled",true)))};return out}
 fun localStatus()=JSONArray(feeds.values.map{it.status()})
 fun close(){for(feed in feeds.values)feed.close();feeds.clear()}
}
