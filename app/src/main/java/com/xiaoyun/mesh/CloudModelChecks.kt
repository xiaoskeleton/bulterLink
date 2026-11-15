package com.xiaoyun.mesh
import org.json.*
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import android.util.Base64
object CloudModelChecks{
 fun run(node:MeshNode):JSONObject{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val originalPipeline=node.store.get("config/pipeline")?.optJSONObject("value")?:JSONObject();val pause=node.store.get("config/model_runtime")?.optJSONObject("value")?:JSONObject().put("paused",true);val oldKey=node.prefs.getString("modelCredential.qwen","")!!;val providerCount=node.modelPolicy.providers.length()
  val cloud=JSONObject().put("kind","cloud").put("vendor","qwen").put("url","https://example.invalid/v1").put("model","same-cloud-model").put("node","old-origin")
  val unique=ModelIdentity.unique(JSONArray().put(cloud).put(JSONObject(cloud.toString()).put("node","another-origin")));require(unique.length()==1&&!unique.getJSONObject(0).has("node"))
  val local=JSONObject().put("kind","local").put("vendor","local").put("id","sensevoice").put("model","sensevoice-builtin").put("node",node.id);require(ModelIdentity.unique(JSONArray().put(local).put(JSONObject(local.toString()).put("node","other-phone"))).length()==2)
  val socket=ServerSocket(0);socket.soTimeout=10000;val paths=java.util.Collections.synchronizedList(ArrayList<String>());val wire=java.util.Collections.synchronizedMap(HashMap<String,String>());var failure:Throwable?=null
  val wav=ByteBuffer.allocate(44+320).order(ByteOrder.LITTLE_ENDIAN).put("RIFF".toByteArray()).putInt(356).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16).put("data".toByteArray()).putInt(320).apply{repeat(160){putShort(0)}}.array()
  val worker=Thread({try{repeat(2){socket.accept().use{s->s.soTimeout=10000;val input=s.getInputStream()
   fun line():String{val out=java.io.ByteArrayOutputStream();while(true){val c=input.read();if(c<0||c==10)break;if(c!=13)out.write(c)};return out.toString("UTF-8")}
   val first=line();val path=first.split(" ")[1];paths.add(path);var length=0;while(true){val header=line();if(header.isEmpty())break;if(header.startsWith("Content-Length:",true))length=header.substringAfter(':').trim().toInt()};require(length in 1..200000);val body=ByteArray(length);var read=0;while(read<length){val n=input.read(body,read,length-read);require(n>0);read+=n};wire[path]=String(body)
   val response=if(path=="/tts")JSONObject().put("output",JSONObject().put("audio",JSONObject().put("data",Base64.encodeToString(wav,Base64.NO_WRAP))))else JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content","模拟转写成功"))));response.put("usage",JSONObject().put("total_tokens",4));val bytes=response.toString().toByteArray();s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n").toByteArray());s.getOutputStream().write(bytes)
  }}}catch(e:Throwable){failure=e}},"cloud-local-mock198");worker.start()
  try{
   node.prefs.edit().putString("modelCredential.qwen","synthetic-emulator-key198").commit()
   fun route(kind:String):JSONObject{val r=JSONObject().put("id","mock-$kind-198").put("kind","cloud").put("vendor","qwen").put("credential","qwen").put("model","mock-$kind-198").put("url","http://127.0.0.1:${socket.localPort}/$kind");node.modelPolicy.providers.put(JSONObject(r.toString()));return r}
   val stages=JSONObject();for(k in listOf("fast","deep","archive","compression","vision","speaker"))stages.put(k,JSONArray());stages.put("tts",JSONArray().put(route("tts"))).put("asr",JSONArray().put(route("asr")))
   node.route("configure",JSONObject().put("key","pipeline").put("value",JSONObject().put("stages",stages)));node.route("put",JSONObject().put("key","config/model_runtime").put("value",JSONObject().put("paused",false)))
   val tts=node.modelScheduler.run("tts",JSONObject().put("text","仅在模拟器验证无终端云路由").put("fresh",true));require(tts.optString("samples").isNotBlank())
   val asr=node.modelScheduler.run("asr",JSONObject().put("pcm",Base64.encodeToString(ByteArray(320),Base64.NO_WRAP)));require(asr.getString("text")=="模拟转写成功")
   worker.join(2000);failure?.let{throw it};require(paths.toList()==listOf("/tts","/asr/chat/completions"))
   val traces=node.modelTraces.list().getJSONArray("traces")
   val verified=(0 until traces.length()).map{traces.getJSONObject(it).getString("call_id")}.map{callId->
    val trace=node.modelTraces.read(JSONObject().put("call_id",callId)).getString("data")
    String(Base64.decode(trace,Base64.NO_WRAP))
   }.filter{it.contains("\"model\":\"mock-")}
   for(path in paths)require(verified.any{it.endsWith(wire.getValue(path)+"}")})
   require(verified.none{it.contains("synthetic-emulator-key198")})
   return JSONObject().put("model_trace_matches_wire",true).put("cloud_deduplicated",true).put("no_source_node",true).put("local_origins_preserved",true).put("tts_without_node",true).put("asr_without_node",true).put("mock_http_requests",2).put("paid_api_calls",0)
  }finally{socket.close();worker.join(1000);node.prefs.edit().putString("modelCredential.qwen",oldKey).commit();while(node.modelPolicy.providers.length()>providerCount)node.modelPolicy.providers.remove(node.modelPolicy.providers.length()-1);node.route("configure",JSONObject().put("key","pipeline").put("value",originalPipeline));node.route("put",JSONObject().put("key","config/model_runtime").put("value",pause))}
 }
}
