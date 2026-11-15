package com.xiaoyun.mesh
import com.k2fsa.sherpa.onnx.*
import org.json.*
import java.io.File
import java.time.Instant
import java.util.UUID
class SpeakerProfiles(val node:MeshNode){
 private val speechNames = SpeechNames(node.app.assets)
 var extractor:SpeakerEmbeddingExtractor?=null;var diarizer:OfflineSpeakerDiarization?=null
 data class Anonymous(val id:String,val vector:FloatArray,var seen:Long)
 private val anonymous=ArrayList<Anonymous>()
 private val recentVectors=LinkedHashMap<String,FloatArray>()
 @Synchronized fun sessionVector(id:String?):FloatArray?=recentVectors[id]?.copyOf()
 @Synchronized fun acceptReference(id:String?,reference:JSONObject?){if(id.isNullOrBlank()||reference?.optString("model")!="eres2netv2-common")return;val a=reference.optJSONArray("embedding")?:return;if(a.length() !in 16..2048)return;val vector=FloatArray(a.length()){a.optDouble(it).toFloat()};if(vector.any{!it.isFinite()})return;retain(id,vector)}
 private fun reference(vector:FloatArray?)=vector?.let{JSONObject().put("model","eres2netv2-common").put("embedding",JSONArray(it.map{v->v.toDouble()}))}?:JSONObject.NULL
 private fun retain(id:String,vector:FloatArray){if(recentVectors.size>=64&&!recentVectors.containsKey(id))recentVectors.remove(recentVectors.keys.first());recentVectors[id]=vector.copyOf()}
 @Synchronized fun load(){if(node.localModels.released("speakers-builtin"))return;val base=File(node.app.filesDir,"models/speakers");if(!File(base,"eres2netv2.onnx").exists())return;if(extractor==null)extractor=SpeakerEmbeddingExtractor(config=SpeakerEmbeddingExtractorConfig(model=File(base,"eres2netv2.onnx").path,numThreads=2,provider="cpu"));if(diarizer==null&&File(base,"segmentation.onnx").exists()){val c=OfflineSpeakerDiarizationConfig();c.segmentation=OfflineSpeakerSegmentationModelConfig().apply{numThreads=2;provider="cpu";pyannote=OfflineSpeakerSegmentationPyannoteModelConfig(model=File(base,"segmentation.onnx").path)};c.embedding=SpeakerEmbeddingExtractorConfig(model=File(base,"eres2netv2.onnx").path,numThreads=2,provider="cpu");c.clustering=FastClusteringConfig().apply{numClusters=-1;threshold=.5f};diarizer=OfflineSpeakerDiarization(config=c)}}
 @Synchronized fun embedding(samples:FloatArray):FloatArray?{val e=extractor?:return null;if(samples.size<16000)return null;val stream=e.createStream();return try{stream.acceptWaveform(samples,16000);stream.inputFinished();if(e.isReady(stream))e.compute(stream)else null}finally{stream.release()}}
 fun cosine(a:FloatArray,b:FloatArray):Double{if(a.size!=b.size)return -1.0;var dot=0.0;var x=0.0;var y=0.0;for(i in a.indices){dot+=a[i]*b[i];x+=a[i]*a[i];y+=b[i]*b[i]};return if(x*y>0)dot/kotlin.math.sqrt(x*y)else -1.0}
 @Synchronized fun identify(vector:FloatArray?,seconds:Double=0.0):JSONObject{val threshold=SpeakerMatch.threshold(node.store.get("config/voice")?.optJSONObject("value"));val unknown=JSONObject().put("name","暂无法确认").put("threshold",threshold);if(vector==null)return unknown.put("reason","片段太短或未获得有效声纹");val scored=ArrayList<Pair<Double,JSONObject>>();val supporting=HashMap<String,Int>();val data=node.store.prefix("people/%/profile");for(key in data.keys())if(key.startsWith("people/")&&key.endsWith("/profile")){val profile=node.voiceSamples.profile(key.split('/')[1]);val samples=profile.optJSONArray("samples")?:continue;var best=-1.0;var support=0;for(i in 0 until samples.length()){val s=samples.getJSONObject(i);if(!s.optBoolean("enabled",true))continue;if(s.optString("model")!="eres2netv2-common")continue;val a=s.getJSONArray("embedding");val score=cosine(vector,FloatArray(a.length()){a.getDouble(it).toFloat()});best=maxOf(best,score);if(score>=.30)support++};if(best> -1.0){scored.add(best to profile);supporting[profile.getString("member_id")]=support}};scored.sortByDescending{it.first};if(scored.isNotEmpty()&&SpeakerMatch.accepts(scored[0].first,scored.getOrNull(1)?.first,threshold)){val p=scored[0].second;val current=node.store.get("people/"+p.getString("member_id")+"/profile")?.optJSONObject("value");retain(p.getString("member_id"),vector);return JSONObject().put("name",current?.optString("name")?:p.getString("name")).put("member_id",p.getString("member_id")).put("similarity",scored[0].first).put("threshold",threshold)};val now=System.currentTimeMillis();anonymous.removeAll{now-it.seen>8*3600000L};val match=anonymous.map{it to cosine(vector,it.vector)}.maxByOrNull{it.second};val token=if(match!=null&&match.second>=.72)match.first.id.also{match.first.seen=now} else UUID.randomUUID().toString().also{if(anonymous.size>=32)anonymous.removeAt(0);anonymous.add(Anonymous(it,vector,now))};retain(token,vector);if(scored.isNotEmpty()){
  val (score,profile)=scored[0]
  unknown.put("similarity",score)
  if(SpeakerMatch.suggests(score,scored.getOrNull(1)?.first,supporting[profile.getString("member_id")]?:0,seconds)){
   unknown.put("candidate_name",profile.optString("name")).put("reason","声纹有相似候选，身份待确认")
   return unknown.put("name","陌生人").put("voice_session_id",token)
  }
 };return unknown.put("name","陌生人").put("voice_session_id",token).put("reason","未匹配已录入声纹")}
 @Synchronized fun enroll(member:String,name:String,samples:FloatArray,inputDevice:String=node.id):JSONObject{require(member.matches(Regex("[A-Za-z0-9_-]{1,80}")));require(samples.size>=48000){"至少需要3秒可辨认的个人语音"};load();val vector=embedding(samples)?:throw Exception("声纹模型尚未就绪");val list=node.voiceSamples.profile(member).getJSONArray("samples");val sample=JSONObject().put("sample_id",UUID.randomUUID().toString()).put("model","eres2netv2-common").put("embedding",JSONArray(vector.map{it.toDouble()})).put("input_device_id",inputDevice).put("recorded_at",Instant.now().toString());node.memberAssets.saveVoice(member,sample,samples);list.put(sample);node.voiceSamples.save(member,sample);return JSONObject().put("status","saved").put("member_id",member).put("sample_count",list.length()).put("input_device_id",node.id)}
 @Synchronized fun transcribe(samples:FloatArray):JSONObject{load()
 val profiles = node.store.prefix("people/%/profile", 200)
 val members=profiles.keys().asSequence().mapNotNull{profiles.optJSONObject(it)}.filter{it.optString("status") !in setOf("observed","merged","removed")}.toList()
 val names=members.map{it.optString("name")}
 val aliases=members.map{profile->
   val data=node.store.get("people/"+profile.optString("id")+"/speech-aliases")?.optJSONObject("value")?.optJSONArray("aliases")?:JSONArray()
   profile.optString("name") to (0 until data.length()).map{data.optString(it)}
 }
 val voice = node.store.get("config/voice")?.optJSONObject("value")
 val keyword = voice?.optString("wakeKeyword").orEmpty().ifBlank { voice?.optString("assistantName").orEmpty().ifBlank { "小云" } }
 val correct = if (node.speech.usesSenseVoice) speechNames.corrector(names, keyword, aliases) else { text: String -> text }
 fun writeText(row: JSONObject, raw: String): JSONObject {
   val text = correct(raw)
   if (text != raw) row.put("raw_text", raw)
   return row.put("text", text)
 }
 fun result(rows: JSONArray): JSONObject {
   val all = List(rows.length()) { rows.getJSONObject(it) }
   val result = JSONObject().put("speakers", rows).put("text", all.joinToString("\n") { it.getString("text") })
   if (all.any { it.has("raw_text") }) result.put("raw_text", all.joinToString("\n") { it.optString("raw_text", it.getString("text")) })
   return result
 }
 val turns=diarizer?.process(samples);val output=JSONArray();if(turns.isNullOrEmpty()){val text=node.speech.recognize(samples);val vector=embedding(samples);return result(JSONArray().put(writeText(JSONObject().put("speaker",identify(vector,samples.size/16000.0)).put("start",0).put("end",samples.size/16000.0).put("voice_reference",reference(vector)),text)))}
 // Pool only clean segments assigned to the SAME diarized speaker in this clip.
 // This prevents short pauses splitting a useful voice sample into unusable <1s vectors.
 val clean=turns.filter{turn->turns.none{it.speaker!=turn.speaker&&maxOf(it.start,turn.start)<minOf(it.end,turn.end)-.1f}}
 val vectors=clean.groupBy{it.speaker}.mapValues{(_,parts)->val audio=parts.map{part->samples.copyOfRange((part.start*16000).toInt().coerceIn(0,samples.size),(part.end*16000).toInt().coerceIn(0,samples.size))};val merged=FloatArray(audio.sumOf{it.size});var offset=0;for(part in audio){part.copyInto(merged,offset);offset+=part.size};embedding(merged)}
 for(turn in turns){val start=(turn.start*16000).toInt().coerceIn(0,samples.size);val end=(turn.end*16000).toInt().coerceIn(start,samples.size);if(end-start<6400)continue;val part=samples.copyOfRange(start,end);val overlap=turns.any{it.speaker!=turn.speaker&&maxOf(it.start,turn.start)<minOf(it.end,turn.end)-.1f};val vector=if(overlap)null else vectors[turn.speaker];val person=if(overlap)JSONObject().put("name","未知用户")else identify(vector,clean.filter{it.speaker==turn.speaker}.sumOf{(it.end-it.start).toDouble()});person.put("voice_seconds",if(overlap)0.0 else clean.filter{it.speaker==turn.speaker}.sumOf{(it.end-it.start).toDouble()});output.put(writeText(JSONObject().put("speaker",person).put("local_speaker","S"+(turn.speaker+1)).put("start",turn.start.toDouble()).put("end",turn.end.toDouble()).put("overlap",overlap).put("voice_reference",reference(vector)),node.speech.recognize(part)))}
 return result(output)}
 @Synchronized fun close(){extractor?.release();extractor=null;diarizer?.release();diarizer=null;anonymous.clear();recentVectors.clear()}
}
