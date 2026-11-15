package com.xiaoyun.mesh

import org.json.JSONObject
import java.io.File

internal object WikiGitChecks{
 fun run(node:MeshNode,args:android.os.Bundle):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val imported=args.getBoolean("imported")||args.getString("imported")=="true"
  val legacy=node.store.get("config/wiki")?.optJSONObject("value")?:JSONObject()
  try{
   if(!imported){
    node.route("configure",JSONObject().put("key","wiki").put("value",JSONObject().put("gitEnabled",false)))
    node.wikiWrites.enabled=false
    node.route("file.write",JSONObject().put("path","测试资料/旧页.md").put("text","迁移验证"))
   }
   node.route("configure",JSONObject().put("key","wiki").put("value",JSONObject().put("gitEnabled",true)))
   val g=node.wikiGit
   require(node.route("file.read",JSONObject().put("path","测试资料/旧页.md")).getString("text")=="迁移验证")
   if(imported){
    val input=JSONObject(File(node.app.filesDir,"wiki-git-pc-input.json").readText())
    g.ingest("test-pc",input)
    val read=g.inspect(org.json.JSONArray().put("show").put(input.getJSONObject("heads").getString("work")).put("测试资料/电脑.md"))
    require(read.getString("text")=="电脑写入")
   }else{
    g.write(JSONObject().put("path","测试资料/手机.md").put("text","手机写入"))
    val bundle=g.bundle(JSONObject())
    require(!g.bundle(bundle.getJSONObject("heads")).has("bundle"))
    File(node.app.filesDir,"wiki-git-android-output.json").writeText(bundle.toString())
   }
   return JSONObject().put("passed",true).put("git",true).put("imported",imported).put("localReplica",true)
  }finally{node.route("configure",JSONObject().put("key","wiki").put("value",legacy))}
 }
}
