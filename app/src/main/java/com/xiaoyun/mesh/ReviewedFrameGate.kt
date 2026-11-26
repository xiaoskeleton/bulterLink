package com.xiaoyun.mesh

import android.graphics.Bitmap
import android.graphics.BitmapFactory

internal class ReviewedFrameGate {
 private val visualGate=VisualGate()
 private var reference:ByteArray?=null
 var referenceAt=0L
  private set
 val hasReference get()=reference!=null
 private var candidate:ByteArray?=null
 private var candidateSince=0L
 private var lastCandidate=0L

 fun clearCandidate(){candidate=null}
 fun remember(at:Long,luma:ByteArray):Boolean{
  if(at<=referenceAt||luma.size!=2304)return false
  reference=luma
  referenceAt=at
  clearCandidate()
  return true
 }

 fun score(at:Long,luma:ByteArray,motion:Double,threshold:Double,mask:BooleanArray?,measure:((ByteArray,ByteArray)->Double)?=null,settleThreshold:Double=threshold):Double{
  val old=reference?:return 0.0
  if(at<=referenceAt)return 0.0
  val difference=measure?.invoke(old,luma)?:visualGate.difference(old,luma,mask,width=64)
  if(difference<threshold){clearCandidate();return 0.0}
  val start=candidate
  if(start==null||at-lastCandidate>1500||motion>=settleThreshold||
   visualGate.difference(start,luma,mask,width=64)>=settleThreshold){
   candidate=luma
   candidateSince=at
   lastCandidate=at
   return 0.0
  }
  lastCandidate=at
  return if(at-candidateSince>=3000)difference else 0.0
 }

 companion object{
  fun luma(jpeg:ByteArray):ByteArray?{
   val image=BitmapFactory.decodeByteArray(jpeg,0,jpeg.size,BitmapFactory.Options().apply{inSampleSize=4})?:return null
   val scaled=Bitmap.createScaledBitmap(image,64,36,true)
   try{
    val pixels=IntArray(2304)
    scaled.getPixels(pixels,0,64,0,0,64,36)
    return ByteArray(pixels.size){i->
     val p=pixels[i]
     (((p shr 16 and 255)*77+(p shr 8 and 255)*150+(p and 255)*29) shr 8).toByte()
    }
   }finally{
    if(scaled!==image)scaled.recycle()
    image.recycle()
   }
  }
 }
}
