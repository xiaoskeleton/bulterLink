package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Provider response IDs stay on the terminal that made the request. */
class VideoSessions(private val node: MeshNode) {
    data class Attempt(val plan: JSONObject, val route: String, val key: String?, val source: JSONObject?,
        val previous: JSONObject?, val cacheKey: String)
    private data class Clip(val route: String, val head: JSONObject, val key: String)
    private val heads = LinkedHashMap<String, JSONObject>()
    private val clips = LinkedHashMap<String, Clip>()
    private val unavailable = LinkedHashMap<String, Long>()
    private val cold = LinkedHashMap<String, Long>()

    private fun call(name: String, vararg args: Any?): JSONObject? {
        val result = node.meshKernel.call(name, JSONArray(args.map { it ?: JSONObject.NULL }).toString())
        return if (result == "null") null else JSONObject(result)
    }

    @Synchronized fun prepare(request: JSONObject, payload: JSONObject, endpoint: String, token: String, estimate: Long): Attempt? {
        if (request.optString("model") != "qwen3.8-omni-flash") return null
        val fingerprint = MessageDigest.getInstance("SHA-256").digest(token.toByteArray()).joinToString("") { "%02x".format(it) }
        val route = "$endpoint|$fingerprint"
        val now = System.currentTimeMillis()
        if ((unavailable[route] ?: 0) > now) return null
        val original = payload.optString("_video_association_source")
        val media = payload.optJSONObject("_media")
        val context = media?.optString("videoContext")?.ifBlank { media.optString("video_context") }.orEmpty()
        if (context.isBlank() && original.isBlank()) return null
        val mediaValues = JSONArray()
        val lightRequest = referenceMedia(request, mediaValues)
        val source = if (context.isBlank()) null else call("videoSessionSource", JSONObject(context), lightRequest)
        val key = source?.let { "$route|"+it.getString("camera") }
        val previous = if (original.isNotBlank()) clips[original]?.takeIf { it.route == route }?.head else heads[key]
        val mode = if (original.isNotBlank()) "association" else "continue"
        val mediaKind = (source ?: previous?.optJSONObject("source"))?.optString("media").orEmpty()
        val cacheKey = "$route|$mediaKind|$mode"
        val blocked = (cold[cacheKey] ?: 0) > now
        if (blocked && original.isBlank() && (cold["$route|$mediaKind|association"] ?: 0) > now) return null
        val plan = call("videoSessionPlan", lightRequest, source, previous, original.isNotBlank(), now, estimate, blocked) ?: return null
        val messages = plan.getJSONObject("body").getJSONArray("input")
        for (i in 0 until messages.length()) {
            val parts = messages.getJSONObject(i).optJSONArray("content") ?: continue
            for (j in 0 until parts.length()) {
                val part = parts.getJSONObject(j)
                val key = when(part.optString("type")) {
                    "input_image" -> "image_url"
                    "input_video" -> "video_url"
                    "input_audio" -> "audio_url"
                    else -> continue
                }
                part.put(key, mediaValues.getString(part.getString(key).toInt()))
            }
        }
        return Attempt(plan, route, key, source, previous, cacheKey)
    }

    // Keep encoded media out of the shared JavaScript engine's serialized arguments.
    private fun referenceMedia(request: JSONObject, values: JSONArray): JSONObject {
        val messages = request.getJSONArray("messages")
        val light = JSONArray()
        for (i in 0 until messages.length()) {
            val message = messages.getJSONObject(i)
            val parts = message.optJSONArray("content")
            if (parts == null) { light.put(message); continue }
            val content = JSONArray()
            for (j in 0 until parts.length()) {
                val part = parts.getJSONObject(j)
                val type = part.optString("type")
                val valueKey = when (type) {
                    "image_url", "video_url" -> "url"
                    "input_audio" -> "data"
                    else -> { content.put(part); continue }
                }
                val value = part.getJSONObject(type)
                val reference = values.length().toString()
                values.put(value.getString(valueKey))
                val placeholder = JSONObject().put(valueKey,reference)
                if (type == "input_audio") placeholder.put("format",value.optString("format"))
                content.put(JSONObject().put("type",type).put(type,placeholder))
            }
            light.put(JSONObject().put("role",message.getString("role")).put("content",content))
        }
        return JSONObject().put("messages",light).put("model",request.getString("model"))
            .put("max_tokens",request.optInt("max_tokens",2200))
    }

    @Synchronized fun finish(attempt: Attempt, raw: JSONObject, callId: String): JSONObject {
        val reply = checkNotNull(call("videoSessionReply", raw))
        val limits = JSONObject().put("depth",attempt.plan.getInt("depth")).put("history",attempt.plan.getLong("history"))
        val cacheArgs = JSONArray().put(limits).put(reply.optJSONObject("usage")).toString()
        if (node.meshKernel.call("videoSessionCachePoor", cacheArgs) == "true") {
            remember(cold, attempt.cacheKey, System.currentTimeMillis() + 15 * 60 * 1000)
        }
        val source = attempt.source ?: return reply
        val key = checkNotNull(attempt.key)
        val head = call("videoSessionHead", limits, reply, source, System.currentTimeMillis())
        val current = heads[key]
        val latest = current == null || current.getJSONObject("source").getLong("time") <= source.getLong("time")
        if (head != null) {
            if (latest) remember(heads, key, head)
            remember(clips, callId, Clip(attempt.route, head, key))
        } else if (latest) heads.remove(key)
        return reply
    }

    @Synchronized fun rejected(attempt: Attempt, error: Exception): Boolean {
        val message = error.message.orEmpty()
        val rejected = node.meshKernel.call("videoSessionRejected", JSONArray().put(message).toString()) == "true"
        if (!rejected) return false
        attempt.key?.let { if (heads[it] === attempt.previous) heads.remove(it) }
        if (attempt.plan.optString("mode") == "start" || Regex("HTTP (405|501)\\b").containsMatchIn(message)) {
            remember(unavailable, attempt.route, System.currentTimeMillis() + 30 * 60 * 1000)
        }
        return true
    }

    @Synchronized fun abandon(callId: String) {
        clips.remove(callId)?.let { if (heads[it.key] === it.head) heads.remove(it.key) }
    }

    @Synchronized fun clear() {
        heads.clear()
        clips.clear()
    }

    private fun <T> remember(map: LinkedHashMap<String, T>, key: String, value: T) {
        map.remove(key)
        map[key] = value
        if (map.size > 64) map.remove(map.keys.first())
    }
}
