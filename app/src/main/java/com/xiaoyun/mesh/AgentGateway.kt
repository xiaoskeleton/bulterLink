package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

internal class AgentGatewayFailure(message:String):Exception(message)

class AgentGateway(private val node:MeshNode) {
 data class Context(val tools:JSONArray, val execute:(String,JSONObject,String)->JSONObject)
 private data class Invite(val profile:JSONObject,val expires:Long)
 private class Job(val id:String,val worker:String,val stage:String,val request:JSONObject,val context:Context?) {
  val deadline=System.currentTimeMillis()+if(context==null)52000 else 180000
  val result=CompletableFuture<JSONObject>()
  val calls=LinkedHashMap<String,Pair<String,JSONObject>>()
  @Volatile var claimed=false
  @Volatile var started=false
  var terminal=false
 }
 private data class Relay(val owner:String,val context:Context?,@Volatile var started:Boolean=false)
 val current=ThreadLocal<Context>()
 private val jobs=ConcurrentHashMap<String,Job>()
 private val relays=ConcurrentHashMap<String,Relay>()
 private val invites=HashMap<String,Invite>()
 private val lastSeen=ConcurrentHashMap<String,Long>()
 private val availableStages=setOf("fast","deep","archive","compression")
 private val manifest by lazy {
  JSONObject(node.app.assets.open("agent-gateway-manifest.json").bufferedReader().use{it.readText()})
 }
 private fun token()=ByteArray(32).also{SecureRandom().nextBytes(it)}.joinToString(""){"%02x".format(it)}
 private fun workers()=JSONObject(node.prefs.getString("agentGatewayWorkers","{}")!!)
 private fun save(workers:JSONObject){node.prefs.edit().putString("agentGatewayWorkers",workers.toString()).commit()}
 private fun online(id:String)=System.currentTimeMillis()-(lastSeen[id]?:0L)<12000 ||
  jobs.values.any{it.worker==id&&it.claimed}

 fun list():JSONObject {
  val workers=workers()
  val list=JSONArray()
  for(id in workers.keys()){
   list.put(JSONObject(workers.getJSONObject(id).toString()).apply{remove("secret");put("online",online(id))})
  }
  return JSONObject().put("workers",list).put("gateway","http://127.0.0.1:${node.listenPort}/agent-gateway/v1")
 }

 fun catalog():List<JSONObject> {
  val rows=list().getJSONArray("workers")
  return (0 until rows.length()).map{index->
   val profile=rows.getJSONObject(index)
   JSONObject().put("id",profile.getString("id")).put("model",profile.getString("id"))
    .put("label",profile.getString("name")).put("stages",profile.getJSONArray("stages"))
    .put("online",profile.getBoolean("online")).put("kind","agent").put("vendor","agent")
    .put("node",node.id).put("inputs",JSONArray().put("text"))
  }
 }

 @Synchronized fun invite(body:JSONObject):JSONObject {
  val now=System.currentTimeMillis()
  invites.entries.removeAll{it.value.expires<=now}
  require(invites.size<16){"未使用的邀请已达上限"}
  val name=body.getString("name").trim()
  val stages=body.getJSONArray("stages")
  require(name.length in 1..80 && stages.length() in 1..4 &&
   (0 until stages.length()).all{stages.getString(it) in availableStages}){"请填写名称和处理节点"}
  val secret=token()
  invites[secret]=Invite(JSONObject().put("name",name).put("stages",stages),now+600000)
  return JSONObject().put("invitation",secret).put("expires_in",600).put("protocol","xiaoyun-agent-v1")
 }

