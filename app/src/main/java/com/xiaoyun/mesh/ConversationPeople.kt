package com.xiaoyun.mesh
import org.json.*
object ConversationPeople{
 fun id(s:JSONObject?):String{if(s==null)return "";return listOf("member_id","memory_person_id","conversation_voice_id","voice_session_id").map{s.optString(it)}.firstOrNull{it.isNotBlank()}.orEmpty()}
 fun voices(record:JSONObject):JSONArray=record.optJSONArray("utterances")?:record.optJSONObject("speaker")?.optJSONArray("utterances")?:JSONArray()
 fun speakers(record:JSONObject):List<JSONObject>{val rows=voices(record);val speakers=if(rows.length()>0)(0 until rows.length()).mapNotNull{rows.getJSONObject(it).optJSONObject("speaker")}else listOfNotNull(record.optJSONObject("speaker"));return speakers.filter{id(it).isNotBlank()}.distinctBy{id(it)}}
 fun forPerson(record:JSONObject,person:String):JSONObject{val out=JSONObject(record.toString());val voices=voices(record);if(voices.length()>0){val own=JSONArray((0 until voices.length()).map{voices.getJSONObject(it)}.filter{id(it.optJSONObject("speaker"))==person});out.put("utterances",own).put("user",(0 until own.length()).joinToString("\n"){own.getJSONObject(it).optString("text")}).put("reply_scope","本轮多人会话的共享管家答复，不代表此人说过其他人的话")};return out}
 fun actor(s:JSONObject?,assistant:String):JSONObject?{if(s==null)return null;if(s.optBoolean("background_task"))return JSONObject().put("name",assistant).put("background_task",true);val rows=speakers(JSONObject().put("speaker",s));if((s.optJSONArray("utterances")?.length()?:0)==0)return s;return if(rows.size==1)rows[0]else JSONObject().put("name","多人会话（操作人未明确）").put("group_input",true)}
 fun introduced(messages:JSONArray):Set<String>{val out=HashSet<String>();for(i in 0 until messages.length())runCatching{val body=JSONObject(messages.getJSONObject(i).optString("content"));body.optJSONObject("participant_histories")?.let{out.addAll(it.keys().asSequence().filter{id->it.optJSONObject(id)?.optBoolean("index_ready",true)!=false}.toList())}};return out}
}
