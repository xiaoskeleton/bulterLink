package com.xiaoyun.mesh
import org.json.JSONObject
/** A source identity is independent of the node decoding and storing it. */
interface VideoFeed{
 val sourceId:String
 val running:Boolean
 val motionAt:Long
 val motionScore:Double
 fun window(start:Long,end:Long):List<ContinuousCamera.Frame>
 fun videoClip(from:Long,to:Long):JSONObject=throw Exception("此视频源尚无原始编码片段")
 fun frame(persist:Boolean):JSONObject
}
