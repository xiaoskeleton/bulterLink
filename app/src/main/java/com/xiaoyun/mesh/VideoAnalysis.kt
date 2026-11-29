package com.xiaoyun.mesh
import org.json.*
object VideoAnalysis{
 fun isUnchangedObservation(analysis:JSONObject?):Boolean{
  if(analysis?.optBoolean("no_change")!=true)return false
  if((analysis.optJSONArray("stillness_review")?.length()?:0)>0)return false
  if(listOf("changes","event_operations","risks","baseline_updates","household_signals","control_gestures","room_approaches").any{(analysis.optJSONArray(it)?.length()?:0)>0})return false
  val matches=analysis.optJSONArray("rule_matches")
  if((0 until (matches?.length()?:0)).any{i->matches?.opt(i)!=null&&matches.optJSONObject(i)?.optBoolean("matches",true)!=false})return false
  val sightings=analysis.optJSONArray("sightings")
  if((0 until (sightings?.length()?:0)).any{i->sightings?.optJSONObject(i)?.let{it.optJSONObject("motion")?.optBoolean("direct")==true || it.optString("member_identity")=="new" && it.optString("member_id").isNotBlank()}==true})return false
  return listOf("lens_obstruction","deep_analysis","screen_region").none{analysis.has(it)&&!analysis.isNull(it)}
 }

 fun detailReviewResult(raw:String,findRegion:Boolean):JSONObject{
  val text=raw.trim()
  require(text.isNotBlank()){"没有返回可核实的画面分析"}
  if(!findRegion)return JSONObject().put("review",text)
  val answer=runCatching{JSONObject(text.removePrefix("```json").removePrefix("```").removeSuffix("```").trim())}.getOrNull()
  val review=(answer?.opt("review") as? String)?.trim().orEmpty()
  if(review.isBlank())return JSONObject().put("review",text)
  val result=JSONObject().put("review",review)
  val box=answer?.optJSONArray("bbox_2d")
  val corners=if(box?.length()==4)List(4){(box.opt(it) as? Number)?.toDouble()?:Double.NaN} else emptyList()
  val region=if(corners.size==4&&corners.all{it in 0.0..999.0&&it==kotlin.math.floor(it)}&&corners[2]>corners[0]&&corners[3]>corners[1]){
   val (left,top,right,bottom)=corners
   val x=maxOf(0.0,left-25);val y=maxOf(0.0,top-25)
   JSONArray(listOf(x/1000,y/1000,(minOf(1000.0,right+25)-x)/1000,(minOf(1000.0,bottom+25)-y)/1000))
  }else answer?.optJSONArray("region")?:return result
  if(region.length()!=4)return result
  val values=List(4){(region.opt(it) as? Number)?.toDouble()?:Double.NaN}
  val (x,y,w,h)=values
  if(values.all{it.isFinite()}&&x>=0&&y>=0&&w>=.02&&h>=.02&&x+w<=1&&y+h<=1&&w*h<=.5)result.put("suggested_region",region)
  return result
 }
 fun resolveMemberReferences(analysis:JSONObject,ids:JSONArray?,continuityIds:Set<String> = emptySet()):JSONObject{
  val known=List(ids?.length()?:0){ids!!.optString(it)}
  val aliasPattern=Regex("P([1-8])")
  fun resolve(row:JSONObject){
   if(!row.has("member_id"))return
   val value=row.optString("member_id").trim()
   val alias=aliasPattern.matchEntire(value)
   val stable=if(alias==null)value else known.getOrNull(alias.groupValues[1].toInt()-1).orEmpty()
   row.put("member_id",stable.takeIf{it.isNotBlank()&&(it in known||it in continuityIds)}.orEmpty())
  }
  for(field in listOf("changes","sightings","activities","rule_matches","event_operations","household_signals","control_gestures")){
   val rows=analysis.optJSONArray(field)?:continue
   for(i in 0 until rows.length()){
    val row=rows.optJSONObject(i)?:continue
    resolve(row)
    row.optJSONObject("motion")?.let(::resolve)
    val companions=row.optJSONArray("co_participants")?:continue
    for(j in 0 until companions.length())companions.optJSONObject(j)?.let(::resolve)
   }
  }
  return analysis
 }
 fun promptContext(context:JSONObject):String{
  val emptyOptional=setOf("room_id","previous","elapsed_seconds","guidance","temporary","rules","corrections","scene_reference")
  for(key in emptyOptional)if(emptyPromptValue(context.opt(key)))context.remove(key)
  if(!context.optBoolean("screen_calibration_requested"))context.remove("screen_calibration_requested")
  context.optJSONObject("previous")?.let{previous->
   if(previous.optString("camera")==context.optString("camera"))previous.remove("camera")
   previous.optJSONObject("analysis")?.let{analysis->
    for(key in listOf("caption","changes","activities","sightings"))if(emptyPromptValue(analysis.opt(key)))analysis.remove(key)
   }
  }
  return context.toString()
 }
 private fun emptyPromptValue(value:Any?):Boolean=when(value){
  null,JSONObject.NULL->true
  is String->value.isBlank()
  is JSONArray->value.length()==0
  else->false
 }
 internal fun briefPrevious(event:JSONObject?,kernel:MeshKernel?=null):JSONObject?{
  if(event==null)return null
  val raw=event.optJSONObject("analysis")
  val input=if(raw==null||kernel==null)raw else JSONObject(kernel.call("videoPreviousIdentitySafe",JSONArray().put(raw).toString()))
  val caption=input?.let{it.optString("caption").ifBlank{it.optString("summary")}}?:event.optString("observation")
  val analysis=JSONObject().put("caption",caption.take(280))
  fun project(key:String,fields:List<String>,limit:Int){
   val from=input?.optJSONArray(key)?:return
   val out=JSONArray()
   for(i in 0 until minOf(from.length(),limit))when(val item=from.opt(i)){
    is String->out.put(item.take(160))
    is JSONObject->out.put(JSONObject().apply{for(field in fields)if(item.has(field))put(field,item.optString(field).take(140))})
   }
   analysis.put(key,out)
  }
  project("changes",listOf("subject","change","description","location","member_id"),6)
  project("activities",listOf("subject","member_id","type","status","target"),6)
  project("sightings",listOf("name","kind","member_id","position"),8)
  return JSONObject().put("camera",event.optString("camera")).put("at",event.optString("at")).put("analysis",analysis)
 }
 private fun isEventOperation(row:JSONObject?):Boolean =
  row!=null&&row.optString("action") in listOf("create","instant","update","end")&&
   (row.optString("importance") in listOf("low","normal","high")||row.isNull("importance")&&
    row.optString("action") in listOf("update","end")&&row.optString("event_id").isNotBlank())&&(row.opt("detail") as? String)?.isNotBlank()==true

