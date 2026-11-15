package com.xiaoyun.mesh
import org.json.*
class NativeFixture{
 var archiveEfficiencyFixture:ArchiveEfficiencyFixture?=null
 var scopeFixture:ArchiveScopeFixture?=null
 var economyFixture:ArchiveEconomyFixture?=null
 var historyFixture:HistoryArchiveFixture?=null
 var searchFixture:SearchTurnFixture?=null
 var conversationFixture:ConversationTaskFixture?=null
 var groupFixture:GroupDialogueFixture?=null
 var controls=0;var modelCalls=0;var compressions=0;var power="on"
 fun ha(b:JSONObject):JSONObject{val path=b.optString("path","states");return if(path.startsWith("services/")){controls++;power="off";JSONObject().put("accepted",true).put("synthetic",true)}else JSONObject().put("items",JSONArray().put(JSONObject().put("entity_id","switch.mesh_test").put("state",power).put("attributes",JSONObject().put("friendly_name","模拟净化器"))))}
 fun model(request:JSONObject):JSONObject{archiveEfficiencyFixture?.let{return it.model(request)};scopeFixture?.let{return it.model(request)};economyFixture?.let{return it.model(request)};historyFixture?.let{return it.model(request)};groupFixture?.let{return it.model(request)};conversationFixture?.let{return it.model(request)};searchFixture?.let{return it.model(request)};modelCalls++;val messages=request.getJSONArray("messages");val system=messages.getJSONObject(0).optString("content");var intent="";val toolMessages=ArrayList<JSONObject>();for(i in 0 until messages.length()){val m=messages.getJSONObject(i);if(m.optString("role")=="tool")toolMessages.add(m);if(m.optString("role")=="user")try{val content=JSONObject(m.getString("content"));if(content.has("request"))intent=content.getString("request")}catch(_:Exception){}}
 var name="";var args=JSONObject();var answer="";if(system.contains("将旧对话压缩")){compressions++;answer="模拟成员偏好安静；旧设备回执不能重执行。"}
 else if(intent.startsWith("归档本批")){if(toolMessages.isEmpty()){name="write_file";args=JSONObject().put("path","memory/life.md").put("text","模拟归档：测试成员偏好安静，模拟操作存在工具回执。本记录仅为虚拟环境协议测试，不是真实家庭事件。")}else answer="模拟归档文件已写入。"}
 else if(intent.contains("关闭模拟净化器")){when(toolMessages.size){0->{name="device_states"};1->{name="device_service";args=JSONObject().put("domain","homeassistant").put("service","turn_off").put("entity_id","switch.mesh_test")};else->{val result=JSONObject(toolMessages.last().getString("content"));answer=if(result.has("error"))"未操作："+result.getString("error")else "模拟设备接口已接受操作。"}}}
 else if(intent.contains("偏好")){when(toolMessages.size){0->{name="delegate"};1->{name="read_file";args=JSONObject().put("path","people/模拟成员/index.md")};else->answer=if(toolMessages.last().getString("content").contains("安静"))"模拟成员偏好安静。"else "没有找到资料。"}}
 else answer="这是虚拟环境协议测试回复。"
 val msg=JSONObject().put("role","assistant");if(name.isNotEmpty())msg.put("content",JSONObject.NULL).put("tool_calls",JSONArray().put(JSONObject().put("id","fixture-"+modelCalls).put("type","function").put("function",JSONObject().put("name",name).put("arguments",args.toString()))))else msg.put("content",answer)
 return JSONObject().put("choices",JSONArray().put(JSONObject().put("message",msg))).put("usage",JSONObject().put("total_tokens",0)).put("synthetic",true)
 }
}
