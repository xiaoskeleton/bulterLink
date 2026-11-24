package com.xiaoyun.mesh
import android.hardware.camera2.*
import android.media.*
import android.graphics.*
import android.os.*
import android.util.Base64
import android.util.Range
import java.io.*
import java.nio.ByteBuffer
import java.time.Instant
import java.util.concurrent.ConcurrentLinkedQueue
import org.json.*

/** One continuous camera, hardware encoder and shared microphone PCM; cloud work never holds capture. */
class ContinuousCamera(val node:MeshNode):VideoFeed{
 override val sourceId get()=node.id
 @Volatile private var epoch=0L;private var startedAt=0L;@Volatile private var lastPcmAt=0L
 data class Frame(val time:Long,val jpeg:ByteArray,val score:Double=0.0)
 @Volatile override var motionAt=0L;@Volatile override var motionScore=0.0;private val gate=VisualGate();private val screenMask=ScreenMask();@Volatile var changeThreshold=.005
 @Volatile override var running=false;@Volatile var stage="已停止";@Volatile var error="";@Volatile var lastFrame:Frame?=null;@Volatile private var lastPreview:Frame?=null;@Volatile private var previewUntil=0L;private var previewCount=0L;private var gateCount=0L
 val frames=java.util.ArrayDeque<Frame>();private val pcm=ConcurrentLinkedQueue<Pair<Long,ByteArray>>()
 private var camera:CameraDevice?=null;private var session:CameraCaptureSession?=null;private var reader:ImageReader?=null
 private var video:MediaCodec?=null;private var audio:MediaCodec?=null;private var surface:android.view.Surface?=null;private var thread:HandlerThread?=null
 private var muxer:MediaMuxer?=null;private var activeFile:File?=null;private var videoFormat:MediaFormat?=null;private var audioFormat:MediaFormat?=null
 private var videoTrack=0;private var audioTrack=1;private var recordAudio=true;private var origin=0L;private var firstAt=0L;private var lastPts=0L;private var nextKey=0L;private var videoCount=0L;private var audioCount=0L;private var rotation=0
 private var segmentRotation=0;@Volatile private var boundaryRequested=false;private var segmentSerial=0L;@Volatile private var clipUsers=0
 private val videoClock=VideoPtsClock()
 val encodedWindow=EncodedVideoWindow(node,node.id)
 override fun videoClip(from:Long,to:Long)=encodedWindow.clip(from,to,videoFormat,if(node.modelPolicy.audioEnabled(node.id))audioFormat else null,rotation)
 val recordings=RecordingStore(node)
 fun enabled():Boolean=node.nightSignals.capture(JSONObject().put("video",manualEnabled()).put("audio",false)).getBoolean("video")
 fun manualEnabled():Boolean{val explicit=node.store.get("config/terminal_capture")?.optJSONObject("value")?.optJSONObject("nodes")?.optJSONObject(node.id);if(explicit?.has("video")==true){val desired=explicit.getBoolean("video");if(!node.prefs.contains("cameraDesired")||node.prefs.getBoolean("cameraDesired",false)!=desired)node.prefs.edit().putBoolean("cameraDesired",desired).commit();return desired};if(node.prefs.contains("cameraDesired"))return node.prefs.getBoolean("cameraDesired",false);val c=recordings.config();return c.optJSONObject("cameras")?.optJSONObject(node.id)?.optBoolean("enabled",c.optBoolean("enabled"))?:c.optBoolean("enabled")}
 fun pcm(bytes:ByteArray,time:Long){if(!running)return;lastPcmAt=System.currentTimeMillis();if(pcm.size<150)pcm.offer(time to bytes.copyOf())}
 fun status()=JSONObject().put("state",stage).put("running",running&&lastFrame!=null).put("error",error).put("last_frame_ms",lastFrame?.time?:0).put("recording",muxer!=null).put("audio_track",audioCount>0).put("audio_active",running&&System.currentTimeMillis()-lastPcmAt<3000).put("preview_frames",previewCount).put("gate_frames",gateCount).put("capture_fps",15).put("video_samples",videoCount).put("audio_samples",audioCount)
 @Synchronized override fun frame(persist:Boolean):JSONObject{if(!persist)previewUntil=System.currentTimeMillis()+1500;val f=(if(persist)lastFrame else lastPreview?:lastFrame)?:throw Exception(error.ifBlank{"摄像头正在启动"});require(System.currentTimeMillis()-f.time<5000){"摄像头画面已中断"};val stamp=Instant.ofEpochMilli(f.time).toString();val r=JSONObject().put("camera",node.id).put("captured_at",stamp).put("jpeg",Base64.encodeToString(f.jpeg,Base64.NO_WRAP));if(persist){val file=node.frameStore.save(f.time,f.jpeg);r.put("file",file.name)};return r}
 fun latestPreview(after:Long):Frame?{
  if(!running)return null
  val now=System.currentTimeMillis()
  previewUntil=now+1500
  return (lastPreview?:lastFrame)?.takeIf{it.time>after&&now-it.time<5000}
 }
 fun previewStream():InputStream=lengthPrefixedPreview(::latestPreview){running}
 @Synchronized override fun window(start:Long,end:Long):List<Frame> = frames.filter{it.time in start..end}.toList()
 private fun canRecordAudio()=node.nightSignals.audioAllowed() && node.app.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED
 fun reconcile(){if(node.app.checkSelfPermission(android.Manifest.permission.CAMERA)!=android.content.pm.PackageManager.PERMISSION_GRANTED){if(running)close();stage="未授权";return};if(running&&recordAudio!=canRecordAudio())close();changeThreshold=recordings.config().optDouble("changeThreshold",.005);if(enabled()&&running&&System.currentTimeMillis()-startedAt>12000){if(lastFrame==null||System.currentTimeMillis()-(lastFrame?.time?:0)>10000){close()}else if(recordAudio&&!node.microphone.running){runCatching{node.microphone.startForRecording()}}else if(recordAudio&&System.currentTimeMillis()-lastPcmAt>10000){node.microphone.stop()}};if(enabled()&&!running){try{start()}catch(e:Exception){fail(e)}}else if(!enabled()&&running&&clipUsers==0)close()}
 /** Cut the shared encoder at keyframes; enrollment never opens a second camera. */
 fun clip():JSONObject{
  val wasRunning=running;val wasMicrophone=node.microphone.running;var pinned:String?=null;clipUsers++
  fun boundary():Pair<Long,File>{
   val before=synchronized(this){segmentSerial};boundaryRequested=true
   runCatching{video?.setParameters(Bundle().apply{putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME,0)})}
   val deadline=System.currentTimeMillis()+8000
   while(node.running&&running&&System.currentTimeMillis()<deadline){
    synchronized(this){if(segmentSerial>before&&activeFile!=null)return segmentSerial to activeFile!!}
    Thread.sleep(40)
   };throw Exception(error.ifBlank{"等待共享录像切片超时"})
  }
  try{
   if(!running)start()
   val first=boundary();pinned=first.second.name.removeSuffix(".part");node.recordingTransfer.pin(pinned!!);Thread.sleep(4000);boundary()
   val file=File(first.second.path.removeSuffix(".part"));require(file.isFile&&file.length() in 1000..590000){"共享录像片段未完成或过大，请重录"}
   val metadata=JSONObject(File(file.path+".json").readText())
   return JSONObject().put("captured_at",Instant.ofEpochMilli(metadata.getLong("started_ms")).toString()).put("file",file.name).put("data",Base64.encodeToString(file.readBytes(),Base64.NO_WRAP)).put("shared_capture",true)
  }finally{pinned?.let{node.recordingTransfer.unpin(it)};clipUsers--;if(!wasRunning&&!enabled()){close();if(!wasMicrophone)node.microphone.stop()}}
 }
 private fun fail(e:Exception){error=e.message?:"视频采集失败";stage="异常";node.record("camera_error",JSONObject().put("error",error));close();stage="异常"}
 @Synchronized fun start(){if(running)return;require(node.app.checkSelfPermission(android.Manifest.permission.CAMERA)==android.content.pm.PackageManager.PERMISSION_GRANTED){"尚无摄像头权限"};MeshService.enableCamera();running=true;val sessionEpoch=++epoch;startedAt=System.currentTimeMillis();lastPcmAt=startedAt;stage="启动中";error="";lastFrame=null;lastPreview=null;previewCount=0;gateCount=0;frames.clear();origin=0;firstAt=0;videoCount=0;audioCount=0;videoFormat=null;audioFormat=null
  try{recordAudio=canRecordAudio();if(recordAudio&&!node.microphone.running)node.microphone.startForRecording();val manager=node.app.getSystemService(CameraManager::class.java);val id=manager.cameraIdList.firstOrNull{manager.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING)==CameraCharacteristics.LENS_FACING_FRONT}?:manager.cameraIdList.first();val info=manager.getCameraCharacteristics(id);val sizes=info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)!!.getOutputSizes(MediaCodec::class.java);val size=sizes.filter{it.width<=1280&&it.height<=720}.maxByOrNull{it.width*it.height}?:sizes.minBy{it.width*it.height};val width=size.width;val height=size.height
   val vf=MediaFormat.createVideoFormat("video/avc",width,height);vf.setInteger(MediaFormat.KEY_COLOR_FORMAT,MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);vf.setInteger(MediaFormat.KEY_BIT_RATE,800000);vf.setInteger(MediaFormat.KEY_FRAME_RATE,15);vf.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL,2);video=MediaCodec.createEncoderByType("video/avc").apply{configure(vf,null,null,MediaCodec.CONFIGURE_FLAG_ENCODE)};surface=video!!.createInputSurface();video!!.start()
   if(recordAudio){val af=MediaFormat.createAudioFormat("audio/mp4a-latm",16000,1);af.setInteger(MediaFormat.KEY_AAC_PROFILE,MediaCodecInfo.CodecProfileLevel.AACObjectLC);af.setInteger(MediaFormat.KEY_BIT_RATE,48000);af.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE,4096);audio=MediaCodec.createEncoderByType("audio/mp4a-latm").apply{configure(af,null,null,MediaCodec.CONFIGURE_FLAG_ENCODE);start()}}
   thread=HandlerThread("continuous-camera").apply{start()};val handler=Handler(thread!!.looper)
   val previewSize=info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)!!.getOutputSizes(ImageFormat.YUV_420_888).filter{it.width<=640&&it.height<=480}.maxByOrNull{it.width*it.height}?:android.util.Size(width,height)
   reader=ImageReader.newInstance(previewSize.width,previewSize.height,ImageFormat.YUV_420_888,3);var lastSample=0L
   reader!!.setOnImageAvailableListener({r->val image=runCatching{r.acquireLatestImage()}.getOrNull();if(image!=null)try{
    if(!running||epoch!=sessionEpoch)return@setOnImageAvailableListener
    val now=System.currentTimeMillis();val sample=now-lastSample>=320;if(!sample&&now>previewUntil)return@setOnImageAvailableListener;val w=image.width;val h=image.height
    val sensor=info.get(CameraCharacteristics.SENSOR_ORIENTATION)?:0;val front=info.get(CameraCharacteristics.LENS_FACING)==CameraCharacteristics.LENS_FACING_FRONT;rotation=(sensor+(if(front)-node.camera.orientation else node.camera.orientation)+360)%360
    if(sample){lastSample=now;val luma=image.planes[0];val region=node.timeline.effectiveScreenRegion(node.id,recordings.config().optJSONObject("cameras")?.optJSONObject(node.id));val sampleLuma=gate.sample(luma.buffer,w,h,luma.rowStride,luma.pixelStride);motionScore=gate.score(sampleLuma,screenMask.forFrame(region,rotation));node.nightSignals.frame(node.id,sampleLuma,motionScore,now);if(motionScore>=changeThreshold)motionAt=now}
    val nv21=ByteArray(w*h*3/2)
    for(planeIndex in 0..2){val p=image.planes[planeIndex];val pw=if(planeIndex==0)w else w/2;val ph=if(planeIndex==0)h else h/2;val buffer=p.buffer;val offset=buffer.position();for(y in 0 until ph)for(x in 0 until pw){val pos=offset+y*p.rowStride+x*p.pixelStride;if(pos<buffer.limit()){val target=if(planeIndex==0)y*w+x else w*h+y*w+x*2+(if(planeIndex==2)0 else 1);nv21[target]=buffer.get(pos)}}}
    val output=ByteArrayOutputStream();YuvImage(nv21,ImageFormat.NV21,w,h,null).compressToJpeg(Rect(0,0,w,h),65,output);val raw=output.toByteArray()
    val jpeg=if(rotation==0)raw else{val bitmap=BitmapFactory.decodeByteArray(raw,0,raw.size);val rotated=Bitmap.createBitmap(bitmap,0,0,bitmap.width,bitmap.height,Matrix().apply{postRotate(rotation.toFloat())},true);val out=ByteArrayOutputStream();rotated.compress(Bitmap.CompressFormat.JPEG,65,out);if(rotated!==bitmap)rotated.recycle();bitmap.recycle();out.toByteArray()}
    val frame=Frame(now,jpeg,motionScore);lastPreview=frame;previewCount++
    if(sample)synchronized(this){lastFrame=frame;gateCount++;frames.add(frame);while(frames.isNotEmpty()&&now-frames.first.time>75000)frames.removeFirst()}
    val recovered=stage!="正常";stage="正常";if(recovered)node.publish(JSONObject().put("type","alert").put("source","camera_error").put("persistent",true).put("text",""))
   }catch(e:Exception){error=e.message?:"画面解码失败"}finally{image.close()}},handler)
   manager.openCamera(id,object:CameraDevice.StateCallback(){override fun onOpened(c:CameraDevice){if(!running||epoch!=sessionEpoch){c.close();return};camera=c;c.createCaptureSession(listOf(surface!!,reader!!.surface),object:CameraCaptureSession.StateCallback(){override fun onConfigured(s:CameraCaptureSession){if(!running||epoch!=sessionEpoch){s.close();return};session=s;val request=c.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);request.addTarget(surface!!);request.addTarget(reader!!.surface);val ranges=info.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES)?:emptyArray();(ranges.firstOrNull{it.lower==15&&it.upper==15}?:ranges.firstOrNull{it.lower<=15&&it.upper>=15})?.let{request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE,it)};s.setRepeatingRequest(request.build(),null,handler)};override fun onConfigureFailed(s:CameraCaptureSession){node.pool.submit{if(epoch==sessionEpoch)fail(Exception("持续录像会话配置失败"))}}},handler)};override fun onDisconnected(c:CameraDevice){node.pool.submit{if(epoch==sessionEpoch)fail(Exception("摄像头断开"))}};override fun onError(c:CameraDevice,code:Int){node.pool.submit{if(epoch==sessionEpoch)fail(Exception("摄像头错误 $code"))}}},handler)
   node.pool.submit{drain(false,sessionEpoch)};node.pool.submit{drain(true,sessionEpoch)}
  }catch(e:Exception){close();throw e}
 }
 private fun drain(isAudio:Boolean,sessionEpoch:Long){val codec=(if(isAudio)audio else video)?:return;val info=MediaCodec.BufferInfo();try{while(running&&epoch==sessionEpoch){if(isAudio){val item=pcm.peek();if(item!=null){val index=codec.dequeueInputBuffer(0);if(index>=0){val part=pcm.poll()?:continue;val input=codec.getInputBuffer(index)!!;input.clear();input.put(part.second);codec.queueInputBuffer(index,0,part.second.size,part.first,0)}}};val index=codec.dequeueOutputBuffer(info,10000);if(index==MediaCodec.INFO_OUTPUT_FORMAT_CHANGED){synchronized(this){if(isAudio)audioFormat=codec.outputFormat else videoFormat=codec.outputFormat}}else if(index>=0){try{if(info.size>0&&info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG==0){val buffer=codec.getOutputBuffer(index)!!;buffer.position(info.offset);buffer.limit(info.offset+info.size);val bytes=ByteArray(info.size);buffer.get(bytes);write(isAudio,bytes,if(isAudio)info.presentationTimeUs else videoClock.normalize(info.presentationTimeUs),info.flags,sessionEpoch)}}finally{codec.releaseOutputBuffer(index,false)}}}}
 catch(e:Exception){if(running&&epoch==sessionEpoch)node.pool.submit{if(epoch==sessionEpoch)fail(e)}}}
 @Synchronized private fun write(isAudio:Boolean,bytes:ByteArray,pts:Long,flags:Int,sessionEpoch:Long){if(!running||epoch!=sessionEpoch)return;if(videoFormat==null||recordAudio&&audioFormat==null)return;encodedWindow.add(isAudio,bytes,pts,flags);val key=flags and MediaCodec.BUFFER_FLAG_KEY_FRAME!=0;val now=System.currentTimeMillis();if(!isAudio&&key&&(muxer==null||pts-origin>=60000000||boundaryRequested||segmentRotation!=rotation)){finishSegment();recordings.prune();require(recordings.dir.usableSpace>100000000){"录像存储空间不足"};origin=pts;firstAt=now;segmentRotation=rotation;activeFile=File(recordings.dir,Instant.ofEpochMilli(now).toString().replace(':','-')+".mp4.part");muxer=MediaMuxer(activeFile!!.path,MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4).apply{setOrientationHint(segmentRotation);videoTrack=addTrack(videoFormat!!);if(recordAudio)audioTrack=addTrack(audioFormat!!);start()};boundaryRequested=false;segmentSerial++;nextKey=now+60000}
  val m=muxer?:return;if(pts<origin)return;val info=MediaCodec.BufferInfo();info.set(0,bytes.size,pts-origin,flags);m.writeSampleData(if(isAudio)audioTrack else videoTrack,ByteBuffer.wrap(bytes),info);lastPts=maxOf(lastPts,pts);if(isAudio)audioCount++ else videoCount++;if(now>nextKey){nextKey=now+2000;runCatching{video?.setParameters(Bundle().apply{putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME,0)})}}
 }
 @Synchronized private fun finishSegment(){val m=muxer?:return;muxer=null;val f=activeFile;activeFile=null;try{m.stop()}finally{m.release()};if(f!=null){val done=File(f.path.removeSuffix(".part"));require(f.renameTo(done));File(done.path+".json").writeText(JSONObject().put("device",node.id).put("started_ms",firstAt).put("ended_ms",System.currentTimeMillis()).put("audio",recordAudio).put("rotation",segmentRotation).toString());node.recordingTransfer.enqueue(done);node.record("recording_segment",JSONObject().put("camera",node.id).put("owner_node_id",node.id).put("file",done.name).put("started_ms",firstAt).put("ended_ms",System.currentTimeMillis()))}}
 @Synchronized fun close(){epoch++;running=false;try{session?.close()}catch(_:Exception){};session=null;camera?.close();camera=null;reader?.close();reader=null;runCatching{finishSegment()};for(c in listOf(video,audio))try{c?.stop();c?.release()}catch(_:Exception){};video=null;audio=null;surface?.release();surface=null;thread?.quitSafely();thread=null;pcm.clear();videoClock.clear();encodedWindow.clear();frames.clear();lastFrame=null;lastPreview=null;stage="已停止"}
}

internal fun lengthPrefixedPreview(next:(Long)->ContinuousCamera.Frame?,active:()->Boolean):InputStream=object:InputStream(){
  @Volatile private var closed=false
  private var packet=ByteArray(0)
  private var offset=0
  private var delivered=0L
  private var activity=System.currentTimeMillis()
  private val one=ByteArray(1)
  override fun read():Int=if(read(one,0,1)<0)-1 else one[0].toInt() and 255
  override fun read(buffer:ByteArray,start:Int,length:Int):Int{
   if(length==0)return 0
   while(!closed&&offset>=packet.size){
    if(!active())return -1
    val frame=next(delivered)
    if(frame==null){
     if(System.currentTimeMillis()-activity>8500)return -1
     try{Thread.sleep(20)}catch(_:InterruptedException){return -1}
     continue
    }
    delivered=frame.time
    activity=System.currentTimeMillis()
    packet=ByteBuffer.allocate(4+frame.jpeg.size).putInt(frame.jpeg.size).put(frame.jpeg).array()
    offset=0
   }
   if(closed)return -1
   val count=minOf(length,packet.size-offset)
   packet.copyInto(buffer,start,offset,offset+count)
   offset+=count
   return count
  }
  override fun close(){closed=true}
 }
