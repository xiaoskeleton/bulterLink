package com.xiaoyun.mesh

import android.app.Activity
import android.os.Bundle
import android.net.nsd.*
import android.webkit.*
import android.speech.tts.TextToSpeech
import java.net.*
import java.io.*
import java.util.*
import java.util.concurrent.*
import org.json.*

class MainActivity:Activity(){
 lateinit var web:WebView;lateinit var node:MeshNode
 private val bootstrap=Executors.newSingleThreadExecutor()
 private lateinit var startupText:android.widget.TextView
 private lateinit var retry:android.widget.Button
 val events:(JSONObject)->Unit={event->runOnUiThread{if(::web.isInitialized&&!isDestroyed)web.evaluateJavascript("window.homeEvent?.("+event.toString()+");",null)}}
 override fun onCreate(b:Bundle?){super.onCreate(b);window.addFlags(128);window.decorView.systemUiVisibility=5894;val surface=android.widget.LinearLayout(this).apply{orientation=android.widget.LinearLayout.VERTICAL;gravity=android.view.Gravity.CENTER;setPadding(32,24,32,24);setBackgroundColor(android.graphics.Color.rgb(11,25,39))};val mark=android.widget.TextView(this).apply{text="ButlerLink";textSize=30f;setTextColor(android.graphics.Color.rgb(184,208,221));gravity=android.view.Gravity.CENTER};startupText=android.widget.TextView(this).apply{text=InterfaceLanguage.text(this@MainActivity,"正在准备家庭终端…","Preparing your terminal…");textSize=15f;setPadding(0,18,0,18);setTextColor(android.graphics.Color.rgb(153,173,186));gravity=android.view.Gravity.CENTER};val progress=android.widget.ProgressBar(this);retry=android.widget.Button(this).apply{text=InterfaceLanguage.text(this@MainActivity,"重新启动","Try again");visibility=android.view.View.GONE;setOnClickListener{initialize()}};surface.addView(mark);surface.addView(startupText);surface.addView(progress,android.widget.LinearLayout.LayoutParams(36,36));surface.addView(retry);setContentView(surface);initialize()}
 private fun initialize(){retry.visibility=android.view.View.GONE;startupText.text=InterfaceLanguage.text(this@MainActivity,"正在准备家庭资料与服务…","Preparing household data and services…");startForegroundService(android.content.Intent(this,MeshService::class.java));bootstrap.submit{try{val n=MeshService.obtain(applicationContext);runOnUiThread{if(isDestroyed)return@runOnUiThread;node=n;attachWeb()}}catch(e:Throwable){android.util.Log.e("XiaoyunStartup","Initialization failed",e);runOnUiThread{if(!isDestroyed){startupText.text=InterfaceLanguage.text(this@MainActivity,"启动未完成，请重试。原有资料已保留。","Could not start. Try again. Your existing data is safe.");retry.visibility=android.view.View.VISIBLE}}}}}
 private val assetHost = "appassets.androidplatform.net"
 private val entryUrl = "https://$assetHost/index.html"
 private var pageGeneration = 0
 private val standbyMedia by lazy { StandbyMedia(applicationContext) }
 private val internetClient by lazy { InternetClient(this,node) }

 private fun attachWeb() {
  if (::web.isInitialized) return
  web = WebView(this)
  web.settings.javaScriptEnabled = true
  web.settings.domStorageEnabled = true
  web.settings.mediaPlaybackRequiresUserGesture = false
  web.settings.allowFileAccess = false
  web.settings.allowContentAccess = false
  web.addJavascriptInterface(node, "Native")
  web.addJavascriptInterface(object {
   @JavascriptInterface fun locale(): String = InterfaceLanguage.locale(this@MainActivity).toLanguageTag()
   @JavascriptInterface fun get(): String = InterfaceLanguage.get(this@MainActivity)
   @JavascriptInterface fun set(value: String) {
    InterfaceLanguage.set(this@MainActivity, value)
    runOnUiThread { MeshService.service?.promote(0) }
   }
  }, "InterfaceLanguageHost")
  web.addJavascriptInterface(internetClient, "InternetClientHost")
  web.addJavascriptInterface(object {
   @JavascriptInterface fun apply(value: Double) { runOnUiThread {
    MeshService.node?.nightSignals?.illuminated = value > 0
    window.attributes = window.attributes.apply { screenBrightness = if (value < 0) -1f else value.toFloat().coerceIn(.01f, 1f) }
   } }
  }, "NightScreen")
  web.addJavascriptInterface(object {
   @JavascriptInterface fun request(kind: String) { runOnUiThread {
    when (kind) {
     "camera", "flashlight" -> requestPermissions(arrayOf(android.Manifest.permission.CAMERA), 602)
     "microphone" -> requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), 601)
     "audio-video" -> {
      val permissions = arrayOf(android.Manifest.permission.RECORD_AUDIO, android.Manifest.permission.CAMERA)
      val needed = permissions.filter { checkSelfPermission(it) != android.content.pm.PackageManager.PERMISSION_GRANTED }
      if (needed.isNotEmpty()) requestPermissions(needed.toTypedArray(), 606)
     }
     "bluetooth" -> nearbyPermissions().takeIf { it.isNotEmpty() }?.let { requestPermissions(it, 603) }
    }
   } }
  }, "DevicePermissions")
  web.addJavascriptInterface(object {
   @JavascriptInterface fun choose() = runOnUiThread {
    val picker = android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT).apply {
     addCategory(android.content.Intent.CATEGORY_OPENABLE)
     type = "*/*"
    }
    try { startActivityForResult(picker, 604) }
    catch (_: android.content.ActivityNotFoundException) { presentationMessage(InterfaceLanguage.text(this@MainActivity,"系统文件选择器不可用","The system file picker is unavailable.")) }
   }
  }, "PresentationHost")
  web.addJavascriptInterface(object {
   @JavascriptInterface fun list(): String = standbyMedia.list()
   @JavascriptInterface fun update(id:String, action:String) = standbyMedia.update(id,action)
   @JavascriptInterface fun choose(kind:String) = runOnUiThread {
    if(kind!="photo"&&kind!="video")return@runOnUiThread
    val intent=android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT).apply {
     addCategory(android.content.Intent.CATEGORY_OPENABLE)
     type=if(kind=="photo")"image/*" else "video/*"
     putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE,true)
    }
    try{startActivityForResult(intent,if(kind=="photo")605 else 606)}
    catch(_:android.content.ActivityNotFoundException){presentationMessage(InterfaceLanguage.text(this@MainActivity,"系统文件选择器不可用","The system file picker is unavailable."))}
   }
  }, "StandbyMediaHost")
  web.webChromeClient = object : android.webkit.WebChromeClient() {
   override fun onShowFileChooser(view: WebView, callback: android.webkit.ValueCallback<Array<android.net.Uri>>, params: FileChooserParams): Boolean {
    fileChooser?.onReceiveValue(null)
    fileChooser = callback
    return try {
     startActivityForResult(params.createIntent(), 607)
     true
    } catch (_: android.content.ActivityNotFoundException) {
     fileChooser = null
     callback.onReceiveValue(null)
     true
    }
   }
  }
  web.webViewClient = object : WebViewClient() {
   override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = request.url.toString() != entryUrl

   override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
    if (request.url.scheme != "https" || request.url.host != assetHost) return super.shouldInterceptRequest(view, request)
    val name = request.url.path?.removePrefix("/").orEmpty()
    if(name in listOf("local-camera-stream","camera-stream")&&request.method=="GET"){
     val active=MeshService.node?:node
     val source=request.url.getQueryParameter("device")?:active.id
     val stream=try{
      if(request.url.getQueryParameter("gateway")=="1")internetClient.openCameraViewer(source)
      else if(request.url.getQueryParameter("self")=="1"){
       require(source==active.id||internetClient.ownsCamera(source))
       active.openCameraStream(active.id)
      }else active.openCameraStream(source)
     }catch(error:Exception){
      val message=JSONObject().put("error",error.message?:"机位视频流暂未就绪").toString()
      return WebResourceResponse("application/json","UTF-8",503,"Service Unavailable",mapOf("Cache-Control" to "no-store"),message.byteInputStream())
     }
     return WebResourceResponse("application/octet-stream",null,200,"OK",mapOf("Cache-Control" to "no-store"),stream)
    }
    val range=request.requestHeaders.entries.firstOrNull{it.key.equals("Range",ignoreCase=true)}?.value
    if(name.startsWith("standby-local/"))return runCatching { standbyMedia.response(name.substringAfter('/'),range) }.getOrNull() ?: missingAsset()
    if(name.startsWith("standby-scenes/"))return runCatching { standbyMedia.scene(name.substringAfter('/'),range) }.getOrNull() ?: missingAsset()
    if (!name.matches(Regex("(?:[a-zA-Z0-9_-]+/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*"))) return missingAsset()
    val root = node.presentation.active()?.second
    val installed = root?.let { File(it, name) }?.takeIf { it.isFile }
    val input = runCatching { if (root == null || name == "household-connection.js") assets.open(name) else installed?.inputStream() }.getOrNull() ?: return missingAsset()
    val mime = when (name.substringAfterLast('.')) {
     "html" -> "text/html"; "css" -> "text/css"; "js" -> "text/javascript"; "svg" -> "image/svg+xml"
     "png" -> "image/png"; "webp" -> "image/webp"; "jpg", "jpeg" -> "image/jpeg"; "woff2" -> "font/woff2"
     else -> "application/octet-stream"
    }
    val headers = mapOf("Cache-Control" to "no-store", "Content-Security-Policy" to "frame-src 'none'; object-src 'none'; base-uri 'none'")
    return WebResourceResponse(mime, if (mime.startsWith("text/")) "UTF-8" else null, 200, "OK", headers, input)
   }

   override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
    super.onPageStarted(view, url, favicon)
    val generation = ++pageGeneration
    val version = node.presentation.active()?.first ?: return
    view.postDelayed({
     if (isDestroyed || generation != pageGeneration) return@postDelayed
     view.evaluateJavascript("typeof render === 'function' && !!document.querySelector('main')", { value ->
      if (!isDestroyed && generation == pageGeneration && value != "true" && node.presentation.active()?.first == version) {
       node.presentation.run("presentation.rollback", "{}")
       view.loadUrl(entryUrl)
      }
     })
    }, 8000)
   }
  }
  setContentView(web)
  MeshService.addListener(applicationContext, events)
  web.loadUrl(entryUrl)
  ProvisionImport(this).handle(intent)
  requestInitialHardwarePermissions()
  if (intent.getBooleanExtra("selfTest", false)) node.pool.submit {
   File(filesDir, "speech-test.json").writeText(node.local("speech.test", "{}"))
  }
 }

 private fun missingAsset() = WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(byteArrayOf()))

 private fun nearbyPermissions(): Array<String> =
  if (android.os.Build.VERSION.SDK_INT >= 31 && packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_BLUETOOTH))
   arrayOf(android.Manifest.permission.BLUETOOTH_SCAN, android.Manifest.permission.BLUETOOTH_CONNECT)
  else emptyArray()

 private fun requestInitialHardwarePermissions() {
  val prefs = getSharedPreferences("presentation-hardware", MODE_PRIVATE)
  val permissions = mutableListOf<String>()
  if (!prefs.getBoolean("askedMicrophone", false) &&
      packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_MICROPHONE)) {
   prefs.edit().putBoolean("askedMicrophone", true).apply()
   permissions.add(android.Manifest.permission.RECORD_AUDIO)
  }
  if (!prefs.getBoolean("asked", false)) {
   prefs.edit().putBoolean("asked", true).apply()
   permissions.addAll(nearbyPermissions())
   if (packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_ANY) ||
       packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_FLASH))
    permissions.add(android.Manifest.permission.CAMERA)
  }
  val needed = permissions.filter { checkSelfPermission(it) != android.content.pm.PackageManager.PERMISSION_GRANTED }
  if (needed.isNotEmpty()) requestPermissions(needed.toTypedArray(), 605)
 }

 private var fileChooser: android.webkit.ValueCallback<Array<android.net.Uri>>? = null

 @Deprecated("Native file selection is tied to this activity result")
 override fun onActivityResult(code: Int, result: Int, data: android.content.Intent?) {
  super.onActivityResult(code, result, data)
  if(code==607){
   val callback=fileChooser
   fileChooser=null
   callback?.onReceiveValue(android.webkit.WebChromeClient.FileChooserParams.parseResult(result,data))
   return
  }
  if(code==605||code==606){
   if(result==RESULT_OK&&data!=null)bootstrap.submit{
    val added=runCatching{standbyMedia.add(data,if(code==605)"photo" else "video")}.getOrDefault(0)
    runOnUiThread{if(!isDestroyed){
     web.evaluateJavascript("window.standbyMediaChanged?.();",null)
     presentationMessage(if (added > 0) InterfaceLanguage.text(this@MainActivity,"已添加 $added 项待机媒体","Added $added standby media files.") else
      InterfaceLanguage.text(this@MainActivity,"没有加入文件。请检查文件格式或待机媒体剩余空间。","No files were added. Check their format and the available standby storage."))
    }}
   }
   return
  }
  if (code != 604 || result != RESULT_OK) return
  val uri = data?.data ?: return
  android.app.AlertDialog.Builder(this)
   .setTitle(InterfaceLanguage.text(this@MainActivity,"应用网页包","Apply interface bundle"))
   .setMessage(InterfaceLanguage.text(this@MainActivity,"网页包可以改变管家界面和操作逻辑。请确认文件来自你信任的发布者。","An interface bundle can change how the app looks and behaves. Only apply bundles from publishers you trust."))
   .setNegativeButton(android.R.string.cancel, null)
   .setPositiveButton(InterfaceLanguage.text(this@MainActivity,"导入并应用","Import and apply")) { _, _ ->
    bootstrap.submit {
     try {
      val raw = contentResolver.openInputStream(uri)?.use { input ->
       val bytes = ByteArrayOutputStream()
       val chunk = ByteArray(65536)
       while (true) {
        val read = input.read(chunk)
        if (read == -1) break
        require(bytes.size() + read <= 6_000_000) { InterfaceLanguage.text(this@MainActivity,"网页包过大","The interface bundle is too large.") }
        bytes.write(chunk, 0, read)
       }
       bytes.toString("UTF-8")
      } ?: error(InterfaceLanguage.text(this@MainActivity,"无法打开网页包","Could not open the interface bundle."))
      node.presentation.run("presentation.install", raw)
      runOnUiThread { if (!isDestroyed) web.loadUrl(entryUrl) }
     } catch (e: Exception) { runOnUiThread { if (!isDestroyed) presentationMessage(e.message ?: InterfaceLanguage.text(this@MainActivity,"网页包导入失败","Could not import the interface bundle.")) } }
    }
   }.show()
 }

 private fun presentationMessage(text: String) {
  android.widget.Toast.makeText(this, text, android.widget.Toast.LENGTH_LONG).show()
 }
 override fun onNewIntent(intent:android.content.Intent){super.onNewIntent(intent);setIntent(intent);if(::node.isInitialized)ProvisionImport(this).handle(intent)}
 override fun onRequestPermissionsResult(code:Int,permissions:Array<out String>,results:IntArray){super.onRequestPermissionsResult(code,permissions,results);val active=MeshService.node;if(active?.running==true&&results.isNotEmpty()&&results[0]==android.content.pm.PackageManager.PERMISSION_GRANTED&&code==601&&active.terminals.captureDesired().optBoolean("audio"))active.submit("microphone.start","{}")}
 override fun onDestroy(){if(::web.isInitialized)internetClient.close();if(::node.isInitialized)node.listeners.remove(events);MeshService.node?.listeners?.remove(events);if(::web.isInitialized)web.destroy();bootstrap.shutdownNow();super.onDestroy()}
}
class MeshNode(val app:android.content.Context):TextToSpeech.OnInitListener{
 fun inputContext(source:String):JSONObject{if(source==id)return JSONObject().put("id",id).put("room",location()).put("resources",resources());val inputs=store.get("config/inputs")?.optJSONObject("value")?.optJSONArray("sources")?:JSONArray();for(i in 0 until inputs.length()){val input=inputs.getJSONObject(i);if(input.optString("id")==source)return JSONObject().put("id",source).put("room",input.optString("room")).put("processor_node_id",id).put("resources",JSONObject().put("camera",input.optString("videoUrl").isNotBlank()).put("audio_input",input.optString("audioUrl").isNotBlank()))};return JSONObject().put("id",source).put("room","未知位置").put("processor_node_id",id)}
 val presentation by lazy { PresentationBundle(app, this) }
 val presentationDevelopment by lazy { PresentationDevelopment(this) }
 val rooms by lazy { RoomCatalog(this) }
 val householdRecords by lazy { HouseholdRecords(this) }
 fun assistantName():String=store.get("config/voice")?.optJSONObject("value")?.optString("assistantName")?.takeIf{it.isNotBlank()}?:"小云"
 fun wakeKeyword():String=store.get("config/voice")?.optJSONObject("value")?.optString("wakeKeyword")?.takeIf{it.isNotBlank()}?:assistantName()
 fun location()=rooms.location(id,store.get("config/location/"+id)?.optString("value")?:"未知位置")
 @Volatile var testProvider:NativeFixture?=null
 val searchApi by lazy{SearchApi(this)}
 val speakers by lazy { SpeakerProfiles(this) }
 val echo=SpeechEcho()
 private fun sharePlayback(body:JSONObject){
  val now=System.currentTimeMillis()
  for(peer in peers.values.filter{it.optBoolean("trusted")&&now-it.optLong("seenAt")<8000}.distinctBy{it.optString("id")}){
   if(body.optString("phase")=="end"&&peer.optJSONObject("resources")?.optInt("voice_coordination")!=1)continue
   pool.submit{runCatching{http(peer.getString("url")+"/resource",JSONObject().put("capability","echo.reference").put("payload",body),key())}}
  }
 }
 private fun captionOnly(text:String):JSONObject{
  publish(JSONObject().put("type","caption").put("speaker",assistantName()).put("text",text).put("duration_ms",6500))
  return JSONObject().put("ok",true).put("caption_only",true)
 }
 fun playbackReferences(input:String,session:String,start:Long,end:Long):List<SpeechEcho.Spoken>{
  val room=rooms.roomId(input).ifBlank{if(input==id)"" else rooms.roomId(id)}
  return echo.playing(start,end).filter{it.local||session.isNotBlank()&&it.session==session||room.isNotBlank()&&it.source.isNotBlank()&&rooms.roomId(it.source)==room}
 }
 private fun receivePlayback(sender:String,b:JSONObject):JSONObject{
  require(sender.isNotBlank()&&sender in prefs.getStringSet("members",setOf(id))!!&&sender!=id)
  val segment=b.optString("segment").take(80)
  if(b.optString("phase")=="end")echo.finishSegment(sender,segment,b.getLong("ended_ms"))
  else echo.addAt(b.getString("text"),b.getLong("started_ms"),b.getLong("duration_ms"),source=sender,segment=segment,session=b.optString("session").take(80))
  return JSONObject().put("accepted",true)
 }

