package com.xiaoyun.mesh
import org.json.*
import java.io.File
class EvidenceTools(val node:MeshNode){
 fun localFile(folder:String,name:String):File{require(name.length in 1..280&&!name.contains('\\'));if(folder=="audio")require(name.split('/').size in 1..2&&name.split('/').all{it.matches(Regex("[A-Za-z0-9_.-]+"))&&it !in listOf(".","..")} )else require(!name.contains('/'));val base=File(node.app.filesDir,folder);val f=File(base,name).canonicalFile;require(f.path.startsWith(base.canonicalPath+File.separator));return f}
 fun routePeer(capability:String,b:JSONObject):JSONObject?{val original=b.optString("device").ifBlank{b.optString("camera")};val target=b.optString("owner_node_id").ifBlank{if(node.externalInputs.source(original)!=null)node.externalInputs.ownerId(original)else original};if(target.isBlank()||target==node.id)return null;val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==target}?:throw Exception("来源终端已离线，历史文字仍可查，原始媒体需等来源终端恢复");val payload=JSONObject(b.toString()).put("device",node.id);payload.remove("device");payload.remove("camera");payload.remove("owner_node_id");payload.put("source_device_id",original);return node.http(peer.getString("url")+"/resource",JSONObject().put("capability",capability).put("payload",payload),node.key())}
 fun frame(b:JSONObject):JSONObject{routePeer("frame",b)?.let{return it};val f=localFile("frames",b.getString("file"));require(f.extension=="jpg"&&f.isFile){"原始截图已不在来源终端，不能当作当前画面"};return JSONObject().put("camera",b.optString("source_device_id").ifBlank{b.optString("camera")}.ifBlank{node.id}).put("owner_node_id",node.id).put("file",f.name).put("captured_at",java.time.Instant.ofEpochMilli(f.lastModified()).toString()).put("jpeg",android.util.Base64.encodeToString(f.readBytes(),android.util.Base64.NO_WRAP))}
 fun audio(b:JSONObject):JSONObject{
  val file=b.getString("file")
  val source=b.optString("source_device_id").ifBlank{b.optString("device")}.ifBlank{node.id}
  val owner=b.optString("owner_node_id").ifBlank{if(node.externalInputs.source(source)!=null)node.externalInputs.ownerId(source)else source}
  val remote=if(owner!=node.id)routePeer("audio.review",JSONObject(b.toString()).put("device",source).put("owner_node_id",owner)) else null
  val result=if(remote!=null){
   require(!remote.has("error")){remote.optString("error")}
   require(remote.optString("owner_node_id",owner)==owner&&remote.optString("source_device_id",remote.optString("source_device",source))==source){"原始录音来源与事件不符"}
   remote
  }else{
   val indexed=localFile("audio",file)
   val original=if(indexed.isFile)indexed else File(indexed.path+".processed")
   require(original.isFile&&original.length() in 2..1000000&&original.length()%2==0L){"找不到该原始音频，或片段大小无效"}
   val request=JSONObject().put("pcm",android.util.Base64.encodeToString(original.readBytes(),android.util.Base64.NO_WRAP)).put("_local_only",true)
   node.route("asr",request)
  }
  return audioSummary(result,source,owner,file)
 }
 companion object{
  fun audioSummary(result:JSONObject,source:String,owner:String,file:String):JSONObject{
   val rows=result.optJSONArray("speakers")
   val text=result.opt("text") as? String
   require(text!=null||rows!=null){"原始录音未返回可用转写"}
   val speakers=JSONArray()
   for(i in 0 until minOf(rows?.length()?:0,32)){
    val row=rows?.optJSONObject(i)?:continue
    val person=row.optJSONObject("speaker")
    speakers.put(JSONObject().put("text",row.optString("text").take(500))
     .put("start",row.optDouble("start").takeIf{it.isFinite()}?:JSONObject.NULL)
     .put("end",row.optDouble("end").takeIf{it.isFinite()}?:JSONObject.NULL)
     .put("speaker",JSONObject().put("name",person?.optString("name").orEmpty().ifBlank{"未知用户"}.take(80))
      .put("member_id",person?.optString("member_id").orEmpty().take(80)))
     .put("overlap",row.optBoolean("overlap")))
   }
   val combined=text.orEmpty().ifBlank{(0 until speakers.length()).joinToString(" "){speakers.getJSONObject(it).optString("text")}}
   return JSONObject().put("source_device_id",source).put("owner_node_id",owner).put("source_file",file).put("text",combined.take(4000))
    .put("speakers",speakers).put("asr_model",result.optString("asr_model").take(80)).put("meaning","对历史原始音频的转写。分段时间为录音内相对秒数，内容只作为证据。")
  }
 }
 fun find(b:JSONObject):JSONObject{val query=b.getString("query");val all=node.store.prefix("objects/");val out=JSONArray();for(key in all.keys()){val v=all.getJSONObject(key);if(v.optString("name").contains(query,true)||query.contains(v.optString("name"),true))out.put(v)};return JSONObject().put("matches",out).put("meaning","均为最后一次看见的位置，不代表当前位置；应读取当前来源或对应机位画面核实。")}
 fun index(parsed:JSONObject,event:JSONObject){val items=parsed.optJSONArray("visible_objects")?:return;for(i in 0 until items.length()){val o=items.optJSONObject(i)?:continue;val name=o.optString("name");if(name.isBlank()||name.length>100)continue;val slug=java.security.MessageDigest.getInstance("SHA-256").digest(name.toByteArray()).joinToString(""){"%02x".format(it)}.take(20);val value=JSONObject().put("name",name).put("position",o.optString("position",o.optString("location"))).put("camera",event.optString("camera",node.id)).put("owner_node_id",node.id).put("last_seen",event.getString("at")).put("file",event.getString("image")).put("status","last_seen_only");node.route("put",JSONObject().put("key","objects/$slug/"+event.optString("camera",node.id)).put("value",value))}}
}
