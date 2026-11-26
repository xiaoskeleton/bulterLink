package com.xiaoyun.mesh

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.HttpsURLConnection

class LocalModelCatalog(private val node: MeshNode) {
 private val catalog by lazy {
  val data = JSONArray(node.app.assets.open("local-models.json").bufferedReader().use { it.readText() })
  (0 until data.length()).map { data.getJSONObject(it) }
 }
 private val jobs = ConcurrentHashMap<String, JSONObject>()
 @Volatile private var nextSpeechPreparation = 0L
 private val memory by lazy {
  ActivityManager.MemoryInfo().also { node.app.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }.totalMem
 }
 private val root get() = File(node.app.filesDir, "models")
 private val packRoot get() = File(root, "packs")
 private val gib = 1024L * 1024 * 1024
 fun released(id: String): Boolean = node.prefs.getBoolean("localReleased.$id", false)
 private fun markReleased(id: String, value: Boolean) {
  node.prefs.edit().putBoolean("localReleased.$id", value).apply()
 }

 fun release(id: String): JSONObject = synchronized(node.lifetime) {
  val known = catalog.firstOrNull { it.getString("id") == id }
  val legacyVits = id == "vits-aishell3" && File(root, "vits-icefall-zh-aishell3").isDirectory
  val pack = if (known == null && !legacyVits) node.modelPacks.spec(id) else null
  require(known == null || installed(known)) { "模型尚未安装" }
  require(jobs[id]?.optString("state") != "安装中") { "模型正在安装或加载" }
  markReleased(id, true)
  when (known?.optString("stage") ?: pack?.optString("kind").orEmpty().substringBefore('-')) {
   "asr" -> synchronized(node.speakers) {
    if (node.speech.asrModelId == id) node.speech.unloadAsr()
   }
   "tts" -> if (node.speech.loadedTtsId == id) node.speech.unloadTts()
   "speaker" -> node.speakers.close()
  }
  node.publish(JSONObject().put("type", "changed"))
  JSONObject().put("released", true)
 }

 private fun files(entry: JSONObject): List<JSONObject> {
  val files = entry.optJSONArray("files") ?: return emptyList()
  return (0 until files.length()).map { files.getJSONObject(it) }
 }

 fun builtinInstalled(id:String):Boolean=catalog.firstOrNull { it.optString("id")==id&&!it.has("pack") }?.let(::installed)==true

 private fun installed(entry: JSONObject): Boolean {
  if (entry.optJSONObject("requirements")?.optJSONObject("android") == null) return false
  val packed = entry.has("pack")
  val base = if (packed) File(packRoot, entry.getString("id")) else root
  return (!packed || File(base, "pack.json").isFile) && files(entry).all {
   val file = File(base, it.getString("path"))
   file.isFile && file.length() == it.getLong("size")
  }
 }

 private fun unavailable(entry: JSONObject, isInstalled: Boolean): String {
  val rules = entry.getJSONObject("requirements").optJSONObject("android") ?: return "仅支持具备 CUDA 的电脑"
  if (rules.optBoolean("arm64") && "arm64-v8a" !in Build.SUPPORTED_ABIS) return "需要 ARM64 终端"
  if (memory < rules.getInt("ram") * gib * .88) return "终端内存低于此模型要求"
  if (!isInstalled && node.app.filesDir.usableSpace < files(entry).sumOf { it.getLong("size") } + gib / 8) return "本机剩余存储不足"
  return ""
 }

 fun checkPackRuntime(id: String) {
  catalog.firstOrNull { it.getString("id") == id && it.has("pack") }?.let {
   val reason = unavailable(it, true)
   require(reason.isBlank()) { reason }
  }
 }

 private fun active(id: String): Boolean = when (id) {
  "speakers-builtin" -> node.speakers.extractor != null && node.speakers.diarizer != null
  "vad-builtin" -> node.microphone.sileroActive
  else -> node.speech.asrModelId == id
 }

