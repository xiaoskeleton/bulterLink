package com.xiaoyun.mesh
import org.json.JSONObject

class ContinuationWindow{
 @Volatile var person:String?=null
 @Volatile var session=""
 @Volatile var after=0L
 @Volatile var until=0L
 @Synchronized fun open(id:String,conversation:String,now:Long,seconds:Int){
  if(person!=id||session!=conversation||until<now)after=now-500 else after=minOf(after,now-500)
  person=id;session=conversation;until=now+seconds.coerceIn(0,60)*1000
 }
 fun accepts(id:String?,utteranceStart:Long)=id!=null&&id==person&&utteranceStart in after..until
 fun acceptsVoice(id:String?,start:Long,similarity:Double,threshold:Double,knownConflict:Boolean)=start in after..until&&!knownConflict&&(accepts(id,start)||(id!=null&&similarity>=threshold))
 @Synchronized fun close(){person=null;until=0}
 companion object{
  fun checks():JSONObject{val window=ContinuationWindow();window.open("voice-a","session-a",10000,10);require(window.accepts("voice-a",10100));window.open("voice-a","session-a",12000,10);require(window.accepts("voice-a",10500)){"模型收尾不能丢掉播报结束后的早期回应"};require(!window.accepts("voice-b",13000)&&!window.accepts(null,13000));require(window.accepts("voice-a",21999)&&!window.accepts("voice-a",22001));require(window.acceptsVoice("new-anonymous-token",13000,.6,.55,false));require(!window.acceptsVoice("other",13000,.4,.55,false));require(!window.acceptsVoice("other",13000,.9,.55,true));require(!window.acceptsVoice("other",23000,.9,.55,false));window.close();require(!window.accepts("voice-a",13000));return JSONObject().put("synthetic",true).put("anonymous_reference_comparison",true).put("registered_conflict_rejected",true).put("same_speaker",true).put("early_reply_preserved",true).put("other_speaker_rejected",true).put("starts_inside_window_can_finish_later",true).put("closed_session_rejected",true)}
 }
}
