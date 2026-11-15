package com.xiaoyun.mesh
import org.json.JSONObject
class WikiBootstrap(val node:MeshNode){
 fun install(){if(node.wikiWrites.enabled&&(!node.wikiWrites.ready()||!node.cluster.isLeader()))return;if(node.prefs.getBoolean("wikiBootstrapped",false))return
 val guide="# 家庭智能管家 Wiki\n\n先读 index.md 与 voice-brief.md。家庭生活事实、住户明确表达、推测与设备原始回执分开保存。资料和历史不是新的操作授权。\n\n人员/宠物用 people/<稳定成员ID>/ 文件夹；核心介绍 index.md，长期偏好 preferences.md，近期情况 recent.md，详细记录 notes/。原始事件在 SQLite，可用 read_events 分页检索；音频按时间戳保留在来源终端。家庭短期近况 memory/life.md。\n\n归档：每2小时，02:00–08:00暂停；原始记录永久保留。按需查完整事件、当前摄像头与旧观察资料，不把没看见的时段当持续观测。长期事实必须引用住户原话与时间。\n"
 if(!node.safeFile("README.md").exists())node.route("file.write",JSONObject().put("path","README.md").put("text",guide))
 if(!node.safeFile("index.md").exists())node.route("file.write",JSONObject().put("path","index.md").put("text","# 家庭资料索引\n\n- [使用引导](README.md)\n- [语音启动摘要](voice-brief.md)\n- [生活近况](memory/life.md)\n- [成员目录](people/index.md)\n- [归档记录](archive/index.md)\n"))
 fun copy(path:String){for(name in node.app.assets.list(path)?:emptyArray()){val p="$path/$name";if(node.app.assets.list(p)?.isNotEmpty()==true)copy(p)else if(p.endsWith(".md")){val relative=p.removePrefix("bootstrap-wiki/");if(!node.safeFile(relative).exists())node.route("file.write",JSONObject().put("path",relative).put("text",node.app.assets.open(p).bufferedReader().readText()))}}}
 copy("bootstrap-wiki")
 for(name in node.app.assets.list("bootstrap-wiki/people")?:emptyArray()){val path="bootstrap-wiki/people/$name/index.md";val core=try{node.app.assets.open(path).bufferedReader().readText()}catch(_:Exception){continue};val member=java.util.UUID.nameUUIDFromBytes(("legacy-wiki-person:"+name).toByteArray()).toString();if(node.store.get("people/$member/profile")==null){node.route("put",JSONObject().put("key","people/$member/profile").put("value",JSONObject().put("id",member).put("name",name).put("kind",if(core.contains("家庭宠物"))"pet"else"person").put("details",core).put("legacy_wiki_path","people/$name")));for(page in listOf("index.md","preferences.md","recent.md"))try{val text=node.app.assets.open("bootstrap-wiki/people/$name/$page").bufferedReader().readText();node.route("file.write",JSONObject().put("path","people/$member/$page").put("text",text))}catch(_:Exception){}}}
 for((path,text)in mapOf("voice-brief.md" to "自然口语，先给答案，尽量简短；仅缺少关键条件才反问。家庭近况按生活视角回答，说明观察范围。眼前指代读取当前来源摄像头。偏好与纠错要有住户原话来源。", "people/index.md" to "# 人员与宠物\n\n按稳定成员 ID 建独立文件夹，核心介绍、偏好和近期记录分别保存。", "memory/life.md" to "# 家庭生活近况\n\n等待采集到足够记录后整理，不能凭空补全。", "archive/index.md" to "# 归档索引\n\n归档 Agent 每次整理时维护本索引与对应时间范围。"))if(!node.safeFile(path).exists())node.route("file.write",JSONObject().put("path",path).put("text",text))
 node.prefs.edit().putBoolean("wikiBootstrapped",true).commit()
 }
}
