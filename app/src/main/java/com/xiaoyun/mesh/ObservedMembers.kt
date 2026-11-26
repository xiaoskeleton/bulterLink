package com.xiaoyun.mesh

import android.util.Base64
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.PointF
import android.media.FaceDetector
import java.io.ByteArrayOutputStream
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.time.Instant
import kotlin.math.abs

internal class ObservedMembers(private val node: MeshNode) {
 private fun value(key: String) = node.store.get(key)?.takeUnless { it.optBoolean("deleted") }?.optJSONObject("value")
 private fun profileKey(id: String) = "people/$id/profile"
 private fun put(key: String, value: JSONObject) = node.route("put", JSONObject().put("key", key).put("value", value))
 private fun hash(jpeg: String) = MessageDigest.getInstance("SHA-256")
  .digest(Base64.decode(jpeg, Base64.DEFAULT)).joinToString("") { "%02x".format(it) }
 private fun displayName(kind: String, number: Long) = (if(kind=="pet") "陌生宠物 " else "陌生人 ") + number

 private fun facePortrait(jpeg:String):String?{
  val bytes=Base64.decode(jpeg,Base64.DEFAULT)
  val image=BitmapFactory.decodeByteArray(bytes,0,bytes.size)?:return null
  try{
   val width=image.width and -2
   if(width<48||image.height<48)return null
   val even=Bitmap.createBitmap(image,0,0,width,image.height)
   val rgb=even.copy(Bitmap.Config.RGB_565,false)
   try{
    val faces=arrayOfNulls<FaceDetector.Face>(2)
    if(FaceDetector(width,image.height,faces.size).findFaces(rgb,faces)!=1)return null
    val face=faces[0]?:return null
    if(face.confidence()<.65f||face.eyesDistance()<17f)return null
    val center=PointF();face.getMidPoint(center)
    val distance=face.eyesDistance()
    val left=(center.x-distance*1.15f).toInt()
    val top=(center.y-distance).toInt()
    val right=(center.x+distance*1.15f).toInt()
    val bottom=(center.y+distance*1.55f).toInt()
    if(left<0||top<0||right>width||bottom>image.height)return null
    val portrait=Bitmap.createBitmap(image,left,top,right-left,bottom-top)
    try{
     val output=ByteArrayOutputStream()
     return if(portrait.compress(Bitmap.CompressFormat.JPEG,85,output))Base64.encodeToString(output.toByteArray(),Base64.NO_WRAP) else null
    }finally{if(portrait!==image)portrait.recycle()}
   }finally{rgb.recycle();if(even!==image)even.recycle()}
  }finally{image.recycle()}
 }

 private fun observedHeadBox(row:JSONObject):DoubleArray?{
  if(row.optString("head_view") !in setOf("front","three_quarter","side","rear_oblique"))return null
  val bounds=row.optJSONArray("bbox_2d")?:return null
  if(node.meshKernel.call("observedHeadBounds",JSONArray().put(bounds).toString())!="true")return null
  return node.timeline.sceneKnowledge.box(bounds)
 }

 private var nextNumberCheck=0L
 private var nextPendingCleanup=0L

 fun tick(){
  val now=System.currentTimeMillis()
  if(node.running&&now>=nextPendingCleanup){nextPendingCleanup=now+30000;PendingPeople.maintain(node)}
  if(now<nextNumberCheck||!node.running||!node.cluster.isLeader())return
  nextNumberCheck=now+30000
  for(kind in listOf("person","pet"))nextNumber(kind)
 }

 @Synchronized private fun nextNumber(kind: String): Long {
  val profiles = node.store.prefix("people/%/profile", 4096)
  val rows = profiles.keys().asSequence().mapNotNull(profiles::optJSONObject)
   .filter { it.optString("kind")==kind && it.optString("id").startsWith("observed-") }
   .sortedWith(compareBy<JSONObject> { it.optLong("first_seen_ms") }.thenBy { it.optString("id") }).toList()
  var highest = rows.maxOfOrNull { it.optLong("observed_number").coerceAtLeast(0) } ?: 0L
  val used = HashSet<Long>()
  for (profile in rows) {
   val previous = profile.optLong("observed_number")
   val number = if(previous<1 || previous in used) ++highest else previous
   used.add(number)
   val name = if(profile.optString("status")=="observed") displayName(kind,number) else profile.optString("name")
   if(number!=previous || name!=profile.optString("name"))
    put(profileKey(profile.getString("id")),JSONObject(profile.toString()).put("observed_number",number).put("name",name))
  }
  return highest+1
 }

