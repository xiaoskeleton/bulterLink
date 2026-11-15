package com.xiaoyun.mesh
import org.json.*
import java.io.File
class FixedSpeechCache(val node:MeshNode){
 private val dir=File(node.app.filesDir,"tts-fixed-cache").apply{mkdirs()}
 @Synchronized fun run(b:JSONObject,generate:()->JSONObject):JSONObject{val text=b.optString("text").trim().trimEnd('。','.','!','！');if(text !in listOf("好的","稍等，我来查查","稍等，我思考一下","让我想想","稍等，我找找"))return generate();val variant=text+"|"+node.store.get("config/tts")?.optJSONObject("value")?.let{c->listOf(c.opt("qwenVoice"),c.opt("speaker"),c.opt("style"))}+"|"+node.store.get("config/pipeline")?.optJSONObject("value")?.optJSONObject("stages")?.opt("tts")+"|"+b.opt("_route_spec");val hash=java.security.MessageDigest.getInstance("SHA-256").digest(variant.toByteArray()).joinToString(""){"%02x".format(it)};val f=File(dir,"$hash.json");if(f.isFile)runCatching{val r=JSONObject(f.readText());require(r.optString("samples").isNotBlank());f.setLastModified(System.currentTimeMillis());return r.put("cache_hit",true)};val r=generate();if(r.optString("samples").length<1800000){val tmp=File(f.path+".tmp");tmp.writeText(r.toString());check(tmp.renameTo(f));var bytes=0L;for(old in dir.listFiles().orEmpty().filter{it.extension=="json"}.sortedByDescending{it.lastModified()}){bytes+=old.length();if(bytes>8*1024*1024)old.delete()}};return r.put("cache_hit",false)}
}
