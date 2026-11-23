package com.xiaoyun.mesh

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.WebResourceResponse
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import java.util.UUID

internal class StandbyMedia(private val app: Context) {
    private val folder = File(app.filesDir, "standby-media")
    private val prefs = app.getSharedPreferences("standby-media", Context.MODE_PRIVATE)
    private fun entries() = JSONArray(prefs.getString("entries", "[]"))
    private fun entriesList() = entries().let { rows -> (0 until rows.length()).map { rows.getJSONObject(it) } }

    @Synchronized fun list() = entries().toString()

    @Synchronized fun update(id: String, action: String) {
        val rows = entriesList().toMutableList()
        val index = rows.indexOfFirst { it.optString("id") == id }
        if (index < 0) return
        when (action) {
            "remove" -> rows.removeAt(index)
            "up", "down" -> {
                val target = index + if (action == "up") -1 else 1
                if (target !in rows.indices) return
                rows.add(target, rows.removeAt(index))
            }
            else -> return
        }
        check(prefs.edit().putString("entries", JSONArray(rows).toString()).commit())
        if (action == "remove") File(folder, id).delete()
    }

    @Synchronized fun add(intent: Intent, kind: String): Int {
        require(kind == "photo" || kind == "video")
        val resolver = app.contentResolver
        val uris = linkedSetOf<Uri>()
        intent.data?.let { uris.add(it) }
        intent.clipData?.let { selection -> repeat(selection.itemCount) { uris.add(selection.getItemAt(it).uri) } }
        val rows = entriesList().toMutableList()
        var remaining = 512L * 1024 * 1024 - rows.sumOf { File(folder, it.getString("id")).length() }
        folder.mkdirs()
        var added = 0
        val types = if (kind == "photo") setOf("image/jpeg", "image/png", "image/webp", "image/gif", "image/avif")
            else setOf("video/mp4", "video/webm", "video/quicktime", "video/3gpp")
        for (uri in uris) {
            if (rows.size >= 80 || remaining <= 0) break
            if (uri.scheme != "content") continue
            val mime = resolver.getType(uri) ?: continue
            if (mime !in types) continue
            val name = runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                }
            }.getOrNull().orEmpty().take(180).ifBlank { if (kind == "photo") "照片" else "视频" }
            val id = UUID.randomUUID().toString()
            val file = File(folder, id)
            try {
                val limit = minOf(remaining, if (kind == "photo") 32L * 1024 * 1024 else 256L * 1024 * 1024)
                val input = resolver.openInputStream(uri) ?: continue
                input.use { source -> file.outputStream().use { dest ->
                    val buffer = ByteArray(65536)
                    var written = 0L
                    while (true) {
                        val count = source.read(buffer)
                        if (count < 0) break
                        written += count
                        require(written <= limit)
                        dest.write(buffer, 0, count)
                    }
                } }
                require(file.length() > 0)
                val row = JSONObject().put("id", id).put("name", name).put("mime", mime).put("kind", kind)
                rows.add(row)
                if (!prefs.edit().putString("entries", JSONArray(rows).toString()).commit()) {
                    rows.removeAt(rows.lastIndex)
                    error("无法保存播放列表")
                }
                remaining -= file.length()
                added++
            } catch (_: Exception) {
                file.delete()
            }
        }
        return added
    }

    fun response(id: String, range: String?): WebResourceResponse? {
        if (!id.matches(Regex("[0-9a-f-]{36}"))) return null
        val mime = entriesList().find { it.optString("id") == id }?.getString("mime") ?: return null
        val file = File(folder, id)
        if (!file.isFile || file.length() == 0L) return null
        return rangedResponse(mime, file.length(), range) { start ->
            val reader = RandomAccessFile(file, "r")
            reader.seek(start)
            object : InputStream() {
                override fun read() = reader.read()
                override fun read(b: ByteArray, off: Int, len: Int) = reader.read(b, off, len)
                override fun close() = reader.close()
            }
        }
    }

    fun scene(name: String, range: String?): WebResourceResponse? {
        val mime = when(name) {
            "coast.mp4", "clouds.mp4", "desert.mp4" -> "video/mp4"
            "yosemite.jpg", "crater.jpg", "ruby.jpg", "teton.jpg" -> "image/jpeg"
            else -> return null
        }
        val asset = "standby-scenes/$name"
        val length = runCatching { app.assets.openFd(asset).use { it.length } }.getOrElse { return null }
        return rangedResponse(mime, length, range) { start ->
            app.assets.open(asset).also { input ->
                var remaining = start
                while (remaining > 0) {
                    val skipped = input.skip(remaining)
                    if (skipped > 0) remaining -= skipped
                    else if (input.read() >= 0) remaining-- else break
                }
            }
        }
    }

    private fun rangedResponse(mime: String, size: Long, range: String?, open: (Long) -> InputStream): WebResourceResponse {
        val headers = mutableMapOf("Accept-Ranges" to "bytes", "Cache-Control" to "no-store")
        val match = range?.let { Regex("bytes=(\\d*)-(\\d*)").matchEntire(it) }
        val first = match?.groupValues?.get(1).orEmpty()
        val last = match?.groupValues?.get(2).orEmpty()
        val start = if (range == null) 0L else if (first.isEmpty()) last.toLongOrNull()?.takeIf { it > 0 }?.let { (size-it).coerceAtLeast(0) } ?: -1 else first.toLongOrNull() ?: -1
        val end = if (first.isEmpty() || last.isEmpty()) size-1 else last.toLongOrNull()?.coerceAtMost(size-1) ?: -1
        if (start < 0 || start > end || end >= size) {
            headers["Content-Range"] = "bytes */$size"
            return WebResourceResponse(mime, null, 416, "Range Not Satisfiable", headers, java.io.ByteArrayInputStream(ByteArray(0)))
        }
        val length = end-start+1
        headers["Content-Length"] = length.toString()
        if (range != null) headers["Content-Range"] = "bytes $start-$end/$size"
        val input = open(start)
        val stream = object : InputStream() {
            private var remaining = length
            override fun read(): Int = if (remaining <= 0) -1 else input.read().also { if (it >= 0) remaining-- }
            override fun read(b: ByteArray, off: Int, len: Int): Int =
                if (len == 0) 0 else if (remaining <= 0) -1 else input.read(b, off, minOf(remaining, len.toLong()).toInt()).also { if (it > 0) remaining -= it }
            override fun close() = input.close()
        }
        return WebResourceResponse(mime, null, if (range==null) 200 else 206, if (range==null) "OK" else "Partial Content", headers, stream)
    }
}
