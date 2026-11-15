package com.xiaoyun.mesh

import org.json.JSONArray

class ScreenMask {
 private var signature=""
 private var cached:BooleanArray?=null

 fun forFrame(region:JSONArray?,rotation:Int,width:Int=448,height:Int=448):BooleanArray? {
  val key="$width:$height:$rotation:$region"
  if(key==signature)return cached
  signature=key
  cached=null
  if(region?.length()!=4)return null
  val x=region.optDouble(0);val y=region.optDouble(1)
  val w=region.optDouble(2);val h=region.optDouble(3)
  if(!listOf(x,y,w,h).all{it.isFinite()}||x<0||y<0||w<=0||h<=0||x+w>1.000001||y+h>1.000001||w*h>.35)return null
  cached=BooleanArray(width*height){i->
   val u=(i%width+.5)/width;val v=(i/width+.5)/height
   val a=when(rotation){90->1-v;180->1-u;270->v;else->u}
   val b=when(rotation){90->u;180->1-v;270->1-u;else->v}
   a>=x&&a<x+w&&b>=y&&b<y+h
  }
  return cached
 }
}
