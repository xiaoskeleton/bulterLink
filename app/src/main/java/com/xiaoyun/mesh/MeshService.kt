package com.xiaoyun.mesh
import android.app.*
import android.content.*
import android.os.IBinder
import android.content.pm.ServiceInfo
class MeshService:Service(){
 companion object{ @Volatile var node:MeshNode?=null;@Volatile var service:MeshService?=null
 @Synchronized fun obtain(context:Context):MeshNode{if(node==null)node=MeshNode(context.applicationContext);return node!!}
 fun enableMicrophone(){(service?:throw Exception("节点服务未启动")).promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)}
 fun enableCamera(){(service?:throw Exception("节点服务未启动")).promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)}}
 private val initializer=java.util.concurrent.Executors.newSingleThreadExecutor()
 @Volatile private var disposed=false
 @Volatile private var initialized=false
 var types=ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
 @Synchronized fun promote(extra:Int){types=types or extra;startForeground(18880,Notification.Builder(this,"mesh").setContentTitle("小云星群管家").setContentText("家庭节点运行中").setSmallIcon(android.R.drawable.ic_menu_myplaces).build(),types)}
 override fun onCreate(){super.onCreate();service=this;val manager=getSystemService(NotificationManager::class.java);manager.createNotificationChannel(NotificationChannel("mesh","家庭节点服务",NotificationManager.IMPORTANCE_LOW));promote(0);initialize()}
 private fun initialize(){initializer.submit{if(disposed||initialized)return@submit;try{val n=obtain(this);if(!disposed){n.start();initialized=true}}catch(e:Throwable){android.util.Log.e("XiaoyunStartup","Service initialization failed",e)}}}
 override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{initialize();return START_STICKY}
 override fun onBind(i:Intent?):IBinder?=null
 override fun onDestroy(){disposed=true;initializer.shutdownNow();node?.close();node=null;service=null;super.onDestroy()}
}
