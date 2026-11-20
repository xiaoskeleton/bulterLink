package com.xiaoyun.mesh
import org.json.*
import java.util.concurrent.ConcurrentHashMap
internal class NightSignals(private val node:MeshNode){
 private val cameras=ConcurrentHashMap<String,JSONObject>()
 private val sounds=ConcurrentHashMap<String,JSONObject>()
 private val source by lazy{node.app.assets.open("core/night-mode.js").bufferedReader().use{it.readText()}}
 @Volatile var active=false;private set
 @Volatile var illuminated=false
 fun validate(config:JSONObject){node.meshKernel.night(source,"validate",JSONArray().put(config).toString())}
 fun audioAllowed()=capture(JSONObject().put("audio",true).put("video",true)).getBoolean("audio")
 fun capture(manual:JSONObject):JSONObject{
  val config=config();if(config.length()==0)return manual
  return JSONObject(node.meshKernel.night(source,"capture",JSONArray().put(config).put(active).put(manual).put(minute()).toString()))
 }
 private fun minute():Int{val time=java.time.LocalTime.now();return time.hour*60+time.minute}
 private fun config()=node.store.get("config/night_mode")?.optJSONObject("value")?.optJSONObject("nodes")?.optJSONObject(node.id)?:JSONObject()
 fun tick(){if(!node.running)return;if(!config().optBoolean("enabled")){active=false;return};val now=System.currentTimeMillis();val result=JSONObject(node.meshKernel.night(source,"step",JSONArray().put(config()).put(status()).put(now).put(0).put(minute()).toString()));active=result.optBoolean("night")}

 @Synchronized fun frame(id:String,values:ByteArray,motion:Double,at:Long){
  val old=cameras[id]
  if(old!=null&&at-old.optLong("at")<900)return
  val sample=(values.indices step maxOf(1,values.size/1024)).map{values[it].toInt()and 255}
  if(sample.isEmpty())return
  val mean=sample.average();val contrast=kotlin.math.sqrt(sample.sumOf{(it-mean)*(it-mean)}/sample.size)
  val dark=sample.count{it<12}.toDouble()/sample.size
  val abrupt=old!=null&&old.optDouble("light")>mean/255*100+25
  val uncertain=(dark>.96&&contrast<4)||abrupt||old?.optBoolean("uncertain")==true&&at-old.optLong("uncertain_at")<30000
  cameras[id]=JSONObject().put("id",id).put("at",at).put("light",mean/255*100).put("contrast",contrast).put("motion",motion).put("monitoring",true)
   .put("uncertain",uncertain).put("uncertain_at",if(abrupt)at else old?.optLong("uncertain_at")?:0)
 }
 fun audio(id:String,energy:Double,at:Long){
  val old=sounds[id];val dbfs=20*kotlin.math.log10(maxOf(energy,.000001))
  val playback=node.echo.playingDuring(at-100,at+100);val window=old?.optLong("window_end")?:0
  val keep=at<window&&old?.optBoolean("playback")==playback
  sounds[id]=JSONObject().put("id",id).put("at",at).put("dbfs",if(keep)maxOf(dbfs,old?.optDouble("dbfs")?:-120.0)else dbfs)
   .put("window_end",if(keep)window else at+1200).put("playback",playback)
 }
 fun snapshot()=JSONObject().put("cameras",JSONArray(cameras.values.map{
  val v=JSONObject(it.toString()).put("room_id",node.rooms.roomId(it.getString("id")))
  val recent=node.store.get("observations/latest/"+it.getString("id"))?.optJSONObject("value")
  val obstruction=recent?.optJSONObject("analysis")?.optJSONObject("lens_obstruction")
  if(System.currentTimeMillis()-(recent?.optLong("time_ms")?:0)<60000&&(obstruction?.optDouble("coverage",0.0)?:0.0)>=.7&&(obstruction?.optDouble("confidence",0.0)?:0.0)>=.85)v.put("blocked",true)
  v
 }))
  .put("audio",JSONArray(sounds.values.map{JSONObject(it.toString()).put("room_id",node.rooms.roomId(it.getString("id")))}))
 fun destinations():JSONArray{
  val nodes=node.store.get("config/night_mode")?.optJSONObject("value")?.optJSONObject("nodes")?:return JSONArray()
  val rooms=linkedMapOf<String,JSONObject>()
  for(id in nodes.keys()){
   val c=nodes.optJSONObject(id)?:continue
   if(c.optBoolean("enabled")&&c.optBoolean("lighting")&&c.optString("lightMode")=="passage"){
    val room=node.rooms.roomId(id);if(room.isNotBlank())rooms[room]=JSONObject().put("room_id",room).put("name",node.rooms.location(id,""))
   }
  }
  return JSONArray(rooms.values.toList())
 }
 fun status():JSONObject{
  val room=node.rooms.roomId(node.id);val camera=JSONArray();val audio=JSONArray()
  fun append(input:JSONObject?){
   if(input==null)return
   for((key,out)in listOf("cameras" to camera,"audio" to audio)){
    val all=input.optJSONArray(key)?:continue
    for(i in 0 until all.length()){val v=all.optJSONObject(i)?:continue;if(room.isNotBlank()&&v.optString("room_id")==room)out.put(v)}
   }
  }
  val approaches=JSONArray()
  val policy=config()
  if(room.isNotBlank()&&policy.optBoolean("enabled")&&policy.optBoolean("lighting")&&policy.optString("lightMode")=="passage"){
   val observations=node.store.prefix("observations/latest/",128)
   for(k in observations.keys()){
    val observation=observations.optJSONObject(k)?:continue
    val at=observation.optLong("time_ms")
    if(System.currentTimeMillis()-at>15000)continue
    val rows=observation.optJSONObject("analysis")?.optJSONArray("room_approaches")?:continue
    for(i in 0 until rows.length()){
     val row=rows.optJSONObject(i)?:continue
     if(row.optString("destination_room_id")==room)approaches.put(JSONObject(row.toString()).put("at",at))
    }
   }
  }
  append(snapshot())
  for(p in node.peers.values)if(p.optBoolean("trusted")&&System.currentTimeMillis()-p.optLong("seenAt")<8000)append(p.optJSONObject("resources")?.optJSONObject("night_inputs"))
  return JSONObject().put("self_illuminated",illuminated).put("config",node.store.get("config/night_mode")?.optJSONObject("value")?.optJSONObject("nodes")?.optJSONObject(node.id)?:JSONObject())
   .put("room_id",room).put("cameras",camera).put("audio",audio).put("approaches",approaches)
 }
}
