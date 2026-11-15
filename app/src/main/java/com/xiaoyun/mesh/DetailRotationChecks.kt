package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

object DetailRotationChecks {
 fun run(node:MeshNode):JSONObject {
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val cases=JSONArray()
  val expected=mapOf(0 to "red",90 to "green",180 to "white",270 to "blue")
  for((degrees,color) in expected){
   val file=File(node.app.filesDir,"rotation-$degrees.mp4")
   require(file.isFile)
   val reader=MediaMetadataRetriever()
   val native=try{
    reader.setDataSource(file.path)
    val rotation=reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toInt()
    require(rotation!=null&&(rotation==0)==(degrees==0))
    val frame=reader.getFrameAtTime(500000,MediaMetadataRetriever.OPTION_CLOSEST)?:error("No native frame")
    try{corner(frame)}finally{frame.recycle()}
   }finally{reader.release()}
   val jpeg=Base64.decode(DetailFrame.extract(file,500,JSONArray(listOf(0.0,0.0,.25,.25))),Base64.DEFAULT)
   val bitmap=BitmapFactory.decodeByteArray(jpeg,0,jpeg.size)
   val detail=try{corner(bitmap)}finally{bitmap.recycle()}
   cases.put(JSONObject().put("rotation",degrees).put("expected",color).put("native",native).put("detail",detail).put("matched",detail==color))
  }
  return JSONObject().put("cases",cases).put("passed",(0 until cases.length()).all{cases.getJSONObject(it).getBoolean("matched")})
 }

 private fun corner(bitmap:Bitmap):String{
  val color=bitmap.getPixel(bitmap.width/4,bitmap.height/4)
  val r=Color.red(color);val g=Color.green(color);val b=Color.blue(color)
  return when{
   minOf(r,g,b)>160->"white"
   r>g&&r>b->"red"
   g>r&&g>b->"green"
   else->"blue"
  }
 }
}
