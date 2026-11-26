package com.xiaoyun.mesh

import android.app.Activity
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.UUID
import com.easytier.jni.EasyTierJNI

internal class InternetClient(activity: Activity, private val node: MeshNode) {
    private val profile = activity.getSharedPreferences("internet-client", Activity.MODE_PRIVATE)
    private val localUrl = "http://127.0.0.1:18968"
    private val path = "/household-client/v1"
    private val jobs = ConcurrentHashMap<String, String>()
    private val workers = Executors.newFixedThreadPool(4)
    private val previewWorker=Executors.newSingleThreadExecutor()
    @Volatile private var publishUntil=0L
    @Volatile private var uploading=false
    private var running = false
    private var captureRestored = false
    @Volatile private var viewerGateway: String? = null
    @Volatile private var gatewayDeviceId: String? = null
    @Volatile private var gatewayLanAddresses = emptyList<String>()

    private fun saved() = JSONObject(profile.getString("profile", "{}") ?: "{}")

    private fun lanAddresses() = (gatewayLanAddresses.filter(::onCurrentSubnet) +
        (MeshService.node ?: node).peers.values.map { it.optString("url") } + MeshService.service?.recoveryAddresses().orEmpty())
        .filter { it.matches(Regex("http://[0-9.]+:[0-9]{1,5}")) && !it.startsWith("http://127.") }
        .distinct().take(16)

    private fun onCurrentSubnet(address: String): Boolean {
        val target=Regex("http://([0-9.]+):([0-9]{1,5})").matchEntire(address) ?: return false
        if(target.groupValues[2].toInt() !in 1..65535)return false
        val subnet=MeshService.service?.currentSubnet()?.split('/') ?: return false
        if(subnet.size!=2)return false
        val prefix=subnet[1].toIntOrNull()?.takeIf{it in 1..32} ?: return false
        fun ipv4(value: String): Long? {
            val bytes=value.split('.').map{it.toIntOrNull()?.takeIf{byte->byte in 0..255} ?: return null}
            return bytes.takeIf{it.size==4}?.fold(0L){packed,byte->(packed shl 8) or byte.toLong()}
        }
        val goal=ipv4(target.groupValues[1]) ?: return false
        val local=ipv4(subnet[0]) ?: return false
        return goal ushr (32-prefix)==local ushr (32-prefix)
    }

    @JavascriptInterface fun request(operation: String, payload: String): String = try {
        val data = JSONObject(payload)
        when (operation) {
            "status" -> saved().apply {
                put("hasSecret", optString("networkSecret").isNotEmpty())
                remove("networkSecret")
            }
            "secret" -> JSONObject().put("networkSecret", saved().optString("networkSecret"))
            "save" -> {
                val value = data.getJSONObject("profile")
                val previous = saved()
                if (listOf("address", "networkName", "networkSecret").any { previous.optString(it) != value.optString(it) }) {
                    closeTunnel()
                    gatewayLanAddresses = emptyList()
                    profile.edit().remove("proof").remove("approved").apply()
                }
                profile.edit().putString("profile", value.toString()).apply()
                JSONObject().put("saved", true)
            }
            "approved" -> {
                profile.edit().putString("approved", "true").apply()
                JSONObject()
            }
            "remembered" -> JSONObject().put("approved", profile.contains("approved") || oldProof() != null)
            "lan" -> JSONObject().put("addresses", JSONArray(lanAddresses()))
            "stop" -> { closeTunnel(); JSONObject() }
            else -> error("未知的互联网接入操作")
        }.toString()
    } catch (failure: Exception) {
        JSONObject().put("error", failure.message ?: "家庭连接未完成").toString()
    }

    private fun oldProof(): String? =
        CookieManager.getInstance().getCookie(localUrl)?.split(';')
            ?.map { it.trim() }?.firstOrNull { it.startsWith("butler_internet=") }
            ?.substringAfter('=')?.takeIf { it.matches(Regex("[a-f0-9]{64}")) }

