package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.abs
import kotlin.math.sqrt

internal object ObjectOverlay{
 data class Candidate(val label:String,val box:JSONArray,val jpeg:String,val sameCamera:Boolean,val frameId:String="")
 data class Result(val confirmed:Set<String>,val first:String?,val history:String?)
 private fun bounds(image:Bitmap,box:JSONArray)=Rect(
  box.getInt(0)*image.width/1000,box.getInt(1)*image.height/1000,
  box.getInt(2)*image.width/1000,box.getInt(3)*image.height/1000
 )
 private fun pixels(image:Bitmap,box:Rect):List<Int>{
  if(box.width()<2||box.height()<2)return emptyList()
  return List(144){i->
   val pixel=image.getPixel(box.left+(i%12*2+1)*box.width()/24,box.top+(i/12*2+1)*box.height()/24)
   (Color.red(pixel)*299+Color.green(pixel)*587+Color.blue(pixel)*114)/1000
  }
 }
 private fun agrees(first:Bitmap,old:Bitmap,box:JSONArray):Boolean{
  if(abs(first.width.toDouble()/first.height-old.width.toDouble()/old.height)>.01)return false
  val a=pixels(first,bounds(first,box));val b=pixels(old,bounds(old,box))
  if(a.isEmpty()||b.isEmpty())return false
  fun contrast(values:List<Int>):Double{val mean=values.average();return sqrt(values.map{(it-mean)*(it-mean)}.average())}
  return contrast(a)>=18&&contrast(b)>=18&&a.zip(b).map{(left,right)->abs(left-right)}.average()<=9
 }
 private fun mark(image:Bitmap,candidate:Candidate){
  val frame=bounds(image,candidate.box)
  val canvas=Canvas(image)
  val paint=Paint(Paint.ANTI_ALIAS_FLAG)
  paint.color=Color.rgb(82,245,218);paint.style=Paint.Style.STROKE;paint.strokeWidth=maxOf(2f,image.width/220f)
  canvas.drawRect(frame,paint)
  paint.style=Paint.Style.FILL;paint.textSize=maxOf(15f,image.width/35f)
  val height=paint.textSize+4;val top=(frame.top-height).coerceAtLeast(0f)
  paint.color=Color.rgb(16,42,43)
  canvas.drawRect(frame.left.toFloat(),top,frame.left+paint.measureText(candidate.label)+10,top+height,paint)
  paint.color=Color.WHITE;canvas.drawText(candidate.label,frame.left+4f,top+paint.textSize,paint)
 }
 private fun encode(bitmap:Bitmap):String{
  val out=ByteArrayOutputStream()
  bitmap.compress(Bitmap.CompressFormat.JPEG,85,out)
  return Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP)
 }
 fun render(jpeg:ByteArray,rows:List<Candidate>):Result{
  val first=BitmapFactory.decodeByteArray(jpeg,0,jpeg.size)?:return Result(emptySet(),null,null)
  val annotated=first.copy(Bitmap.Config.ARGB_8888,true)
  val confirmed=LinkedHashSet<String>()
  val historical=ArrayList<Bitmap>()
  try{
   for(group in rows.groupBy{it.frameId.ifBlank{it.jpeg}}.values){
    val bytes=Base64.decode(group.first().jpeg,Base64.NO_WRAP)
    val old=BitmapFactory.decodeByteArray(bytes,0,bytes.size)?:continue
    try{
     val unmatched=group.filter{row->
      val aligned=row.sameCamera&&agrees(first,old,row.box)
      if(aligned){confirmed.add(row.label);mark(annotated,row)}
      !aligned
     }
     if(unmatched.isEmpty())continue
     val crop=Rect(bounds(old,unmatched.first().box))
     for(row in unmatched){crop.union(bounds(old,row.box));mark(old,row)}
     crop.inset(-old.width/10,-old.height/10)
     if(!crop.intersect(0,0,old.width,old.height))continue
     val scale=minOf(400.0/crop.width(),260.0/crop.height(),1.0)
     val cell=Bitmap.createBitmap((crop.width()*scale).toInt().coerceAtLeast(1),(crop.height()*scale).toInt().coerceAtLeast(1),Bitmap.Config.ARGB_8888)
     Canvas(cell).drawBitmap(old,crop,Rect(0,0,cell.width,cell.height),Paint(Paint.FILTER_BITMAP_FLAG))
     historical.add(cell)
    }finally{old.recycle()}
   }
   val history=if(historical.isEmpty())null else {
    val lines=historical.chunked(2)
    val sheet=Bitmap.createBitmap(lines.maxOf{line->line.sumOf{it.width}},lines.sumOf{line->line.maxOf{it.height}},Bitmap.Config.ARGB_8888)
    try{
     val canvas=Canvas(sheet);canvas.drawColor(Color.rgb(23,23,23))
     var y=0f
     for(line in lines){
      var x=0f
      for(cell in line){canvas.drawBitmap(cell,x,y,null);x+=cell.width}
      y+=line.maxOf{it.height}
     }
     encode(sheet)
    }finally{sheet.recycle()}
   }
   return Result(confirmed,if(confirmed.isEmpty())null else encode(annotated),history)
  }finally{historical.forEach{it.recycle()};annotated.recycle();first.recycle()}
 }
}
