package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** Git and mesh I/O for the portable Wiki policies. */
internal class HouseholdWiki(private val node: MeshNode) {
    private val git get() = node.wikiGit
    private val scopes = mapOf("person" to "个体/人员", "object" to "个体/物品")

    private fun rule(name: String, vararg args: Any?): Any? =
        JSONTokener(node.meshKernel.wiki(name, JSONArray(args.toList()).toString())).nextValue()

    private fun objectRule(name: String, vararg args: Any?) = rule(name, *args) as JSONObject
    private fun rows(array: JSONArray) = (0 until array.length()).map(array::getJSONObject)
    private fun value(key: String) = node.store.get(key)?.takeUnless { it.optBoolean("deleted") }?.optJSONObject("value")
    private fun entity(kind: String, id: String): String? = when (kind) {
        "person" -> value("people/$id/profile")?.optString("name")
        "object" -> node.timeline.sceneKnowledge.objectDetail(id, true).optString("name")
        "room" -> node.rooms.rooms().find { it.optString("id") == id }?.optString("name")
        "device" -> node.terminals.name(id)
        else -> null
    }?.takeIf { it.isNotBlank() }

    private fun files(): List<String> {
        if (!git.hasContent()) return emptyList()
        val paths = git.list(JSONObject().put("limit", 5000)).getJSONArray("files")
        return (0 until paths.length()).map(paths::getString)
    }

    private fun read(path: String) = git.read(JSONObject().put("path", path))
    private fun subjectIndexes(files: List<String>, kind: String): JSONObject {
        val base = scopes[kind] ?: return JSONObject()
        val result = JSONObject()
        files.filter { it.startsWith("$base/") && it.endsWith("/index.md") && it.count { c -> c == '/' } == 3 }
            .forEach { result.put(it, read(it).getString("text")) }
        return result
    }

    private fun scope(subject: JSONObject, files: List<String>): String {
        val kind = subject.getString("kind")
        val id = subject.optString("id")
        val label = entity(kind, id)
        require(kind == "household" || label != null) { "找不到 Wiki 所属实体" }
        return rule("subjectRoot", kind, id, label, subjectIndexes(files, kind)) as String
    }

    fun route(operation: String, body: JSONObject): JSONObject {
        val leader = node.cluster.status().optString("leader", node.id)
        if (leader != node.id) {
            val peer = node.peers.values.find {
                it.optString("id") == leader && it.optBoolean("trusted") &&
                    System.currentTimeMillis() - it.optLong("seenAt") < 8000 &&
                    it.optJSONObject("resources")?.optInt("wiki_api") == 1
            }
            if (peer != null && !body.optBoolean("local_only")) {
                val request = JSONObject().put("operation", operation)
                    .put("data", JSONObject(body.toString()).put("local_only", true))
                return node.http(peer.getString("url") + "/command", request, node.key())
            }
            require(operation != "wiki.maintain") { "请等待支持 Wiki 的家庭主设备上线" }
        }
        val subject = body.optJSONObject("subject")
        if (operation == "wiki.index") return synchronized(git){index(subject)}
        val argv = body.getJSONArray("argv")
        if (operation == "wiki.check") return synchronized(git){check(argv, subject)}
        return node.leases.withLease("wiki-git-write") {
            require(node.cluster.isLeader()) { "家庭主设备已切换" }
            maintain(argv, subject)
        }
    }

    fun index(subject: JSONObject?): JSONObject {
        if (!git.enabled()) return JSONObject()
        val paths = files()
        val root = subject?.let { scope(it, paths) } ?: ""
        if (subject == null && paths.isEmpty()) return JSONObject()
        val search = objectRule("search", JSONObject().put("command", "ls").put("path", root).put("query", ""), JSONArray(paths))
        if (subject != null) return search.put("root", root).put("revision",git.revision())
        val array = search.getJSONArray("files")
        val names = (0 until array.length()).map(array::getString).filter { it != "index.md" }
        return JSONObject().put("root", "/wiki").put("entries", JSONArray(names.take(12)))
            .put("has_more", search.optBoolean("has_more") || names.size > 12)
    }

    private fun referenceFiles(paths: List<String>, token: String) =
        paths.filter { read(it).getString("text").contains("($token)") }

    private fun check(argv: JSONArray, subject: JSONObject?): JSONObject {
        require(git.enabled()) { "家庭 Wiki 已停用" }
        rule("parse", argv)
        if (argv.optString(0) == "evidence") {
            val key = argv.getString(1)
            require(argv.length() == 2 && key.startsWith("events/") && key.length <= 250)
            return objectRule("evidencePreview", value(key) ?: error("原始证据不可用"))
        }
        val names = files()
        val root = subject?.let { scope(it, names) }.orEmpty()
        if (argv.optString(0) == "refs") {
            val token = rule("token", argv.getString(1), argv.getString(2)) as String
            return JSONObject().put("files", JSONArray(referenceFiles(names.filter { root.isEmpty() || it.startsWith("$root/") }, token).take(80)))
        }
        val request = objectRule("readRequest", argv)
        val path = request.optString("path").ifEmpty { root }
        require(root.isEmpty() || path == root || path.startsWith("$root/")) { "只能查看当前详情对应的 Wiki" }
        request.put("path", path)
        if (request.getString("command") in listOf("ls", "find")) return objectRule("search", request, JSONArray(names)).put("revision",git.revision())
        val doc = if (path in names) read(path) else JSONObject().put("path", path).put("text", "").put("exists", false).put("clock", "")
        return objectRule("readResult", request, doc)
    }

