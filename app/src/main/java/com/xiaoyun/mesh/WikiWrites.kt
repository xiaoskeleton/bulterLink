package com.xiaoyun.mesh
import org.json.*
import android.os.SystemClock
class WikiDeferred(val requestId:String,reason:String):Exception(reason+if(requestId.isNotBlank())"；Wiki修改已暂存，稳定后由主设备提交"else"；Wiki操作暂停")
class WikiWrites(val node:MeshNode){
 @Volatile var enabled=false
 internal var now:()->Long={SystemClock.elapsedRealtime()}
 private var signature="";private var changedAt=now()
 private val held=ThreadLocal<String?>();private val leaseAt=ThreadLocal<Long?>()
 @Volatile private var busy=false

 private fun members()=node.prefs.getStringSet("members",setOf(node.id))!!.filter{!node.membership.removed(it)}.sorted()
 private fun peers()=node.peers.values.filter{it.optBoolean("trusted")&&it.optString("id") in members()&&System.currentTimeMillis()-it.optLong("seenAt")<8000}.distinctBy{it.optString("id")}
 private fun topology(peers:List<JSONObject> = peers()):JSONObject{
  val members=members()
  val online=(peers.map{it.optString("id")}+node.id).distinct().filter{it in members}.sorted()
  val priorities=node.store.get("config/mesh")?.optJSONObject("value")?.optJSONObject("priorities")
  return JSONObject().put("members",JSONArray(members)).put("online",JSONArray(online))
   .put("priorities",JSONArray(members.map{JSONArray().put(it).put(priorities?.optInt(it)?:0)}))
 }
 private fun memory()=node.store.get("runtime/wiki-mesh-memory")?.optJSONObject("value")
 private fun same(left:JSONObject,right:JSONObject,key:String)=left.optJSONArray(key)?.toString()==right.optJSONArray(key)?.toString()
 private fun rememberedLeader(topology:JSONObject):String{
  val previous=memory()?:return ""
  val old=previous.optJSONObject("topology")?:return ""
  val leader=previous.optString("leader")
  val online=topology.getJSONArray("online")
  return if((0 until online.length()).any{online.getString(it)==leader}&&listOf("members","online","priorities").all{same(topology,old,it)})leader else ""
 }
 fun rememberedLeader()=rememberedLeader(topology())
 private fun remember(topology:JSONObject)=put("runtime/wiki-mesh-memory",JSONObject().put("leader",node.id).put("topology",topology).put("at",java.time.Instant.now().toString()))
 @Synchronized fun rememberLinked(){
  if(!enabled||!node.running||!node.cluster.isLeader()||!ready())return
  val topology=topology()
  if(topology.getJSONArray("online").length()>topology.getJSONArray("members").length()/2&&rememberedLeader(topology)!=node.id)remember(topology)
 }
 @Synchronized fun status():JSONObject{
  val peers=peers();val leader=node.cluster.status().getString("leader")
  val next=JSONArray().put(leader).put(JSONArray(members())).put(JSONArray(peers.map{it.optString("id")+"@"+it.optString("url")}.sorted())).toString()
  if(next!=signature){signature=next;changedAt=now()}
  val seconds=(node.store.get("config/wiki")?.optJSONObject("value")?.optInt("stabilizeSeconds",300)?:300).coerceIn(10,600)
  val topology=topology(peers);val restored=rememberedLeader(topology)==leader
  val remaining=if(restored)0L else maxOf(0L,seconds*1000L-(now()-changedAt));val syncing=peers.any{it.optBoolean("syncing")}
  val previous=memory()?.optJSONObject("topology")
  val online=topology.getJSONArray("online");val oldOnline=previous?.optJSONArray("online")
  val added=(0 until online.length()).any{i->oldOnline==null||(0 until oldOnline.length()).none{j->oldOnline.getString(j)==online.getString(i)}}
  if(enabled&&node.running&&!restored&&remaining==0L&&!syncing&&leader==node.id&&online.length()>topology.getJSONArray("members").length()/2&&(previous==null||!same(topology,previous,"members")||!same(topology,previous,"priorities")||added))remember(topology)
  val count=node.store.wikiWork.pending()
  return JSONObject().put("index_ready",node.store.wikiWork.ready).put("paused",remaining>0||syncing||!node.store.wikiWork.ready).put("remembered_topology",restored).put("remaining_seconds",(remaining+999)/1000).put("stabilize_seconds",seconds).put("leader",leader).put("pending",count).put("reason",if(remaining>0)"组网变化，等待稳定"else if(syncing)"等待资料同步完成"else if(!node.store.wikiWork.ready)"正在准备Wiki索引"else "")
 }
 internal fun resetStability(){signature="";changedAt=now()}
 fun ready()=!enabled||!status().optBoolean("paused")
 fun assertReady(){if(!ready())throw WikiDeferred("",status().optString("reason"))}
 private fun put(key:String,value:JSONObject)=node.route("put",JSONObject().put("key",key).put("value",value))
 private fun queue(b:JSONObject):JSONObject{
  val request=JSONObject(b.toString());for(k in listOf("status","at","receipt"))request.remove(k)
  if(request.optString("source").isBlank())request.put("source",node.id)
  val id=request.optString("id").takeIf{it.matches(Regex("[a-f0-9]{40}"))}?:java.security.MessageDigest.getInstance("SHA-256").digest(request.toString().toByteArray()).joinToString(""){"%02x".format(it)}.take(40)
  val key="wiki-write-requests/$id";node.store.get(key)?.optJSONObject("value")?.let{return it}
  require(status().optInt("pending")<64){"Wiki暂存队列已满，请稍后再试"}
  request.put("id",id).put("status","pending").put("at",java.time.Instant.now().toString());put(key,request);return request
 }
 fun guard(b:JSONObject){if(!enabled)return
  if(held.get()!=null){assertReady();require(node.cluster.isLeader()&&held.get()==signature&&now()-(leaseAt.get()?:0)<85000){"Wiki主设备或租约已变化，停止旧主设备提交"};return}
  val key=b.getString("key");val expected=node.store.get(key)?.optString("clock").orEmpty()
  val request=queue(JSONObject().put("kind","mutation").put("key",key).put("value",b.opt("value")).put("options",b).put("expected",expected))
  throw WikiDeferred(request.getString("id"),status().optString("reason").ifBlank{"Wiki仅由主设备提交"})
 }
 fun write(b:JSONObject):JSONObject{
  if(node.wikiGit.legacyEnabled())return node.wikiGit.write(b)
  if(!enabled||held.get()!=null)return node.route("file.write.local",b)
  val key="wiki/"+node.wikiStorage.canonical(b.getString("path"));val expected=if(b.has("expected_clock"))b.getString("expected_clock")else node.store.get(key)?.optString("clock").orEmpty()
  return submit(JSONObject().put("kind","file").put("body",b).put("expected",expected))
 }
 private fun pending(r:JSONObject,reason:String)=JSONObject().put("queued",true).put("committed",false).put("request_id",r.getString("id")).put("reason",reason)
 fun submit(b:JSONObject):JSONObject{
  val request=queue(b);val s=status();if(s.optBoolean("paused"))return pending(request,s.getString("reason"))
  if(s.getString("leader")!=node.id){val peer=peers().firstOrNull{it.optString("id")==s.getString("leader")}?:return pending(request,"等待主设备接收")
   return try{val result=node.http(peer.getString("url")+"/command",JSONObject().put("operation","wiki.write.request").put("data",request),node.key());result.optJSONArray("_wiki_ops")?.let{node.merge(it)};result.remove("_wiki_ops");result}catch(_:Exception){pending(request,"等待主设备接收")}
  };return try{commit(request)}catch(e:Exception){if(Regex("多数|租约|主设备|组网").containsMatchIn(e.message.orEmpty()))pending(request,e.message.orEmpty())else throw e}
 }
 fun receive(b:JSONObject):JSONObject{require(!node.wikiGit.legacyEnabled()){"家庭 Wiki 已切换 Git，请更新终端后提交"};require(b.optString("source") in members()&&b.optString("kind") in listOf("file","mutation")&&(b.optString("kind")!="mutation"||b.optString("key").startsWith("wiki/")));return submit(b)}
 @Synchronized private fun commit(request:JSONObject):JSONObject{
  val key="wiki-write-requests/"+request.getString("id");val latest=node.store.get(key)?.optJSONObject("value")?:request
  if(latest.optString("status")=="done")return latest.getJSONObject("receipt")
  if(latest.optString("status")=="needs_review")return JSONObject().put("error",latest.optString("error"))
  assertReady();if(!node.cluster.isLeader())return pending(request,"等待主设备接收")
  return node.leases.withLease("wiki-single-writer"){
   assertReady();require(node.cluster.isLeader());held.set(signature);leaseAt.set(now())
   try{val file=request.optString("kind")=="file";val target=if(file)"wiki/"+node.wikiStorage.canonical(request.getJSONObject("body").getString("path"))else request.getString("key")
    require((node.store.get(target)?.optString("clock").orEmpty())==request.getString("expected")){"资料已更新；暂存修改保留待复核，未覆盖新版本"}
    val seq=node.store.db.rawQuery("SELECT COALESCE(MAX(seq),0) FROM ops",null).use{it.moveToFirst();it.getLong(0)}
    val result=if(file)node.route("file.write.local",JSONObject(request.getJSONObject("body").toString()).put("expected_clock",request.getString("expected")))else node.route("put",JSONObject(request.optJSONObject("options")?.toString()?:"{}").put("key",request.getString("key")).put("value",request.opt("value")).put("base_clock",request.getString("expected")))
    val receipt=JSONObject(result.toString()).put("committed",true).put("request_id",request.getString("id"));put(key,JSONObject().put("id",request.getString("id")).put("source",request.getString("source")).put("status","done").put("receipt",receipt).put("at",java.time.Instant.now().toString()));rememberLinked();receipt.put("_wiki_ops",node.store.page(seq,128).getJSONArray("ops"))
   }catch(e:Exception){if(e !is WikiDeferred)put(key,JSONObject(request.toString()).put("status","needs_review").put("error",e.message));throw e}finally{held.remove();leaseAt.remove()}
  }
 }
 @Synchronized fun maintenance(work:()->Unit){if(!enabled){work();return};if(!ready()||!node.cluster.isLeader())return
  node.leases.withLease("wiki-single-writer"){assertReady();require(node.cluster.isLeader());held.set(signature);leaseAt.set(now());try{work()}finally{held.remove();leaseAt.remove()}}
 }
 fun tick(){status();if(busy||!enabled||!ready()||!node.cluster.isLeader()||node.store.get("config/model_runtime")?.optJSONObject("value")?.optBoolean("paused")==true)return;busy=true
  try{if(!node.prefs.getBoolean("wikiBootstrapped",false))maintenance{WikiBootstrap(node).install()};val rows=ArrayList<JSONObject>();node.store.db.rawQuery("SELECT kv.json FROM wiki_work_index i JOIN kv ON kv.k=i.k WHERE i.kind='write' AND i.status='pending' AND kv.deleted=0 ORDER BY i.clock LIMIT 4",null).use{while(it.moveToNext())rows.add(JSONObject(it.getString(0)).getJSONObject("value"))};for(r in rows)runCatching{if(node.wikiGit.legacyEnabled())put("wiki-write-requests/"+r.getString("id"),JSONObject(r.toString()).put("status","needs_review").put("error","旧版修改已保留，请从当前 Git 版本复核"))else commit(r)}}finally{busy=false}
 }
}
