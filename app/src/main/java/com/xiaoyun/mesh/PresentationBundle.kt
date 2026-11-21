package com.xiaoyun.mesh

import android.content.Context
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

class PresentationBundle(private val app: Context, private val node: MeshNode) {
    private val root = File(app.filesDir, "presentation")
    private val pointer = AtomicFile(File(root, "active"))

    private val versionName = Regex("[A-Za-z0-9_-]{1,48}")
    init { prune(versions()) }

    private fun versions(): List<String> =
        runCatching { pointer.readFully().toString(Charsets.UTF_8) }.getOrNull().orEmpty()
            .lineSequence().take(2).map { it.trim() }
            .filter { it.matches(versionName) && File(root, "v-$it/index.html").isFile }
            .distinct().toList()

    private fun status(versions: List<String>) = JSONObject()
        .put("version", versions.firstOrNull() ?: "builtin")
        .put("previous", versions.getOrNull(1) ?: "builtin")

    @Synchronized fun active(): Pair<String, File>? =
        versions().firstOrNull()?.let { it to File(root, "v-$it") }

    private fun prune(versions: List<String>) {
        val keep = versions.map { "v-$it" }.toSet()
        for (child in root.listFiles().orEmpty()) {
            if (!child.name.startsWith("v-") || !child.name.drop(2).matches(versionName) ||
                child.name in keep || !child.isDirectory || java.nio.file.Files.isSymbolicLink(child.toPath())) continue
            if (!child.deleteRecursively()) android.util.Log.w("PresentationBundle", "未能清理旧网页包")
        }
    }

    private fun select(versions: List<String>): JSONObject {
        root.mkdirs()
        val output = pointer.startWrite()
        try {
            output.write(versions.joinToString("\n").toByteArray())
            pointer.finishWrite(output)
        } catch (e: Exception) {
            pointer.failWrite(output)
            throw e
        }
        prune(versions)
        return status(versions)
    }

    @Synchronized fun run(operation: String, raw: String): JSONObject = when (operation) {
        "presentation.status" -> status(versions())
        "presentation.rollback" -> select(versions().drop(1))
        "presentation.install" -> {
            require(raw.length <= 6_000_000) { "网页包过大" }
            val bundle = JSONObject(raw)
            val version = bundle.getString("version")
            val files = bundle.getJSONObject("files")
            val names = files.keys().asSequence().toList()
            val args = JSONArray().put(bundle.optInt("schema")).put(version).put(JSONArray(names))
            require(node.meshKernel.call("presentationManifest", args.toString()) == "true") { "网页包格式或版本无效" }
            root.mkdirs()
            val current = versions().firstOrNull()
            val target = File(root, "v-$version")
            require(!target.exists()) { "此版本已导入，请使用新的网页包版本号" }
            val stage = File(root, "stage-${UUID.randomUUID()}").apply { mkdir() }
            try {
                var total = 0
                for (name in names) {
                    val value = files.getString(name)
                    require(value.length <= 3_200_000) { "网页文件过大" }
                    val bytes = Base64.decode(value, Base64.NO_WRAP)
                    total += bytes.size
                    require(total <= 4_000_000 && Base64.encodeToString(bytes, Base64.NO_WRAP) == value) { "网页包内容无效或过大" }
                    File(stage, name).apply { parentFile?.mkdirs(); writeBytes(bytes) }
                }
                val html = File(stage, "index.html").readText()
                val entry = JSONArray().put(html).put(JSONArray(names))
                require(node.meshKernel.call("presentationEntry", entry.toString()) == "true") { "网页包缺少启动入口或依赖文件" }
                check(stage.renameTo(target)) { "未能保存网页包" }
                select(listOfNotNull(version, current))
            } finally {
                if (stage.exists()) stage.deleteRecursively()
            }
        }
        else -> error("未知网页包操作")
    }
}
