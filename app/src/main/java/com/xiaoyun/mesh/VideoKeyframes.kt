package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.util.Base64
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.util.Locale
import kotlin.math.abs

internal object VideoKeyframes {
 fun select(frames:List<ContinuousCamera.Frame>):List<ContinuousCamera.Frame>{
  if(frames.size<=4)return frames
  val first=frames.first()
  val last=frames.last()
  val peak=frames.subList(1,frames.lastIndex).maxBy{it.score}
  val kept=mutableListOf(first,peak,last)
  val spacing=minOf(333.0,(last.time-first.time)/5.0)
  val fourth=frames.asSequence().filter{it !in kept}.map{frame->frame to kept.minOf{abs(frame.time-it.time)}}
   .filter{it.second>=spacing}.maxWithOrNull(compareBy<Pair<ContinuousCamera.Frame,Long>>{it.first.score}.thenBy{it.second})
  fourth?.let{kept.add(it.first)}
  return kept.sortedBy{it.time}
 }

 fun sheets(frames:JSONArray):List<String>{
  return (0 until frames.length()).chunked(6).flatMap{indices->
   val group=JSONArray(indices.map{frames.getJSONObject(it)})
   val packed=runCatching{sheet(group)}.getOrNull()
   if(packed!=null)listOf(packed)else indices.map{frames.getJSONObject(it).getString("jpeg")}
  }
 }

 fun sheet(frames:JSONArray):String?{
  if(frames.length() !in 2..6)return null
  val first=Base64.decode(frames.getJSONObject(0).getString("jpeg"),Base64.NO_WRAP)
  val bounds=BitmapFactory.Options().apply{inJustDecodeBounds=true}
  BitmapFactory.decodeByteArray(first,0,first.size,bounds)
  if(bounds.outWidth<=0||bounds.outHeight<=0)return null
  val scale=minOf(1.0,576.0/maxOf(bounds.outWidth,bounds.outHeight))
  val width=(bounds.outWidth*scale).toInt().coerceAtLeast(1)
  val photoHeight=(bounds.outHeight*scale).toInt().coerceAtLeast(1)
  val height=photoHeight+22
  val columns=if(frames.length()>4)3 else frames.length()
  val rows=(frames.length()+columns-1)/columns
  val output=Bitmap.createBitmap(width*columns,height*rows,Bitmap.Config.ARGB_8888)
  try{
   val canvas=Canvas(output)
   canvas.drawColor(Color.rgb(23,23,23))
   val imagePaint=Paint(Paint.FILTER_BITMAP_FLAG)
   val textPaint=Paint(Paint.ANTI_ALIAS_FLAG).apply{color=Color.WHITE;textSize=16f}
   for(i in 0 until frames.length()){
    val frame=frames.getJSONObject(i)
    val offset=frame.optDouble("offset_ms")
    if(!offset.isFinite())return null
    val bytes=Base64.decode(frame.getString("jpeg"),Base64.NO_WRAP)
    val image=BitmapFactory.decodeByteArray(bytes,0,bytes.size)?:return null
    try{
     val scale=minOf(1f,width.toFloat()/image.width,photoHeight.toFloat()/image.height)
     val w=image.width*scale
     val h=image.height*scale
     val x=(i%columns)*width
     val y=(i/columns)*height
     val left=x+(width-w)/2
     val top=y+(photoHeight-h)/2
     canvas.drawBitmap(image,null,RectF(left,top,left+w,top+h),imagePaint)
     canvas.drawText(String.format(Locale.ROOT,"%d  %+.2fs",i+1,offset/1000),x+10f,y+height-7f,textPaint)
    }finally{image.recycle()}
   }
   return ByteArrayOutputStream().use{buffer->
    output.compress(Bitmap.CompressFormat.JPEG,88,buffer)
    buffer.toByteArray().takeIf{it.size in 101..400000}?.let{Base64.encodeToString(it,Base64.NO_WRAP)}
   }
  }finally{output.recycle()}
 }
}