 fun ordered(profiles: JSONObject, camera: String): List<String> {
  val recent = System.currentTimeMillis() - 1800000
  return profiles.keys().asSequence().mapNotNull { key ->
   val row = profiles.optJSONObject(key) ?: return@mapNotNull null
   val status = row.optString("status")
   if (status in setOf("merged", "removed")) return@mapNotNull null
   if (status != "observed") return@mapNotNull key to Long.MAX_VALUE
   val id = key.split('/')[1]
   val sightings = node.store.prefix("life/member-location/$id/", 16)
   val latest = sightings.keys().asSequence().map { sightings.getJSONObject(it).optLong("observed_ms") }
    .maxOrNull() ?: row.optLong("first_seen_ms")
   val local = sightings.optJSONObject("life/member-location/$id/$camera")?.optLong("observed_ms") ?: 0L
   key to (latest + if (local >= recent) 1000000000000000L else 0L)
  }.sortedByDescending { it.second }.map { it.first }.toList()
 }

 fun verifyPeople(analysis:JSONObject,frames:List<ContinuousCamera.Frame>,start:Long,references:JSONArray?,tracking:VideoPersonTrack?=null,pose:Long=0,prior:List<VideoPersonTrack.Anchor> = emptyList(),reidentified:Set<String> = emptySet(),reviewed:Set<String> = emptySet()){
  val confirmed=HashSet(reviewed)
  val faces=HashSet<String>()
  val observedHeads=HashSet<String>()
  val sightings=analysis.optJSONArray("sightings")?:JSONArray()
  val roster=List(references?.length()?:0){references!!.optString(it)}
  val occurrences=(0 until sightings.length()).mapNotNull(sightings::optJSONObject)
   .filter{it.optString("kind")=="person"&&it.optBoolean("visible",true)&&it.optString("member_id").isNotBlank()}
   .groupingBy{it.optString("member_id")}.eachCount()
  for(i in 0 until sightings.length()){
   val row=sightings.optJSONObject(i)?:continue
   val id=row.optString("member_id")
   if(row.optString("kind")!="person"||id.isBlank()||!row.optBoolean("visible",true)||(occurrences[id]?:0)>1)continue
   val profile=value(profileKey(id))
   if(id in reviewed){if(profile!=null)row.put("name",profile.optString("name"));continue}
   if(row.optDouble("confidence") !in .85..1.0)continue
   val direct=profile?.optString("kind")=="person"&&profile.optString("status") !in setOf("removed","merged")&&analysis.optString("occupancy")!="empty"&&
    id in roster&&node.meshKernel.call("trustedVideoPerson",JSONArray().put(row).put(occurrences[id]?:0).put(JSONArray(roster)).toString())=="true"
   val observedHead=if(profile?.optString("status")=="observed")observedHeadBox(row) else null
   val box=observedHead?:(if(direct)node.timeline.sceneKnowledge.box(row.optJSONArray("bbox_2d")) else null)?:continue
   val offset=row.optLong("frame_offset_ms",-1)
   if(offset<0)continue
   val frame=frames.minByOrNull{abs(it.time-start-offset)}?:continue
   if(abs(frame.time-start-offset)>400)continue
   val crop=node.timeline.sceneKnowledge.crop(frame.jpeg,box)?:continue
   if(observedHead!=null)observedHeads.add(id)
   else if(facePortrait(crop)!=null){faces.add(id);confirmed.add(id);row.put("identity_basis","face")}
  }
  tracking?.update(analysis,frames,start,pose,prior,faces,reidentified,observedHeads)?.let(confirmed::addAll)
  confirmed.addAll(observedHeads)
  for(id in (roster+prior.map{it.memberId}+reidentified).distinct()){
   val profile=value(profileKey(id))?:continue
   if(id in confirmed||profile.optString("kind")!="person")continue
   val name=profile.optString("name")
   val alias=roster.indexOf(id).takeIf{it>=0}?.let{"P"+(it+1)}
   fun visit(item:Any?){
    when(item){
     is JSONArray->for(j in 0 until item.length())visit(item.opt(j))
     is JSONObject->{
      if(item.optString("member_id")==id)item.put("member_id","")
      for(field in item.keys().asSequence().toList()){
       val entry=item.opt(field)
       if(entry is String&&field in setOf("caption","summary","name","subject","detail","description","change","title","context","evidence","action_label")){
        var text=if(alias==null)entry else entry.replace(Regex("[（(]\\s*$alias\\s*[）)]",RegexOption.IGNORE_CASE),"").replace(Regex("\\b$alias\\b",RegexOption.IGNORE_CASE),"身份未确认人员")
        if(name.isNotBlank())text=text.replace(name,"身份未确认人员")
        item.put(field,text)
       }else visit(entry)
      }
     }
    }
   }
   visit(analysis)
  }
 }

