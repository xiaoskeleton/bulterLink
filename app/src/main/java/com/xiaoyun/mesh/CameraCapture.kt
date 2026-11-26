package com.xiaoyun.mesh
import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.camera2.*
import android.media.ImageReader
import android.graphics.ImageFormat
import android.os.HandlerThread
import android.os.Handler
import android.view.Surface
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import java.io.File
import java.time.Instant
class CameraCapture(val node:MeshNode){
 @Volatile var orientation=0
 @Volatile var orientationChangedAt=0L
 private var orientationKnown=false
 var candidate=-1
 val orientationHandler=Handler(android.os.Looper.getMainLooper())
 val commit=Runnable{
  if(orientationKnown&&orientation!=candidate)orientationChangedAt=System.currentTimeMillis()
  orientation=candidate
  orientationKnown=true
 }
 val sensor=object:android.view.OrientationEventListener(node.app){override fun onOrientationChanged(degrees:Int){if(degrees==ORIENTATION_UNKNOWN)return;val value=((degrees+45)/90*90)%360;if(value!=candidate){candidate=value;orientationHandler.removeCallbacks(commit);orientationHandler.postDelayed(commit,650)}}}.apply{if(canDetectOrientation())enable()}
 fun close(){orientationHandler.removeCallbacks(commit);sensor.disable()}
 private val lenses by lazy {
  val manager=node.app.getSystemService(CameraManager::class.java)
  manager.cameraIdList.mapNotNull{id->
   when(manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)){
    CameraCharacteristics.LENS_FACING_FRONT -> "front" to id
    CameraCharacteristics.LENS_FACING_BACK -> "back" to id
    else -> null
   }
  }
 }
 fun facings()=runCatching{lenses.map{it.first}.distinct()}.getOrDefault(emptyList())
 fun selected():String{
  val desired=node.store.get("config/terminal_capture")?.optJSONObject("value")?.optJSONObject("nodes")
    ?.optJSONObject(node.id)?.optString("facing")
  return desired?.takeIf{it in facings()}?:facings().firstOrNull{it=="front"}?:facings().firstOrNull().orEmpty()
 }
 fun cameraId(manager:CameraManager)=lenses.firstOrNull{it.first==selected()}?.second
    ?:manager.cameraIdList.firstOrNull()?:throw IllegalStateException("没有摄像头")

 fun snapshot(persist:Boolean=true):JSONObject{if(node.capture.running)return node.capture.frame(persist);return snapshotSingle(persist)}
 @Synchronized private fun snapshotSingle(persist:Boolean):JSONObject{require(node.app.checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED){"尚无摄像头权限"};MeshService.enableCamera();val manager=node.app.getSystemService(CameraManager::class.java);val id=cameraId(manager);val info=manager.getCameraCharacteristics(id);val sizes=info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)!!.getOutputSizes(ImageFormat.JPEG);val size=sizes.filter{it.width<=(if(persist)1280 else 640)&&it.height<=(if(persist)1280 else 640)}.maxByOrNull{it.width*it.height}?:sizes.minBy{it.width*it.height};val thread=HandlerThread("mesh-camera").apply{start()};val handler=Handler(thread.looper);val done=CountDownLatch(1);var camera:CameraDevice?=null;var session:CameraCaptureSession?=null;var bytes:ByteArray?=null;var error:String?=null;val reader=ImageReader.newInstance(size.width,size.height,ImageFormat.JPEG,2)
 try{reader.setOnImageAvailableListener({source->val image=source.acquireLatestImage();if(image!=null)try{val buffer=image.planes[0].buffer;bytes=ByteArray(buffer.remaining()).also{buffer.get(it)}}finally{image.close();done.countDown()}},handler)
 manager.openCamera(id,object:CameraDevice.StateCallback(){override fun onOpened(device:CameraDevice){camera=device;device.createCaptureSession(listOf(reader.surface),object:CameraCaptureSession.StateCallback(){override fun onConfigured(s:CameraCaptureSession){session=s;try{val request=device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);request.addTarget(reader.surface);request.set(CaptureRequest.JPEG_QUALITY,(if(persist)90 else 65).toByte());request.set(CaptureRequest.CONTROL_AF_MODE,CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);val sensor=info.get(CameraCharacteristics.SENSOR_ORIENTATION)?:0;val front=info.get(CameraCharacteristics.LENS_FACING)==CameraCharacteristics.LENS_FACING_FRONT;request.set(CaptureRequest.JPEG_ORIENTATION,(sensor+(if(front)-orientation else orientation)+360)%360);s.capture(request.build(),null,handler)}catch(e:Exception){error=e.message;done.countDown()}};override fun onConfigureFailed(s:CameraCaptureSession){error="摄像头会话配置失败";done.countDown()}},handler)};override fun onDisconnected(device:CameraDevice){device.close();error="摄像头断开";done.countDown()};override fun onError(device:CameraDevice,code:Int){device.close();error="摄像头错误 $code";done.countDown()}},handler)
 require(done.await(8,TimeUnit.SECONDS)){"取当前画面超时"};val jpeg=bytes?:throw Exception(error?:"未收到画面");val now=Instant.now().toString();if(!persist)return JSONObject().put("camera",node.id).put("captured_at",now).put("jpeg",android.util.Base64.encodeToString(jpeg,android.util.Base64.NO_WRAP));val folder=File(node.app.filesDir,"frames").apply{mkdirs()};val file=File(folder,now.replace(':','-')+".jpg");file.writeBytes(jpeg);val files=folder.listFiles()?.sortedBy{it.lastModified()}?:emptyList();var sizeOnDisk=files.sumOf{it.length()};for(f in files)if(sizeOnDisk>256L*1024*1024||System.currentTimeMillis()-f.lastModified()>7L*86400000){sizeOnDisk-=f.length();f.delete()};return JSONObject().put("camera",node.id).put("captured_at",now).put("file",file.name).put("jpeg",android.util.Base64.encodeToString(jpeg,android.util.Base64.NO_WRAP))
 }finally{session?.close();camera?.close();reader.close();thread.quitSafely()}}
}