 fun parse(text:String):JSONObject{
  val raw=text.trim()
  val fenced=Regex("```(?:json)?\\s*([\\s\\S]*?)```",RegexOption.IGNORE_CASE).findAll(raw).toList()
  val a=try{
   val tokener=org.json.JSONTokener(fenced.singleOrNull()?.groupValues?.get(1)?:raw)
   val value=tokener.nextValue()
   require(tokener.nextClean()=='\u0000')
   when{
    value is JSONArray&&value.length()>0&&(0 until value.length()).all{isEventOperation(value.optJSONObject(it))}->JSONObject().put("event_operations",value)
    value is JSONArray&&value.length()==1->value.getJSONObject(0)
    value is JSONObject&&isEventOperation(value)&&!value.has("event_operations")->JSONObject().put("event_operations",JSONArray().put(value))
    value is JSONObject->value
    else->error("无结构化结果")
   }
  }catch(_:Exception){throw IllegalArgumentException("视频模型返回了不完整或无效的 JSON")}
  val arrays=listOf("changes","event_operations","activities","sightings","risks","rule_matches","baseline_updates","visible_objects","stillness_resolved","household_signals","control_gestures")
  val objects=listOf("scene_comparison","deep_analysis","lens_obstruction","related_view_request","screen_region","possible_incident","stillness_watch")
  for(key in arrays)if(a.isNull(key))a.remove(key)
  val invalid=arrays.filter{a.has(it)&&a.optJSONArray(it)==null}
  require(invalid.isEmpty()){"视频分析未返回有效结构化结果：应为数组的字段 "+invalid.joinToString("、")}
  require(a.optBoolean("no_change")||arrays.any{a.optJSONArray(it)!=null}||objects.any{a.optJSONObject(it)!=null}||
   listOf("caption","summary","occupancy").any{(a.opt(it) as? String)?.isNotBlank()==true}){
   "视频分析未返回有效结构化结果：缺少有效字段（返回键："+a.keys().asSequence().take(12).map{it.replace(Regex("[^a-zA-Z0-9_]"),"").take(40)}.filter{it.isNotBlank()}.joinToString("、")+"）"
  }
  a.put("schema_version",2)
  if(!a.has("event_operations"))a.put("event_operations",JSONArray())
  val legacy=a.optJSONObject("possible_incident")
  val risks=a.optJSONArray("risks")?:JSONArray()
  if(legacy!=null&&(0 until risks.length()).none{i->risks.optJSONObject(i)?.let{
   it.optString("kind")==legacy.optString("kind")&&it.optString("evidence")==legacy.optString("evidence")
  }==true})a.put("risks",risks.put(legacy))
  return a
 }
 fun changes(a:JSONObject?):String{if(a==null)return "";val raw=a.opt("changes");val items=if(raw is JSONArray)(0 until raw.length()).map{raw.opt(it)}else if(raw is String)listOf(raw)else emptyList();return items.mapNotNull{c->when(c){is String->c.trim().takeUnless{it.matches(Regex("^(无|没有)(明显|显著|新增|新)?变化[。!！\\s]*$"))};is JSONObject->listOf(c.optString("subject"),c.optString("change").ifBlank{c.optString("description")},c.optString("location")).filter{it.isNotBlank()}.joinToString("；"){it.take(300)};else->null}}.filter{it.isNotBlank()}.joinToString("。").take(900)}
}