 private data class PortraitCrop(val row:JSONObject,val frame:ContinuousCamera.Frame,val region:DoubleArray,val selection:JSONObject?=null)
 private data class Candidate(val crop:PortraitCrop,val person:Boolean,val jpeg:String,val id:String,val fingerprint:String,val upgrade:Boolean)
 internal data class PortraitReview(val accepted:Set<Int> = emptySet(),val usable:Set<Int> = emptySet(),val distinct:Set<Int> = emptySet())
 private val portraitAttempts=HashMap<String,Long>()
 private val anonymousChecks=HashMap<String,Long>()

 private fun selectPortraits(rows:List<JSONObject>,frames:List<ContinuousCamera.Frame>,start:Long,anonymous:Set<JSONObject>): List<PortraitCrop> {
  if(rows.isEmpty())return emptyList()
  return runCatching{
   val indices=JSONArray(node.meshKernel.call("portraitFrameIndices",JSONArray().put(frames.size).toString()))
   val sample=(0 until indices.length()).map{frames[indices.getInt(it)]}
   val hints=rows.mapIndexed{index,row->
    val hint=JSONObject().put("candidate",index+1).put("clothing",row.optString("clothing").take(100))
     .put("position",row.optString("position").take(100)).put("nearby_ms",row.optLong("frame_offset_ms"))
     .put("rough_body",row.optJSONArray("person_bbox_2d")?:row.optJSONArray("bbox_2d"))
    if(row in anonymous){
     hint.put("check_unmatched",true).put("label",row.optString("name").take(100))
    }
    hint
   }
   val prompt=node.app.assets.open("portrait-selection-prompt.txt").bufferedReader().use{it.readText()}+"\n"+
    JSONObject().put("frame_offsets_ms",JSONArray(sample.map{it.time-start})).put("hints",JSONArray(hints)).toString()
   val answer=node.describeFrames(sample,prompt,attachMembers=false,maxTokens=420,keyframeMontage=false,validateReply={reply->
    val result=node.meshKernel.call("observedPortraitFormatError",JSONArray().put(reply).put(rows.size).put(sample.size).toString())
    val error=JSONArray("["+result+"]").getString(0)
    require(error.isBlank()){error}
   })
   val picks=JSONArray(node.meshKernel.call("observedPortraitSelections",JSONArray().put(answer).put(rows.size).put(sample.size).toString()))
   (0 until picks.length()).mapNotNull{index->
    val pick=picks.getJSONObject(index)
    val row=rows[pick.getInt("candidate")-1]
    val bounds=pick.getJSONArray("box")
    val expanded=if(row in anonymous)JSONArray(node.meshKernel.call("anonymousPortraitCrop",JSONArray().put(bounds).toString()))else bounds
    val region=node.timeline.sceneKnowledge.box(expanded)?:return@mapNotNull null
    PortraitCrop(row,sample[pick.getInt("frame")-1],region,pick)
   }
  }.onFailure{android.util.Log.w("ObservedMembers","Could not select best portrait frame",it)}.getOrDefault(emptyList())
 }

