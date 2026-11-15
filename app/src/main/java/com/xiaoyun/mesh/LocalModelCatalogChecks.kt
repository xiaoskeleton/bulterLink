package com.xiaoyun.mesh

import org.json.JSONObject

internal object LocalModelCatalogChecks {
 fun run(node: MeshNode): JSONObject {
  require(android.os.Build.HARDWARE in listOf("ranchu", "goldfish"))
  fun row(id: String): JSONObject {
   val list = node.route("models.local.list", JSONObject()).getJSONArray("entries")
   return (0 until list.length()).map { list.getJSONObject(it) }.first { it.getString("id") == id }
  }
  require(row("moss-transcribe-diarize").getString("status") == "不可用")
  require(row("qwen3-tts-cuda").getString("status") == "不可用")
  require(row("paraformer-zh-int8").getString("status") == "不可用")
  val blocked = runCatching { node.route("models.local.install", JSONObject().put("id", "qwen3-tts-cuda")) }.isFailure
  require(blocked)
  val vad = "vad-builtin"
  val initial = row(vad).getString("status")
  require(initial in listOf("可安装", "已安装"))
  node.route("models.local.install", JSONObject().put("id", vad))
  val deadline = System.currentTimeMillis() + 80000
  var result = row(vad)
  while (result.optString("job") == "安装中" && System.currentTimeMillis() < deadline) {
   Thread.sleep(200)
   result = row(vad)
  }
  require(result.getString("status") == "已安装" && result.optString("job").isEmpty()) { result.toString() }
  node.route("models.local.release", JSONObject().put("id", vad))
  val released = row(vad)
  require(released.optBoolean("released") && released.optBoolean("installed") && !released.optBoolean("active"))
  node.route("models.local.activate", JSONObject().put("id", vad).put("adjust", false))
  val reloadDeadline = System.currentTimeMillis() + 10000
  var ready = row(vad)
  while (ready.optString("job") == "安装中" && System.currentTimeMillis() < reloadDeadline) {
   Thread.sleep(100)
   ready = row(vad)
  }
  require(!ready.optBoolean("released") && ready.optString("job").isEmpty()) { ready.toString() }
  return JSONObject().put("compatibility_checks", true).put("before", initial).put("after", ready.getString("status"))
   .put("released_and_reloaded", true)
 }
}
