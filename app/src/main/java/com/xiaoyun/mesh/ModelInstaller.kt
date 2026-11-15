package com.xiaoyun.mesh
import android.content.Context
import java.io.File
import java.security.MessageDigest
import org.json.JSONObject
class ModelInstaller(val context:Context){
 fun bundled():Boolean=try{val manifest=JSONObject(context.assets.open("model-manifest.json").bufferedReader().readText());val first=manifest.getJSONArray("files").getJSONObject(0).getString("path");context.assets.open(first).close();true}catch(_:Exception){false}
 fun install(){if(!bundled())return;val root=File(context.filesDir,"models").apply{mkdirs()};val manifestText=context.assets.open("model-manifest.json").bufferedReader().readText();val marker=File(root,"installed-manifest.json");val specs=JSONObject(manifestText).getJSONArray("files");if(marker.exists()&&marker.readText()==manifestText&&(0 until specs.length()).all{val s=specs.getJSONObject(it);File(root,s.getString("path")).length()==s.getLong("size")})return
 val need=(0 until specs.length()).sumOf{specs.getJSONObject(it).getLong("size")};require(root.usableSpace>need+50*1024*1024){"手机存储空间不足"};for(i in 0 until specs.length()){val spec=specs.getJSONObject(i);val target=File(root,spec.getString("path")).canonicalFile;require(target.path.startsWith(root.canonicalPath+File.separator));target.parentFile?.mkdirs();val tmp=File(target.path+".part");val digest=MessageDigest.getInstance("SHA-256");try{context.assets.open(spec.getString("path")).use{source->tmp.outputStream().use{out->val block=ByteArray(262144);while(true){val n=source.read(block);if(n<0)break;out.write(block,0,n);digest.update(block,0,n)}}};val actual=digest.digest().joinToString(""){"%02x".format(it)};require(actual.equals(spec.getString("sha256"),true)&&tmp.length()==spec.getLong("size")){"模型完整性校验失败"};java.nio.file.Files.move(tmp.toPath(),target.toPath(),java.nio.file.StandardCopyOption.REPLACE_EXISTING)}finally{tmp.delete()}};marker.writeText(manifestText)}
}