 fun prepareSpeechDefaults() {
  val now = android.os.SystemClock.elapsedRealtime()
  if (!node.running || now < nextSpeechPreparation ||
      !node.app.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_MICROPHONE)) return
  nextSpeechPreparation = now + 120_000
  for (id in listOf("vad-builtin", "sensevoice-builtin", "speakers-builtin")) {
   if (released(id)) continue
   val entry = catalog.firstOrNull { it.optString("id") == id } ?: continue
   if (installed(entry) && (id != "sensevoice-builtin" || node.speech.asr != null ||
       node.prefs.getString("activeAsrPack", "").orEmpty().isNotBlank())) continue
   runCatching { submit(JSONObject().put("id", id).put("adjust", false)
     .put("prepareOnly", id == "sensevoice-builtin" && node.prefs.getString("activeAsrPack", "").orEmpty().isNotBlank()), true) }
  }
 }

 fun speechCaptureReady(): Boolean {
  val voice = node.store.get("config/voice")?.optJSONObject("value")
  val vad = voice?.optString("vadEngine", "silero") == "rms" || released("vad-builtin") ||
      File(root, "vad/silero_vad.onnx").isFile
  val asr = node.prefs.getString("activeAsrPack", "").orEmpty().ifBlank { "sensevoice-builtin" }
  return vad && (node.speech.asr != null || released(asr))
 }

 fun list(): JSONObject = JSONObject().put("platform", "android").put("entries", JSONArray(catalog.map { entry ->
  val id = entry.getString("id")
  val installed = installed(entry)
  val reason = unavailable(entry, installed)
  val active = installed && !released(id) && active(id)
  val status = when {
   active -> "运行中"
   reason.isNotBlank() -> "不可用"
   installed -> "已安装"
   else -> "可安装"
  }
  JSONObject(entry.toString()).apply {
   remove("files")
   put("installed", installed).put("active", active).put("status", status).put("reason", reason).put("released", released(id))
   jobs[id]?.let { put("job", it.optString("state")).put("error", it.optString("error")) }
  }
 }))

 @Synchronized fun submit(input: JSONObject, install: Boolean): JSONObject {
  val id = input.getString("id")
  val entry = catalog.firstOrNull { it.getString("id") == id } ?: error("未知的本地模型")
  require(node.running && unavailable(entry, installed(entry)).isBlank()) {
   if (!node.running) "请先启动管家" else unavailable(entry, installed(entry))
  }
  require(install || installed(entry)) { "模型尚未安装" }
  if (jobs[id]?.optString("state") == "安装中") return JSONObject().put("accepted", true)
  jobs[id] = JSONObject().put("state", "安装中")
  node.pool.submit {
   try {
    if (!installed(entry)) download(entry)
    synchronized(node.lifetime) {
     check(node.running) { "管家已停止" }
     val wasReleased = released(id)
     markReleased(id, false)
     try { if (!input.optBoolean("prepareOnly")) activate(entry, input) }
     catch (error: Exception) { markReleased(id, wasReleased); throw error }
    }
    jobs.remove(id)
   } catch (error: Exception) {
    jobs[id] = JSONObject().put("state", "失败").put("error", error.message ?: "本地模型安装失败")
   } finally {
    node.publish(JSONObject().put("type", "changed"))
   }
  }
  return JSONObject().put("accepted", true)
 }

 private fun download(entry: JSONObject) {
  val pack = entry.optJSONObject("pack")
  val id = entry.getString("id")
  val target = if (pack != null) File(packRoot, id) else root
  val temporary = if (pack != null) File(packRoot, ".$id-download") else target
  try {
   for (file in files(entry)) downloadFile(file, temporary)
   if (pack != null) {
    val manifest = JSONObject(pack.toString()).put("id", id).put("label", entry.getString("label"))
     .put("bytes", files(entry).sumOf { it.getLong("size") })
    File(temporary, "pack.json").writeText(manifest.toString())
    check(!target.exists()) { "同名模型包已存在，请先卸载后重试" }
    Files.move(temporary.toPath(), target.toPath())
   }
  } finally {
   if (pack != null) temporary.deleteRecursively()
  }
 }

 private fun downloadFile(spec: JSONObject, parent: File) {
  val target = node.modelPacks.inside(parent, spec.getString("path"))
  val size = spec.getLong("size")
  val sha = spec.getString("sha256")
  if (target.isFile && target.length() == size && node.modelPacks.digest(target) == sha) return
  target.parentFile?.mkdirs()
  val temporary = File(target.path + ".catalog-part")
  val mirrors = spec.optJSONArray("mirrors") ?: JSONArray()
  val sources = listOf(spec.getString("url")) + (0 until mirrors.length()).map { mirrors.getString(it) }
  var failure: Exception? = null
  for (source in sources) {
   try {
    downloadFrom(source, temporary, size)
    require(node.modelPacks.digest(temporary) == sha) { "模型完整性校验失败" }
    Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
    return
   } catch (error: Exception) {
    failure = error
    check(node.running) { "管家已停止" }
   } finally {
    temporary.delete()
   }
  }
  throw IllegalStateException("模型下载失败：" + (failure?.message ?: "下载源不可用"))
 }

 private fun downloadFrom(source: String, temporary: File, size: Long) {
  val conn = URL(source).openConnection() as HttpsURLConnection
  conn.connectTimeout = 20000
  conn.readTimeout = 45000
  node.connections.add(conn)
  try {
   require(conn.responseCode == 200) { "模型源返回 HTTP " + conn.responseCode }
   conn.inputStream.use { input ->
    temporary.outputStream().use { output ->
     val buffer = ByteArray(262144)
     var received = 0L
     while (true) {
      check(node.running) { "管家已停止" }
      val count = input.read(buffer)
      if (count < 0) break
      received += count
      require(received <= size) { "模型下载大小不符" }
      output.write(buffer, 0, count)
     }
     require(received == size) { "模型下载未完成" }
    }
   }
  } finally {
   node.connections.remove(conn)
   conn.disconnect()
  }
 }

 private fun activate(entry: JSONObject, input: JSONObject) {
  val id = entry.getString("id")
  when (entry.getString("stage")) {
   "asr" -> {
    val former = node.prefs.getString("activeAsrPack", "").orEmpty()
    try {
     node.modelPacks.activate(JSONObject().put("id", id))
     node.modelStage="正常"
     node.health.remove("asr")
    } catch (error: Exception) {
     if (node.speech.asr == null && (former.isNotBlank() || id != "sensevoice-builtin")) runCatching { node.speech.loadAsr(former) }
     throw error
    }
    if (input.optBoolean("adjust", true)) updatePriority(id, entry.getString("label"), input.optBoolean("preferred"))
   }
   "speaker" -> node.speakers.load()
   "vad" -> AudioVad(node).close() // Validate the downloaded runtime before the next capture session.
  }
 }

 private fun updatePriority(model: String, label: String, preferred: Boolean) {
  val route = JSONObject().put("id", if (model == "sensevoice-builtin") "sensevoice" else model)
   .put("kind", "local").put("vendor", "local").put("node", node.id)
   .put("label", label).put("model", model).put("stages", JSONArray().put("asr")).put("inputs", JSONArray().put("audio"))
  val pipeline = node.store.get("config/pipeline")?.optJSONObject("value") ?: JSONObject()
  fun ordered(routes: JSONArray): JSONArray {
   val existing = (0 until routes.length()).map { routes.getJSONObject(it) }.filterNot {
    it.optString("node") == node.id && it.optString("kind") == "local" && it.optJSONArray("stages")?.optString(0) == "asr"
   }.toMutableList()
   val network = existing.indexOfFirst { it.optString("kind") in listOf("pool", "peer", "cloud") }
   existing.add(if (preferred) 0 else if (network >= 0) network else existing.size, route)
   return JSONArray(existing)
  }
  val initial = pipeline.optJSONObject("stages")?.optJSONArray("asr")
   ?: JSONArray().put(JSONObject().put("kind", "local")).put(JSONObject().put("kind", "pool"))
  val patch = JSONObject().put("stages", JSONObject().put("asr", ordered(initial)))
  pipeline.optJSONObject("stagesByNode")?.let { nodes ->
   val changed = JSONObject()
   for (peer in nodes.keys()) nodes.optJSONObject(peer)?.optJSONArray("asr")?.let {
    changed.put(peer, JSONObject().put("asr", ordered(it)))
   }
   if (changed.length() > 0) patch.put("stagesByNode", changed)
  }
  node.route("configure", JSONObject().put("key", "pipeline").put("patch", true).put("value", patch))
 }
}
