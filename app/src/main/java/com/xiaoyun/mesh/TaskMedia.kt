package com.xiaoyun.mesh

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID

internal class TaskMedia(private val node: MeshNode) {
    private data class Entry(val meta: JSONObject, val data: String, val expires: Long, var presented: Boolean = false)
    private val entries = LinkedHashMap<String, Entry>()

    @Synchronized fun save(kind: String, data: String, meta: JSONObject): JSONObject {
        require(data.length in 1..10000000) { "媒体文件为空或超过大小上限" }
        val now=System.currentTimeMillis()
        entries.entries.removeAll { it.value.expires < now }
        while(entries.size>=8 || entries.values.sumOf { it.data.length }+data.length>20000000) entries.remove(entries.keys.first())
        val id=UUID.randomUUID().toString()
        val saved=JSONObject(meta.toString()).put("kind",kind).put("media_id",id)
        entries[id]=Entry(saved,data,now+600000)
        return JSONObject(saved.toString())
    }

    @Synchronized fun open(id: String): JSONObject {
        val row=entries[id]?.takeIf { it.expires>=System.currentTimeMillis() } ?: error("媒体预览已过期，请重新读取")
        return JSONObject(row.meta.toString()).put("data",row.data).put("mime",when(row.meta.getString("kind")){
            "audio" -> "audio/wav"; "video" -> "video/mp4"; else -> "image/jpeg"
        })
    }

    @Synchronized fun present(id: String, title: String = "") {
        val row=open(id)
        val entry=entries.getValue(id)
        if(row.getString("kind")!="audio"){
            if(entry.presented)return
            entry.presented=true
        }
        node.publish(JSONObject().put("type","task_media").put("media_id",id)
            .put("kind",row.getString("kind")).put("title",title.take(100).ifBlank { row.optString("title") }))
    }

    fun localAudio(name: String, seconds: Double, offset: Double=0.0): JSONObject {
        require(name.matches(Regex("(?:[a-zA-Z0-9_.-]+/)?[a-zA-Z0-9_.-]+\\.pcm"))) { "无效的录音文件" }
        val index=node.evidence.localFile("audio",name)
        val file=if(index.isFile)index else File(index.path+".processed")
        require(file.isFile&&file.length() in 2..1000000&&file.length()%2==0L) { "原声已清理或超过大小上限" }
        val bytes=file.readBytes()
        val start=(offset.coerceAtLeast(0.0)*16000).toInt()*2
        require(start in 0 until bytes.size) { "录音起点超出原声范围" }
        val length=minOf(bytes.size-start,(seconds.coerceIn(.2,20.0)*16000).toInt()*2)
        val wav=ByteBuffer.allocate(44+length).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(length+36).put("WAVEfmt ".toByteArray())
            .putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
            .put("data".toByteArray()).putInt(length).put(bytes,start,length).array()
        return JSONObject().put("data",Base64.encodeToString(wav,Base64.NO_WRAP))
    }

    fun presentEvent(args: JSONObject): JSONObject {
        val request=JSONObject(args.toString())
        var videoError: String?=null
        val media=try {
            read(request.put("kind","video"))
        } catch(e: Exception) {
            videoError=e.message ?: "原录像不可用"
            read(request.put("kind","image"))
        }
        present(media.getString("media_id"),media.optString("title"))
        return media.put("presented",true).apply { videoError?.let { put("video_unavailable",it) } }
    }

