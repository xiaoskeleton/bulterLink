package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.text.Normalizer
import java.time.Instant
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

internal class SceneKnowledge(private val node:MeshNode){
 private val tracks=ObjectTracks(node)
 private val archiveId=Regex("scene/object/[A-Za-z0-9_.:-]{1,128}/[0-9a-f]{24}(?:/[0-9a-f]{24})?")
 private var roster=""
 private var stableSince=0L
 private var mapping=false
 private val mapPrompt by lazy{node.app.assets.open("scene-mapping-prompt.txt").bufferedReader().use{it.readText()}}
 private val overlapPrompt by lazy{node.app.assets.open("scene-overlap-prompt.txt").bufferedReader().use{it.readText()}}
 private val revealPrompt by lazy{node.app.assets.open("scene-reveal-prompt.txt").bufferedReader().use{it.readText()}}
 private fun label(value:String)=value.trim().take(100)
 private fun normalized(value:String)=Normalizer.normalize(label(value),Normalizer.Form.NFKC).lowercase(Locale.ROOT)
  .replace(Regex("[^\\p{L}\\p{N}]"),"")
 private fun hash(value:String)=MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
  .take(12).joinToString(""){"%02x".format(it)}
 private fun key(camera:String,name:String)="scene/object/$camera/"+hash(normalized(name))
 private fun value(key:String)=node.store.get(key)?.optJSONObject("value")?:JSONObject()
 private fun put(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
 private fun rows(array:JSONArray?,limit:Int)= (0 until minOf(array?.length()?:0,limit)).mapNotNull{array?.optJSONObject(it)}
 private fun labels(array:JSONArray?,limit:Int):List<String> = (0 until minOf(array?.length()?:0,limit))
  .map{label(array!!.optString(it))}.filter{it.isNotBlank()}.distinct()

 private fun activeCameras()=rows(node.terminals.list(),64).filter{
  val resources=it.optJSONObject("resources")
  val capture=resources?.optJSONObject("capture")
  it.optBoolean("online")&&it.optBoolean("trusted")&&resources?.optBoolean("preview")==true&&
   (capture?.optBoolean("running")==true||capture?.optBoolean("camera")==true||it.optBoolean("external")&&resources.optBoolean("camera"))
 }.sortedBy{it.getString("id")}.take(20)
 @Synchronized fun manualRecalibrate(camera:String):JSONObject{
  val targets=activeCameras().map{it.getString("id")}.filter{camera.isBlank()||it==camera}
  require(targets.isNotEmpty()){"请先开启要校准的摄像头视频"}
  val now=System.currentTimeMillis()
  for(id in targets){
   val key="scene/pose/$id"
   val old=value(key)
   if(old.optBoolean("pending")&&old.optLong("manual_ms")>0)continue
   put(key,JSONObject(old.toString()).put("pending",true).put("detected_ms",now).put("manual_ms",now))
  }
  return JSONObject().put("requested",true).put("cameras",JSONArray(targets))
 }
 fun manualSince(camera:String):Long{
  val pose=value("scene/pose/$camera")
  return if(pose.optBoolean("pending"))pose.optLong("manual_ms")else 0L
 }
 @Synchronized fun tick(){
  syncObjectPhotos()
  if(mapping||!node.running||!node.cluster.isLeader()||value("config/model_runtime").optBoolean("paused"))return
  val now=System.currentTimeMillis()
  val active=activeCameras()
  val poses=active.associate{it.getString("id") to value("scene/pose/"+it.getString("id"))}
  val state=poses.entries.joinToString("|"){(id,pose)->"$id:${pose.optInt("revision")}:${pose.optBoolean("pending")}"}
  if(roster!=state){roster=state;stableSince=now;return}
  val previous=value("scene/household")
  val saved=previous.optJSONObject("cameras")
  val updated=active.filter{row->
   val id=row.getString("id")
   val pose=poses.getValue(id)
   !pose.optBoolean("pending")&&(saved?.optJSONObject(id)?.optInt("pose")!=pose.optInt("revision")||saved?.optJSONObject(id)?.optJSONArray("motion_regions")==null)
  }
  val lastAttempt=value("scene/map-attempt").optLong("at")
  val manual=updated.any{row->poses.getValue(row.getString("id")).let{it.optLong("manual_ms")>0&&it.optLong("calibrated_ms")>lastAttempt}}
  if(updated.isEmpty()||!manual&&(now-stableSince<60000||now-lastAttempt<900000))return
  mapping=true
  node.pool.submit{
   try{node.leases.withLease("scene-map"){
    val existing=rows(previous.optJSONArray("overlaps"),64)
    val candidates=active.filter{row->
     val id=row.getString("id")
     val room=row.optString("room")
     !poses.getValue(id).optBoolean("pending")&&(saved==null||updated.any{changed->
      val other=changed.getString("id")
      id==other||room.isBlank()||changed.optString("room").isBlank()||room==changed.optString("room")||
       existing.any{edge->val ids=listOf(edge.optJSONObject("a")?.optString("id"),edge.optJSONObject("b")?.optString("id"));id in ids&&other in ids}
     })
    }
    val frames=ArrayList<ContinuousCamera.Frame>()
    val inputs=LinkedHashMap<String,JSONObject>()
    for(camera in candidates){
     val id=camera.getString("id")
     val frame=runCatching{node.terminals.preview(JSONObject().put("device",id))}.getOrNull()?:continue
     val jpeg=frame.optString("jpeg").ifBlank{frame.optString("image")}.substringAfter("base64,")
     if(jpeg.isBlank()||jpeg.length>900000)continue
     val at=frame.optString("captured_at").ifBlank{Instant.now().toString()}
     val bytes=runCatching{Base64.decode(jpeg,Base64.NO_WRAP)}.getOrNull()?:continue
     frames.add(ContinuousCamera.Frame(runCatching{Instant.parse(at).toEpochMilli()}.getOrDefault(now),bytes))
     inputs[id]=JSONObject().put("id",id).put("room",camera.optString("room")).put("pose",poses.getValue(id).optInt("revision")).put("at",at)
    }
    if(updated.none{it.getString("id") in inputs})return@withLease
    put("scene/map-attempt",JSONObject().put("at",System.currentTimeMillis()))
    val context=JSONObject().put("cameras",JSONArray(inputs.values)).put("changed_cameras",JSONArray(updated.map{it.getString("id")}))
     .put("previous_overview",previous.optString("overview"))
    val prompt=if(inputs.size>1)mapPrompt+"\n"+overlapPrompt else mapPrompt
    val result=node.describeFrames(frames,prompt+"\n"+context,attachMembers=false,maxTokens=4096)
    fun isCurrent()=node.running&&node.cluster.isLeader()&&inputs.none{(id,input)->
     val pose=value("scene/pose/$id")
     pose.optBoolean("pending")||pose.optInt("revision")!=input.optInt("pose")
    }
    if(!isCurrent())return@withLease
    val fence=Char(96).toString().repeat(3)
    val json=result.trim().removePrefix(fence+"json").removePrefix(fence).removeSuffix(fence).trim()
    val mapped=JSONObject(json)
    val reveals=runCatching{reviewOcclusions(inputs,frames,mapped,poses)}.onFailure{
     android.util.Log.w("SceneKnowledge","Historical baseline review failed",it)
    }.getOrDefault(emptyMap())
    if(isCurrent())saveMap(previous,inputs,mapped,reveals)
   }}catch(e:Exception){android.util.Log.w("SceneKnowledge","Room mapping failed",e)}
   finally{synchronized(this){mapping=false}}
  }
 }

 private fun regionalSighting(analysis:JSONObject,region:JSONObject):JSONObject?{
  val bounds=region.getJSONArray("bbox_2d")
  return rows(analysis.optJSONArray("sightings"),16).firstOrNull{sighting->
   val area=box(sighting.optJSONArray("bbox_2d"))?:return@firstOrNull false
   sighting.optBoolean("visible",true)&&(area[0]+area[2]/2)*1000 in bounds.optDouble(0)..bounds.optDouble(2)&&
    (area[1]+area[3]/2)*1000 in bounds.optDouble(1)..bounds.optDouble(3)
  }
 }

 private fun revealScore(analysis:JSONObject,region:JSONObject):Int{
  val name=normalized(region.getString("name"))
  if(rows(analysis.optJSONArray("baseline_updates"),8).any{normalized(it.optString("region"))==name&&it.optString("visibility")=="visible"})return 3
  val changes=rows(analysis.optJSONArray("changes"),12)
  if(changes.any{normalized(it.optString("location")).contains(name)})return 2
  if(changes.isEmpty())return 0
  return when{
   regionalSighting(analysis,region)!=null->2
   changes.any{normalized(it.optString("location")).isNotBlank()}->0
   else->1
  }
 }

 private fun reviewOcclusions(inputs:Map<String,JSONObject>,currentFrames:List<ContinuousCamera.Frame>,
  result:JSONObject,poses:Map<String,JSONObject>):Map<String,JSONObject>{
  val current=inputs.keys.zip(currentFrames).toMap()
  val frames=ArrayList<ContinuousCamera.Frame>()
  val metadata=ArrayList<JSONObject>()
  for(camera in rows(result.optJSONArray("cameras"),20)){
   if(metadata.size>=4)break
   val id=camera.optString("id")
   val baseline=current[id]?:continue
   val regions=rows(camera.optJSONArray("regions"),6).filter{it.optString("visibility")=="occluded"&&
    normalized(it.optString("name")).isNotBlank()&&box(it.optJSONArray("bbox_2d"))!=null}
   if(regions.isEmpty())continue
   val since=maxOf(baseline.time-3600000,poses[id]?.optLong("calibrated_ms")?:0)
   val query=JSONObject().put("camera",id).put("limit",24).put("from",Instant.ofEpochMilli(since).toString())
    .put("to",Instant.ofEpochMilli(baseline.time).toString())
   val events=rows(node.monitoring.records(query).optJSONArray("records"),24).filter{it.optString("kind")=="video_observation"}
    .sortedByDescending{it.optLong("ended_ms")}
   val movement=events.firstOrNull{it.optJSONObject("analysis")?.optJSONObject("scene_comparison")?.optString("type")=="camera_repositioned"}
   val cutoff=maxOf(since,movement?.optLong("ended_ms")?:0)
   for(region in regions){
    if(metadata.size>=4)break
    val candidates=events.filter{it.optLong("started_ms")>cutoff&&it.optLong("ended_ms")<baseline.time&&
     (it.optJSONArray("frames")?.length()?:0)>0}
     .map{it to revealScore(it.optJSONObject("analysis")?:JSONObject(),region)}.filter{it.second>0}.sortedByDescending{it.second}
    for((event,score) in candidates.take(2)){
     if(metadata.size>=4)break
     val thumbnails=event.getJSONArray("frames")
     val times=(0 until thumbnails.length()).map{i->
      val thumb=thumbnails.optJSONObject(i)
      thumb?.optLong("time_ms")?.takeIf{it>0}?:runCatching{Instant.parse(thumb?.optString("captured_at")).toEpochMilli()}.getOrDefault(0)
     }
     val offset=regionalSighting(event.optJSONObject("analysis")?:JSONObject(),region)?.optLong("frame_offset_ms",-1)?:-1
     val target=event.optLong("started_ms")+offset
     val index=if(offset>=0&&target<=event.optLong("ended_ms"))times.indices.filter{times[it]>0}.minByOrNull{abs(times[it]-target)}?:continue else times.size/2
     val time=times[index]
     if(time<=cutoff||time>=baseline.time||time !in event.optLong("started_ms")..event.optLong("ended_ms"))continue
     val key=event.getString("event_key")
     val owner=event.getString("owner_node_id")
     val image=runCatching{node.monitoring.frame(JSONObject().put("event_key",key).put("owner_node_id",owner).put("index",index))}.getOrNull()?:continue
     val jpeg=image.optString("jpeg").ifBlank{image.optString("data")}.substringAfter("base64,")
     if(jpeg.isBlank()||jpeg.length>900000)continue
     val bytes=runCatching{Base64.decode(jpeg,Base64.NO_WRAP)}.getOrNull()?:continue
     metadata.add(JSONObject().put("candidate_id",metadata.size+1).put("camera",id).put("region",label(region.getString("name")))
      .put("bbox_2d",region.getJSONArray("bbox_2d")).put("current_at",Instant.ofEpochMilli(baseline.time).toString())
      .put("captured_at",Instant.ofEpochMilli(time).toString()).put("event_key",key).put("owner_node_id",owner).put("index",index))
     frames.add(baseline)
     frames.add(ContinuousCamera.Frame(time,bytes))
     if(score==1)break
    }
   }
  }
  if(metadata.isEmpty())return emptyMap()
  val raw=node.describeFrames(frames,revealPrompt+"\n"+JSONArray(metadata),attachMembers=false,maxTokens=900)
  val fence=Char(96).toString().repeat(3)
  val answer=JSONObject(raw.trim().removePrefix(fence+"json").removePrefix(fence).removeSuffix(fence).trim())
  val reveals=LinkedHashMap<String,JSONObject>()
  for(row in rows(answer.optJSONArray("reveals"),4)){
   val source=metadata.getOrNull(row.optInt("candidate_id")-1)?:continue
   val description=label(row.optString("description"))
   val confidence=row.optDouble("confidence")
   if(description.isBlank()||confidence !in .9..1.0)continue
   val key=source.getString("camera")+"|"+normalized(source.getString("region"))
   if(source.getString("captured_at")>(reveals[key]?.optString("captured_at")?:"")){
    reveals[key]=JSONObject(source.toString()).put("description",description).put("confidence",confidence)
   }
  }
  return reveals
 }

 private fun saveMap(previous:JSONObject,inputs:Map<String,JSONObject>,result:JSONObject,reveals:Map<String,JSONObject>){
  val old=previous.optJSONObject("cameras")?:JSONObject()
  val cameras=JSONObject(old.toString())
  for(row in rows(result.optJSONArray("cameras"),20)){
   val id=row.optString("id")
   val input=inputs[id]?:continue
   val regions=rows(row.optJSONArray("regions"),6).mapNotNull{region->
    val name=label(region.optString("name"))
    val bounds=region.optJSONArray("bbox_2d")
    if(name.isBlank()||bounds?.length()!=4)return@mapNotNull null
    val coords=(0..3).map{bounds.optDouble(it)}
    if(coords.any{it !in 0.0..999.0||it%1!=0.0}||coords[2]<=coords[0]||coords[3]<=coords[1])return@mapNotNull null
    val previousCamera=old.optJSONObject(id)
    val historical=reveals["$id|${normalized(name)}"]?:previousCamera?.takeIf{it.optInt("pose")==input.optInt("pose")}
     ?.let{rows(it.optJSONArray("regions"),6).firstOrNull{area->normalized(area.optString("name"))==normalized(name)}}
     ?.optJSONObject("historical_reveal")
    val visibility=region.optString("visibility").takeIf{it in setOf("visible","occluded")}?: "unknown"
    JSONObject().put("name",name).put("bbox_2d",bounds).put("description",label(region.optString("description")))
     .put("visibility",visibility).put("historical_reveal",historical)
     .put("occluders",JSONArray(labels(region.optJSONArray("occluders"),4)))
   }
   if(regions.isNotEmpty()){
    val motion=row.optJSONArray("motion_regions")?.let{JSONArray(node.meshKernel.call("normalizeMotionRegions",JSONArray().put(it).toString()))}
     ?:old.optJSONObject(id)?.takeIf{it.optInt("pose")==input.optInt("pose")}?.optJSONArray("motion_regions")
    cameras.put(id,JSONObject(input.toString()).put("anchors",JSONArray(labels(row.optJSONArray("anchors"),6)))
     .put("regions",JSONArray(regions)).put("motion_regions",motion))
   }
  }
  if(inputs.none{(id,input)->cameras.optJSONObject(id)?.optString("at")==input.optString("at")})return
  val overlaps=LinkedHashMap<String,JSONObject>()
  fun sides(edge:JSONObject)=listOfNotNull(edge.optJSONObject("a"),edge.optJSONObject("b"))
  fun relationKey(edge:JSONObject)=sides(edge).map{it.optString("id")+":"+normalized(it.optString("region"))}.sorted().joinToString("|")
  for(edge in rows(previous.optJSONArray("overlaps"),64)){
   if(sides(edge).all{side->val id=side.optString("id");cameras.optJSONObject(id)?.optInt("pose")==old.optJSONObject(id)?.optInt("pose")})overlaps[relationKey(edge)]=edge
  }
  for(edge in rows(result.optJSONArray("overlaps"),50)){
   val endpoints=sides(edge)
   val anchors=labels(edge.optJSONArray("anchors"),6)
   val confidence=edge.optDouble("confidence")
   if(endpoints.map{it.optString("id")}.distinct().size!=2||anchors.isEmpty()||confidence !in .75..1.0)continue
   if(endpoints.any{side->
    val id=side.optString("id")
    id !in inputs||rows(cameras.optJSONObject(id)?.optJSONArray("regions"),6).none{normalized(it.optString("name"))==normalized(side.optString("region"))}
   })continue
   val key=relationKey(edge)
   if(overlaps[key]?.optString("status")=="confirmed")continue
   val cleaned=endpoints.map{JSONObject().put("id",it.optString("id")).put("region",label(it.optString("region")))}
   overlaps[key]=JSONObject().put("a",cleaned[0]).put("b",cleaned[1]).put("anchors",JSONArray(anchors))
    .put("confidence",confidence).put("status",if(anchors.size>=2&&confidence>=.95)"confirmed" else "candidate")
  }
  val connections=LinkedHashMap<String,JSONObject>()
  for(connection in rows(previous.optJSONArray("connections"),32)+rows(result.optJSONArray("connections"),32)){
   val from=label(connection.optString("from"));val to=label(connection.optString("to"));val evidence=label(connection.optString("evidence"))
   if(from.isBlank()||to.isBlank()||evidence.isBlank()||connection.optDouble("confidence") !in .9..1.0)continue
   connections["$from|$to"]=JSONObject().put("from",from).put("to",to).put("evidence",evidence).put("confidence",connection.optDouble("confidence"))
  }
  put("scene/household",JSONObject().put("updated_ms",System.currentTimeMillis()).put("cameras",cameras)
   .put("overlaps",JSONArray(overlaps.values.take(64))).put("connections",JSONArray(connections.values.take(32)))
   .put("overview",label(result.optString("overview")).ifBlank{previous.optString("overview")}))
 }

 fun summary(camera:String):JSONObject{
  val stored=value("scene/regions/$camera")
  val pose=value("scene/pose/$camera")
  val current=!pose.optBoolean("pending")&&stored.optInt("pose")==pose.optInt("revision")
  val regions=if(current)stored.optJSONObject("regions")?:JSONObject()else JSONObject()
  val map=value("scene/household")
  val coverage=map.optJSONObject("cameras")?.optJSONObject(camera)
  return JSONObject().put("revision",stored.optInt("revision")).put("pending",pose.optBoolean("pending"))
   .put("calibration_state",if(pose.optLong("manual_ms")<=0)null else if(pose.optBoolean("pending"))"waiting_frame"
      else if(coverage?.optInt("pose")==pose.optInt("revision"))"ready"else"mapping")
   .put("regions",JSONArray(regions.keys().asSequence().take(12).map{regions.getJSONObject(it)}.toList()))
   .put("coverage",if(!pose.optBoolean("pending")&&coverage?.optInt("pose")==pose.optInt("revision"))coverage.optJSONArray("regions") else JSONArray())
   .put("related",JSONArray(related(camera).take(4)))
 }

 fun context(camera:String,compact:Boolean=false):JSONObject{
  val summary=summary(camera)
  val regions=rows(summary.optJSONArray("regions"),6).map{area->
   JSONObject().put("name",area.optString("name")).put("visibility",area.optString("visibility")).apply{
    for(key in listOf("last_seen","layout","pending_layout"))put(key,area.optJSONObject(key)?.optString("description"))
   }
  }
  if(compact)return JSONObject().put("regions",JSONArray(regions.take(4).map{JSONObject().put("name",it.optString("name")).put("visibility",it.optString("visibility")).put("layout",it.optString("layout").take(100))}))
  val coverage=rows(summary.optJSONArray("coverage"),6).map{area->
   val historical=area.optJSONObject("historical_reveal")
   JSONObject().put("name",area.optString("name")).put("bbox_2d",area.optJSONArray("bbox_2d")).put("occluders",area.optJSONArray("occluders"))
    .put("visibility",area.optString("visibility")).put("historical_reveal",historical?.let{
     JSONObject().put("description",it.optString("description")).put("at",it.optString("captured_at"))
    })
  }
  val related=rows(summary.optJSONArray("related"),4).map{JSONObject().put("a",it.getJSONObject("a")).put("b",it.getJSONObject("b"))}
  return JSONObject().put("regions",JSONArray(regions)).put("coverage",JSONArray(coverage)).put("related",JSONArray(related)).put("object_tracks",tracks.context(camera,System.currentTimeMillis()))
 }

 fun related(camera:String):List<JSONObject>{
  val map=value("scene/household")
  return rows(map.optJSONArray("overlaps"),64).filter{edge->
   val ids=listOfNotNull(edge.optJSONObject("a")?.optString("id"),edge.optJSONObject("b")?.optString("id"))
   edge.optString("status")=="confirmed"&&camera in ids&&ids.all{id->
    val pose=value("scene/pose/$id")
    !pose.optBoolean("pending")&&map.optJSONObject("cameras")?.optJSONObject(id)?.optInt("pose")==pose.optInt("revision")
   }
  }
 }

 fun companion(camera:String,request:JSONObject?,from:Long,to:Long,items:JSONArray):JSONObject?{
  val region=request?.optString("region").orEmpty()
  val reason=label(request?.optString("reason").orEmpty())
  if(region.isBlank()||reason.isBlank())return null
  val peer=related(camera).firstNotNullOfOrNull{edge->
   val a=edge.getJSONObject("a")
   val b=edge.getJSONObject("b")
   val (primary,other)=if(a.getString("id")==camera)a to b else b to a
   other.takeIf{normalized(primary.getString("region"))==normalized(region)}
  }?:return null
  val id=peer.getString("id")
  val query=JSONObject().put("camera",id).put("from",Instant.ofEpochMilli(from).toString()).put("to",Instant.ofEpochMilli(to).toString()).put("max_frames",1)
  val owner=if(node.externalInputs.source(id)!=null)node.externalInputs.ownerId(id)else id
  val result=runCatching{
   if(owner==node.id)node.householdData.frames(query)else{
    val source=node.peers.values.firstOrNull{it.optString("id")==owner&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000}
     ?:return null
    node.http(source.getString("url")+"/resource",JSONObject().put("capability","household.video.frames").put("payload",query),node.key())
   }
  }.getOrNull()
  val frame=result?.optJSONArray("frames")?.optJSONObject(0)?:return null
  val at=frame.optLong("time_ms")
  val jpeg=frame.optString("jpeg")
  if(jpeg.isBlank()||at !in (from-500)..(to+500))return null
  val captured=Instant.ofEpochMilli(at).toString()
  val peerRegion=peer.getString("region")
  items.put(JSONObject().put("type","text").put("text","辅助机位 $id，区域 $peerRegion，时间 $captured。仅补证：$reason。核对目标和时间后再关联。"))
  items.put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url",if(jpeg.startsWith("data:"))jpeg else "data:image/jpeg;base64,"+jpeg)))
  return JSONObject().put("camera",id).put("at",captured).put("region",peerRegion)
 }

 @Synchronized fun quietReview(camera:String,frame:ContinuousCamera.Frame,baseline:SceneBaseline,previous:JSONObject?,previousAt:Long){
  val quiet=baseline.quietStartedAt()
  if(quiet<=0||frame.time-quiet<180000||value("config/model_runtime").optBoolean("paused"))return
  val prior=previous?.optJSONObject("analysis")?:return
  val obstruction=prior.optJSONObject("lens_obstruction")
  fun blocked(value:JSONObject?)=value?.optString("kind")=="object"&&value.optDouble("coverage")>=.6&&value.optDouble("confidence")>=.95
  val checkObstruction=blocked(obstruction)&&frame.time-previousAt>=180000&&quiet>=previousAt-5000
  if(!checkObstruction&&(prior.optString("occupancy")!="empty"||previousAt<quiet-5000))return
  val key="scene/quiet-review/$camera"
  val day=Instant.ofEpochMilli(frame.time+28800000).toString().take(10)
  if(value(key).optString("day")==day)return
  val old=baseline.reference(frame.time)?.second?:return
  put(key,JSONObject().put("day",day).put("at",frame.time))
  node.pool.submit{
   runCatching{
    val question="第一张是当前画面，第二张是同机位旧基准。返回JSON，occupancy 为 empty/present/unknown，baseline_updates 各项含 region、type（addition/layout_change/visibility）、visibility（visible/occluded/unknown）、description、confidence。光照、人物、机位移动时不要修改区域。若确有物体贴近镜头挡住画面，可填 lens_obstruction，含 kind:object、coverage、confidence。"
    val raw=node.describeFrames(listOf(frame),question,sceneReference=JSONArray().put(old),attachMembers=false)
    val fence=Char(96).toString().repeat(3)
    val result=JSONObject(raw.trim().removePrefix(fence+"json").removePrefix(fence).removeSuffix(fence).trim())
    val event=node.record("scene_baseline_review",JSONObject().put("camera",camera).put("at",Instant.ofEpochMilli(frame.time).toString())
     .put("started_ms",frame.time).put("ended_ms",frame.time).put("analysis",result))
    if(result.optString("occupancy")=="empty"&&event.isNotBlank())recordRegions(camera,result,
     JSONObject().put("event_key",event).put("source_device_id",camera).put("owner_node_id",node.id).put("from_ms",frame.time).put("to_ms",frame.time))
    if(checkObstruction&&blocked(result.optJSONObject("lens_obstruction"))){
     val target=node.timeline.careOutput(camera,node.rooms.roomId(camera),node.terminals.list())
     if(target!=null)node.route("speak",JSONObject().put("device",target).put("text","摄像头前面好像被挡住了，方便时可以看一下。"))
    }
   }.onFailure{android.util.Log.w("SceneKnowledge","Quiet reference review failed",it)}
  }
 }

 @Synchronized fun observePose(camera:String,verdict:JSONObject?,at:Long){
  val key="scene/pose/$camera"
  val old=value(key)
  if(verdict?.optString("type")!="camera_repositioned"||verdict.optDouble("confidence") !in .92..1.0||at<=old.optLong("detected_ms"))return
  if(old.optBoolean("pending")&&old.optLong("manual_ms")>0)return
  put(key,JSONObject().put("revision",old.optInt("revision")).put("pending",true).put("detected_ms",at))
 }

 @Synchronized fun settlePose(camera:String,at:Long,manualFrameSaved:Boolean=false){
  val key="scene/pose/$camera"
  val pose=value(key)
  val manual=pose.optLong("manual_ms")
  if(!pose.optBoolean("pending")||(if(manual>0)!manualFrameSaved||at<manual else at<pose.optLong("detected_ms")+60000))return
  put(key,JSONObject(pose.toString()).put("revision",pose.optInt("revision")+1).put("pending",false).put("calibrated_ms",at))
 }

 @Synchronized fun recordRegions(camera:String,analysis:JSONObject,evidence:JSONObject){
  val key="scene/regions/$camera"
  val stored=value(key)
  val pose=value("scene/pose/$camera")
  val at=evidence.getLong("to_ms")
  if(pose.optBoolean("pending")||at<pose.optLong("calibrated_ms"))return
  val old=stored.takeIf{it.optInt("pose")==pose.optInt("revision")}?:JSONObject()
  if(at<=old.optLong("updated_ms"))return
  val regions=JSONObject(old.optJSONObject("regions")?.toString()?:"{}")
  var changed=false
  for(row in rows(analysis.optJSONArray("baseline_updates"),8)){
   val name=label(row.optString("region"))
   val id=normalized(name)
   val type=row.optString("type")
   val visible=row.optString("visibility")
   if(id.isBlank()||type !in setOf("addition","layout_change","visibility")||
    visible !in setOf("visible","occluded","unknown")||row.optDouble("confidence") !in .85..1.0)continue
   val description=label(row.optString("description"))
   val next=JSONObject(regions.optJSONObject(id)?.toString()?:"{}").put("name",name)
    .put("visibility",visible).put("observed_ms",at).put("evidence",evidence)
   val detail=JSONObject().put("description",description).put("evidence",evidence)
   if(visible=="visible"&&description.isNotBlank()){
    if(type=="addition")next.put("last_seen",detail)
    if(type=="layout_change"){
     val pending=next.optJSONObject("pending_layout")
     if(pending?.optString("description")==description&&evidence.getLong("from_ms")>=pending.getJSONObject("evidence").getLong("to_ms")+30000){
      next.put("layout",detail).remove("pending_layout")
     }else if(pending?.optString("description")!=description&&next.optJSONObject("layout")?.optString("description")!=description)next.put("pending_layout",detail)
    }
   }
   regions.put(id,next)
   changed=true
  }
  if(changed){
   val recent=JSONObject()
   regions.keys().asSequence().sortedByDescending{regions.getJSONObject(it).getLong("observed_ms")}.take(32)
    .forEach{recent.put(it,regions.getJSONObject(it))}
   put(key,JSONObject().put("pose",pose.optInt("revision")).put("revision",old.optInt("revision")+1).put("updated_ms",at).put("regions",recent))
  }
 }


 data class ObjectAnalysis(val hints:JSONObject,val references:JSONArray,val anchors:List<JSONObject>)
 private fun nearbyObjects(camera:String,at:Long,name:String="",inventory:Boolean=false):List<JSONObject>{
  val roomId=node.rooms.roomId(camera,node.externalInputs.source(camera)?.optString("room").orEmpty())
  if(roomId.isBlank())return emptyList()
  val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
  val catalogs=node.store.prefix("scene/object-index/",64)
  val edits=if(inventory)node.store.prefix("scene/object-edits/",4096) else null
  val neighbors=related(camera).mapNotNull{edge->val first=edge.optJSONObject("a")?.optString("id");val second=edge.optJSONObject("b")?.optString("id");if(first==camera)second else first}.toSet()
  val result=ArrayList<JSONObject>()
  for(key in catalogs.keys()){
   val source=key.removePrefix("scene/object-index/")
   val sourceRoom=node.rooms.roomId(source,node.externalInputs.source(source)?.optString("room").orEmpty())
   if(source!=camera&&sourceRoom!=roomId&&source !in neighbors)continue
   val entries=catalogs.getJSONObject(key);val metadata=value("scene/object-meta/$source")
   for(id in entries.keys().asSequence().sortedByDescending{entries.optLong(it)}){
    val seen=entries.optLong(id);if(seen>at)continue
    val meta=metadata.optJSONObject(id)?:continue;val itemName=meta.optString("name")
    if(itemName.isBlank()||name.isNotBlank()&&ObjectIdentity.family(name)!=ObjectIdentity.family(itemName)||objectRoot(id,groups,meta) in deleted)continue
    val last=value("scene/object-last/$source/"+hash(id))
    val position=ObjectIdentity.physicalPosition(if(last.optLong("at_ms")<=at)last.optString("position").ifBlank{meta.optString("position")}else meta.optString("position"))
    val observedRoom=meta.optString("room_id").ifBlank{sourceRoom}
    if(position.isBlank()||observedRoom!=roomId)continue
    val corrected=JSONObject(meta.toString())
    if(edits!=null)for((field,text) in objectEdits(objectIdentity(id,groups,meta,false),edits,listOf("name","color","feature")))corrected.put(field,text)
    result.add(corrected.put("id",id).put("camera",source).put("room_id",observedRoom)
     .put("room",meta.optString("room").ifBlank{node.rooms.location(source,node.externalInputs.source(source)?.optString("room").orEmpty())}).put("position",position).put("at_ms",seen))
   }
  }
  val distinct=result.sortedByDescending{it.optLong("at_ms")}.distinctBy{objectRoot(it.optString("id"),groups,it)}
  return if(inventory)distinct else distinct.take(if(name.isBlank())32 else 12)
 }
 fun objectAnalysis(camera:String,first:ContinuousCamera.Frame):ObjectAnalysis{
  return objectAnalysis(camera,first.time,first.jpeg)
 }
 fun objectAnalysis(camera:String,at:Long,jpeg:ByteArray?,compact:Boolean=false,inventory:Boolean=false,ongoingEvents:List<JSONObject> = emptyList()):ObjectAnalysis{
  val recent=tracks.context(camera,at)
  fun last(cameraId:String)=node.store.prefix("scene/object-last/$cameraId/",48).let{data->data.keys().asSequence().mapNotNull(data::optJSONObject).toList()}
  val pose=value("scene/pose/$camera").optInt("revision")
  val local=last(camera).filter{
   at-it.optLong("at_ms") in 0L..86400000L&&it.optInt("pose")==pose
  }
  val remote=rows(recent,8).filter{it.optString("camera")!=camera}.mapNotNull{track->
   last(track.optString("camera")).firstOrNull{it.optString("track_id")==track.optString("track_id")&&it.optLong("at_ms")<=at}
  }
  val observations=node.store.prefix("observations/latest/",12)
  val other=observations.keys().asSequence().mapNotNull(observations::optJSONObject).filter{row->
   val whenAt=runCatching{java.time.Instant.parse(row.optString("at")).toEpochMilli()}.getOrNull()
   row.optString("camera")!=camera&&whenAt!=null&&at-whenAt in 0..90000
  }.take(3).map{row->
   val objects=rows(row.optJSONObject("analysis")?.optJSONArray("sightings"),24).filter{it.optString("kind")=="object"&&it.optJSONObject("motion")?.optBoolean("direct")==true}.take(5).map{item->
    JSONObject().put("name",item.optString("name")).put("position",item.optString("position"))
     .put("action",item.optJSONObject("motion")?.optString("action")).put("member_id",item.optJSONObject("motion")?.optString("member_id"))
   }
   JSONObject().put("camera",row.optString("camera")).put("at",row.optString("at")).put("objects",JSONArray(objects))
  }.toList()
  val labels=HashSet<String>();val candidates=ArrayList<Pair<JSONObject,ObjectOverlay.Candidate>>()
  val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
  for(entry in if(compact)local else local+remote){
   if(candidates.size>=(if(compact)4 else 8))break
   val ref=entry.optString("track_id").takeIf{it.isNotBlank()}?.let{"track:$it"}?:entry.optString("archive_key")
   val root=groups[ref]?:ref
   if(root in deleted||root in labels)continue
   val track=entry.optString("track_id").ifBlank{hash(entry.optString("archive_key"))}
   val bounds=entry.optJSONArray("box")?:continue
   if(box(bounds)==null)continue
   val jpeg=value("scene/object-original/"+entry.optString("frame_id")).optString("jpeg")
   if(jpeg.isBlank())continue
   val label="O"+candidates.size
   val meta=JSONObject(entry.toString()).put("object_id",track).put("label",label)
   labels.add(root)
   candidates.add(meta to ObjectOverlay.Candidate(label,bounds,jpeg,entry.optString("camera")==camera,entry.optString("frame_id")))
  }
  val overlay=if(jpeg==null||candidates.isEmpty())null else runCatching{ObjectOverlay.render(jpeg,candidates.map{it.second})}.getOrNull()
  val hints=JSONArray(candidates.map{(meta,candidate)->JSONObject(meta.toString()).apply{put("archive_id",optString("archive_key"));remove("archive_key");remove("frame_id");remove("pose");if(!compact)node.store.eventDb.relations.core("object",meta.optString("object_id"),listOf(meta.optString("archive_key")).filter{it.isNotBlank()},at).takeIf{it.length()>0}?.let{put("core",it)};put("status",if(overlay?.confirmed?.contains(candidate.label)==true)"aligned_on_first_frame" else "historical_candidate")}})
  val references=JSONArray()
  fun attach(text:String,jpeg:String){references.put(JSONObject().put("type","text").put("text",text));references.put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,$jpeg")))}
  overlay?.first?.let{attach("本段首帧的已对齐物品框。",it)}
  if(!compact)overlay?.history?.let{attach("历史物品参考图。同一历史帧的物品共用画格；不同帧只展示带编号的局部。只供核对。",it)}
  val anchors=candidates.filter{(_,candidate)->overlay?.confirmed?.contains(candidate.label)==true}.map{it.first}
  val eventIds=ongoingEvents.flatMap{event->rows(event.optJSONArray("objects"),8).map{it.optString("id")}}
   .distinct().filter{it.matches(Regex("[a-f0-9]{24}"))}.take(8)
  val eventCatalog=eventIds.mapNotNull{track->
   val media=node.store.prefix("scene/object-media/$track/",1)
   val archive=media.keys().asSequence().firstOrNull()?.let{media.optJSONObject(it)?.optString("key")}?:return@mapNotNull null
   val item=value(archive)
   if(item.optString("name").isBlank()||objectRoot(archive,groups,item) in deleted)return@mapNotNull null
   JSONObject().put("id",archive).put("track_id",track).put("name",item.optString("name")).put("color",item.optString("color"))
    .put("feature",item.optString("feature")).put("position",item.optString("position")).put("ongoing_event",true)
  }
  val nearby=nearbyObjects(camera,at,inventory=inventory)
  val catalog=if(eventCatalog.isEmpty())nearby else (eventCatalog+nearby.filter{item->eventCatalog.none{it.optString("track_id")==item.optString("track_id")}}).distinctBy{it.optString("id")}.take(32)
  return ObjectAnalysis(JSONObject().put("first_at_ms",at).put("candidates",hints).apply{put("nearby_catalog",JSONArray(catalog));put("motion",recent);put("recent_other_cameras",JSONArray(other))},references,anchors)
 }

 @Synchronized private fun rememberObjectFrame(camera:String,key:String,track:String,name:String,position:String,bounds:JSONArray,frame:ContinuousCamera.Frame){
  val frameId=hash("$camera:"+frame.time)
  val frameKey="scene/object-original/$frameId"
  if(frame.jpeg.size<=315000&&value(frameKey).optString("jpeg").isBlank()){
   put(frameKey,JSONObject().put("jpeg",Base64.encodeToString(frame.jpeg,Base64.NO_WRAP)).put("camera",camera).put("at_ms",frame.time))
   val indexKey="scene/object-original-index/$camera"
   val index=JSONObject(value(indexKey).toString()).put(frameId,frame.time)
   for(expired in index.keys().asSequence().sortedByDescending{index.optLong(it)}.drop(48).toList()){
    node.route("put",JSONObject().put("key","scene/object-original/$expired").put("deleted",true));index.remove(expired)
   }
   put(indexKey,index)
  }
  val prefix="scene/object-last/$camera/"
  val lastKey=prefix+hash(key)
  if(value(lastKey).optLong("at_ms")>=frame.time)return
  put(lastKey,JSONObject().put("frame_id",frameId).put("archive_key",key).put("track_id",track).put("name",name).put("position",position)
   .put("box",bounds).put("camera",camera).put("at_ms",frame.time).put("pose",value("scene/pose/$camera").optInt("revision")))
  for(expired in node.store.prefix(prefix,129).keys().asSequence().drop(128)){
   node.route("put",JSONObject().put("key",expired).put("deleted",true))
  }
 }

 private fun reliableVideoObject(row:JSONObject)=node.meshKernel.call("reliableVideoObject",JSONArray().put(row).toString())=="true"
 fun archive(camera:String,analysis:JSONObject,frames:List<ContinuousCamera.Frame>,evidence:JSONObject,anchors:List<JSONObject> = emptyList(),hints:JSONObject?=null,inventory:Boolean=false):Int{
  val all=rows(analysis.optJSONArray("sightings"),if(inventory)Int.MAX_VALUE else 24)
  val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
  val offered=HashMap<String,String>()
  for(item in rows(hints?.optJSONArray("candidates"),16)+rows(hints?.optJSONArray("nearby_catalog"),if(inventory)Int.MAX_VALUE else 32)){
   val key=item.optString("id").ifBlank{item.optString("archive_id")}
   if(key.isNotBlank())for(alias in listOf(key,item.optString("object_id"),item.optString("track_id")))if(alias.isNotBlank())offered[alias]=key
  }
  for(motion in rows(hints?.optJSONArray("motion"),8)){
   val track=motion.optString("track_id");if(!track.matches(Regex("[0-9a-f]{24}")))continue
   val media=node.store.prefix("scene/object-media/$track/",1)
   media.keys().asSequence().firstOrNull()?.let{media.optJSONObject(it)?.optString("key")}?.takeIf{it.isNotBlank()}?.let{offered[track]=it}
  }
  val ambiguous=HashSet<Int>()
  val decisions=if(hints==null)ObjectIdentity.anchors(all,anchors,camera)else all.mapIndexedNotNull{index,row->
   if(row.optString("kind")!="object"||!row.optBoolean("visible")||!reliableVideoObject(row)||row.optString("identity")!="existing"||row.optString("identity_evidence").isBlank())return@mapIndexedNotNull null
   val key=offered[row.optString("object_id").ifBlank{row.optString("catalog_match_id")}]?:return@mapIndexedNotNull null
   val record=value(key)
   if(record.optString("name").isBlank()||objectRoot(key,groups,record) in deleted)return@mapIndexedNotNull null
   index to JSONObject().put("archive_key",key).put("name",record.optString("name"))
  }.toMap().toMutableMap().apply{
   val start=evidence.optLong("from_ms")
   val first=hints.optLong("first_at_ms",-1)
   if(first>=start){
    val firstFrame=all.map{row->if(row.optString("kind")=="object"&&row.optBoolean("visible")&&row.optDouble("confidence") in .85..1.0&&row.has("frame_offset_ms")&&abs(start+row.optLong("frame_offset_ms")-first)<=400)row else JSONObject()}
    for((index,anchor) in ObjectIdentity.anchors(firstFrame,anchors,camera)){
     val row=all[index];val key=anchor.getString("archive_key");val record=value(key)
     if(index !in this&&row.optString("identity")=="new"&&(row.optJSONArray("distinct_from")?.length()?:0)==0&&record.optString("name").isNotBlank()&&objectRoot(key,groups,record) !in deleted)put(index,anchor)
    }
   }
  }.let{matches->
   val counts=matches.values.groupingBy{objectRoot(it.getString("archive_key"),groups)}.eachCount()
   matches.filter{(index,anchor)->
    val unique=counts[objectRoot(anchor.getString("archive_key"),groups)]==1
    if(!unique)ambiguous.add(index)
    unique
   }
  }
  val aligned=decisions.mapNotNull{(index,anchor)->
   val record=value(anchor.optString("archive_key"))
   if(record.optString("name").isBlank())null else index to JSONObject(anchor.toString()) .put("track_id",record.optString("track_id").ifBlank{if(hints!=null)hash(anchor.getString("archive_key"))else ""})
  }.toMap()
  val legacyRoom=node.externalInputs.source(camera)?.optString("room").orEmpty()
  val roomId=node.rooms.roomId(camera,legacyRoom);val room=node.rooms.location(camera,legacyRoom)
  val motionRows=if(hints==null)all else all.mapIndexed{index,row->if(index !in ambiguous&&(index in aligned||row.optString("identity")=="new"&&row.optString("identity_evidence").isNotBlank()))row else JSONObject()}
  val links=if(motionRows.any{it.has("motion")})tracks.observe(motionRows,camera,room,JSONObject(evidence.toString()).put("room_id",roomId),aligned,hints!=null)else emptyMap()
  val pose=value("scene/pose/$camera");val used=HashSet<String>();val observed=LinkedHashMap<String,JSONObject>()
  if(roomId.isBlank()||room.isBlank())return 0
  val indexed=if(hints==null)node.store.prefix("scene/object-last/$camera/",128)else JSONObject()
  val prior=indexed.keys().asSequence().mapNotNull(indexed::optJSONObject).filter{
   val key=it.optString("archive_key")
   ObjectIdentity.fixed(it.optString("name"))&&value(key).optString("name").isNotBlank()&&objectRoot(key,groups) !in deleted
  }.toList()
  val sightings=all.withIndex().filter{(_,row)->
   row.optString("kind")=="object"&&row.optBoolean("visible")&&reliableVideoObject(row)&&
    row.optDouble("crop_quality") in .65..1.0&&normalized(row.optString("name")).isNotBlank()&&box(row.optJSONArray("bbox_2d"))!=null
  }
  for((index,row) in if(inventory)sightings else sightings.take(6)){
   if(index in ambiguous)continue
   val start=evidence.getLong("from_ms")
   val offset=row.optLong("frame_offset_ms",-1)
   if(offset !in 0..(evidence.getLong("to_ms")-start))continue
   val target=start+offset
   val frame=frames.minByOrNull{abs(it.time-target)}?:continue
   if(abs(frame.time-target)>(if(row.has("frame_no"))0 else 400))continue
   val anchor=aligned[index]
   if(hints!=null&&anchor==null&&(row.optString("identity")!="new"||row.optString("identity_evidence").isBlank()))continue
   val fixed=if(hints==null&&!pose.optBoolean("pending"))ObjectIdentity.fixedMatch(row,prior,camera,pose.optInt("revision"),frame.time,used)else null
   val position=ObjectIdentity.physicalPosition(row.optString("room_position").ifBlank{row.optString("position")})
   if(position.isBlank()||position==room)continue
   val nearby=if(hints==null)nearbyObjects(camera,frame.time,row.optString("name"))else emptyList()
   val positionKey=ObjectIdentity.positionKey(position)
   val samePlace=nearby.filter{ObjectIdentity.positionKey(it.optString("position"))==positionKey}
   val catalogMatch=nearby.find{it.optString("id")==row.optString("catalog_match_id")}
   val movementTrack=links[index].orEmpty()
   val explicit=catalogMatch!=null&&row.optDouble("catalog_match_confidence")>=.95&&
    (movementTrack.isNotBlank()&&movementTrack==catalogMatch.optString("track_id")||
     ObjectIdentity.positionKey(catalogMatch.optString("position"))==positionKey&&
     (ObjectIdentity.fixed(row.optString("name"))||row.optBoolean("same_item")&&listOf("feature").any{field->
      catalogMatch.optString(field).isNotBlank()&&normalized(catalogMatch.optString(field))==normalized(row.optString(field))}))
   val simultaneous=all.count{other->ObjectIdentity.label(other.optString("name"))==ObjectIdentity.label(row.optString("name"))&&
    ObjectIdentity.positionKey(other.optString("room_position").ifBlank{other.optString("position")})==positionKey}>1
   val distinct=row.optJSONArray("distinct_from")?.let(::strings).orEmpty()
   val spatial=if(explicit)catalogMatch else if(ObjectIdentity.fixed(row.optString("name"))&&!simultaneous)
    samePlace.singleOrNull()?.takeUnless{it.optString("id") in distinct}else null
   val spatialId=spatial?.optString("id").orEmpty()
   val crossCamera=anchor!=null&&anchor.optString("archive_key").split('/').getOrNull(2)!=camera
   val existingKey=(anchor?.takeUnless{crossCamera}?:fixed)?.optString("archive_key").orEmpty()
    .ifBlank{spatial?.takeIf{it.optString("camera")==camera}?.optString("id").orEmpty()}
   val continuedTrack=movementTrack.isNotBlank()&&node.store.prefix("scene/object-media/$movementTrack/",1).length()>0
   if(existingKey.isBlank()&&spatial==null&&!continuedTrack&&samePlace.isNotEmpty()&&
    !samePlace.all{it.optString("id") in distinct})continue
   val existing=if(existingKey.isNotBlank()&&existingKey !in used)value(existingKey)else JSONObject()
   val name=existing.optString("name").ifBlank{anchor?.optString("name").orEmpty().ifBlank{label(row.optString("name"))}}
   val angle=row.optString("view_angle").takeIf{it in setOf("front","side","top","rear")}?:"unknown"
   val quality=row.getDouble("crop_quality")
   val color=label(row.optString("color")).ifBlank{existing.optString("color")}
   val feature=label(row.optString("feature")).ifBlank{existing.optString("feature")}
   val track=links[index].orEmpty().ifBlank{anchor?.optString("track_id").orEmpty().ifBlank{existing.optString("track_id")}}
   val bounds=row.getJSONArray("bbox_2d")
   val variant=when{
    track.isNotBlank()->"/$track"
    hints!=null->"/"+hash(evidence.getString("event_key")+":$index")
    ObjectIdentity.fixed(name)->"/"+hash(pose.optInt("revision").toString()+":"+bounds.toString())
    else->"/"+hash("$roomId|$positionKey|"+normalized(color)+"|"+normalized(feature)+
     if(simultaneous||distinct.isNotEmpty())"|"+bounds.toString()else "")
   }
   val key=if(existing.optString("name").isNotBlank())existingKey else key(camera,name)+variant
   used.add(key)
   if(value(key).optString("name").isNotBlank())observed[key]=JSONObject().put("id",key).put("name",name)
   rememberObjectFrame(camera,key,track,name,position,bounds,frame)
   if(existing.optString("name").isNotBlank()&&(track.isNotBlank()&&existing.optString("track_id")!=track||
    existing.optString("position")!=position||existing.optString("room_id")!=roomId))synchronized(this){
    val changedTrack=track.isNotBlank()&&existing.optString("track_id")!=track
    val priorTrack=existing.optString("track_id")
    val priorRef=if(priorTrack.isBlank())key else "track:$priorTrack"
    val refs=listOf(priorRef,"track:$track").distinct().sorted()
    if(changedTrack&&refs.size>1)put("scene/object-merge/"+hash(refs.joinToString("|")),JSONObject().put("a",refs[0]).put("b",refs[1]).put("refs",JSONArray(refs)))
    put(key,JSONObject(value(key).toString()).put("track_id",track).put("position",position).put("room",room).put("room_id",roomId))
    val metadataKey="scene/object-meta/$camera"
    put(metadataKey,JSONObject(value(metadataKey).toString()).put(key,JSONObject().put("name",name).put("color",color).put("feature",feature).put("track_id",track)
     .put("position",position).put("room",room).put("room_id",roomId)))
    if(changedTrack)put("scene/object-media/$track/"+hash(key),JSONObject().put("key",key))
   }
   if(images(key,name).any{it.optString("angle")==angle&&it.optDouble("quality")>=quality-.03}){
    if(spatialId.isNotBlank()&&spatialId!=key)mergeObjects(spatialId,key)
    if(crossCamera)mergeObjects(anchor!!.getString("archive_key"),key)
    continue
   }
   val region=box(row.optJSONArray("bbox_2d"))?:continue
   val jpeg=crop(frame.jpeg,region)?:continue
   retainObjectPhoto(camera,frame.time,Base64.encodeToString(frame.jpeg,Base64.NO_WRAP))
   val image=JSONObject().put("id",hash(evidence.getString("event_key")+":$key:$angle")).put("angle",angle)
    .put("quality",quality).put("at_ms",frame.time).put("region",JSONArray(region.toList())).put("evidence",evidence).put("jpeg",jpeg)
   synchronized(this){
    val current=images(key,name)
    if(current.none{it.optString("angle")==angle&&it.optDouble("quality")>=quality-.03}){
     val keep=(listOf(image)+current.filter{it.optString("angle")!=angle}).sortedByDescending{it.optDouble("quality")}.take(3)
     observed[key]=JSONObject().put("id",key).put("name",name)
     put(key,JSONObject().put("name",name).put("label",normalized(name)).put("camera",camera).put("color",color).put("feature",feature).put("track_id",track).put("position",position).put("room",room).put("room_id",roomId).put("images",JSONArray(keep)))
     val catalogKey="scene/object-index/$camera"
     val catalog=JSONObject(value(catalogKey).toString()).put(key,frame.time)
     val ordered=catalog.keys().asSequence().sortedByDescending{catalog.optLong(it)}.toList()
     for(expired in ordered.drop(128)){
      node.route("put",JSONObject().put("key",expired).put("deleted",true))
      catalog.remove(expired)
     }
     put(catalogKey,catalog)
     val metaKey="scene/object-meta/$camera"
     val metadata=JSONObject(value(metaKey).toString()).put(key,JSONObject().put("name",name).put("color",color).put("feature",feature).put("track_id",track)
      .put("position",position).put("room",room).put("room_id",roomId))
     for(expired in metadata.keys().asSequence().filter{!catalog.has(it)}.toList())metadata.remove(expired)
     put(metaKey,metadata)
     if(spatialId.isNotBlank()&&spatialId!=key)mergeObjects(spatialId,key)
     if(crossCamera)mergeObjects(anchor!!.getString("archive_key"),key)
     if(track.isNotBlank()){
      put("scene/object-media/$track/"+hash(key),JSONObject().put("key",key))
      val previousKey=anchor?.optString("archive_key").orEmpty()
      if(previousKey.isNotBlank()&&previousKey!=key&&previousKey !in used&&value(previousKey).optString("name").isNotBlank())mergeObjects(previousKey,key)
     }
    }
   }
  }
  val event=evidence.optString("event_key")
  if(observed.isNotEmpty()&&event.startsWith("events/"))put(EntityRelations.sceneKey(event),
   JSONObject().put("event_key",event).put("objects",JSONArray(observed.values)))
  return observed.size
 }

 private fun images(key:String,name:String):List<JSONObject>{
  val stored=value(key)
  return if(stored.optString("label")==normalized(name))rows(stored.optJSONArray("images"),3)else emptyList()
 }

 fun references(name:String,cameras:List<String>):List<JSONObject>{
  val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
  return cameras.distinct().flatMap{camera->
   val base=key(camera,name);val catalog=value("scene/object-index/$camera");val meta=value("scene/object-meta/$camera")
   (listOf(base)+catalog.keys().asSequence().filter{key->key!=base&&(key.startsWith("$base/")||
    ObjectIdentity.label(meta.optJSONObject(key)?.optString("name").orEmpty())==ObjectIdentity.label(name))}.toList()).take(12).flatMap{key->
    val row=value(key)
    if(row.optString("name").isBlank()||ObjectIdentity.label(row.optString("name"))!=ObjectIdentity.label(name)||objectRoot(key,groups,row) in deleted)emptyList()
    else rows(row.optJSONArray("images"),3).map{JSONObject(it.toString()).put("camera",camera)}
   }
  }.sortedWith(compareByDescending<JSONObject>{it.optDouble("quality")}.thenByDescending{it.optLong("at_ms")}).take(4)
 }

 private val objectCategories by lazy {
  val contents=node.app.assets.open("object-categories.js").bufferedReader().use{it.readText()}
  val categories=JSONArray(contents.substringBefore(";\nfunction").removePrefix("const objectCategoryRules = "))
  List(categories.length()){index->
   val entry=categories.getJSONObject(index)
   entry.getString("name") to entry.getString("pattern").takeIf{it.isNotEmpty()}?.let(::Regex)
  }
 }
 private fun objectCategory(name:String):Int{
  var group=objectCategories.lastIndex
  var longest=0
  for((i,entry) in objectCategories.withIndex()){
   val matches=entry.second?.findAll(name)?:continue
   for(match in matches)if(match.value.length>longest){longest=match.value.length;group=i}
  }
  return group
 }
 private val legacyCatalog=android.util.LruCache<String,String>(512)
 fun objectList(args:JSONObject):JSONObject{
  val rawQuery=args.optString("query").take(100)
  val query=normalized(rawQuery);val type=args.optString("type");val category=args.optString("category");val roomFilter=args.optString("room_id")
  val rooms=node.rooms.rooms().associate{it.getString("id") to it.getString("name")}
  val roomIdsByName=rooms.entries.groupBy{it.value}
  val canonicalRooms=HashMap<String,String>()
  val terms=rawQuery.split(Regex("[的\\s]+")).map(::normalized).filter{it.isNotBlank()}
  val start=args.optInt("offset").coerceAtLeast(0).coerceAtMost(8192)
  val groups=objectMergeGroups()
  val edits=node.store.prefix("scene/object-edits/",4096)
  val entries=ArrayList<Pair<String,JSONObject>>()
  val catalogs=node.store.prefix("scene/object-index/",64)
  for(catalogKey in catalogs.keys()){
   val catalog=catalogs.optJSONObject(catalogKey)?:continue
   val metadata=value(catalogKey.replace("object-index/","object-meta/"))
   for(key in catalog.keys()){
    if(!key.startsWith("scene/object/"))continue
    val meta=metadata.optJSONObject(key)?.let{JSONObject(it.toString()).put("at_ms",catalog.optLong(key))}?:run{
     val version=key+":"+catalog.optLong(key)
     val compact=legacyCatalog.get(version)?:value(key).let{row->
      JSONObject().apply{for(field in listOf("name","room","room_id","track_id","position","color","feature"))if(row.has(field))put(field,row.opt(field))}.toString()
     }.also{legacyCatalog.put(version,it)}
     JSONObject(compact).put("at_ms",catalog.optLong(key))
    }
    for((field,text) in objectEdits(objectIdentity(key,groups,meta,false),edits,listOf("name","color","feature","position")))meta.put(field,text)
    val name=meta.optString("name")
    if(name.isBlank())continue
    val previousRoom=meta.optString("room")
    val storedRoom=meta.optString("room_id")
    val roomId=if(storedRoom.isNotBlank())canonicalRooms.getOrPut(storedRoom){node.rooms.canonical(storedRoom)} else roomIdsByName[previousRoom]?.singleOrNull()?.key.orEmpty()
    meta.put("name",name).put("room_id",roomId).put("room",rooms[roomId]?:previousRoom)
    val group=objectCategory(name);val categoryName=objectCategories[group].first
    val searchable=normalized(name+meta.optString("color")+meta.optString("feature")+categoryName)
    val matches=query.isBlank()||searchable.contains(query)||terms.size>1&&terms.all{searchable.contains(it)}
    entries.add(key to meta.put("category",categoryName).put("group",group).put("matches",(type.isBlank()||name==type)&&matches))
   }
  }
  val items=JSONArray()
  val deleted=deletedObjectRoots(groups);val jobs=objectJobs(groups)
  val grouped=entries.filterNot{(key,row)->objectRoot(key,groups,row) in deleted}.sortedWith(compareBy<Pair<String,JSONObject>>{it.second.optInt("group")}.thenBy{it.second.optString("name")}.thenByDescending{it.second.optLong("at_ms")}.thenBy{it.first})
   .groupBy{(key,row)->val ref=row.optString("track_id").takeIf{it.isNotBlank()}?.let{"track:$it"}?:key;groups[ref]?:ref}
  val current=grouped.values.map{rows->val latest=rows.maxByOrNull{it.second.optLong("at_ms")}!!;latest.second.put("matches",rows.any{it.second.optBoolean("matches")});latest}
  val roomOptions=rooms.toMutableMap()
  for((_,row) in current){val id=row.optString("room_id");val name=row.optString("room");if(id.isNotBlank()&&name.isNotBlank())roomOptions[id]=name}
  val inRoom=current.filter{(_,row)->roomFilter.isBlank()||row.optString("room_id").ifBlank{"__unassigned__"}==roomFilter}
  val counts=JSONObject()
  for((_,row) in inRoom){val name=row.optString("category");counts.put(name,counts.optInt(name)+1)}
  val unique=inRoom.filter{(_,row)->row.optBoolean("matches")&&(category.isBlank()||row.optString("category")==category)}
   .sortedWith(compareBy<Pair<String,JSONObject>>{it.second.optInt("group")}.thenBy{it.second.optString("name")}.thenByDescending{it.second.optLong("at_ms")}.thenBy{it.first})
  val limit=args.optInt("limit",16).coerceIn(1,16)
  for((key,meta) in unique.drop(start).take(limit)){
   if(!args.optBoolean("include_images",true)){
    items.put(meta.apply{remove("group");remove("matches");put("id",key);put("camera",key.split('/')[2])})
    continue
   }
   val row=value(key)
   val job=jobs[objectRoot(key,groups,row)]
   val cover=job?.optJSONObject("result")?.optJSONObject("cover")
   val chosen=cover?.let{value(it.getString("key"))}
   val preferred=rows(chosen?.optJSONArray("images"),3).firstOrNull{hash(it.optString("jpeg"))==cover?.optString("id")}
   val jpeg=(preferred?:row.optJSONArray("images")?.optJSONObject(0))?.optString("jpeg").orEmpty()
   if(jpeg.isNotBlank())items.put(meta.apply{remove("group");remove("matches");put("id",key);put("camera",(if(preferred!=null)chosen else row)?.optString("camera"));put("jpeg",jpeg);put("organization_pending",job!=null&&!job.has("result"))})
  }
  val catalogRevision=hash(groups.toSortedMap().toString()+deleted.sorted().joinToString("|"))
  return JSONObject().put("items",items).put("categories",JSONArray(objectCategories.map{it.first})).put("category_counts",counts).put("catalog_revision",catalogRevision).put("total",inRoom.size).put("rooms",JSONArray(roomOptions.map{(id,name)->JSONObject().put("id",id).put("name",name)})).put("has_unassigned",current.any{it.second.optString("room_id").isBlank()}).put("next_offset",start+limit).put("has_more",start+limit<unique.size)
 }
 private fun objectEdges()=node.store.prefix("scene/object-merge/",50000)

 private fun objectMergeGroups():Map<String,String>{
  val edges=objectEdges();val parents=HashMap<String,String>()
  fun root(ref:String):String{
   var current=ref
   while(parents.containsKey(current))current=parents.getValue(current)
   return current
  }
  for(key in edges.keys()){
   val edge=edges.optJSONObject(key)?:continue
   val refs=edge.optJSONArray("refs")?.let(::strings)?:listOf(edge.optString("a"),edge.optString("b"))
   val roots=refs.filter{it.isNotBlank()}.map(::root).distinct().sorted()
   for(other in roots.drop(1))parents[other]=roots.first()
  }
  return parents.keys.associateWith(::root)
 }

 private fun strings(array:JSONArray)=(0 until array.length()).map{array.getString(it)}
 private fun objectRoot(id:String,groups:Map<String,String>,row:JSONObject=value(id)):String{
  val ref=row.optString("track_id").takeIf{it.isNotBlank()}?.let{"track:$it"}?:id
  return groups[ref]?:ref
 }
 private fun deletedObjectRoots(groups:Map<String,String>):Set<String>{
  val hidden=node.store.prefix("scene/object-hidden/",50000)
  return hidden.keys().asSequence().map{hidden.getJSONObject(it).getString("ref")}.map{groups[it]?:it}.toSet()
 }
 fun objectIdentity(id:String,groups:Map<String,String> = objectMergeGroups(),row:JSONObject?=null,readCard:Boolean=true):Pair<String,List<String>>{
  val ref=if(id.matches(Regex("[a-f0-9]{24}")))"track:$id" else objectRoot(id,groups,row?:value(id))
  val root=groups[ref]?:ref
  val refs=listOf(root)+groups.filterValues{it==root}.keys.sorted()
  val cards=refs.flatMap{key->
   if(!key.startsWith("track:"))listOf(key) else {
    val media=node.store.prefix("scene/object-media/"+key.removePrefix("track:")+"/",16)
    media.keys().asSequence().mapNotNull{media.optJSONObject(it)?.optString("key")}.sorted().toList()
   }
  }
  val card=if(readCard)cards.firstOrNull{value(it).optString("name").isNotBlank()}else null
  return (card?:root.removePrefix("track:")) to (refs.map{it.removePrefix("track:")}+cards).distinct()
 }
 fun objectEdits(identity:Pair<String,List<String>>,index:JSONObject?=null,fields:List<String> = listOf("name","body","color","feature","position","provenance")):Map<String,String>{
  return identity.second.flatMap{id->fields.flatMap{field->
   val suffix=hash(id)+"/"+field
   listOf("scene/object-archive-edits/","scene/object-edits/").mapIndexedNotNull{origin,prefix->
    val key=prefix+suffix
    if(index!=null&&origin==1&&!index.has(key))return@mapIndexedNotNull null
    val op=node.store.get(key)?:return@mapIndexedNotNull null
    val text=op.optJSONObject("value")?.optString("text")?:return@mapIndexedNotNull null
    Triple(origin.toString()+op.optString("clock"),field,text)
   }
  }}.sortedBy{it.first}.associate{it.second to it.third}
 }
 fun editObject(args:JSONObject):JSONObject{
  val identity=objectIdentity(args.getString("id"))
  objectContext(identity.first)
  val updates=mutableMapOf<String,String>()
  if(args.has("name")){
   val name=(args.opt("name") as? String)?.trim().orEmpty()
   require(name.length in 1..80){"物品名称须为 1 到 80 个字"}
   updates["name"]=name
  }
  if(args.has("body")){
   val body=args.opt("body") as? String
   require(body!=null&&body.trim().length<=6000){"详细档案最多 6000 字"}
   updates["body"]=body.trim()
  }
  if(args.has("provenance")){
   val text=args.opt("provenance") as? String
   require(text!=null&&text.trim().length<=400){"来源说明最多 400 字"}
   updates["provenance"]=text.trim()
  }
  for((field,text) in updates)put("scene/object-edits/"+hash(identity.first)+"/"+field,JSONObject().put("text",text))
  return JSONObject(objectEdits(identity)).put("saved",true)
 }
 fun canonicalizeRelations(page:JSONObject):JSONObject{
  val groups=objectMergeGroups()
  val hidden=deletedObjectRoots(groups)
  val visible=rows(page.optJSONArray("relations"),50).filter{row->
   listOf("from","to").none{side->
    val endpoint=row.getJSONObject(side);val id=endpoint.getString("id")
    endpoint.optString("kind")=="object"&&objectRoot(if(id.matches(Regex("[a-f0-9]{24}")))"track:$id" else id,groups) in hidden
   }
  }
  for(row in visible)for(side in listOf("from","to")){
   val endpoint=row.getJSONObject(side)
   if(endpoint.optString("kind")=="object"){
    val identity=objectIdentity(endpoint.getString("id"),groups)
    endpoint.put("id",identity.first)
    objectEdits(identity)["name"]?.let{endpoint.put("name",it)}
   }
  }
  return page.put("relations",JSONArray(visible))
 }
 private fun objectJobs(groups:Map<String,String>):Map<String,JSONObject>{
  val edges=objectEdges();val jobs=LinkedHashMap<String,JSONObject>()
  for(key in edges.keys()){
   val job=edges.getJSONObject(key)
   if(!job.has("object_id"))continue
   val ref=job.getJSONArray("refs").getString(0);val root=groups[ref]?:ref
   val previous=jobs[root];val at=job.optLong("at_ms")
   if(previous!=null&&(previous.optLong("at_ms")>at||previous.optLong("at_ms")==at&&previous.getString("key")>key))continue
   val result=value(key.replace("object-merge/","object-organized/")).takeIf{it.length()>0}
   jobs[root]=JSONObject(job.toString()).put("key",key).put("result",result)
  }
  return jobs
 }
 fun mergeObjects(a:String,b:String)=mergeObjects(listOf(a,b),false)
 fun mergeObjects(ids:JSONArray)=mergeObjects(strings(ids),true)
 private fun mergeObjects(ids:List<String>,explicit:Boolean,evidence:String?=null):JSONObject{
  require(ids.size in 2..20){"请选择 2 到 20 个物品"}
  val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
  val refs=ids.map{id->
   require(archiveId.matches(id)){"物品编号无效"}
   val row=value(id)
   require(row.optString("name").isNotBlank()){"物品已不在档案中"}
   objectRoot(id,groups,row)
  }.distinct().sorted()
  if(refs.any{it in deleted}){
   require(!explicit){"物品已删除"}
   return JSONObject().put("merged",false)
  }
  if(refs.size>1){
   val edge=JSONObject().put("a",refs[0]).put("b",refs[1]).put("refs",JSONArray(refs))
   if(explicit)edge.put("object_id",ids.firstOrNull(archiveId::matches)).put("at_ms",System.currentTimeMillis()).put("evidence",evidence)
   put("scene/object-merge/"+hash(refs.joinToString("|")),edge)
  }
  return JSONObject().put("merged",true).put("organization_pending",explicit&&refs.size>1)
 }
 fun deleteObject(id:String):JSONObject{
  require(archiveId.matches(id)&&value(id).optString("name").isNotBlank()){"物品已不在档案中"}
  val ref=objectRoot(id,objectMergeGroups())
  put("scene/object-hidden/"+hash(ref),JSONObject().put("ref",ref))
  return JSONObject().put("deleted",true)
 }
 fun objectDuplicateBatch():JSONObject?{
  val catalogs=node.store.prefix("scene/object-index/",64)
  val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
  val rooms=sortedMapOf<String,MutableMap<String,JSONObject>>()
  for(catalogKey in catalogs.keys()){
   val camera=catalogKey.removePrefix("scene/object-index/")
   val index=catalogs.getJSONObject(catalogKey);val meta=value("scene/object-meta/$camera")
   for(id in index.keys()){
    val row=meta.optJSONObject(id)?:value(id)
    if(row.optString("name").isBlank())continue
    val roomId=row.optString("room_id").ifBlank{node.rooms.roomId(camera,"")}
    val root=objectRoot(id,groups,row)
    if(roomId.isBlank()||root in deleted)continue
    val items=rooms.getOrPut(roomId){linkedMapOf()}
    val at=index.optLong(id)
    if((items[root]?.optLong("at_ms")?:-1)<at)
     items[root]=JSONObject(row.toString()).put("id",id).put("camera",camera).put("at_ms",at)
   }
  }
  val relationQuery=JSONObject().put("entities",JSONArray().put(JSONObject().put("kind","object"))).put("limit",50)
  val relations=node.store.eventDb.relations.list(relationQuery)
  for(relation in rows(relations.optJSONArray("relations"),50))for(side in listOf("from","to")){
   val endpoint=relation.getJSONObject(side);val id=endpoint.optString("id")
   if(endpoint.optString("kind")!="object"||!id.matches(Regex("[a-f0-9]{24}")))continue
   val ref="track:$id";val root=groups[ref]?:ref
   val seen=tracks.events(id).firstOrNull()?:continue
   val roomId=seen.optString("room_id").ifBlank{node.rooms.roomId(seen.optString("camera"),"")}
   if(roomId.isBlank()||root in deleted)continue
   rooms.getOrPut(roomId){linkedMapOf()}.putIfAbsent(root,JSONObject().put("id",id)
    .put("name",seen.optString("name")).put("camera",seen.optString("camera")).put("room",seen.optString("room"))
    .put("position",seen.optString("position")).put("at_ms",seen.optLong("at_ms")))
  }
  for((roomId,items) in rooms){
   val sorted=items.values.sortedWith(compareBy<JSONObject>{ObjectIdentity.family(it.optString("name"))}.thenBy{it.optString("id")})
   val fresh=sorted.filter{value("archive/object-reviewed/"+hash(it.getString("id"))).length()==0}.take(16)
   if(fresh.isEmpty())continue
   val candidates=(fresh+sorted.filter{it !in fresh}).map{row->
    val edits=objectEdits(objectIdentity(row.getString("id"),groups))
    JSONObject().apply{
     for(key in listOf("id","name","position","color","feature","room","camera","at_ms"))
      put(key,row.opt(key))
     for((field,text) in edits)if(field!="body")put(field,text)
     edits["body"]?.takeIf{it.isNotBlank()}?.let{put("description",it.take(120))}
    }
   }
   val ids=fresh.map{it.getString("id")}
   val key="archive/object-review/"+hash(JSONArray(ids).toString())
   return JSONObject().put("key",key).put("room_id",roomId).put("new_ids",JSONArray(ids)).put("candidates",JSONArray(candidates))
  }
  return null
 }
 fun objectDuplicateEvidence(job:JSONObject,id:String,includeImage:Boolean=false,original:Boolean=false):JSONObject{
  require(rows(job.optJSONArray("candidates"),Int.MAX_VALUE).any{it.optString("id")==id}){"请选择本批目录中的物品"}
  if(original){
   require(archiveId.matches(id)){"该物品没有可核对的照片"}
   val photo=objectDetail(id).optJSONArray("images")?.optJSONObject(0)?:error("该物品没有可核对的照片")
   val photoId=photo.getString("id")
   return objectPhotoOriginal(id,photoId).put("id",id).put("photo_id",photoId)
  }
  if(id.matches(Regex("[a-f0-9]{24}"))){
   val photo=if(includeImage)objectSummary(id).optString("image").takeIf{it.isNotBlank()} else null
   return JSONObject().put("id",id).put("events",JSONArray(tracks.events(id).take(8))).put("jpeg",photo)
  }
  val detail=objectDetail(id,includeOriginal=false);val last=detail.optJSONObject("last_seen")
  val photo=detail.optJSONArray("images")?.optJSONObject(0)
  return JSONObject().put("id",id).put("events",JSONArray(rows(detail.optJSONArray("events"),8)))
   .put("last_seen",last?.let{JSONObject(it.toString()).apply{remove("jpeg")}})
   .put("photo_evidence",photo?.optJSONObject("evidence")?.optString("event_key")).put("jpeg",if(includeImage)photo?.optString("jpeg") else null)
 }
 fun objectDuplicatePlan(job:JSONObject,merges:JSONArray,corrections:JSONArray=JSONArray()):JSONObject{
  val allowed=rows(job.optJSONArray("candidates"),Int.MAX_VALUE).map{it.getString("id")}.toSet()
  val used=HashSet<String>()
  for(i in 0 until merges.length()){
   val merge=merges.getJSONObject(i);val ids=strings(merge.getJSONArray("ids"));val evidence=merge.optString("evidence").trim()
   require(ids.size in 2..12&&evidence.length in 1..400&&ids.all{it in allowed&&(value(it).optString("name").isNotBlank()||tracks.events(it).isNotEmpty())&&used.add(it)}){"合并需要本批物品编号和具体证据"}
  }
  require(corrections.length()<=16){"本批最多修订 16 件物品"}
  for(i in 0 until corrections.length()){
   val row=corrections.getJSONObject(i)
   val id=row.getString("id");val action=row.getString("action")
   if(action=="reframe"){
    require(id in allowed&&archiveId.matches(id)&&box(row.optJSONArray("bbox_2d"))!=null&&
     rows(objectDetail(id).optJSONArray("images"),4).any{it.optString("id")==row.optString("photo_id")}){"校正框需要本批物品、有效原图编号和新框"}
    continue
   }
   val evidence=row.getString("evidence")
   require(id in allowed&&used.add(id)&&action in listOf("remove","edit")&&evidence.trim().length in 1..400){"修订需要本批独立物品 ID 和具体证据"}
   val fields=row.keys().asSequence().filter{it !in listOf("id","action","evidence")}.toList()
   require(if(action=="remove")fields.isEmpty() else fields.isNotEmpty()&&fields.all{
    it in listOf("name","color","feature","position")&&(row.opt(it) as? String)?.trim()?.length in 1..120
   }){"校正仅接受名称、颜色、特征和位置；删除无需填写标注"}
  }
  return JSONObject().put("key",job.getString("key")).put("new_ids",job.getJSONArray("new_ids")).put("merges",merges).put("corrections",corrections)
 }
 fun finishObjectDuplicates(plan:JSONObject){
  for(row in rows(plan.optJSONArray("corrections"),16).filter{it.optString("action")=="reframe"}){
   val id=row.getString("id");val photoId=row.getString("photo_id")
   val photo=rows(objectDetail(id).optJSONArray("images"),4).firstOrNull{it.optString("id")==photoId}?:continue
   val original=runCatching{objectPhotoOriginal(id,photoId).getString("jpeg")}.getOrNull()?:continue
   val bounds=row.getJSONArray("bbox_2d")
   val region=box(bounds)?:continue
   val jpeg=crop(android.util.Base64.decode(original,android.util.Base64.NO_WRAP),region)?:continue
   val key=photo.getString("archive_key");val record=value(key);val at=photo.getLong("at_ms")
   val images=rows(record.optJSONArray("images"),3)
   val target=images.firstOrNull{it.optLong("at_ms")==at&&it.optString("jpeg")==photo.optString("jpeg")}?:continue
   target.put("region",JSONArray(region.toList())).put("jpeg",jpeg).put("photo_id",photoId)
   put(key,record.put("images",JSONArray(images)))
   val lastKey="scene/object-last/"+photo.getString("camera")+"/"+hash(key)
   val last=value(lastKey)
   if(last.optLong("at_ms")==at)put(lastKey,last.put("box",bounds))
  }
  for(merge in rows(plan.optJSONArray("merges"),5)){
   val ids=strings(merge.getJSONArray("ids"))
   val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
   if(ids.all{(value(it).optString("name").isNotBlank()||tracks.events(it).isNotEmpty())&&objectRoot(if(it.matches(Regex("[a-f0-9]{24}")))"track:$it" else it,groups) !in deleted})mergeObjects(ids,true,merge.getString("evidence"))
  }
  for(row in rows(plan.optJSONArray("corrections"),16)){
   if(row.optString("action")=="reframe")continue
   val id=row.getString("id");val evidence=row.getString("evidence");val groups=objectMergeGroups()
   val root=objectRoot(if(archiveId.matches(id))id else "track:$id",groups)
   if(root in deletedObjectRoots(groups))continue
   if(row.getString("action")=="remove")put("scene/object-hidden/"+hash(root),JSONObject().put("ref",root).put("evidence",evidence).put("origin","archive"))
   else for(field in listOf("name","color","feature","position").filter{row.has(it)}){
    val key="scene/object-archive-edits/"+hash(id)+"/"+field;val text=row.getString(field).trim();val old=value(key)
    if(old.optString("text")!=text||old.optString("evidence")!=evidence)put(key,JSONObject().put("text",text).put("evidence",evidence))
   }
  }
  for(id in strings(plan.getJSONArray("new_ids")))put("archive/object-reviewed/"+hash(id),JSONObject().put("at_ms",System.currentTimeMillis()))
  put(plan.getString("key"),plan)
 }
 fun pendingObjectOrganization():JSONObject?{
  val groups=objectMergeGroups();val deleted=deletedObjectRoots(groups)
  for((root,job) in objectJobs(groups)){
   val id=job.getString("object_id");val record=value(id)
   if(root in deleted||job.has("result")||record.optString("name").isBlank())continue
   val detail=objectDetail(id)
   val profiles=strings(detail.getJSONArray("profile_ids")).flatMap{profileId->
    rows(node.knowledge.read(JSONObject().put("kind","object").put("id",profileId).put("limit",8)).optJSONArray("records"),8)
   }.distinctBy{it.optString("title") to it.optString("body")}.take(12).map{
    JSONObject().put("title",it.optString("title")).put("body",it.optString("body").take(300))
   }
   val photos=rows(detail.optJSONArray("images"),4).map{JSONObject(it.toString()).apply{remove("jpeg")}}
   return JSONObject().put("key",job.getString("key")).put("name",record.optString("name")).put("photos",JSONArray(photos))
    .put("attributes",JSONArray(listOf(record.optString("color"),record.optString("feature")).filter{it.isNotBlank()}))
    .put("events",JSONArray(rows(detail.optJSONArray("events"),8))).put("profiles",JSONArray(profiles))
  }
  return null
 }
 fun objectOrganizationPlan(job:JSONObject,result:JSONObject?):JSONObject{
  val summary=(result?.opt("summary") as? String)?.trim().orEmpty()
  val ids=result?.optJSONArray("image_ids")?.let(::strings)?:error("缺少照片编号")
  val photos=rows(job.optJSONArray("photos"),4).map{it.getString("id")}
  require(summary.length in 1..1000&&ids.size<=4&&ids.distinct().size==ids.size&&(photos.isEmpty()||ids.isNotEmpty())&&photos.containsAll(ids)){"请提交归纳说明和有效的照片编号"}
  val first=rows(job.optJSONArray("photos"),4).find{it.optString("id")==ids.firstOrNull()}
  val cover=first?.let{JSONObject().put("key",it.getString("archive_key")).put("id",it.getString("id"))}
  return JSONObject().put("key",job.getString("key")).put("summary",summary).put("image_ids",JSONArray(ids)).put("cover",cover)
 }
 fun finishObjectOrganization(plan:JSONObject){
  val key=plan.getString("key")
  val ref=value(key).optJSONArray("refs")?.optString(0)?:return
  val groups=objectMergeGroups();val root=groups[ref]?:ref
  if(objectJobs(groups)[root]?.optString("key")==key&&root !in deletedObjectRoots(groups))
   put(key.replace("object-merge/","object-organized/"),JSONObject().put("summary",plan.getString("summary"))
    .put("image_ids",plan.getJSONArray("image_ids")).put("cover",plan.optJSONObject("cover")).put("updated_ms",System.currentTimeMillis()))
 }
 private data class ObjectContext(val keys:List<String>,val tracks:List<String>,val job:JSONObject?,val organized:JSONObject?,val profileIds:List<String>)
 private fun objectContext(id:String):ObjectContext{
  require(archiveId.matches(id)){"物品编号无效"}
  val record=value(id)
  require(record.optString("name").isNotBlank()){"物品已不在档案中"}
  val ref=record.optString("track_id").takeIf{it.isNotBlank()}?.let{"track:$it"}?:id
  val groups=objectMergeGroups();val root=groups[ref]?:ref
  require(root !in deletedObjectRoots(groups)){"物品已删除"}
  val job=objectJobs(groups)[root];val organized=job?.optJSONObject("result")
  val refs=(listOf(root,ref)+groups.filterValues{it==root}.keys).distinct()
  val trackIds=refs.filter{it.startsWith("track:")}.map{it.removePrefix("track:")}
  val keys=(listOf(id)+refs.filter(archiveId::matches)+trackIds.flatMap{track->
   val media=node.store.prefix("scene/object-media/$track/",16)
   media.keys().asSequence().mapNotNull{media.optJSONObject(it)?.optString("key")}.toList()
  }).distinct().take(32)
  return ObjectContext(keys,trackIds,job,organized,(trackIds+listOf(id)+keys).distinct())
 }
 private val photoSyncBusy=java.util.concurrent.atomic.AtomicBoolean()
 private var nextPhotoSync=0L
 private var photoSyncCursor=""
 private var photoRelationOffset=0
 private var nextPhotoRelationSync=0L
 private fun frameTime(frame:JSONObject):Long=if(frame.has("time_ms"))frame.optLong("time_ms")
  else runCatching{Instant.parse(frame.optString("captured_at")).toEpochMilli()}.getOrDefault(0L)
 private fun retainObjectPhoto(camera:String,at:Long,jpeg:String){
  val key="scene/object-photo-original/"+hash("$camera:$at")
  if(jpeg.isNotBlank()&&jpeg.length<=1200000&&value(key).length()==0)put(key,JSONObject().put("jpeg",jpeg).put("at_ms",at))
 }
 private fun photoSourceOnline(owner:String)=owner==node.id||node.peers.values.any{
  it.optBoolean("trusted")&&it.optString("id")==owner&&System.currentTimeMillis()-it.optLong("seenAt")<8000
 }
 private fun syncObjectPhotos(){
  if(!node.running||System.currentTimeMillis()<nextPhotoSync||!photoSyncBusy.compareAndSet(false,true))return
  nextPhotoSync=System.currentTimeMillis()+5000
  node.pool.submit{
   try{
    val cards=mutableListOf<Pair<String,JSONObject>>()
    node.store.db.rawQuery("SELECT k,json FROM kv WHERE deleted=0 AND k>='scene/object/' AND k<'scene/object0' AND k>? ORDER BY k LIMIT 2",arrayOf(photoSyncCursor)).use{
     while(it.moveToNext())cards.add(it.getString(0) to JSONObject(it.getString(1)).getJSONObject("value"))
    }
    photoSyncCursor=cards.lastOrNull()?.first.orEmpty()
    for((_,card) in cards)for(photo in rows(card.optJSONArray("images"),4)){
     val camera=card.optString("camera");val at=photo.optLong("at_ms");val id=hash("$camera:$at")
     if(value("scene/object-photo-original/$id").length()>0)continue
     val cached=value("scene/object-original/$id").optString("jpeg")
     if(cached.isNotBlank()){retainObjectPhoto(camera,at,cached);continue}
     val eventKey=photo.optJSONObject("evidence")?.optString("event_key").orEmpty()
     val op=node.store.get(eventKey)?:continue
     val owner=op.optString("node");if(!photoSourceOnline(owner))continue
     val frames=op.optJSONObject("value")?.optJSONArray("frames")?:continue
     val index=(0 until frames.length()).firstOrNull{frameTime(frames.getJSONObject(it))==at}?:continue
     runCatching{
      val frame=node.monitoring.frame(JSONObject().put("event_key",eventKey).put("owner_node_id",owner).put("index",index))
      retainObjectPhoto(camera,at,frame.getString("jpeg"))
     }
    }
    if(cards.isEmpty()||System.currentTimeMillis()>=nextPhotoRelationSync){
     nextPhotoRelationSync=System.currentTimeMillis()+30000
     val page=node.store.eventDb.relations.list(JSONObject().put("entities",JSONArray().put(JSONObject().put("kind","object")))
      .put("limit",8).put("offset",photoRelationOffset))
     photoRelationOffset=if(page.optBoolean("has_more"))page.optInt("next_offset")else 0
     val ids=rows(page.optJSONArray("relations"),50).flatMap{listOf(it.getJSONObject("from"),it.getJSONObject("to"))}
      .filter{it.optString("kind")=="object"}.map{it.optString("id")}.filter{it.matches(Regex("[a-f0-9]{24}"))}.distinct()
     for(id in ids)runCatching{objectSummary(id,true,true)}
    }
   }finally{photoSyncBusy.set(false)}
  }
 }
 fun objectEventPhoto(args:JSONObject):JSONObject{
  val event=value(args.getString("event_key"))
  val frame=event.optJSONArray("frames")?.optJSONObject(args.getInt("index"))?:throw IllegalArgumentException("本机没有这张原图")
  val saved=value("scene/object-photo-original/"+hash(event.optString("camera")+":"+frameTime(frame)))
  require(saved.optString("jpeg").isNotBlank()){"原图尚未同步或已清理"}
  return saved
 }
 fun objectPhotoOriginal(id:String,photoId:String):JSONObject{
  val canonical=objectIdentity(id).first
  require(archiveId.matches(canonical)){"物品照片不存在"}
  val photo=rows(objectDetail(canonical).optJSONArray("images"),4).firstOrNull{it.optString("id")==photoId}
   ?:throw IllegalArgumentException("物品照片不存在或已更新")
  val at=photo.getLong("at_ms");val camera=photo.getString("camera")
  val region=photo.optJSONArray("region")
  val bounds=if(region?.length()==4){
   val x=region.getDouble(0);val y=region.getDouble(1)
   JSONArray(listOf(x,y,x+region.getDouble(2),y+region.getDouble(3)).map{(it*1000).roundToInt()})
  }else null
  val keyHash=hash("$camera:$at")
  val stored=value("scene/object-photo-original/$keyHash").optString("jpeg").ifBlank{value("scene/object-original/$keyHash").optString("jpeg")}
  if(stored.isNotBlank())return JSONObject().put("jpeg",stored).put("box",bounds).put("at_ms",at)
  throw IllegalStateException("原图尚未同步或已清理")
 }
 fun objectSummary(id:String,gallery:Boolean=false,backfill:Boolean=false):JSONObject{
  val (canonical,aliases)=objectIdentity(id)
  val result=objectDetail(canonical,true)
  val edits=objectEdits(canonical to aliases)
  for((field,text) in edits)if(field!="body")result.put(field,text)
  edits["body"]?.takeIf{it.isNotBlank()}?.let{result.put("summary",it)}
  val photos=if(gallery&&archiveId.matches(canonical))rows(objectDetail(canonical).optJSONArray("images"),4).map{
   JSONObject().put("photo_id",it.optString("id")).put("jpeg",it.optString("jpeg")).put("at_ms",it.optLong("at_ms"))
  }.toMutableList() else mutableListOf()
  if(!gallery&&(result.optString("image").isNotBlank()||!result.has("last_seen_ms")))return result
  val observations=aliases.flatMap(tracks::events).sortedByDescending{it.optLong("at_ms")}.take(3)
  for(seen in observations){
   if(photos.size>=4)break
   val ref=seen.optString("event_key")
   val op=node.store.get(ref)?.takeUnless{it.optBoolean("deleted")}?:continue
   val event=op.optJSONObject("value")?:continue
   if(event.optString("kind")!="video_observation")continue
   val frames=event.optJSONArray("frames")?:continue
   if(frames.length()==0)continue
   val sightings=event.optJSONObject("analysis")?.optJSONArray("sightings")?:JSONArray()
   val matched=(0 until sightings.length()).firstOrNull{hash("$ref:$it")==seen.optString("id")}
   val row=matched?.let{sightings.optJSONObject(it)}
   val offset=row?.optLong("frame_offset_ms",-1)?:-1
   val target=if(offset>=0)event.optLong("started_ms")+offset else seen.optLong("at_ms")
   fun time(i:Int):Long{val frame=frames.getJSONObject(i);return if(frame.has("time_ms"))frame.optLong("time_ms")else runCatching{Instant.parse(frame.optString("captured_at")).toEpochMilli()}.getOrDefault(seen.optLong("at_ms"))}
   val index=(0 until frames.length()).minByOrNull{abs(time(it)-target)}?:0
   val camera=event.optString("camera");val at=time(index)
   val cached=value("scene/object-photo-original/"+hash("$camera:$at")).optString("jpeg")
   if(backfill&&(cached.isNotBlank()||!photoSourceOnline(op.optString("node"))))continue
   val jpeg=cached.ifBlank{if(backfill)runCatching{
    node.monitoring.frame(JSONObject().put("event_key",ref).put("owner_node_id",op.optString("node")).put("index",index)).getString("jpeg")
   }.getOrDefault("")else ""}
   if(jpeg.isBlank())continue
   if(backfill){retainObjectPhoto(camera,at,jpeg);continue}
   val region=if(offset>=0&&abs(time(index)-target)<=(if(row?.has("frame_no")==true)0 else 400))box(row?.optJSONArray("bbox_2d"))else null
   val image=region?.let{crop(Base64.decode(jpeg,Base64.NO_WRAP),it)}
   val source=if(image!=null)"object_crop" else "event_frame"
   val original=JSONObject().put("event_key",ref).put("owner_node_id",op.optString("node")).put("index",index)
    .put("box",row?.optJSONArray("bbox_2d")?.takeIf{region!=null}).put("at_ms",time(index))
   if(!gallery)return result.put("image",image?:jpeg).put("image_source",source).put("image_original",original)
   if(photos.none{it.optString("jpeg")== (image?:jpeg)})photos.add(JSONObject().put("jpeg",image?:jpeg).put("source",source).put("original",original).put("at_ms",time(index)))
  }
  return if(gallery)result.put("images",JSONArray(photos))else result
 }
 fun objectDetail(requestedId:String,summary:Boolean=false,includeOriginal:Boolean=true):JSONObject{
  var id=requestedId
  if(summary&&id.matches(Regex("[a-f0-9]{24}"))){
   val card=objectIdentity(id).first.takeIf(archiveId::matches)
   if(card!=null)id=card else tracks.events(id).firstOrNull()?.let{seen->return JSONObject().put("name",seen.optString("name"))
    .put("room",seen.optString("room")).put("position",seen.optString("position")).put("last_seen_ms",seen.optLong("at_ms"))}
  }
  val (keys,trackIds,job,organized,profileIds)=objectContext(id)
  val candidates=keys.flatMap{key->
   val row=value(key)
   rows(row.optJSONArray("images"),3).map{JSONObject(it.toString()).put("camera",row.optString("camera")).put("archive_key",key)}
  }.sortedWith(compareByDescending<JSONObject>{it.optDouble("quality")}.thenByDescending{it.optLong("at_ms")})
  val angles=HashSet<String>();val fingerprints=HashSet<String>()
  val images=candidates.filter{row->
   val fingerprint=hash(row.optString("jpeg"));val angle=row.optString("angle")
   if(angle in angles||fingerprint in fingerprints)false else{angles.add(angle);fingerprints.add(fingerprint);row.put("id",row.optString("photo_id",fingerprint));true}
  }.take(4)
  val events=trackIds.flatMap(tracks::events).sortedByDescending{it.optLong("at_ms")}.take(16).map{row->
   val event=JSONObject(row.toString())
   val member=row.optString("member_id")
   if(member.isNotBlank())event.put("member_name",value("people/$member/profile").optString("name"))
   event
  }
  val last=keys.map{key->value("scene/object-last/"+key.split('/')[2]+"/"+hash(key))}.filter{it.optLong("at_ms")>0}.maxByOrNull{it.optLong("at_ms")}
  if(summary){
   val record=value(id);val photo=images.find{it.optString("id")==organized?.optJSONArray("image_ids")?.optString(0)}?:images.firstOrNull()
   return JSONObject().put("name",record.optString("name")).put("room",record.optString("room")).put("position",last?.optString("position")?.ifBlank{record.optString("position")}?:record.optString("position"))
    .put("color",record.optString("color")).put("feature",record.optString("feature")).put("image",photo?.optString("jpeg")).put("image_id",photo?.optString("id")).put("summary",organized?.optString("summary"))
  }
  if(includeOriginal&&last!=null){
   val jpeg=value("scene/object-original/"+last.optString("frame_id")).optString("jpeg")
   if(jpeg.isNotBlank())last.put("jpeg",jpeg)
  }
  val selected=organized?.optJSONArray("image_ids")?.let(::strings).orEmpty().mapNotNull{id->images.find{it.optString("id")==id}}
  return JSONObject().put("images",JSONArray(selected.ifEmpty{images})).put("events",JSONArray(events)).put("last_seen",last)
   .put("organization_pending",job!=null&&organized==null).put("organized",organized).put("profile_ids",JSONArray(profileIds))
 }
 fun objectProfileIndex(id:String):Pair<List<String>,JSONObject?> {
  val context=objectContext(id)
  return context.profileIds to null
 }
 fun objectProfile(id:String):JSONObject{
  val identity=objectIdentity(id)
  val detail=objectContext(identity.first)
  val edits=objectEdits(identity)
  val body=edits["body"].orEmpty()
  val records=detail.profileIds.flatMap{subject->
   rows(node.knowledge.read(JSONObject().put("kind","object").put("id",subject).put("limit",24).put("origin","archive")).optJSONArray("records"),24)
  }
  val resident=if(body.isBlank())emptyList() else listOf(JSONObject().put("title","物品档案").put("body",body).put("origin","resident"))
  val origin=detail.tracks.mapNotNull { node.store.get("scene/object-origins/$it")?.optJSONObject("value") }
   .minByOrNull { it.optLong("at_ms") }
  origin?.let {
   val member=it.optString("member_id")
   if(member.isNotBlank())it.put("member_name",value("people/$member/profile").optString("name"))
  }
  return JSONObject().put("body",body).put("provenance",edits["provenance"].orEmpty()).put("observed_origin",origin).put("records",JSONArray((resident+records).distinctBy{it.optString("title") to it.optString("body")}.take(24)))
 }
 fun referenceList(name:String,includeImages:Boolean):JSONObject{
  require(normalized(name).isNotBlank()){"请输入物体名称"}
  return JSONObject().put("references",JSONArray(references(name,cameras()).map{if(!includeImages)it.remove("jpeg");it}))
 }

 fun referenceItems(names:List<String>):JSONArray{
  val items=JSONArray()
  for(name in names.map(::label).filter{it.isNotBlank()}.distinct().take(2)){
   for(ref in references(name,cameras()).take(2)){
    items.put(JSONObject().put("type","text").put("text","历史物体参考：$name，机位 "+ref.getString("camera")+"。只用于比对外观。"))
    items.put(JSONObject().put("type","image_url").put("image_url",JSONObject().put("url","data:image/jpeg;base64,"+ref.getString("jpeg"))))
   }
  }
  return items
 }

 fun review(name:String,question:String):JSONObject{
  val refs=references(name,cameras())
  if(refs.isEmpty())return JSONObject().put("references",JSONArray()).put("review","")
  val frames=refs.map{ContinuousCamera.Frame(it.getLong("at_ms"),Base64.decode(it.getString("jpeg"),Base64.NO_WRAP))}
  val answer=node.describeFrames(frames,"这些是家庭物体的历史局部图，不代表当前物体位置。根据可见外观回答："+label(question.ifBlank{name}),attachMembers=false)
  return JSONObject().put("review",answer).put("references",JSONArray(refs.map{it.apply{remove("jpeg")}}))
 }

 private fun cameras():List<String> = rows(node.terminals.list(),64).map{it.getString("id")}

 internal fun box(value:JSONArray?):DoubleArray?{
  if(value?.length()!=4)return null
  val coords=(0..3).map{value.optDouble(it)}
  if(coords.any{it !in 0.0..999.0||it%1!=0.0})return null
  val (left,top,right,bottom)=coords
  if(right-left<25||bottom-top<25||(right-left)*(bottom-top)>500000)return null
  return doubleArrayOf(left/1000,top/1000,(right-left)/1000,(bottom-top)/1000)
 }

 internal fun crop(jpeg:ByteArray,region:DoubleArray):String?{
  val bitmap=BitmapFactory.decodeByteArray(jpeg,0,jpeg.size)?:return null
  val x=(region[0]*bitmap.width).toInt()
  val y=(region[1]*bitmap.height).toInt()
  val width=(region[2]*bitmap.width).roundToInt().coerceIn(1,bitmap.width-x)
  val height=(region[3]*bitmap.height).roundToInt().coerceIn(1,bitmap.height-y)
  val patch=Bitmap.createBitmap(bitmap,x,y,width,height)
  val scale=minOf(1.0,320.0/maxOf(width,height))
  val resized=Bitmap.createScaledBitmap(patch,maxOf(1,(width*scale).roundToInt()),maxOf(1,(height*scale).roundToInt()),true)
  return try{
   val output=ByteArrayOutputStream()
   resized.compress(Bitmap.CompressFormat.JPEG,70,output)
   output.toByteArray().takeIf{it.size in 101..16000}?.let{Base64.encodeToString(it,Base64.NO_WRAP)}
  }finally{
   if(resized!==patch)resized.recycle()
   if(patch!==bitmap)patch.recycle()
   bitmap.recycle()
  }
 }
}
