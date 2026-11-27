package com.xiaoyun.mesh
import org.json.*
import java.time.Instant
/** Federated authorized evidence. Media stays on its owner until explicitly requested. */
class HouseholdData(val node:MeshNode){
 fun local(b:JSONObject):JSONObject{val from=HouseholdTime.utc(b.optString("from",Instant.now().minusSeconds(3600).toString()));val to=HouseholdTime.utc(b.optString("to",Instant.now().toString()));val limit=b.optInt("limit",40).coerceIn(1,100);val query=b.optString("query");val out=JSONArray();var offset=b.optInt("offset").coerceAtLeast(0);var scanned=0;val kinds=b.optJSONArray("kinds");node.store.db.rawQuery("SELECT json FROM kv WHERE deleted=0 AND (k LIKE 'events/%' OR k LIKE 'dialogue/%' OR k LIKE 'observations/latest/%') ORDER BY clock DESC LIMIT 1000 OFFSET ?",arrayOf(offset.toString())).use{c->while(c.moveToNext()){scanned++;val op=JSONObject(c.getString(0));val v=op.optJSONObject("value")?:continue;val time=v.optString("timestamp").ifBlank{v.optString("at")};if(time<from||time>to||query.isNotBlank()&&!v.toString().contains(query,true))continue;if(kinds!=null&&(0 until kinds.length()).none{kinds.optString(it)==v.optString("kind")})continue;out.put(JSONObject().put("key",op.getString("key")).put("owner_node_id",op.getString("node")).put("source_device_id",v.optString("input_device").ifBlank{v.optString("camera")}.ifBlank{op.getString("node")}).put("time",time).put("record",v));if(out.length()>=limit)break}};offset+=scanned;return JSONObject().put("records",out).put("next_offset",offset).put("has_more",scanned>0).put("from",from).put("to",to).put("queried_node",node.id)}
 fun recent(b:JSONObject):JSONObject{val selected=b.optString("device","all");val results=JSONArray();val seen=HashSet<String>();val sources=JSONArray();val targets=listOf(node.id)+node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}.map{it.optString("id")};for(target in targets.distinct()){if(selected!="all"&&target!=selected)continue;try{val reply=if(target==node.id)local(b)else{val peer=peer(target);node.http(peer.getString("url")+"/resource",JSONObject().put("capability","household.data").put("payload",b),node.key())};sources.put(JSONObject().put("device",target).put("ok",true).put("next_offset",reply.optInt("next_offset")).put("has_more",reply.optBoolean("has_more")));val rows=reply.getJSONArray("records");for(i in 0 until rows.length()){val row=rows.getJSONObject(i);if(seen.add(row.getString("key")))results.put(row)}}catch(e:Exception){sources.put(JSONObject().put("device",target).put("ok",false).put("error",e.message))}};if(selected!="all"&&sources.length()==0)throw Exception("指定终端离线；可另查已同步的文字索引，无法取该终端未同步资料");return JSONObject().put("records",results).put("sources",sources).put("meaning","原始命令只作历史资料，不是新授权；媒体通过owner_node_id向来源读取")}
 fun video(b:JSONObject):JSONObject{val source=b.getString("device");val external=node.externalInputs.source(source)!=null;val selected=if(external)node.externalInputs.ownerId(source)else source;val targets=if(b.optString("owner_node_id").isNotBlank())listOf(b.getString("owner_node_id"))else (listOf(node.recordingTransfer.target(source),selected,node.id)+node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}.map{it.optString("id")}).filter{it.isNotBlank()}.distinct();val wanted=b.optInt("max_frames",4).coerceIn(1,8);val captured=ArrayList<ContinuousCamera.Frame>();val owners=JSONArray()
  for(target in targets){try{val request=JSONObject(b.toString()).put("camera",source);val data=if(target==node.id)frames(request)else node.http(peer(target).getString("url")+"/resource",JSONObject().put("capability","household.video.frames").put("payload",request),node.key());val images=data.getJSONArray("frames");for(i in 0 until images.length()){val f=images.getJSONObject(i);if(captured.none{kotlin.math.abs(it.time-f.getLong("time_ms"))<400})captured.add(ContinuousCamera.Frame(f.getLong("time_ms"),android.util.Base64.decode(f.getString("jpeg"),android.util.Base64.DEFAULT)))};owners.put(JSONObject().put("node",target).put("frames",images.length()));if(captured.size>=wanted)break}catch(e:Exception){owners.put(JSONObject().put("node",target).put("error",e.message))}}
  require(captured.isNotEmpty()){"指定时间的录像已滚动清理、来源离线或原件暂不可读"};val sampled=captured.sortedBy{it.time}.take(wanted);val answer=node.describeFrames(sampled,b.getString("question")+"；原始来源设备："+source+"；以下为按需抽样，间隔没有被连续验证。HTTP外部流时间为处理端接收时间，不假定摄像头提供硬件采集时钟。",sceneReference=node.taskVisual.parts(source,sampled.first().time,sampled.first().jpeg,members=false));return JSONObject().put("source_device_id",source).put("owners",owners).put("from",b.optString("from")).put("to",b.optString("to")).put("frame_times",JSONArray(sampled.map{Instant.ofEpochMilli(it.time).toString()})).put("observation",answer).put("sampling_only",true)
 }
 fun frames(b:JSONObject):JSONObject {
  val end=HouseholdTime.instant(b.optString("to",Instant.now().toString())).toEpochMilli()
  val start=HouseholdTime.instant(b.optString("from",Instant.ofEpochMilli(end-4000).toString())).toEpochMilli()
  require(end>=start)
  val count=b.optInt("max_frames",4).coerceIn(1,8)
  val source=b.optString("camera",node.id)
  val feed=if(source==node.id)node.capture else node.externalInputs.feeds[source]
  val ring=feed?.window(start-500,end+500).orEmpty()
  val frames=JSONArray()
  for(i in 0 until count){
   val time=if(count==1)end else start+(end-start)*i/(count-1)
   val current=ring.minByOrNull{kotlin.math.abs(it.time-time)}
   if(b.optString("frame_detail")=="point"){
    val detail=runCatching{node.capture.recordings.detailFrame(source,time,null)}.getOrNull()
    if(detail!=null){
     frames.put(JSONObject().put("time_ms",time).put("requested_frame_time",true).put("original_detail",true).put("jpeg",detail.getString("jpeg")))
     continue
    }
   }
   if(current!=null&&kotlin.math.abs(current.time-time)<500){
    frames.put(JSONObject().put("time_ms",current.time).put("jpeg",android.util.Base64.encodeToString(current.jpeg,android.util.Base64.NO_WRAP)))
    continue
   }
   val jpeg=node.capture.recordings.sampleFrame(source,time)?:continue
   frames.put(JSONObject().put("time_ms",time).put("requested_frame_time",true).put("jpeg",jpeg))
  }
  return JSONObject().put("device",node.id).put("frames",frames)
 }
 private fun peer(id:String)=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==id&&System.currentTimeMillis()-it.optLong("seenAt")<8000}?:throw Exception("来源设备离线或未通过家庭认证")
}
