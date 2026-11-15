package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import kotlin.math.abs
import kotlin.math.roundToInt

internal object AppearanceSimilarity {
 fun signature(jpeg:String):List<Int>?{
  val bytes=Base64.decode(jpeg,Base64.DEFAULT)
  val bitmap=BitmapFactory.decodeByteArray(bytes,0,bytes.size)?:return null
  val small=Bitmap.createScaledBitmap(bitmap,24,32,true)
  try{
   val pixels=IntArray(768)
   small.getPixels(pixels,0,24,0,0,24,32)
   fun color(index:Int,shift:Int)=(pixels[index] shr shift) and 255
   fun luma(index:Int)=(color(index,16)*3+color(index,8)*6+color(index,0))/10.0
   var min=255.0
   var max=0.0
   var detail=0.0
   var mean=0.0
   var count=0
   for(y in 3 until 29)for(x in 4 until 20){
    val i=y*24+x
    val l=luma(i)
    min=minOf(min,l);max=maxOf(max,l);mean+=l;count++
    detail+=abs(l-luma(i+1))+abs(l-luma(i+24))
   }
   if(max-min<35||mean/count !in 26.0..232.0||detail/(2*count)<4)return null
   return buildList{
    for(y in 4 until 28 step 4)for(x in 4 until 20 step 4)for(channel in listOf(16,8,0)){
     var sum=0
     for(dy in 0..3)for(dx in 0..3)sum+=color((y+dy)*24+x+dx,channel)
     add((sum/16.0).roundToInt())
    }
   }
  }finally{if(small!==bitmap)small.recycle();bitmap.recycle()}
 }
 fun distance(a:List<Int>,b:List<Int>):Double{
  if(a.size!=72||b.size!=72)return Double.POSITIVE_INFINITY
  return a.indices.sumOf{abs(a[it]-b[it])}/72.0
 }
}
