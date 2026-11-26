package com.xiaoyun.mesh

import android.app.*
import android.content.*
import android.os.IBinder
import android.content.pm.ServiceInfo
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class MeshService:Service(){
 companion object{
  @Volatile var node:MeshNode?=null
  @Volatile var service:MeshService?=null
  @Synchronized fun obtain(context:Context):MeshNode{
   if(node==null)node=MeshNode(context.applicationContext)
   return node!!
  }
  @Synchronized fun addListener(context:Context, listener:(JSONObject)->Unit){
   obtain(context).listeners.add(listener)
  }
  @Synchronized private fun replace(previous:MeshNode):MeshNode{
   val next=MeshNode(previous.app)
   next.listeners.addAll(previous.listeners)
   previous.listeners.clear()
   node=next
   return next
  }
  fun enableMicrophone(){(service?:throw Exception("节点服务未启动")).promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)}
  fun enableCamera(){(service?:throw Exception("节点服务未启动")).promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)}
 }

 private val lifecycle=Executors.newSingleThreadScheduledExecutor()
 private val checkQueued=AtomicBoolean()
 private lateinit var network:HouseholdNetwork
 @Volatile private var disposed=false
 private var started=false
 private var closedForNetwork=false
 private var nextStartAttempt=0L
 @Volatile private var verifiedLan:Pair<String,String>?=null
 var types=ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE

 @Synchronized fun promote(extra:Int){
  types=types or extra
  val open=PendingIntent.getActivity(this,0,Intent(this,MainActivity::class.java),PendingIntent.FLAG_IMMUTABLE)
  val paused=::network.isInitialized&&network.paused
  val notification=Notification.Builder(this,"mesh").setContentTitle("ButlerLink")
   .setContentText(when{paused->InterfaceLanguage.text(this,"家庭服务已暂停，请打开管家检查网络","Home services are paused. Open ButlerLink to check the network.");node?.onboarding?.inProgress()==true->InterfaceLanguage.text(this,"等待完成家庭设置","Waiting for household setup");else->InterfaceLanguage.text(this,"家庭节点运行中","Household terminal is running")})
   .setSmallIcon(android.R.drawable.ic_menu_myplaces).setContentIntent(open).build()
  startForeground(18880,notification,types)
 }

 override fun onCreate(){
  super.onCreate()
  network=HouseholdNetwork(this,::scheduleCheck)
  service=this
  val manager=getSystemService(NotificationManager::class.java)
  manager.createNotificationChannel(NotificationChannel("mesh",InterfaceLanguage.text(this,"家庭节点服务","Household terminal service"),NotificationManager.IMPORTANCE_LOW))
  promote(0)
  runCatching{network.start()}.onFailure{Log.w("HouseholdNetwork","Network callback registration failed",it)}
  lifecycle.scheduleWithFixedDelay({refreshSafely()},0,1,TimeUnit.SECONDS)
 }

 private fun scheduleCheck(){
  if(disposed||!checkQueued.compareAndSet(false,true))return
  runCatching{lifecycle.execute{checkQueued.set(false);refreshSafely()}}
 }

 private fun refreshSafely(){
  runCatching{refresh()}.onFailure{Log.e("HouseholdNetwork","Network evaluation failed",it)}
 }

 private fun refresh(decision:String="",revision:Int=-1){
  if(disposed)return
  val previous=obtain(this)
  val established=!previous.prefs.getBoolean("familyRemoved",false)&&!previous.onboarding.required()
  val changed=network.refresh(established,decision,revision)
  network.discoverForRecovery(network.paused&&network.status.optJSONObject("current")!=null)
  if(network.paused){
   if(!closedForNetwork){
    previous.running=false
    announce(previous)
    previous.close()
    closedForNetwork=true
    started=false
   }else if(changed)announce(previous)
   return
  }
  if(!started&&!disposed){
   val now=android.os.SystemClock.elapsedRealtime()
   if(now<nextStartAttempt)return
   nextStartAttempt=now+3000
   val active=if(closedForNetwork)replace(previous) else previous
   closedForNetwork=false
   verifiedLan?.takeIf{it.first==currentSubnet()}?.second?.let{address->
    if(active.peers.values.none{it.optString("url")==address})
     active.peers["gateway:"+address]=JSONObject().put("url",address).put("trusted",false)
   }
   active.start()
   started=true
   announce(active)
  }else if(changed){
   announce(previous)
  }
  node?.startHouseholdWorkers()
 }

 internal fun recoveryAddresses()=network.recoveryAddresses()
 internal fun currentSubnet()=network.status.optJSONObject("current")?.optString("subnet").orEmpty()
 internal fun rememberVerifiedLan(address:String){currentSubnet().takeIf{it.isNotBlank()}?.let{verifiedLan=it to address}}

 private fun announce(target:MeshNode){
  target.publish(JSONObject().put("type","network_environment"))
  if(!disposed)runCatching{promote(0)}
 }

 internal fun intercept(target:MeshNode,operation:String,body:String):String?{
  if(operation=="network.environment.confirm"){
   val job=java.util.UUID.randomUUID().toString()
   lifecycle.execute{
    target.jobs[job]=try{
     val input=JSONObject(body)
     val decision=input.getString("decision")
     require(decision in setOf("change","repair")){"无效的网络选项"}
     refresh(decision,input.getInt("revision"))
     JSONObject().put("ok",true).toString()
    }catch(e:Exception){
     refreshSafely()
     JSONObject().put("error",e.message?:"无法确认家庭网络").toString()
    }
   }
   return job
  }
  if(!network.paused)return null
  val job=java.util.UUID.randomUUID().toString()
  // Report the gate without accessing the closed node or its database.
  target.jobs[job]=if(operation=="state")JSONObject().put("id",target.id).put("running",false)
   .put("membership",JSONObject().put("removed",target.prefs.getBoolean("familyRemoved",false)))
   .put("network_environment",network.status).put("data",JSONObject()).put("peers",JSONArray())
   .put("resources",JSONObject()).toString()
   else JSONObject().put("error","家庭服务已暂停，请先确认网络。").toString()
  return job
 }

 override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{scheduleCheck();return START_STICKY}
 override fun onBind(i:Intent?):IBinder?=null
 override fun onDestroy(){
  disposed=true
  network.close()
  lifecycle.shutdownNow()
  node?.close()
  node=null
  service=null
  super.onDestroy()
 }
}
