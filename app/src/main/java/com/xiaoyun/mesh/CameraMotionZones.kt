package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject

internal class CameraMotionZones(private val node: MeshNode, private val camera: String) {
 private val gate=VisualGate()
 private var tracks=JSONArray()
 private var checkedAt=0L
 private var poseRevision:Long?=null
 private var key=""
 private var current:Layout?=null

 internal data class Area(val event:Boolean,val cells:IntArray)
 internal data class Layout(val weights:IntArray,val areas:List<Area>)
 internal data class Thresholds(val global:Double,val activity:Double,val event:Double,val minGlobal:Double)

 private fun value(key:String)=node.store.get(key)?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
 private fun JSONArray.rows()=(0 until length()).mapNotNull(::optJSONObject)
 private fun JSONArray.ints()=IntArray(length()){getInt(it)}

 @Synchronized fun update(analysis:JSONObject,events:JSONArray,start:Long,end:Long,offered:List<JSONObject>):JSONArray{
  val participants=JSONArray(node.meshKernel.call("videoMotionEvents",JSONArray().put(JSONArray(offered.filter{it.optString("camera")==camera})).put(events).toString()))
  tracks=JSONArray(node.meshKernel.call("refreshMotionTracks",JSONArray().put(tracks)
   .put(analysis.optJSONArray("sightings")?:JSONArray()).put(participants).put(start).put(end).toString()))
  checkedAt=0
  return tracks
 }

 @Synchronized fun layout(at:Long):Layout?{
  if(checkedAt!=0L&&kotlin.math.abs(at-checkedAt)<1000)return current
  checkedAt=at
  val pose=value("scene/pose/$camera")
  val revision=pose?.optLong("revision")?:0L
  val pending=pose?.optBoolean("pending")==true
  if(pending||poseRevision!=null&&poseRevision!=revision)tracks=JSONArray()
  poseRevision=revision
  val scene=value("scene/household")?.optJSONObject("cameras")?.optJSONObject(camera)
  val zones=scene?.takeIf{!pending&&it.optLong("pose")==revision}?.optJSONArray("motion_regions")?:JSONArray()
  tracks=JSONArray(tracks.rows().filter{at-it.optLong("at")<=120000&&value("life/event-ended/"+it.optString("id"))==null})
  val next=JSONArray().put(zones).put(tracks.rows().map{it.optJSONArray("bbox_2d")}.let(::JSONArray)).toString()
  if(next==key)return current
  key=next
  current=if(zones.length()==0&&tracks.length()==0)null else {
   val wire=JSONObject(node.meshKernel.call("buildMotionLayout",JSONArray().put(zones).put(tracks).toString()))
   Layout(wire.getJSONArray("weights").ints(),wire.getJSONArray("areas").rows().map{area->
    Area(area.getString("role")=="event",area.getJSONArray("cells").ints())
   })
  }
  return current
 }

 private val thresholdsCache=LinkedHashMap<Triple<Double,Boolean,Double>,Thresholds>()
 fun thresholds(base:Double,tail:Boolean,sensitivityScale:Double=1.0):Thresholds{
  val key=Triple(base,tail,sensitivityScale)
  return thresholdsCache.getOrPut(key){
   if(thresholdsCache.size>=12)thresholdsCache.clear()
   val raw=JSONObject(node.meshKernel.call("motionZoneThresholds",JSONArray().put(base).put(tail).put(sensitivityScale).toString()))
   Thresholds(raw.getDouble("global"),raw.getDouble("activity"),raw.getDouble("event"),raw.optDouble("minGlobal",0.0))
  }
 }

 fun score(old:ByteArray,now:ByteArray,layout:Layout,thresholds:Thresholds,mask:BooleanArray?,earlier:ByteArray?=null):Double{
  val changed=ByteArray(2304)
  gate.difference(old,now,mask,earlier,width=64,changedPixels=changed)
  var mass=0
  for(i in changed.indices)if(changed[i]>0)mass+=layout.weights[i]
  var score=mass/(4.0*changed.size)
  if(score<thresholds.minGlobal)return score
  for(area in layout.areas){
   var count=0;var visible=0
   for(i in area.cells)if(mask?.get(i)!=true){visible++;count+=changed[i]}
   if(visible>=12){
    val threshold=if(area.event)thresholds.event else thresholds.activity
    score=maxOf(score,count.toDouble()/visible*thresholds.global/threshold)
   }
  }
  return score
 }
}