    @Synchronized private fun proof(): String =
        profile.getString("proof", null) ?: (oldProof() ?: random()).also {
            profile.edit().putString("proof", it).apply()
        }

    private fun random() = ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }

    @JavascriptInterface fun submit(payload: String): String {
        val id = UUID.randomUUID().toString()
        workers.submit {
            jobs[id] = try { exchange(JSONObject(payload)).toString() }
            catch (failure: Exception) {
                JSONObject().put("transport_error", true).put("error", failure.message ?: "家庭连接暂不可用").toString()
            }
        }
        return id
    }

    @JavascriptInterface fun result(id: String): String = jobs.remove(id) ?: ""

    @Synchronized private fun ensureTunnel(configuration: String) {
        if (running) return
        check(EasyTierJNI.available) { "本安装包缺少内置 EasyTier 内核" }
        check(EasyTierJNI.runNetworkInstance(configuration.toByteArray(Charsets.UTF_8)) == 0) { "家庭连接未能启动" }
        running = true
    }

    @Synchronized private fun localCapture(operation: String, change: JSONObject): JSONObject {
        check(profile.contains("approved")) { "家庭终端尚未通过授权" }
        val active = MeshService.node ?: node
        check(active.running) { "请先启动本机管家服务" }
        active.localModels.prepareSpeechDefaults()
        if (operation == "device.capture.preview") return active.capture.frame(false)
        if (operation == "device.capture.set") {
            if (change.optBoolean("video")) check(active.app.checkSelfPermission(android.Manifest.permission.CAMERA) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED) { "尚无摄像头权限，请在手机设置中授权" }
            if (change.optBoolean("audio")) check(active.app.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED) { "尚无麦克风权限，请在手机设置中授权" }
            active.terminals.capture(change.put("device", active.id), localClient = true)
            captureRestored = true
        } else if (!captureRestored) {
            active.capture.reconcile()
            active.terminals.reconcileCapture()
            captureRestored = true
        }
        val desired = active.terminals.captureDesired()
        val capture = active.capture.status()
        return JSONObject().put("capture_supported", true).put("sound_control", true).put("api_version", 4)
            .put("camera", active.app.checkSelfPermission(android.Manifest.permission.CAMERA) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED)
            .put("preview", true).put("capture", capture).put("recording", capture.optBoolean("recording"))
            .put("microphone_active", active.microphone.running && active.microphone.transcribing)
            .put("camera_facings", JSONArray(active.camera.facings())).put("capture_desired", desired)
    }

    private fun endpoint(input:JSONObject):String {
        val direct=input.optString("address")
        if(direct.isEmpty()){
            ensureTunnel(input.getString("configuration"))
            return localUrl
        }
        require(direct in lanAddresses())
        return direct
    }

    private fun box():MeshCrypto {
        val saved=saved()
        val key=java.security.MessageDigest.getInstance("SHA-256")
            .digest(("butlermesh-household-client-v1\n"+saved.getString("networkName")+"\n"+saved.getString("networkSecret")).toByteArray())
            .joinToString(""){"%02x".format(it)}
        return MeshCrypto{key}
    }

    @Synchronized private fun publish(input:JSONObject):JSONObject {
        check(profile.contains("approved")){"家庭终端尚未通过授权"}
        if(!input.optJSONObject("data").let{it?.optBoolean("enabled")==true}){
            publishUntil=0
            return JSONObject().put("stream",true)
        }
        publishUntil=System.currentTimeMillis()+1700
        if(uploading)return JSONObject().put("stream",true)
        uploading=true
        previewWorker.submit{
            val camera=(MeshService.node?:node).capture
            var connection:HttpURLConnection?=null
            try{
                val target=path+"/camera"
                val crypto=box()
                val request=URL(endpoint(input)+target).openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection
                connection=request
                request.requestMethod="POST";request.doOutput=true
                request.instanceFollowRedirects=false;request.connectTimeout=2200;request.readTimeout=3000
                request.setRequestProperty("Content-Type","application/x-ndjson")
                request.setChunkedStreamingMode(8192)
                request.outputStream.buffered().use{output->
                    fun send(value:JSONObject){
                        output.write((crypto.seal(value,target).toString()+"\n").toByteArray(Charsets.UTF_8))
                        output.flush()
                    }
                    val deadline=System.currentTimeMillis()+10000
                    send(JSONObject().put("proof",proof()).put("at",System.currentTimeMillis()))
                    var stamp=0L
                    while(camera.running&&System.currentTimeMillis()<minOf(deadline,publishUntil)){
                        val frame=camera.latestPreview(stamp)
                        if(frame!=null){
                            stamp=frame.time
                            send(JSONObject().put("jpeg",android.util.Base64.encodeToString(frame.jpeg,android.util.Base64.NO_WRAP))
                                .put("captured_at",java.time.Instant.ofEpochMilli(stamp).toString()))
                        }
                        Thread.sleep(130)
                    }
                }
                request.responseCode
            }catch(_:Exception){}finally{connection?.disconnect();uploading=false}
        }
        return JSONObject().put("stream",true)
    }

    fun ownsCamera(source:String)=source==gatewayDeviceId

    fun openCameraViewer(source:String):java.io.InputStream {
        val gateway=viewerGateway?:error("家庭接入正在连接")
        return sealedCameraStream(gateway,clientViewerPath,box(),
            JSONObject().put("source",source).put("proof",proof()).put("at",System.currentTimeMillis()),false)
    }
    private fun exchange(input: JSONObject): JSONObject {
        val operation = input.getString("operation")
        if(operation=="device.capture.uplink")return publish(input)
        if(operation=="device.update.check"){
            val active=MeshService.node?:node
            check(profile.contains("approved")){"家庭终端尚未通过授权"}
            return active.updates.check { payload->
                val request=JSONObject(input.toString()).put("operation","update.package").put("data",payload)
                val result=exchange(request)
                if(result.has("error"))throw IllegalStateException(result.getString("error"))
                result
            }
        }
        if (operation in setOf("device.capture.status", "device.capture.set", "device.capture.preview")) {
            return localCapture(operation, input.optJSONObject("data") ?: JSONObject())
        }
        val base=endpoint(input)
        val box=box()
        val nonce = random()
        val packet = JSONObject().put("operation", input.getString("operation"))
            .put("data", input.optJSONObject("data") ?: JSONObject()).put("proof", proof())
            .put("at", System.currentTimeMillis()).put("nonce", nonce).put("platform", "android")
        val connection = URL(base + path).openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection
        try {
            val probe = operation in setOf("connect.status","device.capture.poll")
            connection.connectTimeout = if (probe) 1800 else 5000
            connection.readTimeout = if (probe) 2400 else if(operation=="state")4000 else 110000
            connection.instanceFollowRedirects = false
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(box.seal(packet, path).toString().toByteArray()) }
            check(connection.responseCode == 200) { "家庭连接暂不可用" }
            val response = box.open(JSONObject(connection.inputStream.bufferedReader().use { it.readText() }), "$path:reply")
            require(response.remove("nonce") == nonce) { "家庭连接响应无效" }
            if(operation=="connect.status"){
                val joined=response.optString("status")=="joined"
                if(base==localUrl){
                    val addresses=response.optJSONArray("lan_endpoints")
                    gatewayLanAddresses=if(joined&&addresses!=null)
                        (0 until minOf(addresses.length(),8)).map{addresses.optString(it)} else emptyList()
                }else if(joined&&onCurrentSubnet(base)){
                    MeshService.service?.rememberVerifiedLan(base)
                }
            }
            if(operation=="state"&&!response.has("error")){
                viewerGateway=base
                gatewayDeviceId=response.optString("id").takeUnless{response.optJSONObject("membership")?.optBoolean("removed")==true}
            }
            return response
        } finally {
            connection.disconnect()
        }
    }

    @Synchronized private fun closeTunnel() {
        if (running) EasyTierJNI.stopNetworkInstance()
        running = false
    }

    fun close() {
        closeTunnel()
        workers.shutdownNow()
    }
}
