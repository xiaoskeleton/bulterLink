package com.xiaoyun.mesh
import org.json.*
object AgentTrace{
 fun request(mode:String,text:String)=if(mode=="archive")text.substringBefore('\n').take(500)else text
 fun receipts(rows:JSONArray):JSONArray=JSONArray((0 until rows.length()).map{val r=rows.getJSONObject(it);val response=r.optJSONObject("receipt")?:JSONObject();JSONObject().put("tool",r.optString("tool")).put("at",r.optString("at")).put("turn_id",r.optString("turn_id")).put("path",r.optJSONObject("arguments")?.optString("path")).put("error",response.opt("error")?:JSONObject.NULL)})
 val readOnly=setOf("query_household_events","read_events","read_household_recent","read_device_state","read_indoor_air","read_file","read_files","files","read_web","search","find_object","list_rooms","list_rules")
}
