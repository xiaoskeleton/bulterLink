package com.xiaoyun.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.util.Locale

internal object ObjectIdentity{
 fun label(value:String):String{
  val name=Normalizer.normalize(value,Normalizer.Form.NFKC).lowercase(Locale.ROOT).replace(Regex("[^\\p{L}\\p{N}]"),"")
  return when{
   name.matches(Regex("(?:(?:浅|深)?(?:白|黑|红|黄|绿|蓝|紫|粉|橙|灰|透明)(?:色)?|带把手的|有把手的)*(?:杯子|水杯|饮水杯)"))->"杯子"
   name.matches(Regex("(?:智能|移动)?手机"))->"手机"
   name.matches(Regex("(?:手提|便携)?(?:笔记本|手提电脑|笔记本电脑)"))->"笔记本电脑"
   name.endsWith("吊灯")->"吊灯"
   name.matches(Regex("(?:天花板(?:上的)?|客厅|卧室|餐厅|书房)*(?:吸顶灯|顶灯)"))->"吸顶灯"
   else->name
  }
 }
 fun family(value:String)=label(value).let{if(Regex("(?:杯子|水杯|茶杯|马克杯|玻璃杯|咖啡杯|保温杯)$").containsMatchIn(it))"杯类" else it}
 fun physicalPosition(value:String):String{
  val raw=value.trim().take(120)
  if(raw.isBlank()||raw.matches(Regex("(?:未知|不明|无法确定|看不清|无|室内|房间内)[。！!]?")))return ""
  val location=raw.replace(Regex("^(?:在)?(?:画面|镜头|图像)(?:的)?(?:左|右|中|上|下|偏|侧|前|后|方|角|景|央|间|部|边|沿|远|近|端|距|[\\s，、。的])*"),"")
  return if(Regex("[\\p{L}]{2}").containsMatchIn(location)&&
   !location.matches(Regex("(?:左|右|中|上|下|偏|侧|前|后|方|角|景|央|间|部|边|沿|远|近|端|在|内|外|[\\s，。])+")))raw else ""
 }
 fun positionKey(value:String)=label(physicalPosition(value)).replace(Regex("^(?:位于|放在|搁在|挂在|安装在|在)"),"")
  .replace(Regex("桌面上?"),"桌上").replace("的","")
 fun fixed(name:String)=label(name) in setOf("吊灯","吸顶灯")
 private fun overlap(a:JSONArray?,b:JSONArray?):Double{
  if(a==null||b==null||a.length()!=4||b.length()!=4)return 0.0
  fun area(x:Int,y:Int,w:Int,h:Int)=(w-x).coerceAtLeast(0)*(h-y).coerceAtLeast(0)
  fun area(box:JSONArray)=area(box.getInt(0),box.getInt(1),box.getInt(2),box.getInt(3))
  val intersection=area(maxOf(a.getInt(0),b.getInt(0)),maxOf(a.getInt(1),b.getInt(1)),
   minOf(a.getInt(2),b.getInt(2)),minOf(a.getInt(3),b.getInt(3)))
  val union=area(a)+area(b)-intersection
  return if(union>0)intersection.toDouble()/union else 0.0
 }
 fun fixedMatch(row:JSONObject,prior:List<JSONObject>,camera:String,pose:Int,at:Long,used:Set<String>):JSONObject?{
  if(!fixed(row.optString("name")))return null
  val bounds=row.optJSONArray("bbox_2d")
  return prior.filter{p->p.optString("camera")==camera&&p.optInt("pose")==pose&&p.optLong("at_ms")<=at&&
   p.optString("archive_key") !in used&&label(p.optString("name"))==label(row.optString("name"))&&overlap(p.optJSONArray("box"),bounds)>=.65}
   .sortedWith(compareByDescending<JSONObject>{overlap(it.optJSONArray("box"),bounds)}.thenBy{it.optLong("at_ms")}).firstOrNull()
 }
 fun anchors(rows:List<JSONObject>,anchors:List<JSONObject>,camera:String):Map<Int,JSONObject>{
  val result=HashMap<Int,JSONObject>()
  for((index,row) in rows.withIndex()){
   val id=row.optString("object_id")
   if(id.isNotBlank()&&rows.count{it.optString("object_id")==id}!=1)continue
   val anchor=anchors.singleOrNull{candidate->
    candidate.optString("archive_key").split('/').getOrNull(2)==camera&&label(candidate.optString("name"))==label(row.optString("name"))&&
     (if(id.isNotBlank())candidate.optString("object_id")==id else overlap(candidate.optJSONArray("box"),row.optJSONArray("bbox_2d"))>=.75&&
      rows.count{other->label(other.optString("name"))==label(row.optString("name"))&&overlap(candidate.optJSONArray("box"),other.optJSONArray("bbox_2d"))>=.75}==1)
   }?:continue
   val motion=row.optJSONObject("motion")
   val direct=motion!=null&&motion.optBoolean("direct")&&motion.optBoolean("single_item")&&motion.optDouble("confidence")>=.9
   if(direct||overlap(anchor.optJSONArray("box"),row.optJSONArray("bbox_2d"))>=.65)result[index]=anchor
  }
  return result
 }
}
