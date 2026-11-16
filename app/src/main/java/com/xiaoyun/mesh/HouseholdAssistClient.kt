package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** Capture adapter. The household coordinator validates evidence and owns task/gesture decisions. */
class HouseholdAssistClient(private val node: MeshNode) {
    private val local = AndroidHouseholdAssist(node)
    private fun peer(): JSONObject? = node.peers.values.asSequence()
        .filter { it.optBoolean("trusted") && !node.membership.removed(it.optString("id")) &&
            System.currentTimeMillis() - it.optLong("seenAt") < 15000 &&
            it.optJSONObject("resources")?.optInt("household_assist") == 1 }
        .filter { it.optJSONObject("resources")?.optString("household_assist_host") == "desktop" ||
            it.optString("id") < node.id }
        .minWithOrNull(compareBy<JSONObject> {
            it.optJSONObject("resources")?.optString("household_assist_host") != "desktop"
        }.thenBy { it.optString("id") })

    private fun send(peer: JSONObject, capability: String, data: JSONObject) = node.http(peer.getString("url")+"/resource",
        JSONObject().put("capability",capability).put("payload",data),node.key())

    fun command(operation: String, data: JSONObject): JSONObject {
        val host=peer() ?: return local.command(operation,data)
        if(host.optJSONObject("resources")?.optString("household_assist_host")=="desktop")
            return node.http(host.getString("url")+"/command",JSONObject().put("operation",operation).put("data",data),node.key())
        return send(host,"assist.request",JSONObject().put("operation",operation).put("data",data))
    }

    @Volatile private var nextTick = 0L
    fun tick() {
        val now=System.currentTimeMillis()
        if(now<nextTick)return
        nextTick=now+5000
        if(peer()==null)node.pool.submit { if(node.running&&peer()==null)local.tick() }
    }

    fun observe(event: JSONObject, evidence: String) {
        val analysis=event.optJSONObject("analysis")?:return
        val trimmed=JSONObject()
        for(field in listOf("sightings","household_signals","control_gestures","invalid_frame","lens_obstruction","scene_comparison"))
            if(analysis.has(field))trimmed.put(field,analysis.opt(field))
        val item=JSONObject().put("camera",event.optString("camera")).put("at",event.optString("at"))
            .put("historical_delayed",event.optBoolean("historical_delayed")).put("analysis",trimmed)
        val host=peer()
        if(host?.optJSONObject("resources")?.optString("household_assist_host")=="desktop")return // Authenticated sync carries the observation.
        node.pool.submit {
            if(node.running)runCatching {
                if(host==null)local.observe(item,evidence)
                else send(host,"assist.observe",JSONObject().put("event",item).put("evidence",evidence))
            }.onFailure { android.util.Log.w("HouseholdAssist","Observation unavailable",it) }
        }
    }

    fun receive(capability: String, data: JSONObject, sender: String): JSONObject {
        require(sender in node.prefs.getStringSet("members",setOf(node.id))!!&&!node.membership.removed(sender)){"终端未认证"}
        fun checkSource(source:String){
            require(source==sender||node.externalInputs.source(source)?.let { node.externalInputs.owner(it)==sender }==true){"输入源不属于发送终端"}
        }
        return when(capability) {
            "assist.speech"->{checkSource(data.getString("source"));local.speech(data)}
            "assist.observe"->{
                val event=data.getJSONObject("event")
                checkSource(event.getString("camera"))
                local.observe(event,data.getString("evidence"))
                JSONObject().put("accepted",true)
            }
            "assist.request"->{
                val operation=data.getString("operation")
                require(operation in setOf("assist.list","assist.finish","assist.gesture.answer","assist.gesture.disable"))
                local.command(operation,data.getJSONObject("data"))
            }
            else->throw IllegalArgumentException("家庭协作资源不存在")
        }
    }

    fun lightContext(source: String) = local.lightContext(source)

    fun context(source: String): JSONArray {
        val local = node.store.prefix("assist/followups/", 100)
        return JSONArray(local.keys().asSequence().mapNotNull(local::optJSONObject)
            .filter { it.optString("source") == source && it.optString("status") in setOf("watching", "notified") }
            .take(8).map { row -> JSONObject().apply {
                for (field in listOf("id", "name", "concern", "object_id", "horizon")) put(field, row.opt(field))
            } }.toList())
    }

    fun speech(source: String, start: Long, end: Long, text: String, speaker: JSONObject, row: JSONObject,
               raw: ByteArray?, segmentStart: Long): JSONObject? {
        val target = peer()
        val offset = ((start - segmentStart) * 32).coerceAtLeast(0).coerceAtMost(raw?.size?.toLong() ?: 0).toInt()
        val limit = ((end - segmentStart) * 32).coerceAtLeast(0).coerceAtMost(raw?.size?.toLong() ?: 0).toInt()
        val known=speaker.optString("member_id").isNotBlank()
        val control=Regex("开|关|熄|这盏|那盏").containsMatchIn(text)
        val frames = if ((!known||control) && raw != null && limit - offset in 24000..448000) {
            val feed = if (source == node.id) node.capture else node.externalInputs.feeds[source]
            feed?.window(start - 100, end + 100).orEmpty().filter { it.jpeg.size <= 250000 }
                .takeLast(8)
        } else emptyList()
        val payload = JSONObject().put("source", source).put("start", start).put("end", end)
            .put("text", text).put("audio", speaker).put("voice", row.optJSONObject("voice_reference"))
        if (frames.size >= 3 && raw != null) {
            val images = JSONArray()
            for (frame in frames) images.put(JSONObject().put("time", frame.time)
                .put("jpeg", Base64.encodeToString(frame.jpeg, Base64.NO_WRAP)))
            payload.put("frames", images).put("pcm", Base64.encodeToString(raw, offset, limit - offset, Base64.NO_WRAP))
        }
        return runCatching {
            if(target==null)local.speech(payload) else send(target,"assist.speech",payload)
        }.getOrNull()
    }
}
