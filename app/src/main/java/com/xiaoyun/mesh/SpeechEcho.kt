package com.xiaoyun.mesh
class SpeechEcho{
 data class Spoken(val text:String,val start:Long,var end:Long,val local:Boolean=false,val source:String="",val segment:String="",val session:String="")
 val recent=java.util.ArrayDeque<Spoken>()
 private val completed=LinkedHashMap<Pair<String,String>,Long>()
 val replays=java.util.ArrayDeque<Pair<Long,Long>>()
 @Synchronized fun blockReplay(duration:Long):Long{val now=System.currentTimeMillis();replays.add(now to now+duration+800);while(replays.size>24)replays.removeFirst();return now}
 @Synchronized fun finishReplay(start:Long){val end=System.currentTimeMillis()+800;val all=replays.map{if(it.first==start)it.first to minOf(it.second,end)else it};replays.clear();replays.addAll(all)}
 @Synchronized fun isReplay(start:Long,end:Long)=replays.any{start<it.second&&end>it.first}
 fun normalize(s:String)=s.replace("摄氏度","度").replace("℃","度").filter{it.isLetterOrDigit()}.lowercase()
 companion object{
  fun acknowledgement(text:String):Boolean{
   val compact=text.lowercase().filter{it.isLetterOrDigit()}
   return compact in setOf("ok","okay","okayokay","嗯","嗯嗯","哦","哦哦","啊","好","好的","好好","行","可以","收到","知道了")
  }
 }
 fun add(text:String,duration:Long)=addAt(text,System.currentTimeMillis(),duration,true)
 @Synchronized fun addAt(text:String,start:Long,duration:Long,local:Boolean=false,source:String="",segment:String="",session:String=""){val now=System.currentTimeMillis();if(text.length>4000||duration !in 0..180000||start>now+5000||now>start+duration+5000)return;if(segment.isNotBlank()&&recent.any{it.source==source&&it.segment==segment})return;val end=minOf(start+duration,completed[source to segment]?:Long.MAX_VALUE);if(end<start)return;recent.add(Spoken(normalize(text),start,end,local,source,segment,session));while(recent.size>24)recent.removeFirst()}
 @Synchronized fun playingDuring(start:Long,end:Long)=playing(start,end).any{it.local}
 @Synchronized fun playing(start:Long,end:Long)=recent.filter{start<it.end&&end>it.start}
 @Synchronized fun finishSegment(source:String,segment:String,end:Long){
  val now=System.currentTimeMillis()
  if(segment.isBlank()||kotlin.math.abs(now-end)>5000)return
  val key=source to segment
  completed[key]=minOf(end,completed[key]?:end)
  while(completed.size>48)completed.remove(completed.keys.first())
  for(s in recent)if(s.source==source&&s.segment==segment)s.end=minOf(s.end,end)
 }
 @Synchronized fun finishLocalPlayback(){val now=System.currentTimeMillis();for(s in recent)if(s.local&&s.end>now)s.end=now}
 private fun near(n:String,reference:String):Boolean{if(reference.contains(n))return true;if(n.length !in 6..256)return false;val limit=(n.length*.18).toInt();var prev=IntArray(reference.length+1);for(i in 1..n.length){val next=IntArray(reference.length+1);next[0]=i;for(j in 1..reference.length)next[j]=minOf(prev[j]+1,next[j-1]+1,prev[j-1]+if(n[i-1]==reference[j-1])0 else 1);prev=next};return (1..reference.length).any{prev[it]<=limit}}
 @Synchronized fun matches(text:String,start:Long,end:Long):Boolean{val n=normalize(text);if(n.length<2)return false;val active=recent.filter{start<=it.end+1500&&end>=it.start-300}.sortedBy{it.start};return active.any{near(n,it.text)||(acknowledgement(n)&&acknowledgement(it.text))}||(active.groupBy{it.source}.values.any{chunks->chunks.size>1&&near(n,chunks.joinToString(""){it.text}.take(8000))})}
 fun checks():org.json.JSONObject{val e=SpeechEcho();val now=System.currentTimeMillis();e.addAt("明天杭州晴到多云",now,3000);e.addAt("气温七到十八度",now+3000,3000);require(e.matches("杭州晴到多云，气温七到十八度",now+1000,now+5000));require(e.matches("明天杭州晴到多雨",now,now+2000));require(!e.matches("小云，关闭空气净化器",now,now+2000));require(!e.matches("好的，小云帮我开灯",now,now+2000));require(!e.matches("明天杭州晴到多云",now+10000,now+12000));return org.json.JSONObject().put("cross_chunk_echo",true).put("asr_typo_echo",true).put("new_command_preserved",true).put("bounded_time",true)}
}
