package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.roundToInt

object DetailFrame{
 fun extract(file:File,offsetMs:Long,region:JSONArray?,quality:Int=92):String{
  val coords=if(region==null)listOf(0.0,0.0,1.0,1.0) else {
   require(region.length()==4){"区域必须是左、上、宽、高四个比例"}
   (0..3).map{region.getDouble(it)}
  }
  val (x,y,w,h)=coords
  require(coords.all{it.isFinite()}&&x>=0&&y>=0&&w>=.02&&h>=.02&&x+w<=1.000001&&y+h<=1.000001){"无效的放大区域"}
  val reader=MediaMetadataRetriever()
  val images=linkedSetOf<Bitmap>()
  try{
   reader.setDataSource(file.path)
   val frame=reader.getFrameAtTime(offsetMs*1000,MediaMetadataRetriever.OPTION_CLOSEST)?:error("原始录像取帧失败")
   images.add(frame)
   // The retriever applies the MP4 display rotation before returning the bitmap.
   val left=(x*frame.width).roundToInt().coerceIn(0,frame.width-1)
   val top=(y*frame.height).roundToInt().coerceIn(0,frame.height-1)
   val right=((x+w)*frame.width).roundToInt().coerceIn(left+1,frame.width)
   val bottom=((y+h)*frame.height).roundToInt().coerceIn(top+1,frame.height)
   val crop=Bitmap.createBitmap(frame,left,top,right-left,bottom-top)
   images.add(crop)
   val ratio=minOf(1.0,1600.0/maxOf(crop.width,crop.height))
   val fitted=if(ratio==1.0)crop else Bitmap.createScaledBitmap(crop,(crop.width*ratio).roundToInt(),(crop.height*ratio).roundToInt(),true)
   images.add(fitted)
   val bytes=ByteArrayOutputStream().use{out->fitted.compress(Bitmap.CompressFormat.JPEG,quality,out);out.toByteArray()}
   require(bytes.size<=1200000){"细节图片过大，请缩小选区"}
   return Base64.encodeToString(bytes,Base64.NO_WRAP)
  }finally{images.forEach{it.recycle()};reader.release()}
 }
}
