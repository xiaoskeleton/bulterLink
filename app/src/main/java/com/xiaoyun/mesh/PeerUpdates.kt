package com.xiaoyun.mesh
import android.content.*
import android.content.pm.PackageManager
import android.net.Uri
import org.json.*
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
class PeerUpdates(val node:MeshNode){
 val file=File(node.app.cacheDir,"verified-update.apk")
 private val busy=AtomicBoolean(false)
 @Volatile private var progress=JSONObject().put("state","idle")
 private var lastPeers="";private var nextCheck=0L
 private fun sha(f:File):String{val d=MessageDigest.getInstance("SHA-256");f.inputStream().use{input->val b=ByteArray(262144);while(true){val n=input.read(b);if(n<0)break;d.update(b,0,n)}};return d.digest().joinToString(""){"%02x".format(it)}}
 val own by lazy {metadata(File(node.app.applicationInfo.sourceDir))}
 private var metaCacheKey="";private var metaCache:JSONObject?=null
 @Synchronized private fun metadata(apk:File):JSONObject{val cacheKey=apk.path+":"+apk.length()+":"+apk.lastModified();if(cacheKey==metaCacheKey&&metaCache!=null)return JSONObject(metaCache.toString());val info=node.app.packageManager.getPackageArchiveInfo(apk.path,0)?:throw Exception("安装包无效");val result=JSONObject().put("package",info.packageName).put("version",info.longVersionCode).put("name",info.versionName).put("bytes",apk.length()).put("sha256",sha(apk));metaCacheKey=cacheKey;metaCache=result;return JSONObject(result.toString())}
 init{prune();File(file.path+".part").delete()}
 private fun prune(){if(file.exists()){val version=metadata(file).optLong("version");if(version<=own.getLong("version"))file.delete()}}
 fun serve(b:JSONObject):JSONObject{prune();val apk=if(file.isFile)file else File(node.app.applicationInfo.sourceDir);val meta=if(apk==file)metadata(file)else JSONObject(own.toString());if(!b.has("offset"))return meta;require(!b.has("sha256")||b.getString("sha256")==meta.getString("sha256")){"更新源版本已改变，请重新检查"};val offset=b.getLong("offset");require(offset>=0&&offset<apk.length());val bytes=ByteArray(minOf(262144L,apk.length()-offset).toInt());java.io.RandomAccessFile(apk,"r").use{it.seek(offset);it.readFully(bytes)};return JSONObject().put("offset",offset).put("data",android.util.Base64.encodeToString(bytes,android.util.Base64.NO_WRAP))}
 fun status():JSONObject{prune();return JSONObject(progress.toString()).put("installed_version",own.getLong("version")).put("ready",file.isFile).apply{if(file.isFile)put("version",node.app.packageManager.getPackageArchiveInfo(file.path,0)?.longVersionCode?:0)}}
 fun tick(){val peers=node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<15000};val signature=peers.map{it.optString("id")+":"+it.optJSONObject("resources")?.optLong("app_version")}.sorted().joinToString();val now=System.currentTimeMillis();if(signature!=lastPeers){lastPeers=signature;nextCheck=minOf(nextCheck,now+3000)};if(peers.isEmpty()||now<nextCheck||busy.get())return;nextCheck=now+600000;node.pool.submit{try{val result=check();if(result.optBoolean("ready")){val version=result.getLong("version");val previous=node.prefs.getLong("updateInstallAttempt:$version",0);if(node.app.packageManager.canRequestPackageInstalls()&&now-previous>300000){node.prefs.edit().putLong("updateInstallAttempt:$version",now).apply();install()}}}catch(e:Exception){progress=JSONObject().put("state","error").put("error",e.message)}}}
 fun check(gateway:((JSONObject)->JSONObject)?=null):JSONObject{
  if(!busy.compareAndSet(false,true))return status().put("checking",true)
  try{
   prune()
   progress=JSONObject().put("state","checking")
   val installed=own.getLong("version")
   val candidates=ArrayList<Pair<((JSONObject)->JSONObject)?,JSONObject>>()
   if(file.isFile)candidates.add(null to metadata(file))
   var checked=0
   fun probe(fetch:(JSONObject)->JSONObject){
    val meta=runCatching{fetch(JSONObject())}.getOrNull()?:return
    if(meta.optString("package")!=node.app.packageName||meta.optLong("version")<=0)return
    checked++
    if(meta.getLong("version")>installed)candidates.add(fetch to meta)
   }
   if(gateway!=null)probe(gateway)
   for(peer in node.peers.values.filter{it.optBoolean("trusted")&&System.currentTimeMillis()-it.optLong("seenAt")<15000}){
    probe{payload->node.http(peer.getString("url")+"/resource",JSONObject().put("capability","update").put("payload",payload),node.key())}
   }
   val highest=candidates.maxOfOrNull{it.second.getLong("version")}
   if(highest==null){
    progress=JSONObject().put("state",if(checked==0)"unavailable" else "current")
    return status().put("version",installed)
   }
   var error:Exception?=null
   for((fetch,meta) in candidates.filter{it.second.getLong("version")==highest}){
    val part=File(file.path+".part")
    try{
     val size=meta.getLong("bytes")
     val expectedHash=meta.getString("sha256")
     require(size in 100000..1500000000)
     if(!file.isFile||file.length()!=size||sha(file)!=expectedHash){
      if(fetch==null)continue
      require(node.app.cacheDir.usableSpace>size+32*1024*1024)
      part.outputStream().use{out->
       var offset=0L
       while(offset<size){
        require(node.running)
        val chunk=fetch(JSONObject().put("offset",offset).put("sha256",expectedHash))
        require(chunk.getLong("offset")==offset)
        val bytes=android.util.Base64.decode(chunk.getString("data"),android.util.Base64.NO_WRAP)
        require(bytes.isNotEmpty()&&bytes.size<=262144&&offset+bytes.size<=size)
        out.write(bytes)
        offset+=bytes.size
        progress=JSONObject().put("state","downloading").put("version",highest).put("received",offset).put("bytes",size)
       }
      }
      require(sha(part)==expectedHash)
      verify(part,highest)
      java.nio.file.Files.move(part.toPath(),file.toPath(),java.nio.file.StandardCopyOption.REPLACE_EXISTING)
     }else verify(file,highest)
     progress=JSONObject().put("state","ready").put("version",highest)
     node.publish(JSONObject().put("type","alert").put("level","info").put("text","新版 "+highest+" 已下载并校验，可安装更新"))
     return meta.put("ready",true)
    }catch(e:Exception){error=e}
    finally{part.delete()}
   }
   throw error?:Exception("未能取得网内最新安装包")
  }catch(e:Exception){
   progress=JSONObject().put("state","error").put("error",e.message)
   throw e
  }finally{busy.set(false)}
 }
 fun verify(apk:File,version:Long){val pm=node.app.packageManager;val flags=PackageManager.GET_SIGNING_CERTIFICATES;val current=pm.getPackageInfo(node.app.packageName,flags);val next=pm.getPackageArchiveInfo(apk.path,flags)?:throw Exception("更新包无效");require(next.packageName==node.app.packageName&&next.longVersionCode==version&&version>current.longVersionCode)
 fun signatures(info:android.content.pm.PackageInfo)=info.signingInfo!!.apkContentsSigners.map{MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString(""){v->"%02x".format(v)}}.toSet()
 require(signatures(current)==signatures(next)){"更新签名不属于本应用"}}
 fun install():JSONObject{require(file.exists()){ "尚无已验证更新" };val pm=node.app.packageManager;val next=pm.getPackageArchiveInfo(file.path,0)?:throw Exception("更新包已损坏");verify(file,next.longVersionCode);if(!pm.canRequestPackageInstalls()){node.app.startActivity(Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+node.app.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));return JSONObject().put("permission_required",true)};node.app.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse("content://"+node.app.packageName+".updates/apk"),"application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK));return JSONObject().put("system_confirmation",true)}
}
class UpdateFileProvider:ContentProvider(){
 override fun onCreate()=true
 override fun getType(uri:Uri)="application/vnd.android.package-archive"
 override fun query(uri:Uri,projection:Array<out String>?,selection:String?,selectionArgs:Array<out String>?,sortOrder:String?)=null
 override fun insert(uri:Uri,values:ContentValues?)=throw UnsupportedOperationException()
 override fun delete(uri:Uri,selection:String?,selectionArgs:Array<out String>?)=0
 override fun update(uri:Uri,values:ContentValues?,selection:String?,selectionArgs:Array<out String>?)=0
 override fun openFile(uri:Uri,mode:String):android.os.ParcelFileDescriptor{require(uri.path=="/apk"&&mode=="r");return android.os.ParcelFileDescriptor.open(File(context!!.cacheDir,"verified-update.apk"),android.os.ParcelFileDescriptor.MODE_READ_ONLY)}
}
