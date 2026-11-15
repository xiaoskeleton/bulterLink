package com.xiaoyun.mesh
import org.json.*
object WikiReadMany{
 fun read(paths:JSONArray,reader:(String)->JSONObject):JSONObject{
  val names=(0 until paths.length()).map{paths.getString(it)}
  require(names.size in 1..8&&names.all{it.isNotBlank()}&&names.distinct().size==names.size){"请选择1至8个不同的Wiki路径"}
  var remaining=36000;val out=JSONArray()
  for(path in names){if(remaining<=0){out.put(JSONObject().put("path",path).put("not_loaded",true).put("reason","本次批量读取达到文字预算，请按需另读"));continue};val value=JSONObject(reader(path).toString());val text=value.optString("text");value.put("text",text.take(remaining)).put("truncated",value.optBoolean("truncated")||text.length>remaining);remaining-=minOf(text.length,remaining);out.put(value)}
  return JSONObject().put("documents",out).put("character_budget",36000)
 }
}
