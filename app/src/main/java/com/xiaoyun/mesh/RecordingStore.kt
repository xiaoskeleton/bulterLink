package com.xiaoyun.mesh
import java.io.File
import org.json.*
class RecordingStore(val node:MeshNode,private val testDirectory:File?=null,private val testPolicy:JSONObject?=null){
 val dir=(testDirectory?:File(node.app.filesDir,"recordings")).apply{mkdirs()}
 init{val orphan=dir.listFiles()?.filter{it.name.endsWith(".mp4.part")}?:emptyList();for(f in orphan)if(f.delete())node.record("recording_interrupted",JSONObject().put("file",f.name).put("reason","上轮进程中断，未完成片段无法正常回看"))}
 private val catalog by lazy {RecordingCatalog(node,dir)}
 fun detailFrame(source:String,at:Long,region:JSONArray?):JSONObject{
  require(source.isNotBlank()&&source.length<=128&&at>0){"无效的机位或录像时间"}
  val segment=catalog.covering(source,at,at)?:error("原始录像暂不可用或已清理")
  val jpeg=DetailFrame.extract(file(segment.getString("file")),at-segment.getLong("started_ms"),region)
  return JSONObject().put("jpeg",jpeg).put("source_device_id",source).put("owner_node_id",node.id).put("at_ms",at).put("original_detail",true)
 }
 fun sampleFrame(source:String,at:Long):String?{
  val segment=catalog.covering(source,at,at)?:return null
  return DetailFrame.extract(file(segment.getString("file")),at-segment.getLong("started_ms"),null,quality=65)
 }
 fun originalClip(source:String,from:Long,to:Long):JSONObject {
  require(source.isNotBlank()&&source.length<=128&&from>0&&to>from&&to-from<=4000){"请提供有来源且不超过4秒的原始录像时间范围"}
  val single=catalog.covering(source,from,to)
  val segments=if(single!=null)listOf(single)else catalog.overlapping(source,from,to)
  require(segments.isNotEmpty()){"原始录像已清理、仍在同步或未完整覆盖事件"}
  return HistoricalVideo.clip(node,source,from,to,segments).put("source_device_id",source).put("owner_node_id",node.id)
 }
 fun forget(name:String){if(testDirectory==null)catalog.remove(name)}
 fun index(file:File){if(testDirectory==null)catalog.put(file)}
 fun config()=testPolicy?:node.store.get("config/video")?.optJSONObject("value")?:JSONObject()
 fun isProtected(name:String)=node.store.get("recordings/protected/"+node.id+"/"+name)?.optJSONObject("value")?.optBoolean("protected")?:false
 fun protect(b:JSONObject):JSONObject{val target=b.optString("device",node.id);if(target!=node.id){val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==target&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?:throw Exception("录像来源终端离线");return node.http(peer.getString("url")+"/command",JSONObject().put("operation","recordings.protect").put("data",JSONObject(b.toString()).put("device",target)),node.key())};val f=file(b.getString("file"));node.route("put",JSONObject().put("key","recordings/protected/"+node.id+"/"+f.name).put("value",JSONObject().put("protected",b.getBoolean("protected")).put("at",java.time.Instant.now().toString())));return JSONObject().put("saved",true)}
 @Synchronized fun prune(reserveBytes:Long=0){val c=config();val budget=(c.optDouble("storageGB",10.0).coerceIn(.1,1000.0)*1000000000L).toLong();val limit=(budget-reserveBytes-(if(testDirectory==null)node.recordingTransfer.reservedBytes else 0)).coerceAtLeast(0);val cutoff=System.currentTimeMillis()-c.optInt("retentionDays",7).coerceIn(1,30)*86400000L;val all=dir.listFiles()?.filter{it.extension in listOf("mp4","webm")}?.sortedBy{it.lastModified()}?:emptyList();var bytes=(dir.listFiles()?.filter{it.extension in listOf("mp4","webm")||it.name.endsWith(".part")}?:emptyList()).sumOf{it.length()}
 fun remove(f:File){val size=f.length();val expired=f.lastModified()<cutoff;if(f.delete()){bytes-=size;File(f.path+".json").delete();if(testDirectory==null)catalog.remove(f.name);if(isProtected(f.name))node.record("protected_recording_expired",JSONObject().put("file",f.name).put("reason",if(expired)"retention_limit"else"space_limit").put("bytes",size))}}
 for(f in all)if(f.lastModified()<cutoff)remove(f)
 for(f in all.sortedWith(compareBy<File>{isProtected(it.name)||(testDirectory==null&&node.recordingTransfer.isPinned(it.name))}.thenBy{it.lastModified()}))if(bytes>limit&&f.exists())remove(f)
 val warning=if(dir.usableSpace<500000000)"录像可用空间不足，请清理或调整存储位置"else ""
 node.publish(JSONObject().put("type","alert").put("persistent",true).put("source","recording_storage").put("text",warning))
 }

