package com.xiaoyun.mesh
import java.nio.ByteBuffer
import org.json.JSONObject
/** On-device luma change detection with masking, exposure compensation, and a local tile check. The project was inspired by Miloco’s visual-gating approach.
 * Design reference: https://github.com/XiaoMi/xiaomi-miloco/blob/main/backend/miloco/src/miloco/perception/engine/gate/visual_gate.py
 * No VLM/model call occurs here. */
class VisualGate{
 private var previous:ByteArray?=null
 private var twoFramesBack:ByteArray?=null
 fun score(gray:ByteArray,mask:BooleanArray?=null):Double{
  val old=previous
  val earlier=twoFramesBack
  twoFramesBack=old
  previous=gray
  return if(old==null)0.0 else difference(old,gray,mask,earlier)
 }
 fun difference(old:ByteArray,gray:ByteArray,mask:BooleanArray?=null,earlier:ByteArray?=null,width:Int=if(gray.size==448*448)448 else gray.size,changedPixels:ByteArray?=null):Double{
  if(old.size!=gray.size||width<=0||gray.size%width!=0)return 0.0
  val count=gray.size
  var sx=0.0;var sy=0.0;var sxx=0.0;var sxy=0.0;var raw=0;var used=0
  for(i in gray.indices){
   if(mask?.get(i)==true)continue
   val x=old[i].toInt() and 255
   val y=gray[i].toInt() and 255
   used++;sx+=x;sy+=y;sxx+=x*x;sxy+=x*y
   if(kotlin.math.abs(y-x)>25)raw++
  }
  if(used==0)return 0.0
  val variance=sxx/used-(sx/used)*(sx/used)
  val gain=if(variance<4)1.0 else ((sxy/used-sx*sy/used/used)/variance).coerceIn(.5,2.0)
  val offset=(sy/used-gain*sx/used).coerceIn(-60.0,60.0)
  if(kotlin.math.abs((sy-sx)/used)>=30||gain<.65||gain>1.5){
   // Filter a near-uniform exposure bounce only when the picture returns to its prior state.
   if(earlier!=null&&matchesEarlier(earlier,gray,mask,used)&&isUniformExposure(old,gray,mask,variance,sx/used,sy/used,sxy/used,used,width))return 0.0
   changedPixels?.let{for(i in gray.indices)if(mask?.get(i)!=true&&kotlin.math.abs((gray[i].toInt() and 255)-(old[i].toInt() and 255))>25)it[i]=1}
   return raw.toDouble()/count
  }
  val height=count/width
  val values=DoubleArray(width)
  val sorted=DoubleArray(width)
  val positions=IntArray(width)
  val tiles=IntArray(48)
  var changed=0
  for(row in 0 until height){
   val start=row*width
   var visible=0
   for(x in 0 until width){
    val i=start+x
    if(mask?.get(i)==true)continue
    values[visible]=(gray[i].toInt() and 255)-(gain*(old[i].toInt() and 255)+offset)
    sorted[visible]=values[visible]
    positions[visible++]=x
   }
   if(visible==0)continue
   java.util.Arrays.sort(sorted,0,visible)
   val median=sorted[visible/2].coerceIn(-30.0,30.0)
   val tileRow=(row*6/height)*8
   for(j in 0 until visible)if(kotlin.math.abs(values[j]-median)>25){
    changed++
    changedPixels?.set(start+positions[j],1)
    tiles[tileRow+positions[j]*8/width]++
   }
  }
  val global=changed.toDouble()/count
  if(global<.002||global>=.012||height<6||width<8)return global
  val tilePixels=((width+7)/8)*((height+5)/6)
  val local=tiles.max().toDouble()/tilePixels
  return if(local>=.25)maxOf(global,minOf(.04,local*.10))else global
 }
 private fun matchesEarlier(earlier:ByteArray,current:ByteArray,mask:BooleanArray?,used:Int):Boolean{
  if(earlier.size!=current.size)return false
  var different=0
  for(i in current.indices){
   if(mask?.get(i)==true)continue
   if(kotlin.math.abs((earlier[i].toInt() and 255)-(current[i].toInt() and 255))>5&&++different*1000>used)return false
  }
  return true
 }
 private fun isUniformExposure(old:ByteArray,current:ByteArray,mask:BooleanArray?,variance:Double,meanOld:Double,meanNew:Double,cross:Double,used:Int,width:Int):Boolean{
  val gain=if(variance<4)1.0 else ((cross-meanOld*meanNew)/variance).coerceIn(.2,5.0)
  val offset=meanNew-gain*meanOld
  val height=current.size/width
  if(width<8||height<6)return false
  val tiles=IntArray(48)
  var residuals=0
  for(i in current.indices){
   if(mask?.get(i)==true)continue
   val predicted=(gain*(old[i].toInt() and 255)+offset).coerceIn(0.0,255.0)
   if(kotlin.math.abs((current[i].toInt() and 255)-predicted)<=12)continue
   if(++residuals*1000>used)return false
   val tile=(i/width*6/height)*8+(i%width)*8/width
   if(++tiles[tile]>maxOf(1,current.size/16384))return false
  }
  return true
 }
 fun sample(buffer:ByteBuffer,width:Int,height:Int,rowStride:Int,pixelStride:Int):ByteArray{val result=ByteArray(448*448);val offset=buffer.position();for(y in 0 until 448){val top=y*height/448;val bottom=maxOf(top+1,(y+1)*height/448).coerceAtMost(height);for(x in 0 until 448){val left=x*width/448;val right=maxOf(left+1,(x+1)*width/448).coerceAtMost(width);var sum=0;var count=0;for(sy in top until bottom)for(sx in left until right){sum+=buffer.get(offset+sy*rowStride+sx*pixelStride).toInt()and 255;count++};result[y*448+x]=(sum/maxOf(1,count)).toByte()}};return result}
 companion object{fun checks():JSONObject{val g=VisualGate();val still=ByteArray(448*448){100};require(g.score(still)==0.0);require(g.score(still.copyOf())==0.0);require(g.score(ByteArray(still.size){110})==0.0);val moving=ByteArray(still.size){110};for(i in 0 until moving.size/20)moving[i]=200.toByte();val ratio=g.score(moving);require(ratio>.049&&ratio<.051);require(g.score(moving.copyOf())==0.0);return JSONObject().put("synthetic",true).put("cold_start",true).put("static_skipped",true).put("low_pixel_noise_skipped",true).put("changed_area_ratio",ratio).put("no_model_calls",true)}}
}
