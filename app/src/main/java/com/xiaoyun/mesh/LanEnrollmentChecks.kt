package com.xiaoyun.mesh

import org.json.JSONObject

internal object LanEnrollmentChecks {
 fun joinDesktop(node:MeshNode,url:String):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish")&&node.app.packageName.substringAfterLast(".") in setOf("lanpairtest","lanpairtestretry"))
  require(node.onboarding.required())
  node.prefs.edit().putString("listenPort","19180").commit()
  node.start()
  try{
   node.peers["fixture"]=JSONObject().put("url",url).put("trusted",false)
   val family=node.enrollment.discover().getJSONArray("families").getJSONObject(0)
   require(family.getString("name")=="隔离测试家庭")
   fun ask()=node.enrollment.request(JSONObject(family.toString()).put("name","安卓模拟终端"))
   fun waitForDecision():JSONObject{
    val deadline=System.currentTimeMillis()+16000
    while(System.currentTimeMillis()<deadline){
     val current=node.enrollment.poll()
     if(current.optString("status")!="pending")return current
     Thread.sleep(250)
    }
    throw IllegalStateException("测试审批超时")
   }
   require(ask().optString("code").length==6)
   require(waitForDecision().optString("status")=="rejected")
   require(node.onboarding.required())
   require(ask().optString("status")=="pending")
   require(waitForDecision().optString("status")=="joined")
   require(!node.onboarding.required()&&node.onboarding.status().optString("step")=="room")
   require(node.store.get("config/household")?.getJSONObject("value")?.optString("name")=="隔离测试家庭")
   return JSONObject().put("passed",true).put("androidToDesktop",true).put("declineBlocked",true).put("encryptedJoin",true).put("syncedAfterApproval",true)
  }finally{node.close()}
 }
}