 fun list(b:JSONObject=JSONObject()):JSONObject{val requested=b.optString("device",node.id);val external=node.externalInputs.source(requested)
  if(!b.optBoolean("local_only")&&b.optString("camera").isBlank()){val targets=(listOf(node.recordingTransfer.target(requested),(if(external!=null)node.externalInputs.ownerId(requested)else requested),node.id)+node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}.map{it.optString("id")}).filter{it.isNotBlank()}.distinct();val rows=LinkedHashMap<String,JSONObject>();val sources=JSONArray();for(target in targets)try{val response=list(JSONObject(b.toString()).put("device",target).put("camera",requested).put("local_only",true));sources.put(JSONObject().put("node",target).put("ok",true));val segments=response.getJSONArray("segments");for(i in 0 until segments.length()){val row=segments.getJSONObject(i);val key=row.optString("device")+":"+row.optLong("started_ms")+":"+row.getString("file");if(!rows.containsKey(key))rows[key]=row}}catch(e:Exception){sources.put(JSONObject().put("node",target).put("error",e.message))};val selected=rows.values.sortedByDescending{it.optLong("started_ms")}.take(b.optInt("limit",200).coerceIn(1,50000));return JSONObject().put("segments",JSONArray(selected)).put("bytes",selected.sumOf{it.optLong("bytes")}).put("federated",true).put("source_device_id",requested).put("sources",sources).put("retention_days",config().optInt("retentionDays",7))}
  if(requested!=node.id){val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==requested&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?:throw Exception("录像来源终端离线");return node.http(peer.getString("url")+"/command",JSONObject().put("operation","recordings.list").put("data",b),node.key())}
  val rows=catalog.list(b);for(i in 0 until rows.length()){val row=rows.getJSONObject(i);row.put("protected",isProtected(row.getString("file")))};return JSONObject().put("segments",rows).put("bytes",catalog.bytes()).put("indexing",!catalog.ready).put("free_bytes",dir.usableSpace).put("storage_gb",config().optDouble("storageGB",10.0)).put("retention_days",config().optInt("retentionDays",7))

 }
 fun inspect(name:String):JSONObject{val f=file(name);val e=android.media.MediaExtractor();try{e.setDataSource(f.path);val tracks=JSONArray();for(i in 0 until e.trackCount){val format=e.getTrackFormat(i);tracks.put(JSONObject().put("mime",format.getString(android.media.MediaFormat.KEY_MIME)).put("duration_us",if(format.containsKey(android.media.MediaFormat.KEY_DURATION))format.getLong(android.media.MediaFormat.KEY_DURATION)else 0))};return JSONObject().put("file",name).put("bytes",f.length()).put("tracks",tracks)}finally{e.release()}}
 fun chunk(b:JSONObject):JSONObject{val f=file(b.getString("file"));val offset=b.optLong("offset");require(offset in 0..f.length());val bytes=java.io.RandomAccessFile(f,"r").use{it.seek(offset);ByteArray(minOf(160000,f.length()-offset).toInt()).also{a->it.readFully(a)}};return JSONObject().put("total",f.length()).put("offset",offset).put("data",android.util.Base64.encodeToString(bytes,android.util.Base64.NO_WRAP))}
 fun open(b:JSONObject):JSONObject{val device=b.optString("device",node.id);if(device==node.id)return JSONObject().put("url","file://"+file(b.getString("file")).absolutePath);val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==device&&System.currentTimeMillis()-it.optLong("seenAt")<10000}?:throw Exception("来源终端离线");val name=b.getString("file");require(name.matches(Regex("[A-Za-z0-9_.-]+[.](mp4|webm|mov)")));val f=File(node.app.cacheDir,"peer-"+device.hashCode()+"-"+name);var offset=0L;val first=node.http(peer.getString("url")+"/resource",JSONObject().put("capability","recordings.chunk").put("payload",JSONObject().put("file",name).put("offset",0)),node.key());if(f.isFile&&f.length()==first.getLong("total")){f.setLastModified(System.currentTimeMillis());return JSONObject().put("url","file://"+f.absolutePath).put("cached",true)};java.io.FileOutputStream(f).use{output->do{val response=if(offset==0L)first else node.http(peer.getString("url")+"/resource",JSONObject().put("capability","recordings.chunk").put("payload",JSONObject().put("file",name).put("offset",offset)),node.key());val bytes=android.util.Base64.decode(response.getString("data"),android.util.Base64.DEFAULT);output.write(bytes);offset+=bytes.size;require(offset<=200000000){"录像文件过大"};val more=offset<response.getLong("total");require(!more||bytes.isNotEmpty());}while(more)};var cachedBytes=node.app.cacheDir.listFiles().orEmpty().filter{it.name.startsWith("peer-")}.sumOf{it.length()};for(old in node.app.cacheDir.listFiles().orEmpty().filter{it.name.startsWith("peer-")&&it!=f}.sortedBy{it.lastModified()})if(cachedBytes>512L*1024*1024){val size=old.length();if(old.delete())cachedBytes-=size};return JSONObject().put("url","file://"+f.absolutePath)}
 fun file(name:String):File{require(name.matches(Regex("[A-Za-z0-9_.-]+[.](mp4|webm|mov)")));return File(dir,name).also{require(it.isFile){"录像已滚动清理或不存在"}}}
}