    fun read(args: JSONObject): JSONObject {
        val e=node.timeline.evidence(args)
        val kind=args.getString("kind")
        val meta=JSONObject().put("title",args.optString("title").take(100)).put("event_key",e.getString("event_key")).put("at_ms",e.optLong("from_ms")).put("source_device_id",e.optString("source_device_id")).put("historical",kind=="image"||kind=="video")
        val data=when(kind){
            "image" -> {
                val eventKey=e.getString("event_key")
                val saved=if((e.optJSONArray("frames")?.length()?:0)>0) runCatching {
                    node.route("monitor.frame",JSONObject().put("event_key",eventKey)
                        .put("owner_node_id",e.optString("owner_node_id")).put("index",0))
                }.getOrNull() else null
                val frame=saved?.takeIf{it.optString("jpeg").isNotBlank()}
                    ?:node.timeline.detail(JSONObject().put("event_key",eventKey))
                val capturedAt=runCatching{java.time.Instant.parse(frame.optString("captured_at")).toEpochMilli()}.getOrNull()
                meta.put("at_ms",frame.optLong("at_ms",capturedAt?:e.optLong("from_ms")))
                frame.getString("jpeg")
            }
            "video" -> {
                require(e.optBoolean("video")) { "该事件没有录像证据" }
                val body=JSONObject(e.toString()).put("to_ms",minOf(e.getLong("to_ms"),e.getLong("from_ms")+4000))
                node.timeline.fetchOriginal(e,"life.clip",body,"data").getString("data")
            }
            "audio" -> {
                val name=e.optString("audio_file").takeUnless { it.isBlank()||it=="null" }
                    ?: e.optJSONArray("audio_files")?.optString(0).orEmpty()
                require(name.isNotBlank()) { "该事件没有可播放的原声" }
                val seconds=args.optDouble("seconds",12.0)
                val offset=args.optDouble("offset_seconds",0.0)
                if(e.optString("owner_node_id")==node.id) localAudio(name,seconds,offset).getString("data")
                else node.evidence.routePeer("task.media.audio",JSONObject().put("file",name).put("seconds",seconds).put("offset_seconds",offset)
                    .put("device",e.optString("source_device_id")).put("owner_node_id",e.getString("owner_node_id")))
                    ?.getString("data") ?: error("来源终端没有可读录音")
            }
            else -> error("未知媒体类型")
        }
        return save(kind,data,meta)
    }

    fun part(id: String): JSONObject {
        val row=open(id)
        val kind=row.getString("kind")
        val url="data:"+row.getString("mime")+";base64,"+row.getString("data")
        if(kind=="audio")return JSONObject().put("type","input_audio").put("input_audio",JSONObject().put("data",url).put("format","wav"))
        val type=kind+"_url"
        return JSONObject().put("type",type).put(type,JSONObject().put("url",url))
    }

    fun play(args: JSONObject, conversation: String, input: String): Boolean {
        val id=args.getString("media_id")
        val row=open(id)
        val isAudio=row.getString("kind")=="audio"
        if(!isAudio){present(id,args.optString("title"));return false}
        val intro=args.optString("intro").trim().take(180)
        require(intro.isNotBlank()) { "播放原声前请提供一句介绍" }
        val bytes=Base64.decode(row.getString("data"),Base64.NO_WRAP)
        val pcm=ByteBuffer.wrap(bytes,44,bytes.size-44).order(ByteOrder.LITTLE_ENDIAN)
        val samples=FloatArray((bytes.size-44)/2){pcm.short/32768f}
        val job=node.route("speak",JSONObject().put("text",intro).put("kind","progress")
            .put("_conversation",conversation).put("_input_device",input)).getString("job_id")
        require(node.speechTasks.await(job).optString("status")=="done") { "原声介绍未播完" }
        present(id,args.optString("title"))
        val block=node.echo.blockReplay(samples.size*1000L/16000)
        try { node.speech.play(samples,16000,keepPlaying={node.running}) } finally { node.echo.finishReplay(block) }
        return true
    }

    companion object {
        fun box(value: JSONArray?): JSONArray? {
            if(value==null||value.length()!=4)return null
            val a=List(4){value.optInt(it,-1)}
            return value.takeIf { a.all{it in 0..1000}&&a[0]<a[2]&&a[1]<a[3] }
        }
        fun filter(request: JSONObject, inputs: JSONArray?): JSONObject {
            val supported=(0 until (inputs?.length()?:0)).mapNotNull { inputs?.optString(it) }.toSet()
            val messages=request.optJSONArray("messages") ?: return request
            var changed=false
            val filtered=JSONArray()
            for(i in 0 until messages.length()){
                val message=messages.getJSONObject(i)
                val original=message.optJSONArray("content")
                if(original==null){filtered.put(message);continue}
                val content=JSONArray()
                for(j in 0 until original.length()){
                    val part=original.getJSONObject(j)
                    val needed=when(part.optString("type")){"image_url"->"image";"video_url"->"video";"input_audio"->"audio";else->null}
                    if(needed==null||needed in supported)content.put(part) else changed=true
                }
                if(content.length()<original.length())content.put(JSONObject().put("type","text").put("text","此模型无法读取此附件，请依据已有文字证据，不能假称已查看原文件。"))
                if(content.length()>0)filtered.put(JSONObject(message.toString()).put("content",content))
            }
            return if(changed)JSONObject(request.toString()).put("messages",filtered)else request
        }
    }
}