    private fun evidence(note: JSONObject, allowed: List<String>?): Pair<JSONObject, JSONArray> {
        val key = note.getString("evidence")
        require(key.startsWith("events/") && key.length <= 250 && (allowed == null || key in allowed)) { "证据需属于当前归档范围" }
        val event = value(key) ?: error("没有找到原始证据")
        val proof = objectRule("eventProof", event)
        val refs = rows(note.optJSONArray("references") ?: JSONArray())
        require(refs.size <= 4) { "每条记录最多四个实体引用" }
        return proof to JSONArray(refs.map {
            val type = it.getString("kind")
            val id = it.getString("id")
            rule("link", type, id, entity(type, id) ?: error("找不到引用实体"))
        })
    }

    fun prepare(argv: JSONArray, subject: JSONObject? = null, allowed: List<String>? = null,
                staged: Map<String, JSONObject> = emptyMap()): JSONObject {
        require(git.enabled()) { "家庭 Wiki 已停用" }
        rule("parse", argv)
        val path = argv.getString(1)
        rule("validatePath", path)
        val command = argv.getString(0)
        val payload = if (command in listOf("note", "summarize")) JSONObject(argv.getString(3)) else JSONObject()
        val notes = when (command) {
            "note" -> listOf(payload)
            "summarize" -> rows(payload.getJSONArray("notes").also { require(it.length() <= 6) })
            else -> emptyList()
        }
        val proofs = notes.map { evidence(it, allowed) }
        val target = subject ?: payload.optJSONObject("subject") ?: JSONObject().put("kind", "household")
        val names = files()
        require(path.startsWith(scope(target, names) + "/")) { "文件和 Wiki 所属实体不一致" }
        val previous = staged[path]
        val old = if (previous != null) JSONObject().put("text", previous.getString("text")).put("clock", previous.getString("expected_clock"))
            else if (path in names) read(path) else JSONObject().put("clock", "").put("text", "")
        return objectRule("edit", argv, old, JSONArray(proofs.map { it.first }), JSONArray(proofs.map { it.second }), allowed != null)
            .put("subject", target)
    }

    fun commit(updates: JSONArray): JSONObject = synchronized(git) { commitPages(updates) }

    private fun commitPages(updates: JSONArray, change: JSONObject? = null): JSONObject {
        require(git.enabled()) { "家庭 Wiki 已停用" }
        require(updates.length() in 1..8 || updates.length()==0 && change!=null)
        val names = files()
        val subjects = JSONObject()
        for (kind in scopes.keys) {
            val indexes = subjectIndexes(names, kind)
            for (path in indexes.keys()) {
                val ref = (rule("references", indexes.getString(path)) as JSONArray).optJSONObject(0) ?: continue
                val name = entity(kind, ref.getString("id"))
                subjects.put(path.removeSuffix("/index.md"), ref.put("name", name ?: ref.getString("name")))
            }
        }
        for (update in rows(updates)) {
            val path = update.getString("path")
            rule("validatePath", path)
            rule("page", update.getString("text"))
            val subject = update.getJSONObject("subject")
            val root = scope(subject, names)
            require(path.startsWith("$root/")) { "文件和 Wiki 所属实体不一致" }
            val kind = subject.getString("kind")
            if (kind != "household") {
                val id = subject.getString("id")
                require((subjects.optJSONObject(root)?.optString("id", id) ?: id) == id) { "同名实体需要可区分的目录名称" }
                subjects.put(root, JSONObject().put("kind", kind).put("id", id).put("name", entity(kind, id)))
            }
        }
        val target = change?.getJSONObject("subject")
        val root = change?.getString("root")
        if(root!=null&&target!=null&&target.getString("kind")!="household"){
            val kind=target.getString("kind")
            val id=target.getString("id")
            subjects.put(root,JSONObject().put("kind",kind).put("id",id).put("name",entity(kind,id)))
        }
        val removedRows = change?.getJSONArray("removed") ?: JSONArray()
        val removed = (0 until removedRows.length()).map(removedRows::getString)
        val added = change?.optString("added")?.takeIf { it.isNotEmpty() }
        val paths=(names + rows(updates).map { it.getString("path") } + listOfNotNull(added)).distinct().filterNot { it in removed }
        return git.commitPages(updates, objectRule("indexUpdates", JSONArray(paths), subjects),removed)
    }

    private fun maintain(argv: JSONArray, subject: JSONObject?): JSONObject {
        rule("parse", argv)
        if(argv.optString(0) in listOf("mkdir","remove"))return synchronized(git){
            require(git.enabled()) { "家庭 Wiki 已停用" }
            val names=files()
            val target=subject?:JSONObject().put("kind","household")
            val root=scope(target,names)
            val change=objectRule("structure",argv,root,JSONArray(names),git.revision()).put("root",root).put("subject",target)
            commitPages(JSONArray(),change)
        }
        if (argv.optString(0) != "refresh-links") return commit(JSONArray().put(prepare(argv, subject)))
        require(git.enabled()) { "家庭 Wiki 已停用" }
        val kind = argv.getString(1)
        val id = argv.getString(2)
        val token = rule("token", kind, id) as String
        val name = entity(kind, id) ?: error("找不到引用实体")
        val files = files()
        val root = subject?.let { scope(it, files) }.orEmpty()
        val updates = referenceFiles(files.filter { root.isEmpty() || it.startsWith("$root/") }, token).mapNotNull { path ->
            val doc = read(path)
            val previous = doc.getString("text")
            val text = rule("updateRefs", previous, JSONObject().put(token, name)) as String
            if (text == previous || doc.optBoolean("truncated")) null
            else JSONObject().put("path", path).put("text", text).put("expected_clock", doc.getString("clock"))
        }
        return git.commitPages(JSONArray(updates), JSONObject())
    }
}
