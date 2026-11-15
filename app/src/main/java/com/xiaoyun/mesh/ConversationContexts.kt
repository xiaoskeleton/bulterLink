package com.xiaoyun.mesh
import org.json.*

/** Small live-session cache; durable original turns and receipts remain in the event database. */
class ConversationContexts{
 private val sessions=LinkedHashMap<String,MutableList<JSONArray>>()
 @Synchronized fun read(session:String):JSONArray{val out=JSONArray();sessions[session]?.forEach{turn->for(i in 0 until turn.length())out.put(JSONObject(turn.getJSONObject(i).toString()))};return out}
 @Synchronized fun append(session:String,messages:JSONArray,start:Int){if(session.isBlank())return;val turn=JSONArray();for(i in start until messages.length()){val msg=JSONObject(messages.getJSONObject(i).toString());val content=msg.optJSONArray("content");if(content!=null)for(j in 0 until content.length()){val part=content.optJSONObject(j)?:continue;if(part.optString("type") in listOf("image_url","video_url","input_audio"))content.put(j,JSONObject().put("type","text").put("text","此前工具返回的音视频证据已留在来源终端；需要重新核实时按设备与时间通过家庭工具读取。"))};turn.put(msg)};val turns=sessions.remove(session)?:ArrayList();turns.add(turn);while(turns.size>1&&(turns.size>6||turns.sumOf{it.toString().length}>128000))turns.removeAt(0);if(turn.toString().length>128000){turns.clear();turns.add(JSONArray().put(JSONObject().put("role","user").put("content","本轮上下文超过实时缓存预算，完整输入和工具回执已落盘，请按conversation_id按需查阅：$session")))};sessions[session]=turns;while(sessions.size>16)sessions.remove(sessions.keys.first())}
 @Synchronized fun import(session:String,context:JSONArray){if(session.isBlank()||context.toString().length>128000)return;sessions[session]=arrayListOf(JSONArray(context.toString()));while(sessions.size>16)sessions.remove(sessions.keys.first())}
}
