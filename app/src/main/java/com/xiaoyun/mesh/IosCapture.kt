package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** Passes camera keyframes from enrolled iPhones through the normal video observer. */
class IosCapture(private val node: MeshNode) {
    private data class Camera(val observer: VideoObserver, var end: Long = 0)
    private val cameras = mutableMapOf<String, Camera>()

    @Synchronized
    fun receive(sender: String, payload: JSONObject): JSONObject {
        val now = System.currentTimeMillis()
        require(sender in node.prefs.getStringSet("members", setOf(node.id)).orEmpty() &&
            node.peers.values.any { peer ->
                peer.optString("id") == sender && peer.optBoolean("trusted") &&
                    now - peer.optLong("seenAt") < 8000 &&
                    peer.optJSONObject("resources")?.optString("platform") == "ios"
            }) { "画面分析需要在线认证的 iPhone 终端" }
        val rows = payload.optJSONArray("frames")
        require(rows != null && rows.length() in 1..6) { "画面片段无效" }
        val metadata = JSONArray()
        for (index in 0 until rows.length()) {
            val row = rows.optJSONObject(index)
            metadata.put(JSONObject().put("time", row?.opt("time_ms")).put("size", (row?.opt("jpeg") as? String)?.length ?: 0))
        }
        val args = JSONArray().put(payload.opt("start_ms")).put(payload.opt("end_ms")).put(metadata).put(now)
        when (node.meshKernel.call("captureClipProblem", args.toString())) {
            "\"clip\"" -> throw IllegalArgumentException("画面片段无效")
            "\"frame\"" -> throw IllegalArgumentException("画面帧无效")
        }
        val start = payload.getLong("start_ms")
        val end = payload.getLong("end_ms")
        val frames = (0 until rows.length()).map { index ->
            val row = rows.getJSONObject(index)
            val time = row.getLong("time_ms")
            val jpeg = row.getString("jpeg")
            require(jpeg.startsWith("/9j/")) { "画面帧无效" }
            val score = row.optDouble("score", 0.0).takeIf { it.isFinite() }?.coerceIn(0.0, 1.0) ?: 0.0
            ContinuousCamera.Frame(time, Base64.decode(jpeg, Base64.DEFAULT), score)
        }
        if(payload.optString("reason")=="attention_quick"){
            for(frame in frames)node.attentionChecks.sample(sender,frame)
            return JSONObject().put("accepted",true).put("quick_check",true)
        }
        cameras.entries.removeAll { (_, camera) -> camera.end < now - 300000 && !camera.observer.processingRemote() }
        val camera = cameras.getOrPut(sender) {
            require(cameras.size < 12) { "画面分析来源过多" }
            Camera(VideoObserver(node, object : VideoFeed {
                override val sourceId = sender
                override val running = true
                override val motionAt = 0L
                override val motionScore = 0.0
                override fun window(start: Long, end: Long) = emptyList<ContinuousCamera.Frame>()
                override fun frame(persist: Boolean) = throw IllegalStateException("请向 iPhone 读取实时画面")
            }))
        }
        val accepted = end > camera.end && camera.observer.receiveRemote(
            VideoClipGate.Clip(frames, start, end, when(payload.optString("reason")){
                "stable_change_since_review"->"ios_tail_review"
                "open_event_review"->"open_event_review"
                else->"ios_foreground"
            })
        )
        if (accepted || camera.end == 0L) camera.end = end
        return JSONObject().put("accepted", accepted)
    }
}