 @Synchronized private fun register(key:String,registration:JSONObject):JSONObject? {
  val invite=invites[key]?.takeIf{it.expires>System.currentTimeMillis()}?:return null
  if(registration.optString("endpoint").isNotBlank()){
   val protocol=if(registration.optString("scope")=="lan")CloudAgent.LAN_PROTOCOL else CloudAgent.PROTOCOL
   val profile=JSONObject(invite.profile.toString()).put("protocol",protocol)
    .put("url",registration.getString("endpoint")).put("model",registration.getString("model"))
    .put("apiKey",registration.getString("apiKey")).put("inputs",JSONArray().put("text"))
   val saved=node.modelGateways.save(profile)
   invites.remove(key)
   val id=saved.getString("id")
   return JSONObject().put("id",id).put("protocol",protocol).put("manifest",manifest).apply{if(protocol==CloudAgent.LAN_PROTOCOL)put("management",node.lanAgentManagement.bootstrap(id))}
  }
  val workers=workers()
  require(workers.length()<16){"最多接入16个Agent"}
  val id="agent-"+UUID.randomUUID()
  val token=token()
  workers.put(id,invite.profile.put("id",id).put("secret",ScheduledTasks.hash(token)))
  save(workers)
  invites.remove(key)
  node.publish(JSONObject().put("type","changed"))
  return JSONObject().put("id",id).put("token",token).put("manifest",manifest).put("protocol","xiaoyun-agent-v1")
 }

 @Synchronized fun remove(id:String):JSONObject {
  val workers=workers()
  workers.remove(id)
  save(workers)
  lastSeen.remove(id)
  for(job in jobs.values.filter{it.worker==id})job.result.completeExceptionally(Exception("Agent 接入已撤销"))
  node.publish(JSONObject().put("type","changed"))
  return JSONObject().put("removed",true)
 }

 private fun authenticate(header:String):String? {
  val match=Regex("^Bearer (agent-[a-f0-9-]{36})\\.([a-f0-9]{64})$").matchEntire(header)?:return null
  val (id,token)=match.destructured
  val secret=workers().optJSONObject(id)?.getString("secret")?:return null
  return id.takeIf{MessageDigest.isEqual(secret.toByteArray(),ScheduledTasks.hash(token).toByteArray())}
 }

 @Synchronized private fun claim(worker:String):JSONObject {
  lastSeen[worker]=System.currentTimeMillis()
  val job=jobs.values.firstOrNull{it.worker==worker&&!it.claimed&&!it.result.isDone}
   ?:return JSONObject().put("job",JSONObject.NULL)
  job.claimed=true
  return JSONObject().put("job",JSONObject().put("id",job.id).put("stage",job.stage)
   .put("deadline",job.deadline).put("request",job.request))
 }

 private fun activeJob(worker:String, id:String):Job {
  return jobs[id]?.takeIf{it.worker==worker&&it.claimed&&!it.result.isDone&&it.deadline>System.currentTimeMillis()}
   ?:throw Exception("请求不存在、已完成或已过期")
 }

 private fun executeTool(worker:String, body:JSONObject):JSONObject =
  executeScoped(activeJob(worker,body.getString("id")),body)

 private fun executeScoped(job:Job, body:JSONObject):JSONObject {
  synchronized(job){
   require(!job.result.isDone&&node.running){"工具会话已失效"}
   val call=body.getString("call_id")
   val name=body.getString("name")
   val args=body.getJSONObject("arguments")
   val context=job.context?:throw Exception("此任务未开放工具")
   require(call.matches(Regex("[A-Za-z0-9_-]{1,120}"))&&
    (0 until context.tools.length()).any{context.tools.getJSONObject(it).getJSONObject("function").optString("name")==name}){"此请求未授权该工具"}
   val signature=JSONArray().put(name).put(args).toString()
   job.calls[call]?.let{(prior,receipt)->require(prior==signature){"工具调用标识已用于其他参数"};return receipt}
   require(!job.terminal&&job.calls.size<25){"工具调用已达限制"}
   job.started=true
   val receipt=context.execute(name,args,call)
   job.calls[call]=signature to receipt
   if(!receipt.has("error")&&name in setOf("finish_archive","ignore_input","delegate"))job.terminal=true
   return receipt
  }
 }

