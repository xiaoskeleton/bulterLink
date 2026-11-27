package com.xiaoyun.mesh

import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

internal class VideoPersonTrack {
 data class Anchor(val memberId:String,val at:Long,val box:List<Int>,val pose:Long,val faceAnchored:Boolean,val jpeg:ByteArray)
 private data class Detection(val row:JSONObject,val body:List<Int>)
 private val tracks=linkedMapOf<String,Anchor>()
 @Synchronized fun clear(){tracks.clear()}
 @Synchronized fun candidates(start:Long,pose:Long,eligible:(String)->Boolean):List<Anchor>{
  tracks.entries.removeAll{(id,a)->start-a.at>90000||pose!=a.pose||!eligible(id)}
  return tracks.values.take(8)
 }
 private fun personBox(row:JSONObject):List<Int>?{
  val value=row.optJSONArray("person_bbox_2d")?:return null
  if(value.length()!=4)return null
  val numbers=(0..3).map{value.optDouble(it)}
  if(numbers.any{it !in 0.0..999.0||it%1!=0.0})return null
  val body=numbers.map{it.toInt()}
  return body.takeIf{it[2]-it[0]>=25&&it[3]-it[1]>=25}
 }
 @Synchronized fun seedObserved(row:JSONObject,frame:ContinuousCamera.Frame,pose:Long){
  val body=personBox(row)?:return
  val id=row.getString("member_id")
  tracks[id]=Anchor(id,frame.time,body,pose,false,frame.jpeg)
 }
 @Synchronized fun rememberModelPeople(analysis:JSONObject,frames:List<ContinuousCamera.Frame>,pose:Long){
  if(analysis.optString("occupancy")=="empty"||analysis.optJSONObject("scene_comparison")?.optString("type") in
   setOf("camera_repositioned","camera_rotated")||(analysis.optJSONObject("lens_obstruction")?.optDouble("coverage")?:0.0)>=.5){
   clear()
   return
  }
  val sightings=analysis.optJSONArray("sightings")
  val rows=(0 until (sightings?.length()?:0)).mapNotNull{sightings?.optJSONObject(it)}
   .filter{it.optString("kind")=="person"&&it.optString("identity_basis")=="video_model"}
  for(row in rows){
   val id=row.getString("member_id")
   if(row.optString("person_track")=="left"){tracks.remove(id);continue}
   val frame=frames.getOrNull(row.optInt("frame_no")-1)?:continue
   if(row.optBoolean("visible",true)&&row.optDouble("confidence")>=.85&&rows.count{it.optString("member_id")==id}==1){
    seedObserved(row,frame,pose)
   }
  }
 }
 @Synchronized fun update(analysis:JSONObject,frames:List<ContinuousCamera.Frame>,start:Long,pose:Long,prior:List<Anchor>,faces:Set<String>,reidentified:Set<String>,observedHeads:Set<String> = emptySet()):Set<String>{
  val sightings=analysis.optJSONArray("sightings")
  val rows=(0 until (sightings?.length()?:0)).mapNotNull{sightings?.optJSONObject(it)}.filter{it.optString("kind")=="person"}
  val broken=analysis.optString("occupancy")=="empty"||analysis.optJSONObject("scene_comparison")?.optString("type") in setOf("camera_repositioned","camera_rotated")||
   (analysis.optJSONObject("lens_obstruction")?.optDouble("coverage",0.0)?:0.0)>=.5
  if(broken)tracks.clear()
  if(analysis.optString("occupancy")=="empty")return emptySet()
  val detections=rows.mapNotNull{row->personBox(row)?.let{Detection(row,it)}}
  val confirmed=hashSetOf<String>()
  for((row,body) in detections){
   val id=row.optString("member_id")
   if(id.isBlank()||!row.optBoolean("visible",true)||row.optDouble("confidence") !in .9..1.0||row.optString("person_track")=="left")continue
   val offset=row.optLong("frame_offset_ms",-1)
   if(offset<0)continue
   val at=start+offset
   val frame=frames.minByOrNull{abs(it.time-at)}?:continue
   if(abs(frame.time-at)>400)continue
   val old=prior.find{it.memberId==id}
   val matched=id in faces||id in observedHeads||id in reidentified||(!broken&&old!=null&&id in tracks&&frame.time>=old.at&&row.optString("person_track")=="continued"&&nearby(old.box,body)&&
    detections.none{it.row!==row&&(it.row.optString("member_id")==id||overlap(body,it.body)>.28||nearby(old.box,it.body))}&&
    prior.none{it.memberId!=id&&nearby(it.box,body)})
   if(!matched){tracks.remove(id);continue}
   val faceAnchored=id in faces||(id !in reidentified&&old?.faceAnchored==true)
   row.put("face_anchored",faceAnchored)
   row.put("identity_basis",if(id in faces)"face" else if(id in observedHeads)"observed_head" else if(id in reidentified)"appearance_review" else "continuous_visual_track")
   confirmed.add(id)
   if(analysis.optString("occupancy")!="empty")tracks[id]=Anchor(id,frame.time,body,pose,faceAnchored,frame.jpeg)
  }
  for(old in prior)if(old.memberId !in confirmed&&detections.any{it.row.optBoolean("visible",true)&&nearby(old.box,it.body)})tracks.remove(old.memberId)
  for(row in rows)if(row.optString("person_track")=="left")tracks.remove(row.optString("member_id"))
  return confirmed
 }
 private fun overlap(a:List<Int>,b:List<Int>):Double{
  val intersection=max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
  return intersection.toDouble()/min((a[2]-a[0])*(a[3]-a[1]),(b[2]-b[0])*(b[3]-b[1]))
 }
 private fun nearby(a:List<Int>,b:List<Int>):Boolean{
  if(overlap(a,b)>=.22)return true
  val dx=(a[0]+a[2]-b[0]-b[2])/2.0
  val dy=(a[1]+a[3]-b[1]-b[3])/2.0
  return hypot(dx,dy)<=min(220.0,max(75.0,max(a[2]-a[0],b[2]-b[0])*.75))
 }
}
