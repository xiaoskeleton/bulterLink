package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder

internal class AgentVoiceAudio(private val node: MeshNode) {
    fun load(speaker: JSONObject?): JSONObject? {
        val files = speaker?.optJSONArray("source_audio") ?: return null
        val rows = speaker.optJSONArray("utterances") ?: JSONArray()
        val pcm = ByteArrayOutputStream()
        val ordered = (0 until files.length()).map { files.optString(it) }.distinct().takeLast(12)
        if (ordered.isEmpty()) return null
        for (name in ordered) {
            val bytes = runCatching {
                require(name.endsWith(".pcm"))
                val indexed = node.evidence.localFile("audio", name)
                val file = if (indexed.isFile) indexed else File(indexed.path + ".processed")
                require(file.length() in 2..960000 && file.length() % 2 == 0L)
                file.readBytes()
            }.getOrNull() ?: return null
            pcm.write(bytes)
        }
        val raw = pcm.toByteArray()
        val start = (raw.size - 640000).coerceAtLeast(0)
        val size = raw.size - start
        val wav = ByteBuffer.allocate(44 + size).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(size + 36).put("WAVEfmt ".toByteArray())
            .putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000)
            .putShort(2).putShort(16).put("data".toByteArray()).putInt(size).put(raw, start, size)
        return JSONObject()
            .put("data", "data:audio/wav;base64," + Base64.encodeToString(wav.array(), Base64.NO_WRAP))
            .put("seconds", size / 32000.0).put("truncated", start > 0)
            .put("overlap", (0 until rows.length()).any { rows.optJSONObject(it)?.optBoolean("overlap") == true })
    }

    fun request(original: JSONObject, route: JSONObject, audio: JSONObject?): JSONObject {
        if (audio == null) return original
        val inputs = route.optJSONArray("inputs") ?: JSONArray()
        val acceptsAudio = route.optString("kind") == "cloud" && route.optString("protocol").isBlank() &&
            (0 until inputs.length()).any { inputs.optString(it) == "audio" }
        val result = JSONObject(original.toString())
        val messages = result.getJSONArray("messages")
        val user = (messages.length()-1 downTo 0).map { messages.getJSONObject(it) }
            .firstOrNull { it.optString("role") == "user" && it.opt("content") is String } ?: return original
        val guidance = "\n原声与本地转写来自同一语音任务。本地转写可能有误，关键内容以听清的原声为准。发言人标记来自本地声纹，保留其不确定性。只处理对助手说的话。关键动作或时间仍有歧义时只确认该项，先不要执行。"
        val text = user.getString("content") + guidance + if (audio.optBoolean("truncated")) "原声只包含最后20秒。" else ""
        if (acceptsAudio) {
            user.put("content", JSONArray().put(JSONObject().put("type", "text").put("text", text)).put(input(audio)))
            return result
        }
        val transcript=runCatching { JSONObject(user.getString("content")).optString("request") }.getOrElse { user.getString("content") }
        if (!audio.optBoolean("overlap") && !audio.optBoolean("truncated") &&
            !Regex("听不清|无法辨认|\\[inaudible\\]",RegexOption.IGNORE_CASE).containsMatchIn(transcript)) return original
        val key = node.prefs.getString("modelCredential.qwen", "").orEmpty()
        if (key.isBlank()) return original
        val review = synchronized(audio) {
            if (!audio.has("review")) audio.put("review", refine(audio, key) ?: JSONObject.NULL)
            audio.optJSONArray("review")
        } ?: return original
        user.put("content", text + "\n千问复转写资料（说话人编号只对这段录音有效）：" + review)
        return result
    }

    private fun input(audio: JSONObject) = JSONObject().put("type", "input_audio")
        .put("input_audio", JSONObject().put("data", audio.getString("data")).put("format", "wav"))

    private fun refine(audio: JSONObject, key: String): JSONArray? {
        val model = "qwen-audio-3.1-asr-flash"
        val at = System.currentTimeMillis()
        return runCatching {
            val vocabulary = JSONObject()
            val profiles = node.store.prefix("people/%/profile", 200)
            profiles.keys().asSequence().mapNotNull { profiles.optJSONObject(it)?.optString("name") }
                .filter { it.length in 2..12 }.take(30).forEach { vocabulary.put(it, 4) }
            vocabulary.put(node.wakeKeyword(), 4)
            val ticket = node.modelLimits.reserve("asr", kotlin.math.ceil(audio.optDouble("seconds") * 30).toLong()+300)
            val body = JSONObject().put("model", model)
                .put("input", JSONObject().put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", JSONArray().put(input(audio))))))
                .put("parameters", JSONObject().put("format", "wav").put("sample_rate", 16000)
                    .put("speaker_diarization_enabled", audio.optBoolean("overlap")).put("vocabulary", vocabulary))
            val connection = URL("https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation").openConnection() as HttpURLConnection
            node.connections.add(connection)
            val callId=java.util.UUID.randomUUID().toString()
            val wireBody=body.toString().toByteArray(Charsets.UTF_8)
            node.modelTraces.save(callId,"asr",model,wireBody)
            val response = try {
                connection.requestMethod = "POST"; connection.doOutput = true; connection.instanceFollowRedirects = false
                connection.connectTimeout = 3500; connection.readTimeout = 6500
                connection.setRequestProperty("Authorization", "Bearer " + key)
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setRequestProperty("X-DashScope-SSE", "disable")
                connection.outputStream.use { it.write(wireBody) }
                require(connection.responseCode in 200..299) { "ASR HTTP " + connection.responseCode }
                JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
            } finally { node.connections.remove(connection); connection.disconnect() }
            val usage = response.optJSONObject("usage") ?: JSONObject()
            node.modelLimits.finish(ticket, usage)
            node.record("model_call", JSONObject().put("call_id", callId).put("stage", "asr").put("model", model)
                .put("usage", usage).put("status", "ok").put("elapsed_ms", System.currentTimeMillis()-at).put("reason", "voice_refine"))
            val output = response.optJSONObject("output")
            val rows = output?.optJSONArray("sentences") ?: JSONArray()
            if (rows.length()>0) JSONArray((0 until minOf(rows.length(),20)).map { rows.getJSONObject(it) })
            else output?.optString("text")?.takeIf { it.isNotBlank() }?.let { JSONArray().put(JSONObject().put("text",it)) }
        }.onFailure { node.record("voice_refine_error", JSONObject().put("model", model).put("error", it.message)) }.getOrNull()
    }
}
