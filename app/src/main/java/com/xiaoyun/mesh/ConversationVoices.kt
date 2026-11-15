package com.xiaoyun.mesh
import org.json.*
import java.util.UUID

/** One silence boundary produces one ordered multi-speaker turn, never one agent call per person. */
class ConversationVoices{
 data class Fragment(val text:String,val speaker:JSONObject,val start:Long,val end:Long,val source:String,val vector:FloatArray?=null,val overlap:Boolean=false)
 data class Batch(val text:String,val speaker:JSONObject,val sources:List<String>,val start:Long,val session:String,val continuation:Boolean,val vector:FloatArray?)
 private data class Person(val id:String,val speaker:JSONObject,var vector:FloatArray?,val joined:Long)
 private val people=LinkedHashMap<String,Person>()
 @Volatile var session="";private set
 @Volatile var after=0L;private set
 @Volatile var until=0L;private set
 private var initiator=""
 private var hold=true
 private fun cosine(a:FloatArray?,b:FloatArray?):Double{if(a==null||b==null||a.size!=b.size)return -1.0;var ab=0.0;var aa=0.0;var bb=0.0;for(i in a.indices){ab+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i]};return if(aa*bb>0)ab/kotlin.math.sqrt(aa*bb)else -1.0}
 private fun resolve(f:Fragment,threshold:Double):Person{val member=f.speaker.optString("member_id");val token=f.speaker.optString("voice_session_id");val exact=if(member.isNotBlank())people.values.firstOrNull{it.speaker.optString("member_id")==member}else people.values.firstOrNull{it.speaker.optString("member_id").isBlank()&&token.isNotBlank()&&it.speaker.optString("voice_session_id")==token};val matched=exact?:if(member.isBlank())people.values.filter{cosine(it.vector,f.vector)>=threshold}.maxByOrNull{cosine(it.vector,f.vector)}else null;if(matched!=null){if(f.vector!=null)matched.vector=f.vector;return matched};val id=member.ifBlank{"voice-"+UUID.randomUUID()};val s=JSONObject(f.speaker.toString()).put("conversation_voice_id",id).put("memory_person_id",member.ifBlank{token.ifBlank{id}});val person=Person(id,s,f.vector,f.start);people[id]=person;return person}
 @Synchronized fun collect(fragments:List<Fragment>,keyword:String,busy:Boolean,now:Long,seconds:Int,threshold:Double,allowPrompt:Boolean=false):Batch?{
  if(fragments.isEmpty())return null
  if(!allowPrompt&&fragments.all{SpeechEcho.acknowledgement(it.text)}&&
   (busy||fragments.none{isInitiator(it.speaker,it.vector,threshold)}))return null
  val ordered=fragments.sortedWith(compareBy<Fragment>{it.start}.thenBy{it.end});val wake=ordered.firstOrNull{it.text.contains(keyword)}?:if(allowPrompt)ordered.first()else null;val continuation=session.isNotBlank()&&ordered.any{it.start>=after&&((busy&&hold)||it.start<=until)};if(!continuation&&wake==null)return null
  if(!continuation){hold=true;people.clear();session=UUID.randomUUID().toString();after=ordered.first().start;until=now+seconds.coerceIn(0,60)*1000;initiator=resolve(wake!!,threshold).id}
  val utterances=JSONArray();for(f in ordered){val p=resolve(f,threshold);val s=JSONObject(p.speaker.toString()).put("is_initiator",p.id==initiator).put("identity_basis",if(f.speaker.optString("member_id").isBlank()&&p.speaker.optString("member_id").isNotBlank())"连续声纹相似度关联（非重新确认身份）"else"声纹或当前会话匿名关联");utterances.put(JSONObject().put("text",f.text).put("speaker",s).put("is_initiator_voice",p.id==initiator).put("started_at",java.time.Instant.ofEpochMilli(f.start)).put("ended_at",java.time.Instant.ofEpochMilli(f.end)).put("start_ms",f.start).put("end_ms",f.end).put("overlap",f.overlap).put("source_audio",f.source))}
  val origin=people[initiator]!!;val meta=JSONObject().put("initiator",JSONObject(origin.speaker.toString())).put("initiator_voice_id",initiator).put("participants",JSONArray(people.values.map{JSONObject(it.speaker.toString()).put("is_initiator",it.id==initiator).put("joined_at",java.time.Instant.ofEpochMilli(it.joined))})).put("all_speakers_are_candidates",true)
  val speaker=JSONObject(origin.speaker.toString()).put("group_input",true).put("conversation_meta",meta).put("utterances",utterances)
  val text=(0 until utterances.length()).joinToString("\n"){i->val u=utterances.getJSONObject(i);val s=u.getJSONObject("speaker");"[${u.getString("started_at")} ${s.optString("name","未知用户")}（${s.getString("conversation_voice_id")}${if(s.optBoolean("is_initiator"))"，对话发起人"else""}）] ${u.getString("text")}"}
  return Batch(text,speaker,ordered.map{it.source}.distinct(),ordered.first().start,session,continuation,origin.vector)
 }
 fun playbackChecks():JSONObject{val g=ConversationVoices();val now=System.currentTimeMillis();val f=Fragment("小云，查天气",JSONObject().put("voice_session_id","fixture-original"),now-2000,now-1000,"fixture",floatArrayOf(1f,0f));g.collect(listOf(f),"小云",false,now,10,.55);require(g.isInitiator(JSONObject().put("voice_session_id","changed-token"),floatArrayOf(.99f,.01f),.55));require(!g.isInitiator(JSONObject(),floatArrayOf(0f,1f),.55));require(!g.isInitiator(JSONObject(),null,.55));val next=g.collect(listOf(f.copy(text="那后天呢",speaker=JSONObject().put("member_id","fixture-other"),vector=floatArrayOf(0f,1f),start=now,end=now+500)),"小云",true,now,10,.55)!!;require(next.continuation&&!next.speaker.getJSONArray("utterances").getJSONObject(0).getBoolean("is_initiator_voice"));return JSONObject().put("anonymous_initiator_matches",true).put("other_voice_rejected",true).put("multispeaker_after_playback",true)}
 @Synchronized fun open(conversation:String,now:Long,seconds:Int){if(session!=conversation)return;until=now+seconds.coerceIn(0,60)*1000;hold=true}
 @Synchronized fun isInitiator(speaker:JSONObject,vector:FloatArray?,threshold:Double):Boolean{val p=people[initiator]?:return false;val known=p.speaker.optString("member_id");val member=speaker.optString("member_id");if(known.isNotBlank()&&member.isNotBlank()&&known!=member)return false;if(p.vector!=null&&vector!=null)return cosine(p.vector,vector)>=threshold;return known.isNotBlank()&&known==member}
 @Synchronized fun matchesVoice(vector:FloatArray?,threshold:Double)=people.values.any{cosine(it.vector,vector)>=threshold}
 @Synchronized fun ignore(){until=minOf(until,System.currentTimeMillis());hold=false}
 @Synchronized fun close(){session="";until=0;people.clear();initiator=""}
}
