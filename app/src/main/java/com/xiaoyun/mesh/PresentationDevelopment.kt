package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.io.File

class PresentationDevelopment(private val node: MeshNode) {
    private data class Review(val sender: String, val payload: JSONObject)
    @Volatile private var pending: Review? = null

    private fun enabled() = node.store.get("config/pipeline")?.optJSONObject("value")
        ?.optBoolean("allowWebDevelopment") == true

    private fun authority(sender: String): JSONObject {
        require(enabled()) { "本机未开启网页自编程" }
        require(sender in node.prefs.getStringSet("members", setOf(node.id)).orEmpty() && !node.membership.removed(sender)) {
            "网页改造来源未经家庭认证"
        }
        val peer = node.peers.values.find { it.optString("id") == sender && it.optBoolean("trusted") &&
            System.currentTimeMillis() - it.optLong("seenAt") < 30_000 }
        require(peer?.optJSONObject("resources")?.optBoolean("presentation_development_host") == true) {
            "网页改造网关当前不在线"
        }
        return requireNotNull(peer)
    }

    private fun hash(bundle: JSONObject): String {
        val files = bundle.getJSONObject("files")
        val digest = MessageDigest.getInstance("SHA-256")
        for (name in files.keys().asSequence().toList().sorted()) {
            digest.update((name + "\u0000" + files.getString(name) + "\n").toByteArray(Charsets.UTF_8))
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun source(): JSONObject {
        val active = node.presentation.active()
        val files = JSONObject()
        for (dir in listOf("", "art", "core")) {
            val names = if (active == null) node.app.assets.list(dir).orEmpty().toList()
                else File(active.second, dir).list().orEmpty().toList()
            for (name in names) {
                val key = if (dir.isEmpty()) name else "$dir/$name"
                if (dir == "core" && key !in setOf("core/device-presentation.js", "core/night-mode.js", "core/mesh-rules.js")) continue
                if (key in setOf("desktop.css", "desktop-ui.js")) continue
                if (node.meshKernel.call("presentationPath", JSONArray().put(key).toString()) != "true") continue
                val content = runCatching {
                    if (active == null) node.app.assets.open(key).use { it.readBytes() }
                    else File(active.second, key).readBytes()
                }.getOrNull() ?: continue
                files.put(key, Base64.encodeToString(content, Base64.NO_WRAP))
            }
        }
        val bundle = JSONObject().put("schema", 1).put("version", active?.first ?: "builtin").put("files", files)
        return JSONObject().put("bundle", bundle).put("hash", hash(bundle)).put("platform", "android")
    }

    @Synchronized fun receive(sender: String, capability: String, body: JSONObject): JSONObject {
        authority(sender)
        if (capability == "presentation.development.source") return source()
        require(capability == "presentation.development.preview" && body.optString("target") == node.id)
        require(body.optLong("expires") > System.currentTimeMillis() && body.optString("image").length in 40..1_200_000)
        val existing = pending
        require(existing == null || existing.payload.optLong("expires") <= System.currentTimeMillis() ||
            existing.payload.optString("id") == body.optString("id")) { "本机已有待确认的网页预览" }
        require(source().getString("hash") == body.getString("base_hash")) { "本机网页版本已改变" }
        pending = Review(sender, JSONObject(body.toString()))
        node.publish(JSONObject(body.toString()).put("type", "presentation_preview"))
        return JSONObject().put("received", true)
    }

    fun pendingPreview(): JSONObject = JSONObject().put("preview",pending?.payload?.takeIf { enabled() && it.optLong("expires") > System.currentTimeMillis() })

    @Synchronized fun confirmVoice(text: String, speaker: JSONObject?, input: String): JSONObject? {
        if (input != node.id || !text.trim().matches(Regex("确认发布网页[。！!]?"))) return null
        val item = pending?.payload ?: return null
        if (item.optLong("expires") <= System.currentTimeMillis()) return null
        val expected = item.optString("speaker")
        if (expected.isBlank() || expected != speaker?.optString("member_id"))
            return JSONObject().put("reply", "请在这台终端点开网页预览，再确认发布。")
        val reply = runCatching {
            decide(JSONObject().put("id",item.getString("id")).put("hash",item.getString("hash")).put("approved",true))
            "网页已更新。"
        }.getOrElse { it.message ?: "网页更新失败" }
        return JSONObject().put("reply",reply).put("ignored",false).put("mode","task")
    }

    @Synchronized fun decide(body: JSONObject): JSONObject {
        val review = pending ?: error("没有待确认的网页改造")
        val item = review.payload
        require(item.optLong("expires") > System.currentTimeMillis() && item.optString("id") == body.optString("id") &&
            item.optString("hash") == body.optString("hash")) { "预览与确认不匹配，或预览已过期" }
        val peer = authority(review.sender)
        fun call(operation: String): JSONObject = node.http(peer.getString("url")+"/resource",
            JSONObject().put("capability",operation).put("payload",body),node.key())
        val packageResult = call("presentation.development.approve")
        if (!body.optBoolean("approved")) {
            pending = null
            return packageResult
        }
        require(source().getString("hash") == item.getString("base_hash")) { "本机网页已变更，请重新预览" }
        val bundle = packageResult.getJSONObject("bundle")
        require(bundle.optString("version") == item.optString("version") && hash(bundle) == item.optString("hash")) {
            "收到的网页包与已确认截图不匹配"
        }
        val result = node.presentation.run("presentation.install",bundle.toString())
        pending = null
        runCatching { call("presentation.development.applied") }
        node.publish(JSONObject().put("type","presentation_applied").put("version",result.optString("version")))
        return result
    }
}