 private fun complete(worker:String,body:JSONObject):JSONObject {
  val job=activeJob(worker,body.getString("id"))
  synchronized(job){
   activeJob(worker,job.id)
   if(body.optBoolean("failed"))job.result.completeExceptionally(Exception("外部 Agent 执行失败"))
   else{
    val reply=body.getString("reply")
    require(reply.length<=20000 && (job.request.optString("tool_choice")!="required"||job.calls.isNotEmpty()))
    val content=if(job.stage=="compression")reply else JSONObject().put("reply",reply).put("ignored",body.optBoolean("ignored")).toString()
    val usage=JSONObject()
    for(key in listOf("prompt_tokens","completion_tokens","total_tokens")){
     val count=body.optJSONObject("usage")?.optLong(key,-1)?:-1
     if(count>=0)usage.put(key,count)
    }
    job.result.complete(JSONObject().put("model",worker).put("_agent_gateway",true)
     .put("_usage_call_id",job.id).put("usage",usage).put("choices",JSONArray().put(
      JSONObject().put("message",JSONObject().put("role","assistant").put("content",content)))))
   }
  }
  return JSONObject().put("accepted",true)
 }

 fun serve(socket:Socket, method:String, path:String, authorization:String, bytes:ByteArray) {
  var status="200 OK"
  val result=try {
   require(socket.inetAddress.isLoopbackAddress&&method=="POST"&&node.running&&!node.membership.removed(node.id))
   require(bytes.size<=128000){"请求内容过大"}
   val body=JSONObject(String(bytes,Charsets.UTF_8).ifBlank{"{}"})
   if(path.endsWith("/register"))register(authorization.removePrefix("Bearer "),body)
    ?:throw SecurityException("邀请无效或已过期")
   else {
    val worker=authenticate(authorization)?:throw SecurityException("Agent 凭据无效")
    when(path.removePrefix("/agent-gateway/v1/")){
     "manifest"->JSONObject(manifest.toString())
     "claim"->claim(worker)
     "tool"->executeTool(worker,body)
     "complete"->complete(worker,body)
     else->throw Exception("接口不存在")
    }
   }
  }catch(e:Exception){
   status=if(e is SecurityException)"401 Unauthorized"else"400 Bad Request"
   JSONObject().put("error",e.message?:"Agent 网关请求失败")
  }
  val data=result.toString().toByteArray()
  socket.getOutputStream().write(("HTTP/1.1 $status\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n").toByteArray())
  socket.getOutputStream().write(data)
 }

 fun run(body:JSONObject,route:JSONObject,context:Context?=current.get()):JSONObject {
  val id=route.getString("id")
  val worker=workers().optJSONObject(id)
  val stage=body.optString("_stage","fast")
  val selected=body.optString("_route_stage").ifBlank{stage}
  val stages=worker?.optJSONArray("stages")?:JSONArray()
  require(route.optString("node")==node.id&&route.optString("model")==id&&online(id)&&
   node.meshKernel.call("agentStageAllowed",JSONArray().put(stages).put(selected).toString())=="true"){"Agent 离线或未授权用于此节点"}
  val request=JSONObject(body.getJSONObject("request").toString())
  val messages=request.getJSONArray("messages")
  require(!body.optBoolean("_requires_image")&&(0 until messages.length()).none{i->
   val parts=messages.getJSONObject(i).optJSONArray("content")
   parts!=null&&(0 until parts.length()).any{parts.optJSONObject(it)?.optString("type")!="text"}
  }){"此 Agent 接入仅支持文本输入"}
  if(context!=null&&request.optString("tool_choice")!="none")request.put("tools",context.tools)
  require((request.optJSONArray("tools")?.length()?:0)==0||context!=null){"任务缺少 Agent 工具上下文"}
  require(request.toString().toByteArray().size<=1000000){"Agent 请求内容过大"}
  val job=Job(UUID.randomUUID().toString(),id,stage,request,context)
  val ticket=node.modelLimits.reserve(stage,ModelLimits.estimate(request,stage))
  var result:JSONObject?=null
  val began=System.currentTimeMillis()
  try{
   synchronized(this){
    require(node.running&&workers().has(id)&&jobs.size<16&&jobs.values.none{it.worker==id}){"Agent 网关忙"}
    jobs[job.id]=job
   }
   node.modelTraces.save(job.id,stage,id,request.toString().toByteArray())
   result=job.result.get((job.deadline-System.currentTimeMillis()).coerceAtLeast(1),TimeUnit.MILLISECONDS)
   return result
  }catch(e:Exception){
   if(job.started)throw AgentGatewayFailure("Agent 已开始执行工具，任务未确认完成")
   throw Exception(e.cause?.message?:if(e is java.util.concurrent.TimeoutException)"外部 Agent 响应超时" else e.message,e)
  }finally{
   jobs.remove(job.id)
   node.modelLimits.finish(ticket,result?.optJSONObject("usage"))
   node.record("model_call",JSONObject().put("call_id",job.id).put("model",id).put("stage",stage)
    .put("usage",result?.optJSONObject("usage")?:JSONObject()).put("status",if(result==null)"error"else"ok")
    .put("elapsed_ms",System.currentTimeMillis()-began))
  }
 }

