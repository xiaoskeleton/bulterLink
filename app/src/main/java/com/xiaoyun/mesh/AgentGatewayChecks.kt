package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

object AgentGatewayChecks {
 fun run(node:MeshNode):JSONObject {
  require(android.os.Build.HARDWARE in setOf("ranchu","goldfish"))
  if(node.server==null)node.start()
  node.wikiWrites.enabled=false
  val invite=node.agentGateway.invite(JSONObject().put("name","隔离测试 Agent")
   .put("stages",JSONArray().put("deep")))
  fun post(endpoint:String, token:String, body:JSONObject=JSONObject()):Pair<Int,JSONObject>{
   val conn=URL("http://127.0.0.1:${node.listenPort}/agent-gateway/v1/$endpoint").openConnection() as HttpURLConnection
   try{
    conn.requestMethod="POST";conn.doOutput=true;conn.connectTimeout=3000;conn.readTimeout=10000
    conn.setRequestProperty("Authorization","Bearer $token")
    conn.setRequestProperty("Content-Type","application/json")
    conn.outputStream.use{it.write(body.toString().toByteArray())}
    val status=conn.responseCode
    return status to JSONObject((if(status==200)conn.inputStream else conn.errorStream).bufferedReader().use{it.readText()})
   }finally{conn.disconnect()}
  }
  val secret=invite.getString("invitation")
  val registered=post("register",secret)
  require(registered.first==200&&post("register",secret).first==401)
  val id=registered.second.getString("id")
  val token=id+"."+registered.second.getString("token")
  val path="网关验证夹具.md"
  val old=node.store.get("config/pipeline")?.optJSONObject("value")
  fun put(key:String,value:Any){node.route("put",JSONObject().put("key",key).put("value",value))}
  try {
   require(post("claim",token).first==200)
   val route=node.agentGateway.catalog().first{it.optString("id")==id}
   put("config/pipeline",JSONObject().put("stages",JSONObject().put("deep",JSONArray().put(route))))
   put("wiki/$path","网关测试数据")
   val task=node.pool.submit<JSONObject>{node.agent.run("小云，读取测试文件。","deep")}
   var job:JSONObject?=null
   for(attempt in 0..80){
    job=post("claim",token).second.optJSONObject("job")
    if(job!=null)break
    Thread.sleep(100)
   }
   val jobId=job?.getString("id")?:throw Exception("Agent 未领取到测试任务")
   val read=JSONObject().put("id",jobId).put("call_id","read-1").put("name","read_file")
    .put("arguments",JSONObject().put("path",path))
   val receipt=post("tool",token,read)
   require(receipt.first==200&&receipt.second.optString("text")=="网关测试数据"){"读取回执：${receipt.first} ${receipt.second}"}
   require(post("complete",token,JSONObject().put("id",jobId).put("reply","已读取")).first==200)
   require(task.get(15,TimeUnit.SECONDS).getString("reply")=="已读取")
   return JSONObject().put("passed",true).put("nativeRegistration",true).put("nativeAgentTool",true)
  }finally{
   node.agentGateway.remove(id)
   put("config/pipeline",old?:JSONObject())
   node.route("put",JSONObject().put("key","wiki/$path").put("deleted",true))
  }
 }
}

