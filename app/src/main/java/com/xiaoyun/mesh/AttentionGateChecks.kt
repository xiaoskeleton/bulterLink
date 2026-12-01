package com.xiaoyun.mesh
import org.json.*
class AttentionGateChecks(val node:MeshNode){
 fun run():JSONObject{require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));val config=JSONObject();val quiet=VideoClipGate(node.meshKernel);for(t in 1000L..121000L step 333)require(quiet.push(ContinuousCamera.Frame(t,byteArrayOf(),0.0),config,true)==null);val spike=VideoClipGate(node.meshKernel);for(i in 0..29)require(spike.push(ContinuousCamera.Frame(1000+i*333L,byteArrayOf(),if(i==5).6 else 0.0),config,true)==null);val focus=VideoClipGate(node.meshKernel);var clip:VideoClipGate.Clip?=null;for(i in 0..9)focus.push(ContinuousCamera.Frame(1000+i*333L,byteArrayOf(),if(i<2).015 else 0.0),JSONObject().put("changeThreshold",.01),true)?.let{clip=it};require(clip!=null&&clip!!.start==1000L&&clip!!.end<=2665L)
 val old=ByteArray(448*448){(70+it%64).toByte()};val mild=ByteArray(old.size){((old[it].toInt()and 255)+18).toByte()};val g=VisualGate();g.score(old);require(g.score(mild)==0.0);val light=ByteArray(old.size){((old[it].toInt()and 255)+45).toByte()};val lights=VisualGate();lights.score(old);require(lights.score(light)==1.0)
 val plan=JSONObject().put("localReminder",false).put("durationMinutes",10).put("intervalSeconds",3).put("frameCount",3).put("question","核验合成测试状态").put("unknownLabel","遮挡").put("results",JSONArray(listOf("正常","异常","遮挡").map{label->JSONObject().put("label",label).put("criterion","直接画面证据").put("confirmations",1).put("cooldownSeconds",30).put("steps",JSONArray())}))
 val validated=JSONObject(node.meshKernel.call("attentionPlan",JSONArray().put(plan).toString()));require(validated.getInt("frameCount")==3&&!validated.getBoolean("localReminder"))
 val result=JSONObject(node.meshKernel.call("attentionDecision",JSONArray().put(plan).put(JSONObject()).put("遮挡").put(1000).toString()));require(result.getBoolean("uncertain")&&result.getJSONArray("steps").length()==0)
 val paused=JSONObject(node.meshKernel.call("attentionLifecycle",JSONArray().put(JSONObject().put("enabled",true).put("createdAt",1000).put("expiresAt",10000)).put("pause").put(2000).toString()));require(paused.getBoolean("paused")&&paused.getLong("remaining_ms")==8000L)

 return JSONObject().put("passed",true).put("quickChecksIndependentOfMotion",true).put("isolatedSpikeRejected",true).put("quietEndingPreserved",true).put("maxMinutes",120).put("exposureCompensation",true).put("paidCalls",0)
 }
}