 private fun peer(id:String)=node.peers.values.firstOrNull{
  it.optString("id")==id&&it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000
 }?:throw Exception("Agent 网关宿主离线")
 private fun resource(peer:JSONObject,kind:String,body:JSONObject)=node.http(peer.getString("url")+"/resource",
  JSONObject().put("capability",kind).put("payload",body),node.key())

 fun forward(owner:String,body:JSONObject,route:JSONObject):JSONObject {
  require(relays.size<16){"Agent 网关忙"}
  val id=UUID.randomUUID().toString()
  val relay=Relay(owner,current.get())
  val request=JSONObject(body.getJSONObject("request").toString())
  if(relay.context!=null&&request.optString("tool_choice")!="none")request.put("tools",relay.context.tools)
  relays[id]=relay
  try{
   return resource(peer(owner),"agent.gateway.run",JSONObject().put("id",id).put("kind","model").put("route",route)
    .put("stage",body.optString("_stage","fast")).put("selected_stage",body.optString("_route_stage"))
    .put("requires_image",body.optBoolean("_requires_image")).put("has_tools",relay.context!=null).put("request",request))
  }catch(e:Exception){
   if(relay.started)throw AgentGatewayFailure("Agent 已开始执行工具，任务未确认完成")
   throw e
  }finally{relays.remove(id)}
 }

 fun remoteRun(sender:String,body:JSONObject):JSONObject {
  require(body.optString("kind")=="model")
  val source=peer(sender)
  val request=body.getJSONObject("request")
  val context=if(body.optBoolean("has_tools"))Context(request.optJSONArray("tools")?:JSONArray()){name,args,call->
   resource(source,"agent.gateway.tool",JSONObject().put("id",body.getString("id"))
    .put("name",name).put("arguments",args).put("call_id",call)).getJSONObject("receipt")
  }else null
  return run(JSONObject().put("_stage",body.optString("stage","fast")).put("_route_stage",body.optString("selected_stage"))
   .put("_requires_image",body.optBoolean("requires_image")).put("request",request),body.getJSONObject("route"),context)
 }

 fun remoteTool(sender:String,body:JSONObject):JSONObject {
  val relay=relays[body.getString("id")]
  require(relay?.owner==sender&&relay.context!=null&&node.running){"Agent 工具会话已失效"}
  relay!!.started=true
  return JSONObject().put("receipt",relay.context!!.execute(body.getString("name"),body.getJSONObject("arguments"),body.getString("call_id")))
 }

 @Synchronized fun stop(){
  invites.clear()
  relays.clear()
  for(job in jobs.values)job.result.completeExceptionally(Exception("管家已停止"))
  lastSeen.clear()
 }
}
