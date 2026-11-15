package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.UUID

class CloudAgent(private val node:MeshNode) {
 companion object {
  const val PROTOCOL="xiaoyun-cloud-agent-v1"
  const val LAN_PROTOCOL="xiaoyun-lan-agent-v1"
  fun supported(protocol:String)=protocol in setOf(PROTOCOL,LAN_PROTOCOL)
  val stages=setOf("task","fast","deep","archive","compression")
  val lanStages=setOf("task","fast","deep")
  fun url(address:String,lan:Boolean=false):String {
   val uri=URI(address.trim().trimEnd('/'))
   val host=uri.host.orEmpty().lowercase().removeSuffix(".")
   require(uri.scheme=="https"&&uri.userInfo==null&&uri.query==null&&uri.fragment==null&&
    (host.contains('.')||host.startsWith('['))&&
    !Regex("(^|\\.)localhost$").containsMatchIn(host)&&
    (lan||!Regex("(^|\\.)(local|lan|internal|home\\.arpa)$").containsMatchIn(host))){"公网 Agent 需要 HTTPS 公网地址"}
   if(host.startsWith('[')||host.matches(Regex("[0-9.]+"))){
    require(addressAllowed(InetAddress.getByName(host),lan)){"公网 Agent 地址不能指向私有网络"}
   }
   return uri.toString()
  }
  private fun addressAllowed(ip:InetAddress,lan:Boolean):Boolean {
   if(!lan)return publicAddress(ip)
   val bytes=ip.address.map{it.toInt() and 255}
   if(bytes.size==16)return bytes[0] in 252..253
   val (a,b)=bytes
   return a==10||a==172&&b in 16..31||a==192&&b==168
  }
  private fun publicAddress(ip:InetAddress):Boolean {
   if(ip.isAnyLocalAddress||ip.isLoopbackAddress||ip.isLinkLocalAddress||ip.isSiteLocalAddress||ip.isMulticastAddress)return false
   val bytes=ip.address.map{it.toInt() and 255}
   if(bytes.size==16)return bytes[0] in 32..63&&bytes.take(4)!=listOf(32,1,13,184)
   val (a,b,c)=bytes
   return a in 1..223&&a!=10&&a!=127&&
    !(a==100&&b in 64..127)&&!(a==169&&b==254)&&!(a==172&&b in 16..31)&&
    !(a==192&&(b==0||b==168||b==88&&c==99))&&
    !(a==198&&(b in 18..19||b==51&&c==100))&&!(a==203&&b==0&&c==113)
  }
 }

 private fun post(base:String, endpoint:String, key:String, body:JSONObject, deadline:Long,lan:Boolean):JSONObject {
  val url=URL("$base/$endpoint")
  require(InetAddress.getAllByName(url.host).all{addressAllowed(it,lan)}){"Agent 地址解析结果与所选网络范围不符"}
  val budget=(deadline-System.currentTimeMillis()).coerceAtMost(25000)
  require(budget>0&&node.running){"公网 Agent 任务已超时或停止"}
  val connection=url.openConnection() as HttpURLConnection
  node.connections.add(connection)
  try {
   connection.instanceFollowRedirects=false
   connection.connectTimeout=budget.toInt().coerceAtMost(8000)
   connection.readTimeout=budget.toInt()
   connection.requestMethod="POST"
   connection.doOutput=true
   connection.setRequestProperty("Authorization","Bearer $key")
   connection.setRequestProperty("Content-Type","application/json")
   connection.outputStream.use{it.write(body.toString().toByteArray())}
   val status=connection.responseCode
   require(status==200){"公网 Agent HTTP $status"}
   val bytes=connection.inputStream.use{input->
    val output=java.io.ByteArrayOutputStream()
    val buffer=ByteArray(8192)
    while(true){
     val count=input.read(buffer)
     if(count<0)break
     require(output.size()+count<=1000000){"公网 Agent 响应过大"}
     output.write(buffer,0,count)
    }
    output.toByteArray()
   }
   return JSONObject(String(bytes,Charsets.UTF_8))
  }finally{
   node.connections.remove(connection)
   connection.disconnect()
  }
 }

