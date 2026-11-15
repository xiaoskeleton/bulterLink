package com.xiaoyun.mesh
/** Camera HALs may timestamp in BOOTTIME; shared microphone PCM uses MONOTONIC. */
class VideoPtsClock{
 private var offset:Long?=null
 fun clear(){offset=null}
 fun normalize(pts:Long,mono:Long=System.nanoTime()/1000,boot:Long=android.os.SystemClock.elapsedRealtimeNanos()/1000):Long{if(offset==null){val dm=kotlin.math.abs(pts-mono);val db=kotlin.math.abs(pts-boot);offset=when{db<dm&&db<10000000->boot-mono;dm<10000000->0;else->pts-mono}};return pts-offset!!}
 companion object{fun checks(){val mono=123000000L;val boot=mono+5400000000L;val a=VideoPtsClock();require(a.normalize(boot-50000,mono,boot)==mono-50000);require(a.normalize(boot+100000,mono+150000,boot+150000)==mono+100000);val b=VideoPtsClock();require(b.normalize(mono-50000,mono,boot)==mono-50000)}}
}
