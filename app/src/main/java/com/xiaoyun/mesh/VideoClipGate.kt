package com.xiaoyun.mesh
import org.json.*
/** Local gate, independent of cloud latency. Idle scenes do not create model requests. */
class VideoClipGate{
 data class Clip(val frames:List<ContinuousCamera.Frame>,val start:Long,val end:Long,val reason:String,val threshold:Double=.02,val endedByQuiet:Boolean=false,val referenceChange:Double?=null,val referenceAt:Long?=null,val referenceJpeg:ByteArray?=null,val stillness:JSONArray?=null)
 private var last=0L;private var start=0L;private var motion=0L;private val frames=ArrayList<ContinuousCamera.Frame>();private val candidates=ArrayList<ContinuousCamera.Frame>()
 private var previous:ContinuousCamera.Frame?=null
 private var before:ContinuousCamera.Frame?=null
 fun reset(){frames.clear();candidates.clear();start=0;motion=0;before=null}
 fun push(f:ContinuousCamera.Frame,c:JSONObject,attention:Boolean=false):Clip?{
  val t=f.time
  if(t<=last)return null
  if(last>0&&t-last>2000)reset()
  val prior=previous
  last=t;previous=f
  val threshold=c.optDouble("changeThreshold",.02)
  val max=(c.optDouble("clipSeconds",4.0)*1000).toLong().coerceIn(333,4000)
  val moving=f.score>=threshold
  if(frames.isEmpty()){
   if(!moving){candidates.clear();before=null;return null}
   if(candidates.isEmpty()&&prior!=null&&prior.score<threshold&&t-prior.time<=500)before=prior
   candidates.add(f)
   if(candidates.size<2)return null
   before?.takeIf{t-it.time<=max}?.let{frames.add(it)}
   frames.addAll(candidates)
   start=frames.first().time;motion=t
   candidates.clear();before=null
   return null
  }
  val quiet=maxOf(333,(c.optDouble("settleSeconds",1.0)*1000).toLong());if(moving)motion=t
  val end=minOf(t,start+max);if(t<=end)frames.add(f)
  if(t-start<max&&t-motion<quiet)return null
  val clip=Clip(frames.filter{it.time<=end},start,end,if(attention)"attention_visual_change"else"visual_change",threshold,t-motion>=quiet);reset();if(t>end&&moving)candidates.add(f);return clip
 }
}