 private fun verifyPortraits(photos:List<String>,camera:String,compare:List<Int>): PortraitReview {
  if(photos.isEmpty())return PortraitReview()
  return runCatching{
   val prompt=node.app.assets.open("portrait-verification-prompt.txt").bufferedReader().use{it.readText()}+
    if(compare.isNotEmpty())node.app.assets.open("portrait-distinct-prompt.txt").bufferedReader().use{it.readText()}+
     "\n需先排除已有成员和陌生档案的候选编号："+compare.joinToString("、") else ""
   val frames=photos.mapIndexed{index,jpeg->ContinuousCamera.Frame(index.toLong(),Base64.decode(jpeg,Base64.DEFAULT))}
   val answer=node.describeFrames(frames,prompt,attachMembers=compare.isNotEmpty(),maxTokens=if(compare.isEmpty())80 else 180,keyframeMontage=false,referenceCamera=camera)
   val decisions=JSONObject(node.meshKernel.call("reviewObservedPortraits",JSONArray().put(answer).put(photos.size).toString()))
   fun indices(field:String):Set<Int>{
    val rows=decisions.getJSONArray(field)
    return (0 until rows.length()).map(rows::getInt).toSet()
   }
   PortraitReview(indices("accepted"),indices("usable"),indices("distinct"))
  }.onFailure{android.util.Log.w("ObservedMembers","Could not verify enrollment portraits",it)}.getOrDefault(PortraitReview())
 }

 private fun canImprove(row:JSONObject,id:String):Boolean{
  val media=node.store.prefix("people/$id/media/",64)
  return node.meshKernel.call("canImproveObservedPortrait",JSONArray().put(row).put(value(profileKey(id)))
   .put(value("people/$id/appearance")).put(JSONArray(media.keys().asSequence().mapNotNull(media::optJSONObject).toList())).toString())=="true"
 }

 private fun savePortrait(candidate:Candidate,camera:String,mediaId:String,verified:Boolean?,supplemental:Boolean=false){
  val id=candidate.id
  val photo=JSONObject().put("type","image/jpeg").put("data",candidate.jpeg).put("media_id",mediaId)
   .put("input_device_id",camera).put("captured_at",Instant.ofEpochMilli(candidate.crop.frame.time).toString())
  val view=candidate.crop.selection?.optString("view")?:candidate.crop.row.optString("head_view")
  val meta=node.memberAssets.saveMedia(id,photo,contentSha256=candidate.fingerprint,portraitVerified=verified,portraitView=view,portraitRole=if(verified==null)"" else "avatar")
  if(verified!=null){
   val row=candidate.crop.row
   val head=candidate.crop.selection?.optJSONArray("box")?:row.optJSONArray("bbox_2d")
   val body=if(candidate.crop.selection==null)row.optJSONArray("person_bbox_2d") else candidate.crop.selection.optJSONArray("body")
   val resolved=node.meshKernel.call("portraitBodyBounds",JSONArray().put(body).put(head).toString())
   val bounds=if(resolved=="null")null else node.timeline.sceneKnowledge.box(JSONArray(resolved))
   val frame=candidate.crop.frame
   val cropped=bounds?.let{node.timeline.sceneKnowledge.crop(frame.jpeg,it)}
   val bodyPhoto=cropped?:if(frame.jpeg.size<=700000)Base64.encodeToString(frame.jpeg,Base64.NO_WRAP)
    else node.timeline.sceneKnowledge.crop(frame.jpeg,doubleArrayOf(0.0,0.0,1.0,1.0))
   if(bodyPhoto!=null)node.memberAssets.saveMedia(id,JSONObject(photo.toString())
    .put("data",bodyPhoto).put("media_id","$mediaId-body"),portraitView=view,supplemental=supplemental,
    portraitRole="body",avatarMediaId=mediaId,originalFrame=cropped==null)
  }
  if(!supplemental||node.meshKernel.call("preferObservedAvatar",JSONArray().put(value("people/$id/appearance")).put(view).toString())=="true")
   put("people/$id/appearance",JSONObject(meta.toString()).put("media_id",mediaId))
 }