 fun run(kind:String, body:JSONObject, route:JSONObject, key:String):JSONObject {
  require(kind=="model"&&!body.optBoolean("_requires_image")){"公网 Agent 仅支持文字处理"}
  val lan=route.optString("protocol")==LAN_PROTOCOL
  val base=url(route.getString("url"),lan)
  val model=route.getString("model")
  val stage=body.optString("_stage","fast")
  val selected=body.optString("_route_stage").ifBlank{stage}
  val configured=node.modelGateways.definitions().first{it.optString("credential")==route.optString("credential")}.getJSONArray("stages")
  require((0 until configured.length()).any{configured.optString(it)==selected}){"公网 Agent 未授权用于此节点"}
  val context=node.agentGateway.current.get()
  if(lan)require(selected in lanStages&&context!=null){"内网异步 Agent 仅适用于住户任务"}
  val request=JSONObject(body.getJSONObject("request").toString())
  if(request.optString("tool_choice")=="none")request.remove("tools")
  else if(context!=null)request.put("tools",context.tools)
  val messages=request.getJSONArray("messages")
  require((0 until messages.length()).none{i->
   val parts=messages.getJSONObject(i).optJSONArray("content")
   parts!=null&&(0 until parts.length()).any{parts.optJSONObject(it)?.optString("type")!="text"}
  }&&((request.optJSONArray("tools")?.length()?:0)==0||context!=null)&&request.toString().toByteArray().size<=1000000){"公网 Agent 输入或工具上下文不适用"}
  val schema=request.optJSONArray("tools")?:JSONArray()
  val tools=(0 until schema.length()).map{schema.getJSONObject(it).getJSONObject("function").getString("name")}.toSet()
  val ticket=node.modelLimits.reserve(stage,ModelLimits.estimate(request,stage))
  val call=UUID.randomUUID().toString()
  node.modelTraces.save(call,stage,model,request.toString().toByteArray())
  val began=System.currentTimeMillis()
  val deadline=began+180000
  val calls=HashMap<String,Pair<String,JSONObject>>()
  var toolStarted=false
  var usage:JSONObject?=null
  var success=false
  try{
   val manifest=JSONObject(node.app.assets.open("agent-gateway-manifest.json").bufferedReader().use{it.readText()})
   if(lan){
    val url=URL(base)
    val target=InetAddress.getAllByName(url.host)
    require(target.isNotEmpty()&&target.all{addressAllowed(it,true)}){"Agent 地址解析结果与所选网络范围不符"}
    val address=DatagramSocket().use{socket->socket.connect(target[0],if(url.port>0)url.port else 443);socket.localAddress.hostAddress}
    val management=node.lanAgentManagement.access(route.getString("credential"),address.orEmpty())?:throw Exception("内网 Agent 管理授权尚未同步")
    val id=UUID.randomUUID().toString()
    try{
     val accepted=post(base,"start",key,JSONObject().put("protocol",LAN_PROTOCOL).put("model",model)
      .put("id",id).put("stage",stage).put("request",JSONObject().put("messages",messages)).put("skills",manifest.getJSONArray("skills"))
      .put("management",management),began+15000,true)
     require(accepted.optBoolean("accepted")&&accepted.optString("id")==id){"内网 Agent 未确认收件"}
    }catch(e:Exception){
     throw AgentGatewayFailure("内网 Agent 收件未确认")
    }
    node.record("lan_agent_task",JSONObject().put("id",id).put("status","accepted").put("model",model).put("stage",stage))
    success=true
    return JSONObject().put("model",model).put("_agent_gateway",true).put("_usage_call_id",call)
     .put("choices",JSONArray().put(JSONObject().put("message",
      JSONObject().put("role","assistant").put("content","内网 Agent 已接收任务。"))))
   }
   val id=post(base,"start",key,JSONObject().put("protocol",PROTOCOL).put("model",model).put("stage",stage)
    .put("request",request).put("skills",manifest.getJSONArray("skills")),deadline,lan).getString("id")
   require(id.matches(Regex("[A-Za-z0-9_-]{1,120}"))){"公网 Agent 任务标识无效"}
   var result:JSONObject?=null
   repeat(120){
    val event=post(base,"next",key,JSONObject().put("id",id).apply{if(result!=null)put("tool_result",result)},deadline,lan)
    result=null
    when(event.optString("type")){
     "pending"->Thread.sleep(500)
     "done"->{
      val reply=event.getString("reply")
      require(reply.length<=20000&&(request.optString("tool_choice")!="required"||calls.isNotEmpty())){"公网 Agent 答复格式无效"}
      val content=if(stage=="compression")reply else JSONObject().put("reply",reply).put("ignored",event.optBoolean("ignored")).toString()
      usage=JSONObject()
      for(field in listOf("prompt_tokens","completion_tokens","total_tokens")){
       val count=event.optJSONObject("usage")?.optLong(field,-1)?:-1
       if(count>=0)usage!!.put(field,count)
      }
      success=true
      return JSONObject().put("model",model).put("_agent_gateway",true).put("_usage_call_id",call)
       .put("usage",usage).put("choices",JSONArray().put(JSONObject().put("message",
        JSONObject().put("role","assistant").put("content",content))))
     }
     "tool"->{
      val callId=event.getString("call_id")
      val name=event.getString("name")
      val args=event.getJSONObject("arguments")
      require(context!=null&&name in tools&&callId.matches(Regex("[A-Za-z0-9_-]{1,120}"))){"公网 Agent 请求了未授权工具"}
      val signature=JSONArray().put(name).put(args).toString()
      if(callId !in calls){
       require(calls.size<25){"公网 Agent 工具调用已达上限"}
       toolStarted=true
       calls[callId]=signature to context.execute(name,args,callId)
      }
      val (previous,receipt)=calls.getValue(callId)
      require(previous==signature){"公网 Agent 重用了工具标识"}
      result=JSONObject().put("call_id",callId).put("receipt",receipt)
     }
     else->throw Exception("公网 Agent 任务未完成")
    }
   }
   throw Exception("公网 Agent 任务超时")
  }catch(e:Exception){
   if(toolStarted)throw AgentGatewayFailure("公网 Agent 已开始执行工具，任务未确认完成")
   throw e
  }finally{
   node.modelLimits.finish(ticket,usage)
   node.record("model_call",JSONObject().put("call_id",call).put("model",model).put("stage",stage)
    .put("usage",usage?:JSONObject()).put("status",if(success)"ok"else"error")
    .put("elapsed_ms",System.currentTimeMillis()-began))
  }
 }
}
