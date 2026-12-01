package com.xiaoyun.mesh
import org.json.*
/** Local gate, independent of cloud latency. Idle scenes do not create model requests. */
class VideoClipGate internal constructor(private val kernel:MeshKernel){
 data class Clip(val frames:List<ContinuousCamera.Frame>,val start:Long,val end:Long,val reason:String,val threshold:Double=.02,val endedByQuiet:Boolean=false,val referenceChange:Double?=null,val referenceAt:Long?=null,val referenceJpeg:ByteArray?=null,val stillness:JSONArray?=null,val openEvents:JSONArray?=null)
 private val gate=kernel.newVideoGate()
 private var last=0L
 private val frames=LinkedHashMap<Long,ContinuousCamera.Frame>()

 fun reset(){
  kernel.resetVideoGate(gate)
  frames.entries.removeAll { it.key!=last }
 }

 fun push(frame:ContinuousCamera.Frame,config:JSONObject,attention:Boolean=false):Clip?{
  if(frame.time<=last)return null
  last=frame.time
  frames[frame.time]=frame
  // Keep JPEG bytes on the native side. The core only needs timestamps and scores.
  frames.entries.removeAll { it.key<frame.time-5000 }
  val input=JSONObject().put("time",frame.time).put("score",frame.score)
  val policy=JSONObject().put("changeThreshold",config.optDouble("changeThreshold",.02))
   .put("clipSeconds",config.optDouble("clipSeconds",4.0)).put("settleSeconds",config.optDouble("settleSeconds",1.0))
   .put("quickCheck",config.optBoolean("quickCheck"))
  val reply=kernel.pushVideoFrame(gate,JSONArray().put(input).put(policy).put(attention).toString())
  if(reply=="null")return null
  val clip=JSONObject(reply)
  val times=clip.getJSONArray("frames")
  val selected=(0 until times.length()).map { i->frames.getValue(times.getJSONObject(i).getLong("time")) }
  return Clip(selected,clip.getLong("start"),clip.getLong("end"),clip.getString("reason"),
   clip.getDouble("threshold"),clip.getBoolean("endedByQuiet"))
 }
}