 @Synchronized fun observe(analysis: JSONObject, frames: List<ContinuousCamera.Frame>, camera: String, start: Long, tracking:VideoPersonTrack?=null,pose:Long=0,portraitFrames:List<ContinuousCamera.Frame> = frames,verify:((List<String>)->PortraitReview)? = null) {
  val sightings = analysis.optJSONArray("sightings") ?: return
  val rows = (0 until sightings.length()).mapNotNull { sightings.optJSONObject(it) }
  for (row in rows) {
   val id = row.optString("member_id").takeIf { it.isNotBlank() } ?: continue
   val profile = value(profileKey(id)) ?: continue
   if (profile.optString("kind") == row.optString("kind") && profile.optString("status") !in setOf("merged", "removed")) {
    row.put("name", profile.getString("name"))
   }
  }
  val additions = rows.filter {
   it.optString("kind") in setOf("person", "pet") && it.optString("member_identity") == "new" && it.optString("member_id").isBlank()
  }
  portraitAttempts.entries.removeAll{start>=it.value}
  val upgrades=rows.filter{row->
   val id=row.optString("member_id")
   id.isNotBlank()&&id !in portraitAttempts&&canImprove(row,id)
  }
  val crops=ArrayList<PortraitCrop>()
  val nominations=ArrayList<JSONObject>()
  val reviewFrames=portraitFrames.distinctBy{it.time}.sortedBy{it.time}
  for (row in (additions+upgrades).take(4)) {
   val person=row.optString("kind")=="person"
   val minimumConfidence=if(person)0.0 else .9
   if (!row.optBoolean("visible", true) || row.optDouble("confidence") !in minimumConfidence..1.0) continue
   val offset = row.optLong("frame_offset_ms", -1)
   if (offset < 0) continue
   if(person&&row.optString("member_id").isBlank()&&reviewFrames.size>1){
    if(row.optString("head_view") in setOf("front","three_quarter","side","rear_oblique"))nominations.add(row)
    continue
   }
   val region = (if(person)observedHeadBox(row) else node.timeline.sceneKnowledge.box(row.optJSONArray("bbox_2d"))) ?: continue
   val target = start + offset
   val frame = frames.minByOrNull { abs(it.time - target) } ?: continue
   if (abs(frame.time - target) > 400) continue
   crops.add(PortraitCrop(row,frame,region))
  }
  val anonymous=if(reviewFrames.isNotEmpty()&&analysis.optString("occupancy")!="empty"&&start>=(anonymousChecks[camera]?:0L))
   rows.filter{node.meshKernel.call("canCheckAnonymousPortrait",JSONArray().put(it).toString())=="true"}
    .take(4-crops.size-nominations.size).toSet()
   else emptySet()
  if(anonymous.isNotEmpty())anonymousChecks[camera]=start+60000
  crops.addAll(selectPortraits(nominations+anonymous,reviewFrames,start,anonymous))
  val candidates=crops.mapNotNull { crop ->
   val jpeg=node.timeline.sceneKnowledge.crop(crop.frame.jpeg,crop.region)?:return@mapNotNull null
   val fingerprint=hash(jpeg)
   val existing=crop.row.optString("member_id")
   if(existing.isNotBlank()){
    if(existing in portraitAttempts||value("people/$existing/appearance")?.optString("content_sha256")==fingerprint)return@mapNotNull null
    portraitAttempts[existing]=start+30000
   }
   Candidate(crop,crop.row.optString("kind")=="person",jpeg,existing.ifBlank{"observed-"+fingerprint.take(24)},fingerprint,existing.isNotBlank())
  }
  val pending=candidates.filter{it.person&&(it.upgrade||value(profileKey(it.id))==null)}
  val photos=pending.map{it.jpeg}
  val profiles=node.store.prefix("people/%/profile",200)
  val knownPerson=profiles.keys().asSequence().mapNotNull(profiles::optJSONObject).any{
   val id=it.optString("id")
   it.optString("kind")=="person"&&it.optString("status") !in setOf("removed","merged")&&
    (value("people/$id/appearance")!=null||node.store.prefix("people/$id/media/",32).let{photos->
     photos.keys().asSequence().any{key->photos.optJSONObject(key)?.optString("type")=="image/jpeg"}
    })
  }
  val compare=pending.mapIndexedNotNull{index,candidate->if(candidate.crop.row in anonymous||knownPerson&&!candidate.upgrade)index+1 else null}
  val review=if(photos.isEmpty()) PortraitReview() else verify?.invoke(photos)?:verifyPortraits(photos,camera,compare)
  for(candidate in candidates){
   val index=pending.indexOf(candidate)+1
   val verified=index in review.accepted
   val (crop,person,_,id)=candidate
   val (row,frame)=crop
   if(candidate.upgrade){
    if(verified&&canImprove(row,id)){
     savePortrait(candidate,camera,"portrait-"+candidate.fingerprint.take(24),true,supplemental=true)
     value("people/$id/media/first")?.takeIf{it.has("portrait_verified")&&!it.optBoolean("portrait_verified")&&it.optBoolean("enabled",true)&&value("people/$id/appearance")?.optString("media_id")!="first"}
      ?.let{put("people/$id/media/first",JSONObject(it.toString()).put("enabled",false))}
    }
    continue
   }
   if(index!=0&&!verified&&index !in review.usable)continue
   if(index!=0&&knownPerson&&index in compare&&index !in review.distinct)continue
   val kind = row.getString("kind")
   var profile = value(profileKey(id))
   if (profile?.optString("status") == "removed") continue
   if (profile?.optString("status") == "merged") {
    val visited = hashSetOf(id)
    while (profile?.optString("status") == "merged") {
     val target = profile.optString("merged_into")
     if (!visited.add(target)) break
     profile = value(profileKey(target))
    }
    if (profile == null) continue
   }
   if (profile != null && (profile.optString("status") in setOf("merged", "removed") || profile.optString("kind") != kind)) continue
   if (profile == null) {
    val number = nextNumber(kind)
    profile = JSONObject().put("id", id).put("name", displayName(kind,number)).put("observed_number",number).put("kind", kind).put("details", if(kind=="pet")row.optString("name").trim().take(80) else "")
     .put("status", "observed").put("first_seen_ms", frame.time).put("first_camera", camera)
    // The media writer validates its member, so publish the profile before saving the sample.
    put(profileKey(id), profile)
    savePortrait(candidate,camera,"first",if(person)verified else null)
   }
   row.put("name", profile.getString("name")).put("member_id", profile.getString("id"))
   if(row in anonymous)row.put("member_identity","new")
   val tracked=crop.selection?.let{pick->
    row.put("portrait_frame_ms",frame.time)
    val located=JSONObject(row.toString()).put("bbox_2d",pick.getJSONArray("box")).put("head_view",pick.getString("view")).apply{
     remove("person_bbox_2d")
     pick.optJSONArray("body")?.let{put("person_bbox_2d",it)}
    }
    val index=frames.indexOfFirst{it.time==frame.time}
    val keys=listOf("bbox_2d","person_bbox_2d","head_view","frame_no","frame_offset_ms")
    if(index>=0){
     located.put("frame_no",index+1).put("frame_offset_ms",frame.time-start)
     for(key in keys)row.put(key,located.opt(key))
    }else for(key in keys)row.remove(key)
    located
   }?:row
   if(person&&analysis.optString("occupancy")!="empty")tracking?.seedObserved(tracked,frame,pose)
  }
 }

