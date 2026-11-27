package com.xiaoyun.mesh
import org.json.*
import java.io.File
import java.nio.*
import java.time.Instant
import android.util.Base64
import com.k2fsa.sherpa.onnx.WaveReader

/** Member-owned media. Metadata syncs; original files stay on their recorded owner. */
class MemberAssets(val node:MeshNode){
 private val references=object:android.util.LruCache<String,JSONObject>(8*1024*1024){override fun sizeOf(key:String,value:JSONObject)=value.toString().length*2}
 fun clearReferences(){references.evictAll()}
 @Synchronized fun reference(id:String,includeLast:Boolean=false):JSONObject{member(id);val last=if(includeLast)node.store.get("person-appearance/last/$id")?.optJSONObject("value")else null;val primary=node.store.get("people/$id/appearance")?.takeUnless{it.optBoolean("deleted")};val primaryValue=primary?.optJSONObject("value");val data=node.store.prefix("people/$id/media/",64);val rows=data.keys().asSequence().mapNotNull{k->data.optJSONObject(k)?.takeIf{it.optString("type").startsWith("image/")&&it.optBoolean("enabled",true)&&(node.personAppearance.supplementsEnabled||!isSupplemental(it))&&(it.optString("portrait_role")!="body"||it.optString("id")==primaryValue?.optString("media_id"))}?.let{it to node.store.get(k)?.optString("clock")}}.sortedWith(compareByDescending<Pair<JSONObject,String?>>{it.first.optString("id")==primaryValue?.optString("media_id")?.ifBlank{primaryValue.optString("id")}}.thenBy{it.first.optString("id")}).take(5).toList();val key=id+":"+(primary?.optString("clock")?:"")+":"+(last?.optLong("at")?:0)+":"+rows.joinToString("|"){it.first.optString("id")+":"+it.second};references.get(key)?.let{return JSONObject(it.toString())};val photos=ArrayList<String>();val ids=JSONArray();for((meta,_)in rows)runCatching{val owner=meta.optString("asset_owner_id");if(owner.isNotBlank()&&owner!=node.id&&!node.memberReplicas.has(JSONObject().put("memberId",id).put("kind","media").put("id",meta.getString("id")))&&!node.peers.values.any{it.optBoolean("trusted")&&it.optString("id")==owner&&System.currentTimeMillis()-it.optLong("seenAt")<8000})throw Exception("来源终端离线");val asset=thumbnail(JSONObject().put("memberId",id).put("kind","media").put("id",meta.getString("id")));if(asset.optString("data").isNotBlank()){photos.add(asset.getString("data"));ids.put(meta.getString("id"))}};if(photos.isEmpty()&&primaryValue?.optString("data")?.isNotBlank()==true){photos.add(primaryValue.getString("data"));ids.put(primaryValue.optString("media_id",primaryValue.optString("id","legacy-primary")))};val formal=photos.size;val image=last?.optString("jpeg").orEmpty();if(image.isNotBlank())photos.add(image);val result=ReferenceSheet.combine(photos).put("photo_ids",ids).put("partial",formal<rows.size);val indexes=result.optJSONArray("indices");if(image.isNotBlank()&&indexes!=null)for(i in 0 until indexes.length())if(indexes.optInt(i)==formal)result.put("last_seen_cell",i+1).put("last_seen_at",last?.optLong("at")).put("last_seen_clothing",last?.optString("clothing"));if(!result.optBoolean("partial"))references.put(key,result);return JSONObject(result.toString())}
 fun portrait(id:String,localOnly:Boolean=false):JSONObject{
  member(id)
  val primary=node.store.get("people/$id/appearance")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")
  val selected=primary?.optString("media_id").orEmpty().ifBlank{primary?.optString("id").orEmpty()}
  if(selected.isNotBlank())runCatching{thumbnail(JSONObject().put("memberId",id).put("id",selected).put("localOnly",localOnly))}.getOrNull()?.let{return it}
  val legacy=primary?.optString("data").orEmpty()
  if(legacy.isNotBlank())return JSONObject().put("type","image/jpeg").put("data",legacy)
  if(localOnly&&selected.isNotBlank())throw IllegalStateException("头像原图尚未同步")
  val media=node.store.prefix("people/$id/media/",64)
  for(key in media.keys()){
   val row=media.optJSONObject(key)?:continue
   if(row.optString("type")!="image/jpeg"||!row.optBoolean("enabled",true))continue
   runCatching{thumbnail(JSONObject().put("memberId",id).put("id",row.getString("id")).put("localOnly",localOnly))}.getOrNull()?.let{return it}
  }
  throw IllegalStateException("尚无可用头像照片")
 }
 private val previewBusy=java.util.concurrent.atomic.AtomicBoolean(false)
 @Volatile private var previewRequested=false
 fun stopPlayback():JSONObject{previewRequested=false;return JSONObject().put("stopped",true)}
 fun member(id:String):JSONObject{require(id.matches(Regex("[A-Za-z0-9_-]{1,80}")));val op=node.store.get("people/$id/profile");require(op!=null&&!op.optBoolean("deleted")){"成员不存在"};return op.getJSONObject("value")}
 fun root(id:String):File{member(id);return File(node.app.filesDir,"members/$id").apply{mkdirs()}}
 fun file(id:String,category:String,name:String):File{require(category in listOf("voiceprints","images"));require(name.matches(Regex("[A-Za-z0-9_.-]{1,140}")));val base=File(root(id),category).apply{mkdirs()};return File(base,name).canonicalFile.also{require(it.path.startsWith(base.canonicalPath+File.separator))}}
 fun voiceId(sample:JSONObject):String=sample.optString("sample_id").ifBlank{"vp-"+java.security.MessageDigest.getInstance("SHA-256").digest((sample.optJSONArray("embedding").toString()+sample.optString("recorded_at")+sample.optString("model")).toByteArray()).joinToString(""){"%02x".format(it)}.take(32)}
 fun saveVoice(id:String,sample:JSONObject,samples:FloatArray){val sid=voiceId(sample);sample.put("sample_id",sid);val name="$sid.wav";WaveIO.write(file(id,"voiceprints",name),samples,16000);sample.put("audio_file",name).put("audio_owner_id",node.id).put("duration_ms",samples.size*1000L/16000)}
 private fun voiceProfile(id:String):JSONObject=node.voiceSamples.profile(id)
 private fun putVoices(id:String,value:JSONObject){val samples=value.getJSONArray("samples");for(i in 0 until samples.length())node.voiceSamples.save(id,samples.getJSONObject(i))}
 private fun queueRemoval(id:String,sid:String,kind:String,value:JSONObject){val owner=value.optString(if(kind=="voice")"audio_owner_id"else"asset_owner_id");val filename=value.optString(if(kind=="voice")"audio_file"else"file");if(owner.isBlank()||filename.isBlank())return;val removal=JSONObject().put("member_id",id).put("id",sid).put("kind",kind).put("owner",owner).put("file",filename).put("removed_at",Instant.now().toString());node.route("put",JSONObject().put("key","people/$id/asset-removals/$sid").put("value",removal));cleanup(removal)}
 fun cleanup(value:JSONObject){if(value.optString("owner")!=node.id)return;val id=value.getString("member_id");val sid=value.getString("id");if(value.getString("kind")=="voice"){val samples=voiceProfile(id).optJSONArray("samples")?:JSONArray();if((0 until samples.length()).any{voiceId(samples.getJSONObject(it))==sid})return}else{val current=node.store.get("people/$id/media/$sid");if(current!=null&&!current.optBoolean("deleted"))return};file(id,if(value.getString("kind")=="voice")"voiceprints"else"images",value.getString("file")).delete()}
 fun cleanupPending(){val all=node.store.prefix("people/%/asset-removals/");for(k in all.keys())runCatching{cleanup(all.getJSONObject(k))}}
 private fun sourceAudio(name:String):File{require(name.length in 1..280&&name.split('/').size in 1..2&&name.split('/').all{it.matches(Regex("[A-Za-z0-9_.-]+"))&&it !in listOf(".","..")} );val base=File(node.app.filesDir,"audio");val f=File(base,name).canonicalFile;require(f.path.startsWith(base.canonicalPath+File.separator));return if(f.isFile)f else File(f.path+".processed")}
 private fun recoverVoice(id:String,sample:JSONObject,index:Int,events:List<JSONObject>):Boolean{
  if(sample.has("audio_file")||sample.isNull("recorded_at"))return false
  val at=runCatching{Instant.parse(sample.getString("recorded_at")).toEpochMilli()}.getOrNull()?:return false
  val receipt=events.firstOrNull{it.optString("kind")=="voiceprint_enrolled"&&it.optString("member_id")==id&&it.optInt("sample_count")==index+1&&kotlin.math.abs(runCatching{Instant.parse(it.getString("timestamp")).toEpochMilli()}.getOrDefault(0)-at)<1500}?:return false
  val stamp=Instant.parse(receipt.getString("timestamp")).toEpochMilli()
  val capture=events.filter{it.optString("kind") in listOf("transcript","voice_test_segment")&&it.optJSONObject("speaker")?.optString("member_id")==id&&runCatching{Instant.parse(it.getString("timestamp")).toEpochMilli()}.getOrDefault(0) in stamp..stamp+10000}.minByOrNull{it.optString("timestamp")}?:return false
  val raw=runCatching{sourceAudio(capture.getString("source_audio"))}.getOrNull()?:return false
  if(!raw.isFile||raw.length() !in 32000..1000000)return false
  val bytes=raw.readBytes();val b=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);saveVoice(id,sample,FloatArray(bytes.size/2){b.short/32768f});sample.put("audio_origin","关联已有录入事件与原始录音");return true
 }
 private val recoveryAttempts=java.util.concurrent.ConcurrentHashMap<String,Long>()
 private fun normalizeVoices(id:String):JSONObject=synchronized(node.speakers){
  val profile=voiceProfile(id);val samples=profile.optJSONArray("samples")?:JSONArray();var changed=false
  for(i in 0 until samples.length()){val sample=samples.getJSONObject(i);if(!sample.has("sample_id")){sample.put("sample_id",voiceId(sample));changed=true}}
  if(changed)putVoices(id,profile)
  val now=System.currentTimeMillis()
  if((0 until samples.length()).any{!samples.getJSONObject(it).has("audio_file")&&!samples.getJSONObject(it).isNull("recorded_at")}&&now-(recoveryAttempts[id]?:0L)>300000){
   recoveryAttempts[id]=now;node.pool.submit{runCatching{
    val all=node.store.prefix("events/");val events=all.keys().asSequence().mapNotNull{all.optJSONObject(it)}.filter{it.optString("kind") in listOf("voiceprint_enrolled","transcript","voice_test_segment")}.toList()
    for(i in 0 until samples.length()){val sample=JSONObject(samples.getJSONObject(i).toString());if(recoverVoice(id,sample,i,events))synchronized(node.speakers){val current=voiceProfile(id).getJSONArray("samples");val live=(0 until current.length()).map{current.getJSONObject(it)}.firstOrNull{voiceId(it)==voiceId(sample)};if(live!=null&&!live.has("audio_file")){for(key in listOf("audio_file","audio_owner_id","duration_ms","audio_origin"))if(sample.has(key))live.put(key,sample.get(key));node.voiceSamples.save(id,live)}}}
   }}
  };profile
 }
 fun summary():JSONObject{val out=JSONObject();val people=node.store.prefix("people/%/profile");for(k in people.keys()){val id=people.getJSONObject(k).optString("id").ifBlank{k.split('/')[1]};val media=node.store.prefix("people/$id/media/");var photos=0;var videos=0;for(key in media.keys()){val item=media.getJSONObject(key);if(item.optString("type")=="video/mp4")videos++ else if(item.optString("portrait_role")!="avatar"&&!isSupplemental(item))photos++};out.put(id,JSONObject().put("voices",voiceProfile(id).optJSONArray("samples")?.length()?:0).put("photos",photos).put("videos",videos))};return JSONObject().put("members",out)}

 fun saveMedia(id:String,value:JSONObject,contentSha256:String?=null,portraitVerified:Boolean?=null,portraitView:String="",supplemental:Boolean=false,portraitRole:String="",avatarMediaId:String="",originalFrame:Boolean=false):JSONObject{member(id);val type=value.getString("type");require(type in listOf("image/jpeg","video/mp4"));val bytes=Base64.decode(value.getString("data"),Base64.DEFAULT);require(bytes.size in 1..700000);val at=value.getString("captured_at");val sid=value.optString("media_id").ifBlank{at.replace(':','-')+if(type=="image/jpeg")"-photo"else"-video"};val name=sid+if(type=="image/jpeg")".jpg"else".mp4";file(id,"images",name).writeBytes(bytes)
  val meta=JSONObject().put("id",sid).put("member_id",id).put("type",type).put("file",name).put("asset_owner_id",node.id).put("input_device_id",value.optString("input_device_id",node.id)).put("captured_at",at).put("bytes",bytes.size)
  if(contentSha256!=null)meta.put("content_sha256",contentSha256)
  if(portraitVerified!=null)meta.put("portrait_verified",portraitVerified)
  if(portraitRole.isNotBlank())meta.put("portrait_role",portraitRole).put("portrait_view",portraitView).put("supplemental",supplemental)
  if(avatarMediaId.isNotBlank())meta.put("avatar_media_id",avatarMediaId)
  if(originalFrame)meta.put("original_frame",true)
  node.route("put",JSONObject().put("key","people/$id/media/$sid").put("value",meta));value.put("media_id",sid);return meta
 }
 private fun sourceLabel(id:String):String{if(id=="legacy-pc-upload")return "PC上传的旧档案（原相机未记录）";if(id=="unknown")return "旧档案未记录采集设备";node.externalInputs.source(id)?.let{return it.optString("room")+" · "+it.optString("name",id)};val alias=node.store.get("devices/aliases/$id")?.optJSONObject("value")?.optString("node_id");return if(id==node.id||alias==node.id)node.location()+" · "+node.terminals.name(node.id) else node.peers.values.firstOrNull{it.optString("id")==id}?.optString("name").orEmpty().ifBlank{id}}
 fun isSupplemental(v:JSONObject)=node.meshKernel.call("isSupplementalPortrait",JSONArray().put(v).toString())=="true"
 fun list(b:JSONObject):JSONObject{val id=b.getString("memberId");val person=member(id);val profile=normalizeVoices(id);for(kind in listOf("appearance","video")){val op=node.store.get("people/$id/$kind");val v=op?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")?:continue;if(!v.has("media_id")){saveMedia(id,v);node.route("put",JSONObject().put("key","people/$id/$kind").put("value",v))}}
  val voices=JSONArray();val samples=profile.optJSONArray("samples")?:JSONArray();for(i in 0 until samples.length()){val s=samples.getJSONObject(i);val owner=s.optString("audio_owner_id");val local=owner==node.id;val has=node.memberReplicas.has(JSONObject().put("memberId",id).put("kind","voice").put("id",voiceId(s)))||if(local)s.optString("audio_file").isNotBlank()&&file(id,"voiceprints",s.getString("audio_file")).isFile else owner.isNotBlank()&&node.peers.values.any{it.optBoolean("trusted")&&it.optString("id")==owner};voices.put(JSONObject().put("id",voiceId(s)).put("recorded_at",s.opt("recorded_at")?:JSONObject.NULL).put("input_device_id",s.optString("input_device_id")).put("source_label",sourceLabel(s.optString("input_device_id"))).put("duration_ms",s.optLong("duration_ms")).put("enabled",s.optBoolean("enabled",true)).put("has_audio",has).put("audio_note",if(has)"原始录音"else if(owner.isNotBlank())"原音在来源终端，当前不可用"else"旧样本仅有声纹特征，原始录音未迁移"))}
  val media=JSONArray();val all=node.store.prefix("people/$id/media/");for(k in all.keys()){val v=JSONObject(all.getJSONObject(k).toString());v.put("supplemental",isSupplemental(v));v.put("source_label",sourceLabel(v.optString("input_device_id")));v.put("primary",listOf("appearance","video").any{node.store.get("people/$id/$it")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")?.optString("media_id") in listOf(v.getString("id"),v.optString("avatar_media_id")).filter{it.isNotBlank()}});media.put(v)}
  return JSONObject().put("member",person).put("voices",voices).put("media",media)
 }
 private val thumbnails=object:android.util.LruCache<String,String>(6*1024*1024){override fun sizeOf(key:String,value:String)=value.length*2}
 fun thumbnail(b:JSONObject):JSONObject{val id=b.getString("memberId");val sid=b.getString("id");val meta=media(id,sid);require(meta.getString("type")=="image/jpeg"){"此样本不是照片"};val key=id+":"+sid+":"+node.store.get("people/$id/media/$sid")?.optString("clock");thumbnails.get(key)?.let{return JSONObject().put("type","image/jpeg").put("data",it)}
  val asset=read(JSONObject(b.toString()).put("kind","media"));val bytes=Base64.decode(asset.getString("data"),Base64.DEFAULT);val options=android.graphics.BitmapFactory.Options().apply{inJustDecodeBounds=true};android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size,options);require(options.outWidth>0&&options.outHeight>0){"照片无法解码"};var sample=1;while(maxOf(options.outWidth,options.outHeight)/sample>960)sample*=2;options.inJustDecodeBounds=false;options.inSampleSize=sample;val bitmap=android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)?:throw Exception("照片无法解码");val scale=minOf(1.0,480.0/maxOf(bitmap.width,bitmap.height));val resized=if(scale<1)android.graphics.Bitmap.createScaledBitmap(bitmap,maxOf(1,(bitmap.width*scale).toInt()),maxOf(1,(bitmap.height*scale).toInt()),true)else bitmap;val out=java.io.ByteArrayOutputStream();try{resized.compress(android.graphics.Bitmap.CompressFormat.JPEG,78,out)}finally{if(resized!==bitmap)resized.recycle();bitmap.recycle()};val data=Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP);thumbnails.put(key,data);return JSONObject().put("type","image/jpeg").put("data",data)
 }
 private fun media(id:String,sid:String):JSONObject{require(sid.matches(Regex("[A-Za-z0-9_.-]{1,100}")));return node.store.get("people/$id/media/$sid")?.takeUnless{it.optBoolean("deleted")}?.optJSONObject("value")?:throw Exception("影像不存在")}
 fun read(b:JSONObject):JSONObject{node.memberReplicas.read(b)?.let{return it};val id=b.getString("memberId");member(id);val sid=b.getString("id");val voice=b.getString("kind")=="voice";val value=if(voice){val samples=normalizeVoices(id).getJSONArray("samples");(0 until samples.length()).map{samples.getJSONObject(it)}.firstOrNull{voiceId(it)==sid}?:throw Exception("声纹样本不存在")}else media(id,sid);val owner=value.optString(if(voice)"audio_owner_id"else"asset_owner_id");require(owner.isNotBlank()){ "此旧声纹没有可供播放的原始录音" }
  if(owner!=node.id){require(!b.optBoolean("localOnly")){"来源终端不持有原件"};val peer=node.peers.values.firstOrNull{it.optBoolean("trusted")&&it.optString("id")==owner}?:throw Exception("来源终端离线");return node.http(peer.getString("url")+"/command",JSONObject().put("operation","member.assets.get").put("data",JSONObject(b.toString()).put("localOnly",true)),node.key())}
  val f=file(id,if(voice)"voiceprints"else"images",value.getString(if(voice)"audio_file"else"file"));require(f.isFile&&f.length() in 1..2000000){"原始文件当前不可用"};return JSONObject().put("type",if(voice)"audio/wav"else value.getString("type")).put("data",Base64.encodeToString(f.readBytes(),Base64.NO_WRAP))
 }
 fun play(b:JSONObject):JSONObject{
  require(node.microphone.enrollment==null){"请先结束声纹录入，再试听已有样本"};require(b.getString("kind")=="voice")
  require(previewBusy.compareAndSet(false,true)){"上一段原音仍在播放，可先停止收听"}
  var temp:File?=null;var guard=0L
  try{val asset=read(b);val f=File(node.app.cacheDir,"member-preview-${java.util.UUID.randomUUID()}.wav");temp=f;f.writeBytes(Base64.decode(asset.getString("data"),Base64.DEFAULT));val audio=WaveReader.readWave(f.path);val duration=audio.samples.size*1000L/audio.sampleRate;guard=node.echo.blockReplay(duration);previewRequested=true;node.speech.play(audio.samples,audio.sampleRate){previewRequested&&node.running};return JSONObject().put("played",true).put("duration_ms",duration)
  }finally{if(guard>0)node.echo.finishReplay(guard);previewRequested=false;previewBusy.set(false);temp?.delete()}
 }
 fun update(b:JSONObject):JSONObject{val id=b.getString("memberId");member(id);val sid=b.getString("id");when(b.getString("action")){
  "voice.enable","voice.remove"->synchronized(node.speakers){val profile=normalizeVoices(id);val samples=profile.getJSONArray("samples");val index=(0 until samples.length()).firstOrNull{voiceId(samples.getJSONObject(it))==sid}?:throw Exception("样本不存在");val s=samples.getJSONObject(index);val remove=b.getString("action")=="voice.remove";if(!remove)s.put("enabled",b.getBoolean("enabled"))else samples.remove(index);if(remove){node.voiceSamples.remove(id,sid);queueRemoval(id,sid,"voice",s)}else node.voiceSamples.save(id,s)}
  "media.remove"->{val v=media(id,sid);for(kind in listOf("appearance","video")){val current=node.store.get("people/$id/$kind");if(current?.optJSONObject("value")?.optString("media_id")==sid)node.route("put",JSONObject().put("key","people/$id/$kind").put("deleted",true))};node.route("put",JSONObject().put("key","people/$id/media/$sid").put("deleted",true));queueRemoval(id,sid,"media",v)}
  "media.promote"->{val v=media(id,sid);require(v.optString("type")=="image/jpeg"){"照片不存在"};if(isSupplemental(v)){node.route("put",JSONObject().put("key","people/$id/media/$sid").put("value",JSONObject(v.toString()).put("supplemental",false)));val appearance=node.store.get("people/$id/appearance")?.optJSONObject("value");if(appearance?.optString("media_id")==sid)node.route("put",JSONObject().put("key","people/$id/appearance").put("value",JSONObject(appearance.toString()).put("supplemental",false)))}}
  "media.primary"->{val selected=media(id,sid);val v=selected.optString("avatar_media_id").takeIf{it.isNotBlank()}?.let{runCatching{media(id,it)}.getOrNull()}?:selected;val current=JSONObject(v.toString()).put("media_id",v.getString("id")).put("portrait_manual",true);node.route("put",JSONObject().put("key","people/$id/"+if(v.getString("type")=="image/jpeg")"appearance"else"video").put("value",current))}
  else->throw Exception("未知管理操作")
 };node.record("member_asset_changed",JSONObject().put("member_id",id).put("sample_id",sid).put("action",b.getString("action")));return JSONObject().put("saved",true)}
}
