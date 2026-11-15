package com.xiaoyun.mesh
import org.json.JSONObject
/** Extract exactly one reply; provider prose and control objects never share speech. */
object AgentOutput{
 private val protocol=Regex("[{}]|```|<[/]?(?:tool_call|function|parameter|think)\\b|[\"](?:tool_calls|tool_call_id|arguments|reply|ignored)[\"]\\s*:",RegexOption.IGNORE_CASE)
 fun parse(raw:String):JSONObject{
  val text=raw.trim();if(text.isBlank())return JSONObject().put("reply","")
  var data:JSONObject?=null;var i=0
  while(i<text.length){if(text[i]=='{'){var depth=0;var quoted=false;var escaped=false;var j=i
   while(j<text.length){val c=text[j];if(quoted){if(escaped)escaped=false else if(c=='\\')escaped=true else if(c=='"')quoted=false}else if(c=='"')quoted=true else if(c=='{')depth++ else if(c=='}'){depth--;if(depth==0){runCatching{JSONObject(text.substring(i,j+1))}.getOrNull()?.let{if(it.has("reply")||it.optBoolean("ignored"))data=it};i=j;break}};j++}
  };i++}
  if(data==null){require(!protocol.containsMatchIn(text)){"助手回复格式错误，已阻止播报内部参数"};data=JSONObject().put("reply",text)}
  val value=data!!;if(value.optBoolean("ignored"))return JSONObject().put("ignored",true).put("reply","")
  require(value.opt("reply") is String&&!protocol.containsMatchIn(value.getString("reply"))){"助手返回了内部工具参数，已阻止播报"};return JSONObject().put("reply",value.getString("reply").trim()).put("ignored",false)
 }
 fun voiceInstructionDecision(message:JSONObject?):Boolean?{
  if((message?.optJSONArray("tool_calls")?.length()?:0)>0)return null
  fun parse(text:String):JSONObject?=runCatching{
   val body=text.trim().replace(Regex("^\u0060\u0060\u0060(?:json)?\\s*",RegexOption.IGNORE_CASE),"")
    .replace(Regex("\\s*\u0060\u0060\u0060$"),"")
   JSONObject(body)
  }.getOrNull()
  val outer=parse(message?.optString("content").orEmpty())
  val wrapped=outer?.opt("reply") as? String
  return (if(wrapped==null)outer else parse(wrapped))?.opt("is_instruction") as? Boolean
 }
 fun speechText(raw:String)=parse(raw).optString("reply")
 fun checks():JSONObject{
  require(speechText("{\"reply\":\"明天多云。\"}")=="明天多云。")
  require(speechText("先说一遍。\n{\"reply\":\"只说一次。\",\"ignored\":false}")=="只说一次。")
  require(speechText("```json\n{\"reply\":\"明天多云。\"}\n```")=="明天多云。")
  require(speechText("PM2.5 是3。") == "PM2.5 是3。")
  for(s in listOf("<tool_call><function=search><parameter=query>余杭天气</parameter></function></tool_call>","{\"query\":\"余杭天气\"}","正文 {\"reply\":", "{\"tool_calls\":[]}"))require(runCatching{speechText(s)}.isFailure)
  require(voiceInstructionDecision(JSONObject().put("content","{\"is_instruction\":false}"))==false)
  require(voiceInstructionDecision(JSONObject().put("content","这段像旁人之间的对话"))==null)
  return JSONObject().put("instruction_flag_checked",true).put("synthetic",true).put("tool_protocol_blocked",true).put("reply_extracted",true).put("mixed_reply_single_speech",true)
 }
}