 private fun rebindMemberEventHistory(source:JSONObject,target:JSONObject){
  val sourceId=source.getString("id")
  val replacement=JSONObject().put("id",target.getString("id")).put("name",target.optString("name")).put("source_name",source.optString("name"))
  for(stem in listOf("events/","life/event-current/","internal/pending-person/resolved/")){
   var cursor=stem
   while(true){
    val page=node.store.referenceEventPage(stem,cursor,sourceId)
    if(page.isEmpty())break
    for((key,row) in page){
     if(row.optString("kind") !in listOf("life_activity","life_journey","video_observation")&&!key.startsWith("internal/pending-person/resolved/"))continue
     val before=row.toString()
     val after=JSONObject(node.meshKernel.call("replaceVideoMember",JSONArray().put(row).put(sourceId).put(replacement).toString()))
     if(before!=after.toString())put(key,after)
    }
    cursor=page.last().first
   }
  }
 }
 @Synchronized fun manage(b: JSONObject): JSONObject {
  val id = b.getString("memberId")
  val profile = node.memberAssets.member(id)
  val observed=profile.optString("status")=="observed"
  val family=profile.optString("kind")=="person"&&profile.optString("status") !in setOf("observed","removed","merged")
  val media = node.store.prefix("people/$id/media/")
  when (b.getString("action")) {
   "remove_family" -> {
    require(family&&b.optBoolean("confirm")){"请确认删除家人"}
    put(profileKey(id),JSONObject(profile.toString()).put("status","removed"))
   }
   "remove" -> {
    require(observed){"陌生档案不存在"}
    put(profileKey(id), JSONObject(profile.toString()).put("status", "removed"))
    for (key in media.keys()) node.memberAssets.update(JSONObject().put("memberId", id)
     .put("id", media.getJSONObject(key).getString("id")).put("action", "media.remove"))
   }
   "merge","merge_family" -> {
    val toFamily=b.optString("action")=="merge_family"
    val targetId = b.getString("target")
    val target = node.memberAssets.member(targetId)
    val eligible=if(toFamily)target.optString("kind")=="person"&&target.optString("status") !in setOf("observed","removed","merged")
      else target.optString("status")=="observed"
    require((observed||toFamily&&family)&&targetId!=id&&eligible&&target.optString("kind")==profile.optString("kind")){
     "请选择另一个可合并的同类档案"
    }
    for (key in media.keys()) {
     val meta = media.getJSONObject(key)
     if (meta.optString("type") != "image/jpeg") continue
     val asset = node.memberAssets.read(JSONObject().put("memberId", id).put("id", meta.getString("id")).put("kind", "media"))
     val sid = hash(asset.getString("data")).take(24)
     if (value("people/$targetId/media/$sid") == null) {
      node.memberAssets.saveMedia(targetId, asset.put("media_id", sid)
       .put("captured_at", meta.optString("captured_at")).put("input_device_id", meta.optString("input_device_id")),
       portraitView=meta.optString("portrait_view"),supplemental=toFamily,portraitRole=if(toFamily)"body" else "")
     }
    }
    if(toFamily){
     for(state in listOf("pending","approved")){
      val prefix="person-appearance/$state/$id/"
      val samples=node.store.prefix(prefix,24)
      for(source in samples.keys()){
       val sample=samples.optJSONObject(source)?:continue
       val destination="person-appearance/$state/$targetId/"+source.removePrefix(prefix)
       if(sample.optString("jpeg").isNotBlank()&&node.store.get(destination)==null)put(destination,sample)
      }
     }
     val last=value("person-appearance/last/$id")
     val destination="person-appearance/last/$targetId"
     if(last?.optString("jpeg").orEmpty().isNotBlank()&&last!!.optLong("at")>(value(destination)?.optLong("at")?:0L))put(destination,last)
    }
    val aliases = linkedSetOf(id)
    for (row in listOf(target, profile)) {
     val prior = row.optJSONArray("merged_ids") ?: continue
     for (i in 0 until prior.length()) aliases.add(prior.getString(i))
    }
    put(profileKey(targetId), JSONObject(target.toString()).put("merged_ids", JSONArray(aliases.toList())))
    rebindMemberEventHistory(profile,target)
    put(profileKey(id), JSONObject(profile.toString()).put("status", "merged").put("merged_into", targetId))
   }
   else -> error("无效的档案操作")
  }
  return JSONObject().put("ok", true)
 }
}