 val lanAgentManagement by lazy { LanAgentManagement(this) }
 val cloudAgent by lazy { CloudAgent(this) }
 val agentGateway by lazy { AgentGateway(this) }
 val remoteAgents by lazy { RemoteAgents(this) }
 val dialogue by lazy { VoiceDialogue(this) }
 val voiceArbiter by lazy { VoiceArbiter(this) }
 val dialogueMemory by lazy { DialogueMemory(this) }
 val listeners=java.util.concurrent.CopyOnWriteArrayList<(JSONObject)->Unit>()
 fun publish(event:JSONObject){if(!running&&event.optString("type") !in setOf("system_stopped","network_environment"))return;for(callback in listeners)try{callback(event)}catch(_:Exception){}}
 val evidence by lazy { EvidenceTools(this) }
 internal val taskMedia by lazy { TaskMedia(this) }
 internal val timeline by lazy { HouseholdTimeline(this) }
 val frameStore by lazy { FrameStore(this) }
 @Volatile var modelStage="启动中"
 val health=ConcurrentHashMap<String,String>()
 val modelPacks by lazy { ModelPacks(this) }
 val localModels by lazy { LocalModelCatalog(this) }
 val media by lazy { MemberMedia(this) }
 val updates by lazy { PeerUpdates(this) }
 val updateScheduler=Executors.newSingleThreadScheduledExecutor()
 val rules by lazy { HouseholdRules(this) }
 val scheduled by lazy { ScheduledTasks(this) }
 val memberReplicas by lazy { MemberReplicas(this) }
 val incidents by lazy { IncidentWatch(this) }
 val ledger by lazy { ActionLedger(this) }
 val household by lazy { HouseholdTools(this) }
 val householdData by lazy { HouseholdData(this) }
 val miio by lazy { MiioRegistry(this) }
 val xiaomi by lazy { XiaomiCloud(this) }
 val deviceSignals by lazy { DeviceSignals(this) }
 val monitoring by lazy { Monitoring(this) }
 val deviceStates by lazy { DeviceStatusCache(this) }
 internal val devicePresentations by lazy { DevicePresentations(this) }
 val lanReachability by lazy { LanReachability(this) }
 internal val personAppearance by lazy { PersonAppearance(this) }
 val video by lazy { VideoObserver(this) }
 val iosCapture by lazy { IosCapture(this) }
 val householdAssist by lazy { HouseholdAssistClient(this) }
 val camera by lazy { CameraCapture(this) }
 val capture by lazy { ContinuousCamera(this) }
 val recordingTransfer by lazy { RecordingTransfer(this) }
 val externalInputs by lazy { ExternalInputs(this) }
 val terminals by lazy { MeshTerminals(this) }
 val wikiStorage by lazy { WikiStorage(this) }
 internal val wikiGit by lazy { WikiGit(this) }
 internal val wiki by lazy { HouseholdWiki(this) }
 val wikiNames by lazy { WikiNames(this) }
 internal val knowledge by lazy{HouseholdKnowledge(this)}
 val wikiWrites by lazy{WikiWrites(this)}
 val wikiConflicts by lazy { WikiConflicts(this) }
 val configFields by lazy { ConfigFields(this) }
 val cluster by lazy { ClusterCoordinator(this) }
 val modelPolicy by lazy { ModelPolicy(this) };val cloudSpeech by lazy{CloudSpeech(this)};val fixedSpeechCache by lazy{FixedSpeechCache(this)}
 internal val enrollment by lazy { LanEnrollment(this) }
 val onboarding by lazy { HouseholdOnboarding(this) }
 val modelLimits by lazy{ModelLimits(this)}
 val cloudCredentials by lazy { CloudCredentials(this) };val modelGateways by lazy{ModelGateways(this)}
 val modelScheduler by lazy { ModelScheduler(this) }
 val clusterScheduler=Executors.newSingleThreadScheduledExecutor()
 internal val observedMembers by lazy { ObservedMembers(this) }
 private fun completeVision(payload:JSONObject,media:JSONObject,validateReply:((String)->Unit)?,audit:JSONObject?):JSONObject{
  val first=route("vision",payload)
  if(validateReply==null)return first
  val reply=first.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")?.optString("content").orEmpty()
  try{validateReply(reply);return first}catch(error:IllegalArgumentException){
   videoSessions.abandon(first.optString("_usage_call_id"))
   val attempt=JSONObject().put("error",error.message).put("call_id",first.optString("_usage_call_id"))
   audit?.put("first_attempt",attempt)
   media.put("revision",JSONObject().put("reply",reply).put("instruction","你上一条回复未通过 JSON 校验："+error.message+"。根据原始证据修正，按前面的 Schema 返回一个完整 JSON 对象。"))
   payload.put("_vision_route",first.optJSONObject("_route"))
   return try{route("vision",payload)}catch(failure:Exception){
    attempt.put("correction_error",failure.message)
    first
   }
  }
 }
 fun describeFrames(frames:List<ContinuousCamera.Frame>,question:String,audio:JSONObject?=null,video:JSONObject?=null,audit:JSONObject?=null,sceneReference:JSONArray=JSONArray(),attachMembers:Boolean=true,maxTokens:Int=1200,keyframeStart:Long?=null,keyframeMontage:Boolean=false,referenceCamera:String="",structuredVideo:Boolean=false,validateReply:((String)->Unit)?=null,requireAudio:Boolean=false,commonPrefix:String?=null,videoContext:String?=null,appearanceAt:Long?=null):String{val referenceItems=JSONArray();val referenceIds=if(attachMembers)appendMemberReferences(referenceItems,true,referenceCamera)else JSONArray();if(appearanceAt!=null&&referenceIds.length()>0)personAppearance.recentReferences(referenceIds,referenceCamera,appearanceAt,referenceItems);for(i in 0 until sceneReference.length())referenceItems.put(sceneReference.get(i));val media=JSONObject().put("kind",if(video==null)"images"else"video_clip").put("prompt",question).put("references",referenceItems).put("video",video).put("audio",audio?:JSONObject.NULL).put("keyframe_montage",keyframeMontage).put("structured_video",structuredVideo).put("common_prefix",commonPrefix).put("video_context",videoContext).put("requireAudio",requireAudio).put("frames",JSONArray(frames.map{f->JSONObject().put("jpeg",android.util.Base64.encodeToString(f.jpeg,android.util.Base64.NO_WRAP)).put("offset_ms",keyframeStart?.let{f.time-it})}));val payload=JSONObject().put("request",JSONObject().put("messages",JSONArray().put(JSONObject().put("role","user").put("content",question))).put("max_tokens",maxTokens));if(media!=null)payload.put("_media",media);val answer=completeVision(payload,media,validateReply,audit);if(audit!=null){val model=answer.optJSONObject("_route")?.optString("model")?:"";val actual=modelPolicy.mode(JSONObject().put("model",model));val native=video!=null&&actual=="video";if(!native)audit.put("keyframe_layout",answer.optString("_keyframe_layout","separate"));audit.put("call_id",answer.optString("_usage_call_id")).put("route",answer.optJSONObject("_route")).put("model",model).put("finish_reason",answer.optJSONArray("choices")?.optJSONObject(0)?.optString("finish_reason")).put("member_reference_ids",referenceIds).put("type",if(native)"video"else"frames").put("audio_present",if(native)video?.optBoolean("audio_present")==true else (actual=="frames_audio"||actual=="video")&&audio?.has("wav")==true).put("audio_source",if(native)"mp4_embedded"else"pcm_window").put("duration_ms",if(native)video?.optLong("ended_ms",0)?.minus(video.optLong("started_ms",0))?:0 else audio?.optLong("duration_ms",0)?:0)};return answer.getJSONArray("choices").getJSONObject(0).getJSONObject("message").optString("content")}
 fun snapshot(target:String):JSONObject{if(target.isNotBlank()&&externalInputs.source(target)!=null)return externalInputs.snapshot(target,true);if(target.isBlank()&&app.checkSelfPermission(android.Manifest.permission.CAMERA)!=android.content.pm.PackageManager.PERMISSION_GRANTED){require(!app.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_ANY)){"当前输入设备摄像头尚未授权，请授权或明确指定另一机位；不能猜测眼前物体"};val choices=peers.values.filter{it.optBoolean("trusted")&&it.optJSONObject("resources")?.optBoolean("camera")==true};require(choices.size==1){"来源设备没有可用摄像头，需要指定机位："+choices.joinToString{it.optString("id")}};return snapshot(choices[0].getString("id"))};if(target.isNotBlank()&&target!=id){val peer=peers.values.firstOrNull{it.optString("id")==target&&it.optBoolean("trusted")}?:throw Exception("指定机位不可用");return http(peer.getString("url")+"/resource",JSONObject().put("capability","camera").put("payload",JSONObject()),key())};return camera.snapshot()}
 fun appendMemberReferences(content:JSONArray,shortIds:Boolean=false,camera:String=""):JSONArray{
  val referenceIds=JSONArray()
  val people=store.prefix("people/%/profile",200)
  val members=JSONArray()
  val unavailable=JSONArray()
  for(key in observedMembers.ordered(people,camera)){
   if(!key.endsWith("/profile"))continue
   val member=key.split('/')[1]
   val profile=people.optJSONObject(key)?:continue
   if(profile.optBoolean("deleted"))continue
   if(store.get("people/$member/appearance")==null&&store.prefix("people/$member/media/",1).length()==0&&store.get("person-appearance/last/$member")==null)continue
   val observed=profile.optString("status")=="observed"
   val attached=referenceIds.length()
   if(attached>=8||(observed&&attached>=6&&camera.isBlank())){
    unavailable.put(JSONObject().put("member_id",member).put("reason","成员参考图数量上限"))
    continue
   }
   try{
    val photo=memberAssets.reference(member,true)
    val data=photo.optString("data")
    if(data.isBlank())continue
    val records=if(observed)JSONArray() else knowledge.read(JSONObject().put("kind","person").put("id",member)
     .put("name",profile.optString("name")).put("limit",16)).getJSONArray("records")
    val spouses=if(profile.optString("kind")=="person")store.eventDb.relations.core("person",member).optJSONArray("spouses") else null
    val args=JSONArray().put(profile).put(records).put(spouses?:JSONArray())
     .put(if(shortIds)"P"+(attached+1)else member).put(photo.optInt("photo_count",1))
    val reference=JSONObject(meshKernel.call("visualMemberReference",args.toString()))
    val seen=JSONObject().put("last_seen_cell",photo.optInt("last_seen_cell"))
     .put("last_seen_at",photo.optLong("last_seen_at")).put("last_seen_clothing",photo.optString("last_seen_clothing"))
    val latest=JSONArray("["+meshKernel.call("visualMemberLastSeen",JSONArray().put(seen).toString())+"]").getString(0)
    content.put(JSONObject().put("type","text").put("text",reference.getString("text")+latest))
    content.put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,"+data)))
    members.put(JSONObject().put("member_id",member).put("name",profile.optString("name"))
     .put("photo_count",photo.optInt("photo_count",1)).put("photo_ids",photo.optJSONArray("photo_ids"))
     .put("reference_bytes",data.length*3/4).put("partial",photo.optBoolean("partial"))
     .put("basic_profile_attached",reference.getBoolean("has_basics")).put("core_archive_records",reference.getInt("archive_count")))
    referenceIds.put(member)
   }catch(error:Exception){
    unavailable.put(JSONObject().put("member_id",member).put("reason",error.message))
   }
  }
  record("vision_references",JSONObject().put("members",members).put("unavailable",unavailable).put("reference_images",referenceIds.length()))
  return referenceIds
 }
 internal val taskVisual by lazy { TaskVisualContext(this) }
 fun describeImage(image:JSONObject,question:String,historical:Boolean):String {
  val at=java.time.Instant.parse(image.getString("captured_at")).toEpochMilli()
  val frame=ContinuousCamera.Frame(at,android.util.Base64.decode(image.getString("jpeg"),android.util.Base64.DEFAULT))
  val prompt=question+"\n"+(if(historical)"这是历史截图，不代表当前状态。" else "这是现场截图。")+" 采集时间："+image.getString("captured_at")+"。"+ "结合随画面提供的人物参考、同机位场景基准和相关物品候选核对。参考资料、声纹和历史位置均不能单独证明人物身份或物品当前可见。看不清就说明不确定。"
  return describeFrames(listOf(frame),prompt,sceneReference=taskVisual.parts(image.optString("camera"),at,frame.jpeg,members=false))
 }
 val videoScheduler=Executors.newScheduledThreadPool(2)
 internal val meshKernel by lazy {
  fun core(name:String)=app.assets.open("core/$name").bufferedReader().use { it.readText() }
  MeshKernel(core("mesh-rules.js"),core("video-clip-gate.js"), core("household-assist.js"),core("wiki-policy.js"))
 }
 internal fun meshMajority(size:Int)=meshKernel.call("majority",JSONArray().put(size).toString()).toInt()
 val leases by lazy { LeaseCoordinator(this) }
 @Synchronized fun members(ids:JSONArray){val known=prefs.getStringSet("members",setOf(id))!!.toMutableSet();known.add(id);for(i in 0 until ids.length())if(!membership.removed(ids.getString(i)))known.add(ids.getString(i));prefs.edit().putStringSet("members",known).commit()}
 internal val nightSignals by lazy { NightSignals(this) }
 val microphone by lazy { MicrophoneLoop(this) }
 fun record(kind:String,value:JSONObject):String{if(!running)return "";if(kind=="asr_error")health["asr"]="异常";if(kind in listOf("camera_error","model_error","microphone_error","asr_error","video_error"))publish(JSONObject().put("type","alert").put("persistent",true).put("source",kind).put("text",(if(kind=="asr_error")"语音转写异常"else if(kind=="video_error")"视觉分析异常"else"感知模块异常")+"："+value.optString("error")));value.put("kind",kind).put("timestamp",java.time.Instant.now().toString());val key="events/"+java.time.Instant.now().toString()+"/"+UUID.randomUUID();route("put",JSONObject().put("key",key).put("value",value));return key}
 fun resource(capability:String,payload:JSONObject):JSONObject{val targets=peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<30000&&it.optJSONObject("resources")?.optBoolean(if(capability=="model")"agent"else if(capability.startsWith("speaker."))"speaker"else capability)==true}.sortedBy{it.optLong("resourceLatency",99999)};var error="没有可用的"+capability+"资源";for(target in targets)try{val begin=System.currentTimeMillis();val reply=http(target.getString("url")+"/resource",JSONObject().put("capability",capability).put("payload",payload),key());target.put("resourceLatency",System.currentTimeMillis()-begin);return reply}catch(e:Exception){error=e.message?:"资源调用失败"};throw Exception(error)}

 internal val modelTraces=ModelTraces(File(app.filesDir,"model-traces"))
 val agent by lazy { AgentRuntime(this) }
 val speech=LocalSpeech(app)
 val audioWindows=AudioWindows()
 val ttsTrials by lazy { TtsTrials(this) }
 val voiceTest by lazy { VoiceTest(this) }
 val memberAssets by lazy { MemberAssets(this) }
 val voiceSamples by lazy { VoiceSamples(this) }
 val speechTasks by lazy { SpeechTasks(this) }
 val playback by lazy { PlaybackRouting(this) }
 fun deferConversationTask(b:JSONObject):JSONObject?{val target=PlaybackRouting(this).sink(b);if(target==id)return speechTasks.deferTask(b);val peer=peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==target&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?:throw Exception("任务目标终端离线");val r=http(peer.getString("url")+"/command",JSONObject().put("operation","conversation.task").put("data",b),key());return r.takeIf{it.optBoolean("accepted")}}
 fun voiceDialogues()=listOf(dialogue)+externalInputs.feeds.values.mapNotNull{it.audio?.dialogue}
 fun voiceStatus():JSONObject{val statuses=voiceDialogues().map{it.status()};return JSONObject().put("processing",statuses.any{it.optBoolean("processing")}).put("listening_until",statuses.maxOfOrNull{it.optLong("listening_until")}?:0).put("queue_depth",statuses.sumOf{it.optInt("queue_depth")})}
 val prefs=app.getSharedPreferences("private",0);val id=prefs.getString("id",null)?:UUID.randomUUID().toString().also{prefs.edit().putString("id",it).apply()}
 val lifetime=Any();val connections=ConcurrentHashMap.newKeySet<HttpURLConnection>();val incoming=ConcurrentHashMap.newKeySet<Socket>();val slots=java.util.concurrent.Semaphore(32);val pool=Executors.newCachedThreadPool();val peers=ConcurrentHashMap<String,JSONObject>();val store=MeshStore(app);val dir=File(app.filesDir,"wiki").apply{mkdirs()};val journal=File(app.filesDir,"operations.jsonl")
 val crypto=MeshCrypto{key()}
 val jobs=ConcurrentHashMap<String,String>()
 @JavascriptInterface fun submit(path:String,body:String):String{if(path=="presentation.development.pending"){val id=UUID.randomUUID().toString();jobs[id]=presentationDevelopment.pendingPreview().toString();return id};if(path=="presentation.development.decide"){val id=UUID.randomUUID().toString();pool.submit{jobs[id]=try{presentationDevelopment.decide(JSONObject(body)).toString()}catch(e:Exception){JSONObject().put("error",e.message?:"网页改造失败").toString()}};return id};if(path=="presentation.status"||path=="presentation.rollback"){val id=UUID.randomUUID().toString();jobs[id]=try{presentation.run(path,body).toString()}catch(e:Exception){JSONObject().put("error",e.message?:"网页包操作失败").toString()};return id};MeshService.service?.intercept(this,path,body)?.let{return it};val active=MeshService.node;if(active!=null&&active!==this)return active.submit(path,body);val job=UUID.randomUUID().toString();if(path=="household.reset"){Thread{jobs[job]=try{HouseholdReset.run(this,JSONObject(body).getString("mode")).toString()}catch(e:Exception){JSONObject().put("error",e.message).toString()}}.start();return job};if(path=="system.start"&&prefs.getBoolean("familyRemoved",false)){jobs[job]="{\"error\":\"终端已被移出家庭\"}";return job};if(path=="system.start"){val next=MeshService.obtain(app);if(next!==this){next.listeners.addAll(listeners);listeners.clear()};app.startForegroundService(android.content.Intent(app,MeshService::class.java));jobs[job]="{\"ok\":true}";return job};if(!running){jobs[job]=if(path=="state")JSONObject().put("membership",JSONObject().put("removed",prefs.getBoolean("familyRemoved",false))).put("id",id).put("running",false).put("data",JSONObject()).put("peers",JSONArray()).put("resources",JSONObject()).put("operationCount",0).toString()else "{\"error\":\"管家已停止\"}";return job};pool.submit{jobs[job]=local(path,body)};return job}
 @JavascriptInterface fun result(job:String):String=jobs.remove(job)?:MeshService.node?.takeIf{it!==this}?.result(job)?:""
 @Synchronized fun ops():JSONArray=store.page().getJSONArray("ops")
 var server:ServerSocket?=null;@Volatile var running=true;private val closed=java.util.concurrent.atomic.AtomicBoolean();var tts:TextToSpeech?=null;var ttsReady=false;var discovery:NsdManager.DiscoveryListener?=null;var registration:NsdManager.RegistrationListener?=null
 val listenPort get()=prefs.getString("listenPort","18880")!!.toInt()
 val scheduler=Executors.newSingleThreadScheduledExecutor()
 val nsd=app.getSystemService(NsdManager::class.java)
 init{speech.cloudTrace={id,bytes->modelTraces.save(id,"tts","mimo-v2.5-tts",bytes)};speech.beforeLocalTts={text,voice,speed,model->
   modelLimits.localReserve("tts")
   val request=JSONObject().put("text",text).put("voice",voice).put("speed",speed.toDouble())
   modelTraces.save(UUID.randomUUID().toString(),"tts",model,request.toString().toByteArray())
  };speech.beforeCloudCall={body->val ticket=modelLimits.reserve("tts",ModelLimits.estimate(body,"tts"));{usage:JSONObject->modelLimits.finish(ticket,usage)}};speech.onSegment={text,duration,segment,session->
 val now=System.currentTimeMillis()
 echo.addAt(text,now,duration,true,id,segment,session)
 sharePlayback(JSONObject().put("phase","start").put("text",text).put("started_ms",now).put("duration_ms",duration).put("segment",segment).put("session",session))
 };speech.onSegmentEnd={segment->
 val now=System.currentTimeMillis()
 echo.finishSegment(id,segment,now)
 sharePlayback(JSONObject().put("phase","end").put("segment",segment).put("ended_ms",now))
 };speech.outputEnabled=terminals::soundEnabled;speech.onPlayback={active,ticket->publish(JSONObject().put("type","speech_playback").put("active",active).put("job_id",ticket.toString()))};speech.onCloudUsage={v->record("model_call",v.put("provider",id))};speech.onCaption={text,ttl->publish(JSONObject().put("type","voice_stage").put("stage","speaking"));publish(JSONObject().put("type","caption").put("speaker",assistantName()).put("text",text).put("duration_ms",ttl))};val provision=File(app.filesDir,"provision.json");if(provision.exists()){val input=JSONObject(provision.readText());for(k in listOf("familyKey","modelUrl","modelKey","model","visionUrl","visionKey","visionModel","haUrl","haToken","searchUrl","listenPort"))if(input.has(k))prefs.edit().putString(k,input.getString(k)).commit();provision.delete()};if(!prefs.contains("familyKey"))prefs.edit().putString("familyKey",UUID.randomUUID().toString()+UUID.randomUUID().toString()).apply();tts=TextToSpeech(app,this)}
 override fun onInit(status:Int){ttsReady=status==TextToSpeech.SUCCESS;if(ttsReady)ttsReady=(tts?.setLanguage(Locale.SIMPLIFIED_CHINESE)?:-1)>=0}
 fun key()=prefs.getString("familyKey","")!!
 @Synchronized fun merge(items:JSONArray){wikiConflicts.capture(items);val before=HashMap<String,String>();val sections=HashSet<String>();for(i in 0 until items.length()){val k=items.getJSONObject(i).getString("key");if(k.startsWith("wiki/"))before.putIfAbsent(k,store.get(k)?.optString("clock")?:"");if(k.startsWith("config-fields/"))sections.add(k.split('/')[1])};store.merge(items);for(i in 0 until items.length()){val key=items.getJSONObject(i).getString("key");if(key.startsWith("scene/object-merge/")||key.startsWith("scene/object-hidden/")){publish(JSONObject().put("type","changed").put("key",key));break}};for(section in sections)configFields.rebuild(section);for((k,clock) in before){val o=store.get(k)?:continue;if(o.optString("clock")==clock)continue;val f=safeFile(k.removePrefix("wiki/"));if(o.optBoolean("deleted"))f.delete()else{f.parentFile?.mkdirs();f.writeText(o.getString("value"))}};for(i in 0 until items.length())if(items.getJSONObject(i).getString("key").contains("/asset-removals/"))items.getJSONObject(i).optJSONObject("value")?.let{memberAssets.cleanup(it)};if((0 until items.length()).any{items.getJSONObject(it).getString("key").startsWith("mesh/members/")})membership.apply()}
 val appVersion by lazy { app.packageManager.getPackageInfo(app.packageName,0).longVersionCode }
 fun resources()=JSONObject().put("night_inputs",nightSignals.snapshot()).put("night_screen",true).put("wiki_api",1).put("wiki_git",1).put("wiki_git_status",wikiGit.status()).put("household_assist",1).put("household_assist_host","android").put("voice_coordination",1).put("voice_presence",JSONObject().put("speaking",echo.playingDuring(System.currentTimeMillis(),System.currentTimeMillis()+1)).put("processing",voiceDialogues().any{it.status().optBoolean("processing")}).put("listening",running&&voiceDialogues().any{it.status().optLong("listening_until")>System.currentTimeMillis()})).put("member_replication",1).put("scheduled_tasks_api",1).put("service_running",running).put("agent_gateway",true).put("model_catalog",modelPolicy.inventory()).put("sound_control",true).put("sound_enabled",terminals.soundEnabled()).put("camera_facings",JSONArray(camera.facings())).put("capture_desired",terminals.captureDesired()).put("audio_processing",microphone.audioProcessingStatus()).put("wiki_writes",wikiWrites.status()).put("model_limit_window_seconds",3600).put("model_limits",modelLimits.status()).put("models_paused",store.get("config/model_runtime")?.optJSONObject("value")?.optBoolean("paused")==true).put("name",terminals.name(id)).put("platform","android").put("preview_stream",1).put("ios_capture_analysis",true).put("app_version",appVersion).put("api_version",4).put("sync_protocol",2).put("history_index",store.history.status()).put("device_events",true).put("device_revision",deviceSignals.revision.get()).put("external_inputs",externalInputs.localStatus()).put("model_load",modelScheduler.loadStatus()).put("model_routes",modelScheduler.status()).put("selected_routes",modelScheduler.selectedStatus()).put("capacity",cluster.capacity()).put("room",location()).put("audio_input",app.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_MICROPHONE)).put("video_input",app.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_ANY)).put("model_stage",modelStage).put("agent_model",modelPolicy.preferred("fast",prefs.getString("model","mimo-v2.6-flash")!!)).put("vision_model",modelPolicy.preferred("vision",prefs.getString("visionModel","")!!)).put("agent_status",if(cloudCredentials.available("fast")||!prefs.getString("modelKey","").isNullOrBlank()||testProvider!=null)health["model"]?:"正常"else"未配置").put("vision_status",if(cloudCredentials.available("vision")||!prefs.getString("visionKey","").isNullOrBlank())health["vision"]?:"正常"else"未配置").put("tts_model",modelPolicy.preferred("tts",speech.loadedTtsId)).put("tts_status",if(cloudCredentials.available("tts"))health["tts"]?:"正常" else speech.ttsStage).put("tts",speech.hasTts||cloudCredentials.available("tts")).put("asr",speech.asr!=null).put("asr_model",speech.asrModelId).put("asr_status",health["asr"]?:if(speech.asr!=null)"正常"else"未部署").put("miio",miio.configured()||xiaomi.configured()).put("xiaomi_logged_in",xiaomi.configured()).put("xiaomi_credential_sync",1).put("xiaomi_credential_version",xiaomi.credentialVersion()).put("xiaomi_region",prefs.getString("xiaomiRegion","cn")).put("xiaomi_devices",if(xiaomi.configured())xiaomi.count()else 0).put("speaker",speakers.extractor!=null).put("diarization",speakers.diarizer!=null).put("preview",true).put("recording",capture.status().optBoolean("recording")).put("capture",capture.status()).put("microphone_active",microphone.running&&microphone.transcribing).put("video_enabled",store.get("config/video")?.optJSONObject("value")?.optBoolean("enabled")?:false).put("video_interval_seconds",0).put("video_selection","local_visual_gate").put("video_max_clip_seconds",minOf(4.0,store.get("config/video")?.optJSONObject("value")?.optDouble("clipSeconds",4.0)?:4.0)).put("camera",app.checkSelfPermission(android.Manifest.permission.CAMERA)==android.content.pm.PackageManager.PERMISSION_GRANTED).put("home",testProvider!=null||!prefs.getString("haToken","").isNullOrBlank()).put("vision",cloudCredentials.available("vision")||!prefs.getString("visionKey","").isNullOrBlank()).put("agent",cloudCredentials.available("fast")||testProvider!=null||!prefs.getString("modelKey","").isNullOrBlank())
 @Synchronized private fun dashboardLayout():JSONObject {
  val key="dashboard-layout-local"
  prefs.getString(key,null)?.let{return JSONObject(it)}
  val initial=store.get("config/dashboard_layout")?.optJSONObject("value")?:JSONObject().put("rooms",JSONObject())
  prefs.edit().putString(key,initial.toString()).apply()
  return initial
 }
 @Synchronized private fun saveDashboardLayout(change:JSONObject):JSONObject {
  val args=JSONArray().put(dashboardLayout()).put(change)
  val value=JSONObject(meshKernel.call("dashboardLayout",args.toString()))
  prefs.edit().putString("dashboard-layout-local",value.toString()).apply()
  return JSONObject().put("value",value)
 }
 fun state(compact:Boolean=false,view:String="")=JSONObject().put("membership",membership.status()).put("running",running).put("id",id).put("name",terminals.name(id)).put("room",location()).put("room_id",rooms.roomId(id)).put("data",store.data(true,view.ifBlank{"总览"})).put("peers",JSONArray(peers.values.toList())).put("terminals",terminals.list()).put("cluster",cluster.status()).put("onboarding",onboarding.status()).put("pairing_requests",enrollment.pending()).put("internet_terminals",if(view in listOf("","总览","组网","设备"))enrollment.internetTerminals()else JSONArray()).put("syncing",peers.values.any{it.optBoolean("syncing")}||wikiConflicts.pending()).put("resources",resources()).put("operationCount",store.count()).put("microphone",microphone.running&&microphone.transcribing).put("voice_test_until",voiceTest.until).put("voice",voiceStatus()).put("xiaomi",xiaomi.status())
 @JavascriptInterface fun local(path:String,body:String):String{val b=try{JSONObject(body.ifBlank{"{}"})}catch(_:Exception){return JSONObject().put("error","无效请求").toString()};val receipt=try{route(path,b)}catch(e:Exception){JSONObject().put("error",e.message?:"请求失败")};try{householdRecords.audit(path,b,receipt)}catch(_:Exception){};return receipt.toString()}
 fun route(path:String,b:JSONObject):JSONObject { check(running){"管家已停止"};return when(path){
 "night.status"->nightSignals.status()
 "terminal.remove.preview"->membership.preview(b)
 "terminal.remove"->membership.remove(b)
 "terminal.removed"->membership.accept(b)
 "onboarding.lan.discover"->enrollment.discover()
 "onboarding.lan.request"->enrollment.request(b)
 "onboarding.lan.status"->enrollment.outgoing()
 "onboarding.lan.poll"->enrollment.poll()
 "enrollment.decide"->enrollment.decide(b)
 "enrollment.decide.forward"->enrollment.decide(b,true)
 "onboarding.finish"->onboarding.finish(b)
 "onboarding.home"->{require(prefs.getString("familySetupStep","") in setOf("models","home")){"当前不在新家庭引导中"};prefs.edit().putString("familySetupStep","home").commit();JSONObject().put("saved",true)}
 "onboarding.complete"->{prefs.edit().putString("familySetupStep","done").commit();startHouseholdWorkers();JSONObject().put("saved",true)}
 "device.changed"->deviceSignals.receive(b)
 "echo.reference"->{echo.addAt(b.getString("text"),b.getLong("started_ms"),b.getLong("duration_ms"));JSONObject().put("accepted",true)}
 "recording.transfer"->recordingTransfer.receive(b)
 "input.auth"->externalInputs.authorize(b)
 "input.frame"->(externalInputs.feeds[b.getString("source")]?:throw Exception("当前节点未持有此输入源")).frame(b.optBoolean("persist"))
 "inputs.list"->JSONObject().put("sources",externalInputs.status())
 "action.vote"->ledger.vote(b)
 "recordings.protect"->capture.recordings.protect(b)
 "update.status"->updates.status()
 "update.check"->updates.check()
 "update.install"->updates.install()
 "update.resource"->updates.serve(b)
 "terminal.rename"->terminals.rename(b)
 "terminal.capture"->terminals.capture(b)
 "rooms.list"->rooms.list()
 "rooms.save"->rooms.save(b)
 "rooms.assign"->rooms.assign(b)
 "rooms.delete"->rooms.remove(b)
 "rooms.sync"->xiaomi.refreshRooms()
 "records.errors.detail"->store.history.errorDetail(b.getString("key"))
 "records.errors.unread"->householdRecords.errorUnread(b.optBoolean("mark_read"))
 "records.errors"->store.history.errors(b)
 "records.operations"->householdRecords.operations(b)
 "member.appearance.supplement"->personAppearance.assets(b)
 "records.categories"->knowledge.categories
 "records.life"->householdRecords.life(b)
 "records.publish"->householdRecords.publish(b)
 "monitor.records"->monitoring.records(b)
 "monitor.frame"->monitoring.frame(b)
 "monitor.tasks"->monitoring.tasks()
 "rules.delete"->monitoring.removeRule(b)
 "schedule.history"->JSONObject().put("records",store.scheduleIndex.history(b.getString("id")))
 "schedule.list"->scheduled.list(b)
 "schedule.save"->scheduled.save(b)
 "schedule.finish"->scheduled.finish(b)
 "schedule.cancel"->scheduled.cancel(b)
 "assist.list","assist.finish","assist.gesture.answer","assist.gesture.disable"->householdAssist.command(path,b)
 "schedule.deliver"->scheduled.deliver(b)
 "rules.list"->JSONObject().put("rules",rules.list())
 "rules.save"->rules.save(b)
 "incident.ack"->incidents.acknowledge(b)
 "life.find"->timeline.find(b)
 "life.care"->timeline.care(b)
 "life.care.pending"->JSONObject().put("question",timeline.routineCare.pending(b.optString("member_id"))?:JSONObject.NULL)
 "life.care.answer"->timeline.routineCare.answer(b.getString("member_id"),b.getString("response"),b.getString("question_id"))
 "life.evidence"->timeline.evidence(b)
 "life.clip"->timeline.originalClip(b)
 "life.detail"->timeline.detail(b)
 "life.screen.suggest"->timeline.screenSuggestion(b.optString("camera"))
 "life.detail.frame"->timeline.detailFrame(b)
 "relations.entities"->{
  if(b.optString("kind")=="terminal"){
   val terms=terminals.list();val query=b.optString("query").take(100)
   JSONObject().put("entities",JSONArray((0 until terms.length()).asSequence().map{terms.getJSONObject(it)}
    .filter{!it.optBoolean("external")&&it.optString("name").contains(query,true)}.take(12).toList()))
  }else{
   val found=knowledge.lookup(JSONObject(b.toString()).put("limit",12)).optJSONArray("entities")?:JSONArray()
   JSONObject().put("entities",JSONArray((0 until found.length()).map{found.getJSONObject(it)}
    .filter{b.optString("kind")!="device"||it.optString("source")!="mesh-terminal"}))
  }
 }
 "relations.list"->timeline.sceneKnowledge.canonicalizeRelations(store.eventDb.relations.list(household.entityFilters(b)))
 "relations.core"->{
  val kind=b.getString("kind");val id=b.getString("id")
  val aliases=if(kind=="object"&&id.isNotBlank())timeline.sceneKnowledge.objectIdentity(id).second else emptyList()
  store.eventDb.relations.core(kind,id,aliases)
 }
 "relations.get"->store.eventDb.relations.get(b.getString("id"))
 "relations.save"->store.eventDb.relations.plan(b).also{row->route("put",JSONObject().put("key",EntityRelations.PREFIX+row.getString("id")).put("value",row))}
 "relations.delete"->{val id=b.getString("id");store.eventDb.relations.get(id);route("put",JSONObject().put("key",EntityRelations.PREFIX+id).put("deleted",true));JSONObject().put("deleted",true)}
 "events.lifecycle"->VideoEventLifecycle(this).let{if(b.has("observation_key"))it.forObservation(b.optString("observation_key")) else it.read(b)}
 "events.activities"->store.eventDb.activities(household.entityFilters(b))
 "events.query"->household.queryEvents(b)
 "events.read"->household.events(b)
 "remember"->household.remember(b)
 "correction"->household.correction(b)
 "config.read"->household.readConfig(b)
 "device.presentation.adapt"->devicePresentations.adapt(b)
 "household.region.initialize"->household.initializeRegion()
 "configure"->household.config(b)
 "models.local.list"->localModels.list()
 "models.local.install"->localModels.submit(b,true)
 "models.local.activate"->localModels.submit(b,false)
 "models.local.release"->localModels.release(b.getString("id"))
 "models.list"->modelPacks.list()
 "models.begin"->modelPacks.begin(b)
 "models.cancel"->modelPacks.cancel(b)
 "models.status"->modelPacks.status(b)
 "models.chunk"->modelPacks.chunk(b)
 "models.commit"->modelPacks.commit(b)
 "models.activate"->modelPacks.activate(b)
 "models.remove"->modelPacks.remove(b)
 "xiaomi.login"->{xiaomi.region(b.optString("region","cn"));app.startActivity(android.content.Intent(app,XiaomiLoginActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK));JSONObject().put("opened",true)}
 "xiaomi.connect"->XiaomiAuth(this).connect(b.optString("userAgent"))
 "xiaomi.check"->MiioTransport.checks()
 "xiaomi.share"->xiaomi.enableSharing()
 "xiaomi.status"->xiaomi.status()
 "xiaomi.cameras","xiaomi.camera.set"->externalInputs.cameraCommand(path,b)
 "xiaomi.refresh"->xiaomi.refreshHousehold()
 "xiaomi.logout"->xiaomi.logout()
 "miio.add"->miio.add(b)
 "miio"->{val op=b.optString("operation","rpc");when(op){"list"->{val list=xiaomi.list();val seen=(0 until list.length()).map{list.getJSONObject(it).getString("did")}.toHashSet();val lan=miio.list();for(i in 0 until lan.length())if(seen.add(lan.getJSONObject(i).getString("did")))list.put(lan.getJSONObject(i));JSONObject().put("devices",list)};"spec"->if(xiaomi.has(b.getString("did")))xiaomi.spec(b.getString("did"))else if(miio.has(b.getString("did")))miio.spec(b.getString("did"))else resource("miio",b);else->if(xiaomi.has(b.getString("did")))xiaomi.rpc(b)else if(miio.has(b.getString("did")))miio.rpc(b)else resource("miio",b)}}
 "devices"->{val devices=JSONArray();val seen=HashSet<String>();var haError="";try{val ha=route("ha",JSONObject().put("path","states")).optJSONArray("items")?:JSONArray();for(i in 0 until ha.length()){val d=ha.getJSONObject(i);d.put("source","ha").put("id",d.optString("entity_id")).put("name",d.optJSONObject("attributes")?.optString("friendly_name",d.optString("entity_id")));devices.put(d)}}catch(e:Exception){haError=e.message?:"HA不可用"};val local=route("miio",JSONObject().put("operation","list")).getJSONArray("devices");for(i in 0 until local.length()){val d=local.getJSONObject(i);if(seen.add(d.getString("id")))devices.put(d)};for(peer in peers.values.filter{it.optBoolean("trusted")&&it.optJSONObject("resources")?.optBoolean("miio")==true})try{val list=http(peer.getString("url")+"/resource",JSONObject().put("capability","miio").put("payload",JSONObject().put("operation","list")),key()).getJSONArray("devices");for(i in 0 until list.length()){val d=list.getJSONObject(i);if(seen.add(d.getString("id")))devices.put(d)}}catch(_:Exception){};run{val all=terminals.list();for(i in 0 until all.length()){val t=all.getJSONObject(i);if(t.optBoolean("external")||!(t.optBoolean("self")||t.optBoolean("trusted")||t.optBoolean("paired")))continue;val tid=t.getString("id");if(seen.add(tid))devices.put(JSONObject().put("id",tid).put("name",t.optString("name",terminals.name(tid))).put("room",t.optString("room")).put("source","mesh-terminal").put("state",if(t.optBoolean("online"))"在线"else"unavailable").put("connectivity",if(t.optBoolean("online"))"online"else"offline").put("state_status","ok").put("terminal",t).put("common_fields",JSONArray()))};JSONObject().put("devices",rooms.decorate(devices)).put("ha_status",haError.ifBlank{"ok"})}}
 "speaker.enroll"->{speakers.load();if(speakers.extractor==null)return resource("speaker.enroll",b);val raw=android.util.Base64.decode(b.getString("pcm"),android.util.Base64.NO_WRAP);val buf=java.nio.ByteBuffer.wrap(raw).order(java.nio.ByteOrder.LITTLE_ENDIAN);speakers.enroll(b.getString("memberId"),b.getString("name"),FloatArray(raw.size/2){buf.short/32768f},b.optString("input_device_id",id))}
 "member.thumbnail"->memberAssets.portrait(b.getString("memberId"),b.optBoolean("localOnly"))
 "member.assets.import"->MemberMigration(this).importAsset(b)
 "member.assets.thumbnail"->memberAssets.thumbnail(b)
 "member.assets.summary"->memberAssets.summary()
 "member.assets.list"->memberAssets.list(b)
 "member.assets.get"->memberAssets.read(b)
 "member.assets.play"->memberAssets.play(b)
 "member.assets.stop"->memberAssets.stopPlayback()
 "member.assets.update"->memberAssets.update(b)
 "member.enroll.media"->synchronized(camera){media.enroll(b)}
 "member.observed.manage"->observedMembers.manage(b)
 "member.create"->{val name=b.getString("name").trim();require(name.length in 1..80);val member=b.optString("memberId").ifBlank{UUID.randomUUID().toString()};require(member.matches(Regex("[A-Za-z0-9_-]{1,80}")));val previous=store.get("people/$member/profile")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value");require(previous?.optString("status") !in setOf("merged","removed")){"档案已移除或合并"};val profile=JSONObject(previous?.toString()?:"{}").put("id",member).put("name",name).put("kind",previous?.optString("kind")?:b.optString("kind","person")).put("details",b.optString("details"));if(b.optBoolean("promote")){require(previous?.optString("status")=="observed"){"请选择陌生档案"};profile.put("status","family")};route("put",JSONObject().put("key","people/"+member+"/profile").put("value",profile));JSONObject().put("member",profile)}
 "member.enroll.voice"->media.voice(b)
 "microphone.start"->{if(!b.optBoolean("_capture_reconcile"))household.config(JSONObject().put("key","terminal_capture").put("patch",true).put("value",JSONObject().put("nodes",JSONObject().put(id,JSONObject().put("audio",true)))));if(!b.optBoolean("testing"))voiceTest.until=0;if(!b.optBoolean("_capture_reconcile"))prefs.edit().putBoolean("microphoneDesired",true).apply();require(app.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED){"尚无麦克风权限，请在应用权限中授权"};localModels.prepareSpeechDefaults();if(!localModels.speechCaptureReady())return JSONObject().put("ok",true).put("preparing",true);MeshService.enableMicrophone();microphone.start();JSONObject().put("ok",true)}
 "microphone.stop"->{if(!b.optBoolean("_capture_reconcile"))household.config(JSONObject().put("key","terminal_capture").put("patch",true).put("value",JSONObject().put("nodes",JSONObject().put(id,JSONObject().put("audio",false)))));if(!b.optBoolean("_capture_reconcile"))prefs.edit().putBoolean("microphoneDesired",false).apply();microphone.pauseTranscription();dialogue.pause();JSONObject().put("ok",true)}
 "asr"->modelScheduler.run("asr",b)
 "asr.direct"->{modelLimits.localReserve("asr");modelLimits.localReserve("speaker");if(speech.asr==null)throw Exception("本机转写模型未就绪")else{val callId=UUID.randomUUID().toString();modelTraces.save(callId,"asr",speech.asrModelId,JSONObject().put("pcm",b.getString("pcm")).toString().toByteArray());val raw=android.util.Base64.decode(b.getString("pcm"),android.util.Base64.NO_WRAP);val buf=java.nio.ByteBuffer.wrap(raw).order(java.nio.ByteOrder.LITTLE_ENDIAN);val samples=FloatArray(raw.size/2){buf.short/32768f};speakers.transcribe(samples).put("trace_call_id",callId).put("provider",id).put("asr_model",speech.asrModelId).put("asr_status",health["asr"]?:if(speech.asr!=null)"正常"else"未部署").put("audio_seconds",samples.size/16000.0)}}
 "tts"->modelScheduler.run("tts",b)
 "tts.direct"->{if(!speech.hasTts)throw Exception("本机语音合成模型未就绪");val generationAt=System.nanoTime();val audio=speech.synthesize(b.getString("text"), (store.get("config/tts")?.optJSONObject("value")?:JSONObject()).optInt("speaker",if(speech.loadedTtsId=="mimo-cloud-tts")0 else 30),(store.get("config/tts")?.optJSONObject("value")?:JSONObject()).optDouble("speed",1.0).toFloat(),useCache=!b.optBoolean("fresh",false));val bytes=java.nio.ByteBuffer.allocate(audio.samples.size*4).order(java.nio.ByteOrder.LITTLE_ENDIAN);audio.samples.forEach{bytes.putFloat(it)};JSONObject().put("samples",android.util.Base64.encodeToString(bytes.array(),android.util.Base64.NO_WRAP)).put("rate",audio.sampleRate).put("generation_ms",(System.nanoTime()-generationAt)/1000000).put("pack_id",speech.loadedTtsId).put("speed_applied",speech.loadedTtsId!="mimo-cloud-tts").put("cache_hit",speech.lastCacheHit)}
 "video.check"->VisualGate.checks()
 "voice.check"->if(b.optString("scenario")=="arbitration"){require(android.os.Build.HARDWARE in listOf("ranchu","goldfish")&&(app.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)!=0);JSONObject().put("accepted",voiceArbiter.claim(b.getString("text"),b.getLong("started_ms")))}else ContinuationWindow.checks().put("output",AgentOutput.checks()).put("speaker_match",SpeakerMatch.checks()).put("echo",echo.checks()).put("playback_policy",ConversationVoices().playbackChecks()).put("cloud_wav",CloudWav.checks())
 "speech.cue"->{testProvider?.groupFixture?.let{require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));it.cues++;return JSONObject().put("synthetic",true)};playback.cue(b)}
 "agent"->{
  val member=b.optString("member_id")
  val speaker=if(member.isBlank())b.optJSONObject("speaker") else{
   require(member.matches(Regex("[A-Za-z0-9_-]{1,100}"))){"成员编号无效"}
   val op=store.get("people/$member/profile")?.takeUnless{it.optBoolean("deleted")}
   val profile=op?.optJSONObject("value")
   require(profile!=null&&profile.optString("kind")!="pet"&&profile.optString("status") !in setOf("observed","merged","removed")){"所选成员已不存在或不能作为发言身份"}
   JSONObject().put("name",profile.getString("name")).put("member_id",member).put("identity_basis","text_selection")
  }
  agent.run(b.getString("text"),b.optString("mode","fast"),speaker=speaker,conversation=b.optString("conversation_id"),
   continuation=b.optBoolean("continuation"),decisionOnly=b.optBoolean("decision_only"),inputDevice=b.optString("inputDevice",id),
   contextMessages=b.optJSONArray("context_messages"),textInput=true,textRequestId=b.optString("text_request_id"))
 }
 "usage.stats"->store.usage.query(b)
 "archive"->agent.archive()
 "speech.load"->{val r=speech.load();speakers.load();r.put("speaker",speakers.extractor!=null).put("diarization",speakers.diarizer!=null)}
 "speech.test"->speech.test()
 "speech.audition"->{require(terminals.soundEnabled()){"当前终端已静音"};ttsTrials.begin(b)}
 "speech.jobs"->ttsTrials.status()
 "voice.test"->voiceTest.configure(b)
 "speech.unload"->{speech.unloadTts();JSONObject().put("unloaded",true)}
 "system.stop"->{android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({app.stopService(android.content.Intent(app,MeshService::class.java))},300);JSONObject().put("ok",true)}
 "frame"->evidence.frame(b)
 "frame.describe"->{val image=evidence.frame(b);val answer=describeImage(image,b.optString("question","说明这张历史截图中可见的目标及位置，不当作当前现场。"),historical=true);val jpeg=image.optString("jpeg")
  if(b.optBoolean("_previewForTask")&&jpeg.isNotBlank()){
   val capturedAt=image.optString("captured_at")
   val preview=taskMedia.save("image",jpeg,JSONObject().put("historical",false)
    .put("at_ms",runCatching{java.time.Instant.parse(capturedAt).toEpochMilli()}.getOrDefault(System.currentTimeMillis()))
    .put("source_device_id",image.optString("source_device_id",image.optString("camera",id))))
   image.put("media_id",preview.getString("media_id"))
  }
  image.remove("jpeg");image.put("observation",answer)}
 "model.trace.list"->modelTraces.list(b)
 "model.trace.read"->modelTraces.read(b)
 "task.media.open"->taskMedia.open(b.getString("media_id"))
 "task.media.audio"->taskMedia.localAudio(b.getString("file"),b.optDouble("seconds",12.0),b.optDouble("offset_seconds",b.optDouble("offset",0.0)))
 "audio.review"->evidence.audio(b)
 "object.find"->evidence.find(b)
 "attention.check"->AttentionWake(this).check()
 "household.recent"->householdData.recent(b)
 "household.data"->householdData.local(b)
 "household.video.frames"->householdData.frames(b)
 "household.video"->householdData.video(b)
 "recordings.check"->capture.recordings.inspect(b.getString("file"))
 "recordings.open"->capture.recordings.open(b)
 "recordings.chunk"->capture.recordings.chunk(b)
 "recordings.list"->capture.recordings.list(b)
 "mesh.devices"->JSONObject().put("terminals",terminals.list())
 "life.object.merge"->timeline.sceneKnowledge.mergeObjects(b.optJSONArray("ids")?:JSONArray().put(b.getString("a")).put(b.getString("b")))
 "life.object.edit"->timeline.sceneKnowledge.editObject(b)
 "life.object.delete"->timeline.sceneKnowledge.deleteObject(b.getString("id"))
 "life.object.profile"->timeline.sceneKnowledge.objectProfile(b.getString("id"))
 "life.object.event.photo"->timeline.sceneKnowledge.objectEventPhoto(b)
 "life.object.photo.original"->timeline.sceneKnowledge.objectPhotoOriginal(b.getString("id"),b.getString("photo_id"))
 "life.object.detail"->timeline.sceneKnowledge.let{if(b.optBoolean("summary"))it.objectSummary(b.getString("id"),b.optBoolean("gallery"))else it.objectDetail(b.getString("id"))}
 "records.profile"->if(b.optString("kind")=="object"&&b.optString("id").startsWith("scene/object/"))timeline.sceneKnowledge.objectProfile(b.getString("id")) else knowledge.read(b)
 "records.evidence"->knowledge.evidence(b.optJSONArray("keys")?:JSONArray(),b.optString("member"))
 "life.object.list"->timeline.sceneKnowledge.objectList(b)
 "life.object.references"->timeline.sceneKnowledge.referenceList(b.getString("query"),b.optBoolean("include_images"))
 "scene.baseline.recalibrate"->timeline.sceneKnowledge.manualRecalibrate(b.optString("camera"))
 "scene.map"->store.get("scene/household")?.optJSONObject("value")?:JSONObject()
 "scene.baseline.frame"->{
  val source=b.optString("camera",id)
  val owner=if(externalInputs.source(source)!=null)externalInputs.ownerId(source)else source
  if(owner==id)SceneBaseline(this,source).savedFrame(b.optLong("before_at_ms",Long.MAX_VALUE)) else {
   require(!b.optBoolean("_local_only")){"基准来源与当前终端不符"}
   val peer=peers.values.firstOrNull{it.optString("id")==owner&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<30000}?:throw Exception("来源终端离线")
   http(peer.getString("url")+"/resource",JSONObject().put("capability","scene.baseline.frame").put("payload",JSONObject().put("camera",source).put("before_at_ms",b.opt("before_at_ms")).put("_local_only",true)),key())
  }
 }
 "scene.baseline"->timeline.sceneKnowledge.summary(b.optString("camera",id))
 "camera.preview"->terminals.preview(b)
 "camera.snapshot"->snapshot(b.optString("camera"))
 "camera.describe"->{val image=snapshot(b.optString("camera"));val answer=describeImage(image,b.optString("question","描述当前画面里可核实的人物、活动和物品。"),historical=false);image.remove("jpeg");image.put("observation",answer)}
 "attention"->{val duration=b.optInt("durationMinutes",10);val sensitivity=if(b.has("sensitivityMultiplier"))b.optDouble("sensitivityMultiplier")else 1/b.optDouble("thresholdScale",.5);require(duration in 1..120&&sensitivity in 1.0..10.0){"关注任务最多120分钟，画面敏感度倍率须为 1–10"};val target=b.optString("camera").ifBlank{id};if(target==id)require(app.checkSelfPermission(android.Manifest.permission.CAMERA)==android.content.pm.PackageManager.PERMISSION_GRANTED){"当前机位尚无摄像头权限，未保存关注任务"};require(target==id||externalInputs.source(target)?.optString("videoUrl")?.isNotBlank()==true||peers.values.any{it.optString("id")==target});val data=store.data();val targets=data.keys().asSequence().filter{it.startsWith("config/attention/")}.mapNotNull{data.optJSONObject(it)}.filter{it.optLong("expiresAt")>System.currentTimeMillis()&&it.optBoolean("enabled",true)}.map{it.optString("camera")}.toSet()+target;require(targets.size<=2){"同时最多关注2个机位"};val attention=b.optString("attentionId").ifBlank{UUID.randomUUID().toString()};require(attention.matches(Regex("[A-Za-z0-9_-]{1,100}")));require(b.getString("text").length in 1..2000);val config=JSONObject().put("camera",target).put("text",b.getString("text")).put("object_name",b.optString("object_name").trim().take(100)).put("triggerMode","threshold_only").put("sensitivityMultiplier",sensitivity).put("thresholdScale",1/sensitivity).put("expiresAt",System.currentTimeMillis()+duration*60000).put("enabled",true);route("put",JSONObject().put("key","config/attention/"+attention).put("value",config));JSONObject().put("id",attention).put("configuration",config)}
 "attention.stop"->{require(b.getString("attentionId").matches(Regex("[A-Za-z0-9_-]{1,100}")));route("put",JSONObject().put("key","config/attention/"+b.getString("attentionId")).put("deleted",true));JSONObject().put("ok",true)}
 "state"->state(true,b.optString("view")).apply{
  if(b.optString("view").let{it.isBlank()||it=="总览"})put("dashboard_layout",dashboardLayout())
 }
 "dashboard.layout.save"->saveDashboardLayout(b)
 "put"->{val k=b.getString("key");if(k.startsWith("wiki/"))wikiWrites.guard(b);if(k=="config/voice"&&!b.optBoolean("deleted")){val v=b.getJSONObject("value");val max=v.optDouble("maxSeconds",10.0);val silence=v.optDouble("silenceSeconds",1.0);require(max in 2.0..30.0&&silence in .3..3.0&&silence<max);require(v.optInt("continuationSeconds",10) in 0..60);require(v.optString("wakeKeyword","小云").length in 1..20)};require(!k.contains("secret",true)&&!k.contains("apiKey",true));val o=JSONObject().put("id",UUID.randomUUID().toString()).put("node",id).put("key",k).put("value",b.opt("value")).put("deleted",b.optBoolean("deleted")).put("base_clock",b.optString("base_clock")).put("clock",store.clock(id));b.optJSONArray("parent_clocks")?.let{require(it.length()<=8);o.put("parent_clocks",it)};merge(JSONArray().put(o));publish(JSONObject().put("type","changed").put("key",k));JSONObject().put("ok",true)}
 "invitation"->membership.invitation()
 "wiki.write.request"->wikiWrites.receive(b)
 "model.limits.status"->modelLimits.status()
 "model.limits.vote"->modelLimits.vote(b)
 "model.limits.configure"->modelLimits.configure(b)
 "model.limits.reset"->modelLimits.reset(b)
 "model.gateways.list"->modelGateways.list()
 "model.gateways.save"->modelGateways.save(b)
 "model.gateways.remove"->modelGateways.remove(b)
 "private.configure"->route("private",b)
 "private"->{val allowedPrivate=setOf("inputCredentials","modelCredentials","familyKey","modelUrl","modelKey","model","visionUrl","visionKey","visionModel","haUrl","haToken","searchUrl");require(b.keys().asSequence().all{it in allowedPrivate}){"包含未知的私有配置字段"};b.optJSONObject("inputCredentials")?.let{values->require(values.toString().length<=40000);for(source in values.keys()){require(source.matches(Regex("[A-Za-z0-9_-]{1,80}")));if(values.isNull(source))continue;val entry=values.getJSONObject(source);require(entry.keys().asSequence().all{it in listOf("username","password","bearer")})};val saved=JSONObject(prefs.getString("inputCredentials","{}")!!);for(source in values.keys())if(values.isNull(source))saved.remove(source)else saved.put(source,values.getJSONObject(source));prefs.edit().putString("inputCredentials",saved.toString()).apply()};b.optJSONObject("modelCredentials")?.let{credentials->for(ref in credentials.keys()){require(ref.matches(Regex("[A-Za-z0-9_-]{1,80}")));require(credentials.getString(ref).length in 1..4000);prefs.edit().putString("modelCredential."+ref,credentials.getString(ref)).apply()}};if(b.has("familyKey"))require(b.getString("familyKey").length>=32){"家庭密钥至少32字符"};if(b.has("familyKey")&&b.getString("familyKey")!=key()){require(b.getString("familyKey").length>=32){"家庭密钥至少32字符"};prefs.edit().putStringSet("members",setOf(id)).commit();for(p in peers.values){p.put("trusted",false);p.put("sentCursor",0);p.put("receivedCursor",0)}};for(k in listOf("familyKey","modelUrl","modelKey","model","visionUrl","visionKey","visionModel","haUrl","haToken","searchUrl"))if(b.has(k))prefs.edit().putString(k,b.getString(k)).apply();prefs.edit().putLong("modelRevision",System.currentTimeMillis()).apply();JSONObject().put("ok",true)}
 "conversation.task"->{require(b.toString().length<=12000&&b.optString("text").isNotBlank());speechTasks.deferTask(b)?:JSONObject().put("accepted",false)}
 "speak"->speechTasks.submit(b)
 "speech.cancel"->speechTasks.cancel(b.getString("job_id"))
 "speech.status"->speechTasks.status(b.getString("job_id"))
 "speech.deliver"->{testProvider?.groupFixture?.let{return it.deliver(b)};testProvider?.conversationFixture?.let{return it.deliver(b)};val sink=playback.sink(b);if(sink!=id)return playback.deliver(sink,b);if(!terminals.soundEnabled())return captionOnly(b.getString("text"));if(speech.hasTts||peers.values.any{it.optBoolean("trusted")&&it.optJSONObject("resources")?.optBoolean("tts")==true}){val cfg=store.get("config/tts")?.optJSONObject("value")?:JSONObject();val delivery=try{speech.speak(b.getString("text"),cfg.optInt("speaker",if(speech.loadedTtsId=="mimo-cloud-tts")0 else 30),cfg.optDouble("speed",1.0).toFloat(),b.optString("_conversation"))}catch(error:Exception){if(terminals.soundEnabled())throw error;return captionOnly(b.getString("text"))};if(!terminals.soundEnabled())return captionOnly(b.getString("text"));record("speech_delivery",JSONObject(delivery.toString()).put("text",b.getString("text")).put("engine",speech.loadedTtsId));return delivery.put("ok",true).put("engine",speech.loadedTtsId)};if(peers.values.any{it.optBoolean("trusted")&&it.optJSONObject("resources")?.optBoolean("tts")==true}){for(part in b.getString("text").chunked(60)){val remote=resource("tts",JSONObject().put("text",part));val raw=android.util.Base64.decode(remote.getString("samples"),android.util.Base64.NO_WRAP);val buf=java.nio.ByteBuffer.wrap(raw).order(java.nio.ByteOrder.LITTLE_ENDIAN);val duration=raw.size/4*1000L/remote.getInt("rate");echo.add(part,duration);publish(JSONObject().put("type","caption").put("speaker",assistantName()).put("text",part).put("duration_ms",duration));speech.play(FloatArray(raw.size/4){buf.float},remote.getInt("rate"))};return JSONObject().put("ok",true).put("engine","peer-vits")};if((store.get("config/tts")?.optJSONObject("value")?.optString("engine")?:"")!="system")throw Exception("尚未选择语音合成模型；请在模型管理中安装并激活");if(!ttsReady)throw Exception("系统TTS尚未就绪");android.os.Handler(android.os.Looper.getMainLooper()).post{if(terminals.soundEnabled())tts?.speak(b.getString("text"),TextToSpeech.QUEUE_FLUSH,null,UUID.randomUUID().toString())};JSONObject().put("ok",true).put("engine","Android offline voice (availability depends on installed voice)")}
 "vision"->modelScheduler.run("vision",b)
 "vision.direct"->{if(prefs.getString("visionKey","").isNullOrBlank())throw Exception("本机未配置视觉模型");val url=prefs.getString("visionUrl","")!!;require(url.startsWith("https://")||(android.os.Build.HARDWARE in listOf("ranchu","goldfish")&&url.startsWith("http://127.0.0.1:")));val chosen=JSONObject().put("model",prefs.getString("visionModel",""));val visionAudit=JSONObject();val request=(if(b.has("_media")&&modelPolicy.mode(chosen)!=null)modelPolicy.vision(b.getJSONObject("request"),b.optJSONObject("_media"),chosen,visionAudit)else b.getJSONObject("request")).put("model",prefs.getString("visionModel","")).put("stream",false);request.put("max_tokens",request.optInt("max_tokens",1200));if(URL(url).host.endsWith("xiaomimimo.com"))request.put("thinking",JSONObject().put("type","disabled"));cloudCall("vision",url,request,prefs.getString("visionKey","")!!,b.optString("_stage","vision"),modelPolicy.videoDuration(b.optJSONObject("_media"))).apply{if(visionAudit.has("layout"))put("_keyframe_layout",visionAudit.getString("layout"))}}
 "agent.gateway.list"->agentGateway.list()
 "agent.gateway.invite"->agentGateway.invite(b)
 "agent.gateway.remove"->agentGateway.remove(b.getString("id"))
 "model"->modelScheduler.run("model",b)
 "model.direct"->{testProvider?.let{return it.model(b.getJSONObject("request"))};if(prefs.getString("modelKey","").isNullOrBlank())throw Exception("本机未配置文字模型");val url=prefs.getString("modelUrl","https://api.xiaomimimo.com/v1")!!;require(url.startsWith("https://")||url.startsWith("http://127.0.0.1:")){"请配置云模型HTTPS地址"};val request=b.getJSONObject("request");request.put("model",prefs.getString("model","mimo-v2.6-flash"));request.put("stream",false);if(URL(url).host.endsWith("xiaomimimo.com"))request.put("thinking",JSONObject().put("type","disabled"));cloudCall("model",url,request,prefs.getString("modelKey","")!!,b.optString("_stage","fast"))}
 "ha"->{testProvider?.let{fixture->return fixture.ha(b)};if(prefs.getString("haToken","").isNullOrBlank())return resource("home",b);val base=prefs.getString("haUrl","")!!;require(base.startsWith("http://")||base.startsWith("https://"));val p=b.optString("path","states");require(p.matches(Regex("[a-zA-Z0-9_./-]+"))&&!p.contains(".."));if(b.has("body"))ledger.execute(b.optString("operationId").ifBlank{UUID.randomUUID().toString()},JSONObject().put("path",p).put("body",b.getJSONObject("body")),local=true){http(base.trimEnd('/')+"/api/"+p,b.getJSONObject("body"),prefs.getString("haToken","")!!)}.also{if(!it.optBoolean("deduplicated"))deviceSignals.changed(b.getJSONObject("body").optString("entity_id",p))}else http(base.trimEnd('/')+"/api/"+p,null,prefs.getString("haToken","")!!)}
 "web.read"->PublicWeb().read(b.getString("url"))
 "search"->{testProvider?.searchFixture?.let{return it.search(b)};if(prefs.getString("searchUrl","").isNullOrBlank()){if(!prefs.getString("modelCredential.deepseek","").isNullOrBlank()&&store.get("config/search")?.optJSONObject("value")?.optString("mode")!="public")try{val found=searchApi.search(b.getString("query"));if(found.getJSONArray("results").length()>0)return found}catch(e:Exception){record("search_fallback",JSONObject().put("provider","deepseek-api").put("reason",e.message))};return PublicSearch().search(b.getString("query"))};val base=prefs.getString("searchUrl","")!!;require(base.startsWith("https://")){"搜索接口尚未配置"};http(base+(if(base.contains("?"))"&q="else"?q=")+URLEncoder.encode(b.getString("query"),"UTF-8"),null,"")}
 "file.read"->wikiStorage.read(b)
 "file.write"->wikiWrites.write(b)
 "file.write.local"->{WikiPaths.ensure(this,b.getString("path"),b.getString("text"));val name=wikiStorage.canonical(b.getString("path"));WikiPaths.validate(store,name);val current=store.get("wiki/"+name);if(b.has("expected_clock"))require(current?.optString("clock").orEmpty()==b.getString("expected_clock")){"文件在合并期间已更新，保留新版本并稍后重试"};val text=WikiPaths.text(store,b.getString("text"));require(text.toByteArray().size<=500000){"单页过大，请拆成文件夹内多页"};route("put",JSONObject().put("key","wiki/"+name).put("value",text).put("base_clock",current?.optString("clock").orEmpty()).put("parent_clocks",b.optJSONArray("merge_parent_clocks")?:JSONArray()));JSONObject().put("ok",true)}
 "wiki.index","wiki.check","wiki.maintain"->wiki.route(path,b)
 "wiki.git.command"->{require(wikiGit.enabled());wikiGit.inspect(b.getJSONArray("argv"))}
 "wiki.git.resolve"->{require(wikiGit.enabled());wikiGit.resolve(b)}
 "file.list"->wikiStorage.list(b)
 else->throw Exception("未知接口")} }
 val videoSessions=VideoSessions(this)
 fun cloudCall(kind:String,url:String,request:JSONObject,token:String,stage:String=kind,videoMs:Long=0,
  sessionPayload:JSONObject?=null):JSONObject{
  val estimate=ModelLimits.estimate(request,stage,videoMs)
  var session=sessionPayload?.let{videoSessions.prepare(request,it,url,token,estimate)}
  val history=session?.plan?.optLong("history")?:0L
  val reservation=if(session?.plan?.optString("mode")=="association")maxOf(estimate,history+6000)else estimate+history
  val ticket=modelLimits.reserve(stage,reservation)
  var callId=""
  var at=System.nanoTime()
  var timing=JSONObject()
  fun send(attempt:VideoSessions.Attempt?):JSONObject{
   callId=UUID.randomUUID().toString()
   at=System.nanoTime()
   timing=JSONObject()
   val wire=attempt?.plan?.getJSONObject("body")?:request
   val resource=if(attempt==null)"/chat/completions" else "/responses"
   val raw=http(url.trimEnd('/')+resource,wire,token,timing,sessionCache=attempt!=null){bytes->
    modelTraces.save(callId,stage,request.optString("model"),bytes)
   }
   modelTraces.saveResponse(callId,raw)
   return if(attempt==null)raw else videoSessions.finish(attempt,raw,callId)
  }
  try{
   val reply=try{send(session)}catch(error:Exception){
    val failed=session
    if(failed==null||!videoSessions.rejected(failed,error))throw error
    record("vision_session_fallback",JSONObject().put("mode",failed.plan.optString("mode")).put("status",error.message))
    session=null
    send(null)
   }

   modelLimits.finish(ticket,reply.optJSONObject("usage"))
   health[kind]="正常"
   publish(JSONObject().put("type","alert").put("persistent",true).put("source",kind).put("text",""))
   val log=JSONObject().put("call_id",callId).put("provider",id).put("stage",stage).put("status","ok")
    .put("model",request.optString("model")).put("capability",kind).put("elapsed_ms",(System.nanoTime()-at)/1000000)
    .put("usage",reply.optJSONObject("usage")?:JSONObject()).put("network",timing)
   session?.plan?.let{log.put("vision_session",JSONObject().put("mode",it.optString("mode"))
    .put("depth",it.optInt("depth")).put("history_tokens",it.optLong("history")))}
   record("model_call",log)
   return reply.put("_usage_call_id",callId)
  }catch(error:Exception){
   record("model_call",JSONObject().put("call_id",callId).put("provider",id).put("model",request.optString("model"))
    .put("stage",stage).put("status","error"))
   record("model_transport_error",JSONObject().put("capability",kind).put("network",timing).put("error",error.message))
   health[kind]="异常"
   publish(JSONObject().put("type","alert").put("persistent",true).put("source",kind)
    .put("text",(if(kind=="vision")"视觉模型"else"智能模型")+"异常："+error.message))
   throw error
  }
 }
 fun safeFile(name:String):File{require(!Regex("^[A-Za-z]:").containsMatchIn(name));val f=File(dir,name).canonicalFile;require(f.path.startsWith(dir.canonicalPath+File.separator));return f}
 fun http(url:String,body:JSONObject?,token:String,timing:JSONObject?=null,sessionCache:Boolean=false,onWire:((ByteArray)->Unit)?=null):JSONObject{
  check(running){"管家已停止"}
  val began=System.currentTimeMillis();var phase="prepare";var phaseAt=began
  fun mark(name:String){timing?.put(phase+"_ms",System.currentTimeMillis()-phaseAt);phase=name;phaseAt=System.currentTimeMillis()}
  val mesh=token.isNotEmpty()&&token==key();val wireBody=if(mesh&&body!=null)crypto.seal(body.put("_sender",id),URL(url).path)else body
  val c=URL(url).openConnection() as HttpURLConnection;connections.add(c)
  try{c.instanceFollowRedirects=false;c.connectTimeout=if(mesh)1500 else 8000;c.readTimeout=if(mesh&&body?.optString("capability") in listOf("agent.run","agent.gateway.run","agent.gateway.tool"))195000 else if(mesh&&(body?.optString("capability") in listOf("echo.reference","wiki.git.bundle","scene.baseline.frame")||body?.optString("operation")=="model.limits.vote"))2500 else if(mesh&&URL(url).path in listOf("/sync","/lease"))5000 else 60000;c.setRequestProperty("Content-Type","application/json")
   if(token.isNotBlank())c.setRequestProperty(if(URL(url).host.endsWith("xiaomimimo.com"))"api-key"else"Authorization",if(URL(url).host.endsWith("xiaomimimo.com"))token else "Bearer "+if(mesh)crypto.token()else token)
   if(sessionCache)c.setRequestProperty("x-dashscope-session-cache","enable")
   val bytes=wireBody?.toString()?.toByteArray();if(bytes!=null){onWire?.invoke(bytes);c.requestMethod="POST";c.doOutput=true;c.setFixedLengthStreamingMode(bytes.size)}
   mark("connect");c.connect();mark("upload");if(bytes!=null)c.outputStream.use{it.write(bytes)}
   mark("response_wait");val code=c.responseCode;mark("download");val text=(if(code<400)c.inputStream else c.errorStream).bufferedReader().use{it.readText()};mark("parse")
   require(code<400){"上游 HTTP $code"}
   return if(text.trimStart().startsWith("["))JSONObject().put("items",JSONArray(text))else if(mesh)crypto.open(JSONObject(text),URL(url).path).also{if(it.has("error"))throw Exception(it.optString("error"))}else JSONObject(text)
  }catch(e:Exception){timing?.put("failed_phase",phase);throw e}finally{timing?.put(phase+"_ms",System.currentTimeMillis()-phaseAt);timing?.put("total_ms",System.currentTimeMillis()-began);connections.remove(c);c.disconnect()}
 }
 private val householdWorkersStarted=java.util.concurrent.atomic.AtomicBoolean()
 fun startHouseholdWorkers(){if(!running||onboarding.inProgress()||!householdWorkersStarted.compareAndSet(false,true))return;modelTraces.maintain();wikiWrites.enabled=true;clusterScheduler.scheduleWithFixedDelay({runCatching{membership.apply();cluster.tick();wikiGit.tick();observedMembers.tick();scheduled.tick();householdAssist.tick();memberReplicas.tick();timeline.sceneKnowledge.tick();modelScheduler.tick();updates.tick();cloudCredentials.tick();externalInputs.tick();recordingTransfer.tick()}},0,1,TimeUnit.SECONDS);lanReachability.start();updateScheduler.scheduleWithFixedDelay({xiaomi.poll()},5,60,TimeUnit.SECONDS);pool.submit{memberAssets.cleanupPending()};pool.submit{try{if(!onboarding.required())knowledge.migrate()}catch(e:Exception){record("wiki_error",JSONObject().put("error",e.message))}};videoScheduler.scheduleWithFixedDelay({try{nightSignals.tick();if(!onboarding.inProgress())localModels.prepareSpeechDefaults();terminals.reconcileCapture();capture.reconcile();incidents.tick()}catch(e:Exception){record("video_error",JSONObject().put("error",e.message))}},10,2,TimeUnit.SECONDS);videoScheduler.scheduleWithFixedDelay({try{video.tick()}catch(e:Exception){record("video_error",JSONObject().put("error",e.message))}},10000,250,TimeUnit.MILLISECONDS);pool.submit{try{synchronized(lifetime){if(!running)return@submit;modelStage="预热中";val warmed=speech.load(skipMissingAsr=true);if(localModels.builtinInstalled("speakers-builtin"))speakers.load();modelStage=if(speech.asr!=null)"正常" else "未部署";if(speech.asr!=null)record("model_ready",warmed)};if(running&&terminals.captureDesired().optBoolean("audio")&&app.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED)route("microphone.start",JSONObject())}catch(e:Exception){modelStage="异常";record("model_error",JSONObject().put("error",e.message))}};scheduler.scheduleWithFixedDelay({try{val hour=java.time.LocalTime.now(java.time.ZoneId.of("Asia/Shanghai")).hour;val now=System.currentTimeMillis();val interval=(store.get("config/archive")?.optJSONObject("value")?.optInt("intervalMinutes",120)?:120).coerceIn(30,1440)*60000L;val resume=store.get("runtime/archive-commit")?.let{!it.optBoolean("deleted")&&it.optJSONObject("value")!=null}==true;if(hour !in 2..7&&cluster.isLeader()&&(resume||now-maxOf(prefs.getLong("lastArchiveRun",0),store.get("runtime/archive-attempt")?.optJSONObject("value")?.optLong("started_at")?:0,store.get("runtime/archive-progress")?.optJSONObject("value")?.optLong("completed_at")?:0)>interval)&&now-agent.lastInteractive>120000&&(resume||resources().optBoolean("agent")||peers.values.any{it.optBoolean("trusted")&&it.optJSONObject("resources")?.optBoolean("agent")==true})){if(!resume)prefs.edit().putLong("lastArchiveRun",now).commit();agent.archive(resumeOnly=resume)}}catch(e:Exception){if(running&&e !is WikiDeferred)record("archive_error",JSONObject().put("error",e.message))}},1,1,TimeUnit.MINUTES);}
 private fun startLanListener()=synchronized(lifetime){
  if(server!=null)return@synchronized
  check(running){"家庭服务已暂停"}
  val listener=ServerSocket()
  try{
   listener.reuseAddress=true
   listener.bind(InetSocketAddress(listenPort))
   pool.submit{
    while(running&&!listener.isClosed){
     val socket=try{listener.accept()}catch(error:IOException){
      if(running&&!listener.isClosed)android.util.Log.e("HouseholdNetwork","LAN listener stopped",error)
      break
     }
     if(!slots.tryAcquire()){socket.close();continue}
     incoming.add(socket)
     try{pool.submit{try{serve(socket)}finally{incoming.remove(socket);slots.release()}}}
     catch(_:RejectedExecutionException){incoming.remove(socket);slots.release();socket.close()}
    }
   }
   server=listener
  }catch(error:Exception){listener.close();throw error}
 }
 fun start(){if(prefs.getBoolean("familyRemoved",false)||membership.removed(id)){membership.detach();return};startLanListener();startHouseholdWorkers();val info=NsdServiceInfo().apply{serviceName="Xiaoyun-"+id.take(8);serviceType="_xiaoyun._tcp.";port=listenPort};registration=object:NsdManager.RegistrationListener{override fun onServiceRegistered(i:NsdServiceInfo){};override fun onRegistrationFailed(i:NsdServiceInfo,e:Int){android.util.Log.w("HouseholdNetwork","mDNS registration failed: $e")};override fun onServiceUnregistered(i:NsdServiceInfo){};override fun onUnregistrationFailed(i:NsdServiceInfo,e:Int){}};nsd.registerService(info,NsdManager.PROTOCOL_DNS_SD,registration)
 discovery=object:NsdManager.DiscoveryListener{override fun onDiscoveryStarted(t:String){};override fun onDiscoveryStopped(t:String){};override fun onStartDiscoveryFailed(t:String,e:Int){};override fun onStopDiscoveryFailed(t:String,e:Int){};override fun onServiceLost(i:NsdServiceInfo){peers[i.serviceName]?.put("trusted",false)};override fun onServiceFound(i:NsdServiceInfo){if(!i.serviceName.startsWith("Xiaoyun-"+id.take(8)))resolve(i)}};nsd.discoverServices("_xiaoyun._tcp.",NsdManager.PROTOCOL_DNS_SD,discovery)
 if(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){prefs.getString("emulatorSyncPeer",null)?.let{peers["sync191-fixture"]=JSONObject().put("url",it).put("name","隔离同步测试").put("trusted",false)}};pool.submit{while(running){if(!onboarding.required()||prefs.getBoolean("joiningFamily",false))for(p in peers.values){val target=p.optString("url");if(target.isNotBlank()&&syncingPeers.add(target))pool.submit{try{syncPeer(p)}finally{syncingPeers.remove(target)}}};Thread.sleep(1000)}}}
 val syncingPeers=ConcurrentHashMap.newKeySet<String>();val syncProgress by lazy{SyncProgress(this)};val membership by lazy{Membership(this)}
 fun syncPeer(p:JSONObject){try{if(membership.removed(p.optString("id"))){p.put("trusted",false);return};if(syncProgress.sync(p))return;for(batch in 0 until 8){if(!running)return;val outgoing=store.page(p.optLong("sentCursor"),128);val all=http(p.getString("url")+"/sync",JSONObject().put("id",id).put("members",JSONArray(prefs.getStringSet("members",setOf(id))!!.toList())).put("ops",outgoing.getJSONArray("ops")).put("cursor",p.optLong("receivedCursor")).put("sentCursor",outgoing.getLong("cursor")),key());merge(all.getJSONArray("ops"));members(all.getJSONArray("members").put(all.getString("id")));p.put("id",all.getString("id")).put("sentCursor",all.getLong("ack")).put("receivedCursor",all.getLong("cursor")).put("resources",all.getJSONObject("resources")).put("trusted",true).put("last_error","").put("seenAt",System.currentTimeMillis());terminals.remember(p);val more=outgoing.optBoolean("has_more")||all.optBoolean("has_more");p.put("syncing",more);publish(JSONObject().put("type","sync").put("active",more||wikiConflicts.pending()));if(!more)break}}catch(e:Exception){p.put("trusted",false);p.put("syncing",false);p.put("last_error",e.message?:"同步连接失败");publish(JSONObject().put("type","sync").put("active",peers.values.any{it.optBoolean("syncing")}||wikiConflicts.pending()))}}

 fun resolve(info:NsdServiceInfo){if(!running)return;nsd.resolveService(info,object:NsdManager.ResolveListener{override fun onResolveFailed(s:NsdServiceInfo,e:Int){if(running)android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({resolve(s)},1500)};override fun onServiceResolved(s:NsdServiceInfo){val host=s.host.hostAddress?:return;val url="http://"+(if(host.contains(':'))"[$host]"else host)+":"+s.port;val previous=peers[s.serviceName]?:JSONObject().put("name",s.serviceName).put("trusted",false);previous.put("url",url);peers[s.serviceName]=previous}})}
 private fun respondCloudCredential(s:Socket,b:JSONObject,path:String){val result=try{cloudCredentials.export(b.getJSONObject("payload"))}catch(_:Exception){JSONObject().put("error","家庭模型授权同步未通过")};val bytes=crypto.seal(result,path).toString().toByteArray();s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(bytes)}
 private fun respondCredential(s:Socket,b:JSONObject,path:String){val result=try{xiaomi.exportCredential(b.getJSONObject("payload"))}catch(_:Exception){JSONObject().put("error","家庭登录同步授权未通过")};val data=crypto.seal(result,path).toString().toByteArray();s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(data)}
 fun respondRemoved(s:Socket,b:JSONObject){val data=crypto.seal(membership.denied(b.optString("id")),"/sync").toString().toByteArray();s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(data)}
 fun respondSyncV2(s:Socket,b:JSONObject){val path="/sync";val response=try{syncProgress.receive(b)}catch(e:Exception){JSONObject().put("error",e.message)};val data=crypto.seal(response,path).toString().toByteArray();s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(data)}
 fun serve(s:Socket){s.use{try{check(running);s.soTimeout=5000;val input=s.getInputStream();fun line():String{val out=ByteArrayOutputStream();while(true){val v=input.read();if(v<0||v==10)break;if(v!=13)out.write(v);require(out.size()<8192)};return out.toString("UTF-8")};val first=line();val headers=HashMap<String,String>();while(true){val l=line();if(l.isEmpty())break;val at=l.indexOf(':');if(at>0)headers[l.substring(0,at).lowercase()]=l.substring(at+1).trim()};val n=headers["content-length"]?.toInt()?:0;val requestPath=first.split(" ").getOrNull(1).orEmpty();val pairing=enrollment.accepts(requestPath);if(pairing)require(n in 0..8192&&first.startsWith("POST "));val lanTask=requestPath.startsWith("/agent-gateway/v1/manage/");val agentRequest=requestPath.startsWith("/agent-gateway/v1/")&&!lanTask;if(agentRequest)require(s.inetAddress.isLoopbackAddress&&n in 0..128000);if(lanTask)require(n in 0..512000&&first.startsWith("POST "));val mediaRequest=first.split(" ").getOrNull(1)=="/resource"&&headers["authorization"]=="Bearer "+crypto.token();require(n in 0..(if(mediaRequest)24000000 else 4000000));val bytes=ByteArray(n);var offset=0;while(offset<n){val r=input.read(bytes,offset,n-offset);require(r>0);offset+=r};check(running);if(pairing){val answer=try{enrollment.acceptHttp(requestPath,s.inetAddress,JSONObject(String(bytes)))}catch(e:Exception){JSONObject().put("error",e.message?:"无效的入网申请")};val reply=answer.toString().toByteArray();s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${reply.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(reply);return@use};if(lanTask){val answer=lanAgentManagement.respond(requestPath,s.inetAddress,headers["authorization"].orEmpty(),bytes);val reply=(answer?:JSONObject().put("error","内网管理未授权")).toString().toByteArray();val status=if(answer==null)"401 Unauthorized"else"200 OK";s.getOutputStream().write(("HTTP/1.1 $status\r\nContent-Type: application/json\r\nContent-Length: ${reply.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(reply);return@use};if(agentRequest)return@use agentGateway.serve(s,first.substringBefore(" "),requestPath,headers["authorization"].orEmpty(),bytes);val authenticated=headers["authorization"]=="Bearer "+crypto.token();if(requestPath==meshPreviewPath&&authenticated&&first.startsWith("POST ")){require(n in 1..4096);return@use serveCameraStream(s,crypto.open(JSONObject(String(bytes)),meshPreviewPath,true))};val result=if(!authenticated)JSONObject().put("error","unauthorized")else{val b=crypto.open(JSONObject(String(bytes).ifBlank{"{}"}),first.split(" ")[1],true);try{if(first.split(" ")[1] !in listOf("/sync","/join")&&b.optString("_sender").isNotBlank())require(!membership.removed(b.getString("_sender"))){"终端已被移出家庭"};when(first.split(" ")[1]){"/sync"->{if(membership.removed(b.optString("id")))return@use respondRemoved(s,b);members(b.getJSONArray("members").put(b.getString("id")));if(b.has("phase"))return@use respondSyncV2(s,b);merge(b.getJSONArray("ops"));store.page(b.optLong("cursor"),128).put("ack",b.optLong("sentCursor")).put("resources",resources()).put("id",id).put("members",JSONArray(prefs.getStringSet("members",setOf(id))!!.toList()))};"/join"->membership.join(b);"/lease"->if(b.optString("purpose")=="voice.offer")voiceArbiter.offer(b)else leases.vote(b);"/state"->state(b.has("view"),b.optString("view"));"/command"->{if(b.optString("operation") in listOf("wiki.index","wiki.check","wiki.maintain","records.profile","records.categories","life.object.list","life.object.detail","life.object.profile"))require(b.optString("_sender") in prefs.getStringSet("members",setOf(id))!!);if(b.optString("operation")=="enrollment.decide.forward")require(b.optString("_sender") in prefs.getStringSet("members",setOf(id))!!&&!membership.removed(b.optString("_sender"))){"审批需要认证家庭终端"};require((b.getString("operation")=="private.configure"&&s.inetAddress.isLoopbackAddress)||b.getString("operation") in listOf("enrollment.decide.forward","wiki.write.request","model.limits.vote","usage.stats","terminal.rename","terminal.capture","terminal.remove.preview","terminal.remove","terminal.removed","update.check","update.status","update.install","rooms.list","rooms.save","rooms.assign","rooms.delete","rooms.sync","records.operations","records.life","monitor.records","monitor.frame","monitor.tasks","rules.delete","attention","attention.stop","config.read","device.presentation.adapt","inputs.list","recordings.protect","action.vote","household.recent","household.video","video.check","recordings.check","recordings.open","recordings.list","mesh.devices","camera.preview","xiaomi.share","xiaomi.connect","xiaomi.check","xiaomi.status","xiaomi.refresh","member.thumbnail","member.assets.import","member.assets.thumbnail","member.assets.summary","member.assets.list","member.assets.get","member.appearance.supplement","member.assets.play","member.assets.stop","member.assets.update","voice.test","voice.check","speech.cancel","speech.cue","speech.audition","speech.jobs","speech.unload","agent","web.read","archive","put","wiki.index","wiki.check","wiki.maintain","records.profile","records.categories","life.object.list","life.object.detail","life.object.profile","file.read","file.write","file.list","ha","devices","events.query","events.read","life.find","life.evidence","life.detail","life.screen.suggest","life.care","life.care.pending","life.care.answer","configure","miio","camera.snapshot","member.observed.manage","rules.list","rules.save","schedule.list","schedule.history","schedule.save","schedule.finish","schedule.cancel","schedule.deliver","incident.ack","member.create","member.enroll.media","member.enroll.voice","conversation.task","speak","speech.status","microphone.start","microphone.stop","models.list","models.begin","models.status","models.cancel","models.chunk","models.commit","models.activate","models.remove"));route(b.getString("operation"),b.optJSONObject("data")?:JSONObject())};"/resource"->{if(b.getString("capability")=="capture.ios.clip")iosCapture.receive(b.optString("_sender"),b.getJSONObject("payload"))else if(b.getString("capability").startsWith("assist."))householdAssist.receive(b.getString("capability"),b.getJSONObject("payload"),b.optString("_sender"))else if(b.getString("capability")=="wiki.git.bundle"){val sender=b.optString("_sender");require(wikiGit.enabled()&&peers.values.any{it.optString("id")==sender&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000});wikiGit.bundle(b.getJSONObject("payload"))}else if(b.getString("capability")=="echo.reference")receivePlayback(b.optString("_sender"),b.getJSONObject("payload"))else if(b.getString("capability").startsWith("presentation.development."))presentationDevelopment.receive(b.optString("_sender"),b.getString("capability"),b.getJSONObject("payload"))else if(b.getString("capability")=="agent.gateway.run")agentGateway.remoteRun(b.optString("_sender"),b.getJSONObject("payload"))else if(b.getString("capability")=="agent.gateway.tool")agentGateway.remoteTool(b.optString("_sender"),b.getJSONObject("payload"))else{if(b.getString("capability") in listOf("task.media.audio","model.trace.list","model.trace.read"))require(peers.values.any{it.optString("id")==b.optString("_sender")&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<30000}){"原始输入读取需要认证的在线终端"};if(b.getString("capability")=="model.credentials")return@use respondCloudCredential(s,b,first.split(" ")[1]);if(b.getString("capability")=="xiaomi.credentials")return@use respondCredential(s,b,first.split(" ")[1]);require(b.getString("capability") in listOf("monitor.frame","scene.baseline.frame","household.data","household.video.frames","life.clip","life.detail.frame","task.media.audio","model.trace.list","model.trace.read","recordings.chunk","preview","frame","input.auth","input.frame","recording.transfer","device.changed","echo.reference","audio.review","update","model","vision","tts","asr","home","miio","camera","speaker.enroll"));route(when(b.getString("capability")){"update"->"update.resource";"home"->"ha";"camera"->"camera.snapshot";"preview"->"camera.preview";else->b.getString("capability")},b.getJSONObject("payload"))}};else->JSONObject().put("error","not found")}}catch(e:Exception){JSONObject().put("error",e.message?:"节点请求失败")}};val data=(if(authenticated)crypto.seal(result,first.split(" ")[1])else result).toString().toByteArray();s.getOutputStream().write(("HTTP/1.1 "+(if(authenticated)"200 OK" else"401 Unauthorized")+"\r\nContent-Type: application/json\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(data)}catch(_:Exception){}}}
 fun close(){if(!closed.compareAndSet(false,true))return;running=false;videoSessions.clear();agentGateway.stop();publish(JSONObject().put("type","system_stopped"));scheduler.shutdownNow();clusterScheduler.shutdownNow();videoScheduler.shutdownNow();updateScheduler.shutdownNow();deviceSignals.close();externalInputs.close();capture.close();lanReachability.close();modelStage="已停止";memberAssets.stopPlayback();memberAssets.clearReferences();speechTasks.close();speech.nativeTts?.close();microphone.stop();camera.close();synchronized(lifetime){speakers.close();speech.close()};server?.close();for(c in connections)c.disconnect();for(s in incoming)try{s.close()}catch(_:Exception){};runCatching{discovery?.let{nsd.stopServiceDiscovery(it)}};runCatching{registration?.let{nsd.unregisterService(it)}};tts?.shutdown();scheduler.shutdownNow();clusterScheduler.shutdownNow();videoScheduler.shutdownNow();updateScheduler.shutdownNow();pool.shutdownNow();store.close();peers.clear()}
}

