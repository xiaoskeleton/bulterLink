package com.xiaoyun.mesh

import android.util.Base64
import org.eclipse.jgit.api.Git
import org.eclipse.jgit.api.ResetCommand
import org.eclipse.jgit.lib.*
import org.eclipse.jgit.dircache.DirCache
import org.eclipse.jgit.dircache.DirCacheEntry
import org.eclipse.jgit.revwalk.filter.RevFilter
import org.eclipse.jgit.merge.MergeStrategy
import org.eclipse.jgit.merge.ResolveMerger
import org.eclipse.jgit.revwalk.RevWalk
import org.eclipse.jgit.transport.*
import org.eclipse.jgit.treewalk.TreeWalk
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Date
import java.util.TimeZone

internal class WikiPageChanged(message:String):IllegalStateException(message)

/** Git bundles run over the existing authenticated mesh transport. */
internal class WikiGit(private val node:MeshNode) {
 private val root=File(node.app.filesDir,"wiki-git")
 private var git:Git?=null
 private val repo get()=checkNotNull(git).repository
 private val work="refs/heads/mesh-work"
 private val main="refs/heads/household"
 private val maxBundle=4*1024*1024
 private var index:Pair<String,Map<String,String>>?=null
 private var conflicts=JSONArray()
 @Volatile private var lastSync=0L
 @Volatile private var busy=false
 private val validOid=Regex("[a-f0-9]{40}")
 fun enabled()=node.store.get("config/wiki")?.optJSONObject("value")?.optBoolean("gitEnabled",true)!=false
 fun legacyEnabled()=node.store.get("config/wiki")?.optJSONObject("value")?.optBoolean("gitEnabled")==true
 fun hasContent()=File(root,".git").isDirectory||
  node.wikiStorage.legacyList(JSONObject().put("limit",1)).getJSONArray("files").length()>0
 private fun validName(name:String)=name.endsWith(".md")&&name.toByteArray().size<720&&!name.startsWith("raw/")&&!name.startsWith("archive-input/")&&name.split('/').all{s->s.isNotEmpty()&&!s.startsWith('.')&&s.none{it in "\\:<>|\"*?"||it.code<32}}
 private fun ref(name:String)=repo.resolve(name)?.name().orEmpty()
 private fun update(name:String,value:String){
  val command=repo.updateRef(name)
  command.setNewObjectId(ObjectId.fromString(value))
  command.isForceUpdate=true
  require(command.update() in listOf(RefUpdate.Result.NEW,RefUpdate.Result.FAST_FORWARD,RefUpdate.Result.FORCED,RefUpdate.Result.NO_CHANGE)){"无法更新 Wiki Git 引用"}
 }
 private fun commit(tree:ObjectId,parents:List<String>,message:String,fixed:Boolean=false):String{
  val identity=PersonIdent("Xiaoyun Wiki","wiki@xiaoyun.local",if(fixed)Date(946684800000L)else Date(),TimeZone.getTimeZone("UTC"))
  val builder=CommitBuilder().apply{
   setTreeId(tree);setParentIds(parents.map{ObjectId.fromString(it)});author=identity;committer=identity;this.message=message+"\n"
  }
  return repo.newObjectInserter().use{val id=it.insert(builder);it.flush();id.name()}
 }
 @Synchronized private fun init(){
  if(git!=null)return
  root.mkdirs()
  val opened=if(File(root,".git").isDirectory)Git.open(root)else Git.init().setDirectory(root).call()
  git=opened
  try{
   if(ref(work).isEmpty()){
    val tree=repo.newObjectInserter().use{val id=it.insert(TreeFormatter());it.flush();id}
    val base=commit(tree,emptyList(),"Xiaoyun Wiki root v1",true)
    update(work,base);update(main,base);repo.updateRef(Constants.HEAD).link(work)
   }
   val marker=File(repo.directory,"xiaoyun-migrated")
   if(!marker.exists()){
    val names=node.wikiStorage.legacyList(JSONObject().put("limit",5000)).getJSONArray("files")
    for(i in 0 until names.length()){
     val path=names.getString(i)
     if(!validName(path))continue
     val text=node.store.get("wiki/"+path)?.opt("value") as? String ?: continue
     writeWorking(path,text)
    }
    commitWorking("Import existing household Wiki",true)
    marker.writeText("1\n")
   }
  }catch(e:Exception){git=null;opened.close();throw e}
 }
 private fun writeWorking(name:String,text:String){
  require(validName(name)){"无效的 Wiki 文档路径"}
  val file=File(root,name).canonicalFile
  require(file.path.startsWith(root.canonicalPath+File.separator))
  file.parentFile?.mkdirs()
  file.writeText(text)
  checkNotNull(git).add().addFilepattern(name).call()
 }
 private fun commitWorking(message:String,fixed:Boolean=false):String{
  val current=ref(work)
  val tree=repo.newObjectInserter().use{val id=repo.readDirCache().writeTree(it);it.flush();id}
  if(ref(current+"^{tree}")==tree.name())return current
  val next=commit(tree,listOf(current),message,fixed)
  update(work,next);index=null;return next
 }
 private fun tree(commit:String):Map<String,String>{
  index?.takeIf{it.first==commit}?.let{return it.second}
  val files=sortedMapOf<String,String>()
  TreeWalk(repo).use{walk->
   walk.addTree(ObjectId.fromString(ref(commit+"^{tree}")));walk.isRecursive=true
   while(walk.next()){
    require(walk.getFileMode(0)==FileMode.REGULAR_FILE&&validName(walk.pathString)){"Git 仓库包含非普通 Wiki 文档"}
    files[walk.pathString]=walk.getObjectId(0).name()
   }
  }
  index=commit to files;return files
 }
 @Synchronized fun read(b:JSONObject):JSONObject{
  init()
  val name=node.wikiStorage.canonical(b.getString("path"));require(validName(name)){"无效的 Wiki 文档路径"}
  val hash=tree(ref(work))[name]
  val raw=hash?.let{repo.open(ObjectId.fromString(it),Constants.OBJ_BLOB).getBytes(240004).toString(Charsets.UTF_8)}.orEmpty()
  return JSONObject().put("path",name).put("exists",hash!=null).put("text",raw.take(60000)).put("clock",hash.orEmpty()).put("truncated",raw.length>60000)
 }
 @Synchronized fun list(b:JSONObject):JSONObject{
  init()
  val prefix=b.optString("prefix").let{if(it.isEmpty())it else node.wikiStorage.canonical(it)}
  val limit=b.optInt("limit",1000).coerceIn(1,5000);val after=b.optString("after")
  val files=tree(ref(work)).keys.filter{it.startsWith(prefix)&&it>after}.take(limit+1)
  return JSONObject().put("files",JSONArray(files.take(limit))).put("prefix",prefix).put("has_more",files.size>limit).put("next_after",files.take(limit).lastOrNull().orEmpty())
 }
 @Synchronized fun write(b:JSONObject):JSONObject{
  val old=read(b)
  require(node.meshKernel.wiki("managed",JSONArray().put(old.getString("path")).toString())!="true"){"请通过 Wiki 维护接口编辑补充资料"}
  if(b.has("expected_clock"))require(b.getString("expected_clock")==old.optString("clock")){"资料已更新，不能覆盖新版本"}
  val text=b.getString("text");require(text.length<=60000){"Wiki 正文超过限制"}
  if(!old.optBoolean("exists")||text!=old.optString("text")){writeWorking(old.getString("path"),text);commitWorking("Update "+old.getString("path"))}
  return JSONObject().put("path",old.getString("path")).put("clock",tree(ref(work))[old.getString("path")]).put("committed",true).put("local_commit",ref(work)).put("queued_for_merge",ref(work)!=ref(main))
 }
 @Synchronized fun commitPages(updates:JSONArray,indexes:JSONObject,removed:List<String> = emptyList()):JSONObject{
  init()
  val head=ref(work)
  val files=tree(head).toMutableMap()
  val pages=linkedMapOf<String,String>()
  val names=JSONArray()
  for(i in 0 until updates.length()){
   val row=updates.getJSONObject(i)
   val name=row.getString("path")
   require(validName(name)){"无效的 Wiki 文档路径"}
   names.put(name)
   val text=row.getString("text")
   val doc=read(JSONObject().put("path",name))
   if(doc.getString("text")==text)continue
   if(doc.getString("clock")!=row.getString("expected_clock")||doc.optBoolean("truncated"))throw WikiPageChanged("页面已更新，请先重新查看：$name")
   pages[name]=text
  }
  for(name in indexes.keys()){
   val doc=read(JSONObject().put("path",name))
   val old=doc.getString("text")
   val merged=org.json.JSONTokener(node.meshKernel.wiki("mergeIndex",JSONArray().put(old).put(indexes.getString(name)).toString())).nextValue() as String
   if(!doc.optBoolean("truncated")&&old!=merged)pages[name]=merged
  }
  for(name in removed)files.remove(name)
  if(pages.isNotEmpty()||removed.isNotEmpty()){
   val tree=repo.newObjectInserter().use{insert->
    for((name,text)in pages)files[name]=insert.insert(Constants.OBJ_BLOB,text.toByteArray()).name()
    val cache=DirCache.newInCore()
    val builder=cache.builder()
    for((name,hash)in files)builder.add(DirCacheEntry(name).apply{fileMode=FileMode.REGULAR_FILE;setObjectId(ObjectId.fromString(hash))})
    builder.finish()
    val id=cache.writeTree(insert)
    insert.flush()
    id
   }
   checkout(commit(tree,listOf(head),"Maintain household Wiki"))
  }
  return JSONObject().put("committed",true).put("local_commit",ref(work)).put("files",names).put("removed",JSONArray(removed))
 }
 @Synchronized fun revision()=if(git==null)"" else ref(work)
 private fun heads()=JSONObject().put("work",ref(work)).put("main",ref(main))
 @Synchronized fun bundle(b:JSONObject):JSONObject{
  init();val heads=heads();val response=JSONObject().put("heads",heads)
  val branches=linkedMapOf("work" to work,"main" to main).filter{(name,_)->b.optString(name)!=heads.getString(name)}
  if(branches.isEmpty())return response
  val writer=BundleWriter(repo)
  for(branch in branches.values)writer.include(branch,ObjectId.fromString(ref(branch)))
  RevWalk(repo).use{walk->
   // A requested base is useful only when every advertised tip contains it.
   for(name in listOf("work","main")){
    val value=b.optString(name)
    if(validOid.matches(value)&&ref(value)==value){
     val old=walk.parseCommit(ObjectId.fromString(value))
     if(branches.values.all{walk.isMergedInto(old,walk.parseCommit(ObjectId.fromString(ref(it))))})writer.assume(old)
    }
   }
   val bytes=ByteArrayOutputStream();writer.writeBundle(NullProgressMonitor.INSTANCE,bytes)
   require(bytes.size()<=maxBundle){"Wiki Git 同步包超过预算"}
   return response.put("bundle",Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP))
  }
 }
 private fun peerRef(id:String,name:String):String{
  require(Regex("[A-Za-z0-9_-]{1,100}").matches(id))
  return "refs/remotes/mesh/$id/$name"
 }
 @Synchronized internal fun ingest(id:String,b:JSONObject){
  if(!b.has("bundle"))return
  val bytes=Base64.decode(b.getString("bundle"),Base64.DEFAULT);require(bytes.size in 1..maxBundle)
  val file=File.createTempFile("mesh-",".bundle",repo.directory)
  try{
   file.writeBytes(bytes)
   Transport.open(repo,URIish(file.absolutePath)).use{transport->
    val refs=transport.openFetch().use{connection->connection.refsMap.toMap()}
    val announced=b.getJSONObject("heads")
    val mapped=listOf("work" to work,"main" to main).filter{(name,branch)->refs[branch]?.objectId?.name()==announced.optString(name)}.map{(name,branch)->RefSpec("+$branch:"+peerRef(id,name))}
    require(mapped.isNotEmpty()){"Wiki Git 同步包缺少匹配引用"}
    transport.fetch(NullProgressMonitor.INSTANCE,mapped)
   }
  }finally{file.delete()}
 }
 @Synchronized fun inspect(argv:JSONArray):JSONObject{
  init()
  val cmd=argv.optString(0)
  if(cmd=="show"&&argv.length()==3){
   val revision=argv.getString(1);val name=argv.getString(2)
   require(validOid.matches(revision)&&validName(name))
   val hash=tree(revision)[name]
   val text=hash?.let{repo.open(ObjectId.fromString(it),Constants.OBJ_BLOB).getBytes(240004).toString(Charsets.UTF_8)}.orEmpty()
   return JSONObject().put("exists",hash!=null).put("text",text.take(12000)).put("truncated",text.length>12000)
  }
  if(cmd=="status"&&argv.length()==1)return status()
  if(cmd=="log"&&argv.length()==1){
   val text=checkNotNull(git).log().setMaxCount(20).call().joinToString("\n"){it.name.take(8)+" "+it.shortMessage}
   return JSONObject().put("text",text)
  }
  if(cmd=="diff"&&argv.length() in 1..2){
   val base=argv.optString(1,ref(main));require(validOid.matches(base))
   val old=tree(base);val current=tree(ref(work));val files=JSONArray()
   for(name in (old.keys+current.keys).sorted())if(old[name]!=current[name])files.put(JSONObject().put("path",name).put("before",old[name]).put("after",current[name]))
   return JSONObject().put("files",files)
  }
  throw IllegalArgumentException("Git 命令支持 status、log、diff")
 }
 private fun contains(left:String,right:String)=RevWalk(repo).use{walk->walk.isMergedInto(walk.parseCommit(ObjectId.fromString(right)),walk.parseCommit(ObjectId.fromString(left)))}
 private fun combine(left:String,right:String,id:String):String{
  if(right.isEmpty()||left==right||contains(left,right))return left
  if(contains(right,left)){tree(right);return right}
  val merger=MergeStrategy.RESOLVE.newMerger(repo,true) as ResolveMerger
  if(!merger.merge(ObjectId.fromString(left),ObjectId.fromString(right))){
   val plan=conflictPlan(left,right);conflicts.put(JSONObject().put("device",id).put("ours",left).put("theirs",right).put("base",plan.base).put("paths",JSONArray(plan.paths)))
   return left
  }
  return commit(merger.resultTreeId,listOf(left,right),"Merge household Wiki")
 }
 private data class ConflictPlan(val base:String,val paths:List<String>,val merged:MutableMap<String,String>)
 private fun conflictPlan(ours:String,theirs:String):ConflictPlan{
  val base=RevWalk(repo).use{walk->
   walk.revFilter=RevFilter.MERGE_BASE
   walk.markStart(walk.parseCommit(ObjectId.fromString(ours)))
   walk.markStart(walk.parseCommit(ObjectId.fromString(theirs)))
   requireNotNull(walk.next()).name()
  }
  val old=tree(base);val a=tree(ours);val b=tree(theirs)
  val merged=HashMap<String,String>();val paths=ArrayList<String>()
  for(name in (old.keys+a.keys+b.keys).sorted()){
   val original=old[name];val left=a[name];val right=b[name]
   val hash=when{
    left==right||right==original->left
    left==original->right
    else->{paths.add(name);null}
   }
   if(hash!=null)merged[name]=hash
  }
  return ConflictPlan(base,paths,merged)
 }
 @Synchronized fun resolve(b:JSONObject):JSONObject{
  require(node.running&&node.cluster.isLeader()&&node.wikiWrites.ready()){"请等待稳定的主设备"}
  val ours=b.getString("ours");val theirs=b.getString("theirs")
  require(validOid.matches(ours)&&validOid.matches(theirs)&&(0 until conflicts.length()).any{i->val c=conflicts.getJSONObject(i);c.optString("ours")==ours&&c.optString("theirs")==theirs}){"冲突状态已更新，请重新查询"}
  val pages=b.getJSONArray("pages");require(pages.length()<=80)
  return node.leases.withLease("wiki-git-publish"){
   require(node.cluster.isLeader()&&node.wikiWrites.ready()&&ref(main)==ours){"家庭主分支已变化，请重新查询冲突"}
   val plan=conflictPlan(ours,theirs)
   val resolutions=(0 until pages.length()).associate{i->val page=pages.getJSONObject(i);page.getString("path") to page}
   require(plan.paths.size==pages.length()&&plan.paths.all{resolutions.containsKey(it)}){"请一次确认每个冲突页面的最终内容"}
   val tree=repo.newObjectInserter().use{insert->
    for(name in plan.paths){
     val page=resolutions.getValue(name)
     if(page.optBoolean("deleted"))continue
     val text=page.getString("text");require(text.length<=60000){"冲突页面正文无效"}
     plan.merged[name]=insert.insert(Constants.OBJ_BLOB,text.toByteArray()).name()
    }
    val cache=DirCache.newInCore();val builder=cache.builder()
    for((name,hash)in plan.merged)builder.add(DirCacheEntry(name).apply{fileMode=FileMode.REGULAR_FILE;setObjectId(ObjectId.fromString(hash))})
    builder.finish();val tree=cache.writeTree(insert);insert.flush();tree
   }
   val next=commit(tree,listOf(ours,theirs),"Resolve household Wiki conflict")
   tree(next);update(main,next);checkout(combine(ref(work),next,node.id))
   conflicts=JSONArray((0 until conflicts.length()).map{conflicts.getJSONObject(it)}.filter{it.optString("ours")!=ours||it.optString("theirs")!=theirs})
   JSONObject().put("committed",true).put("main",next)
  }
 }
 private fun checkout(next:String){
  if(ref(work)==next)return
  tree(next)
  val client=checkNotNull(git)
  require(client.status().call().isClean){"Wiki 工作区有未提交的编辑"}
  client.reset().setMode(ResetCommand.ResetType.HARD).setRef(next).call()
  index=null
 }
 fun tick(){
  val now=android.os.SystemClock.elapsedRealtime()
  if(!enabled()||!node.running||busy||now-lastSync<10000)return
  lastSync=now;busy=true
  node.pool.submit{
   try{
    val peers=node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<8000&&it.optJSONObject("resources")?.optInt("wiki_git")==1}.distinctBy{it.optString("id")}
    if(!hasContent()&&peers.none {
     val status=it.optJSONObject("resources")?.optJSONObject("wiki_git_status")
     !status?.optString("work").isNullOrBlank()||!status?.optJSONObject("heads")?.optString("work").isNullOrBlank()
    })return@submit
    init()
    for(peer in peers)runCatching{
     val id=peer.getString("id")
     val have=synchronized(this){JSONObject().put("work",ref(peerRef(id,"work"))).put("main",ref(peerRef(id,"main")))}
     val response=node.http(peer.getString("url")+"/resource",JSONObject().put("capability","wiki.git.bundle").put("payload",have),node.key())
     if(node.running)ingest(id,response)
    }
    synchronized(this){
     if(!node.running)return@synchronized
     conflicts=JSONArray()
     val leader=node.cluster.status().getString("leader")
     if(leader!=node.id){
      if(peers.any{it.optString("id")==leader}){
       val incoming=ref(peerRef(leader,"main"));val local=ref(main)
       if(incoming.isNotEmpty()&&incoming!=local&&contains(incoming,local)){tree(incoming);update(main,incoming)}
       checkout(combine(ref(work),incoming,leader))
      }
      return@synchronized
     }
     if(!node.wikiWrites.ready())return@synchronized
     val other=peers.flatMap{peer->val id=peer.getString("id");listOf(id to ref(peerRef(id,"main")),id to ref(peerRef(id,"work")))}.filter{it.second.isNotEmpty()}
     if(ref(main)==ref(work)&&other.all{contains(ref(main),it.second)})return@synchronized
     node.leases.withLease("wiki-git-publish"){
      if(node.cluster.isLeader()&&node.wikiWrites.ready()){
       var next=combine(ref(main),ref(work),node.id)
       for((id,head)in other)next=combine(next,head,id)
       tree(next);update(main,next);checkout(combine(ref(work),next,node.id))
      }
     }
    }
   }catch(e:Exception){node.record("wiki_git_error",JSONObject().put("error",e.message))}finally{busy=false}
  }
 }
 @Synchronized fun status()=JSONObject().put("enabled",enabled()).put("heads",if(git!=null)heads() else JSONObject()).put("conflicts",conflicts)
}
