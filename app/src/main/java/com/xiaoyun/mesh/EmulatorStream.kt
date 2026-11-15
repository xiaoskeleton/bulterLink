package com.xiaoyun.mesh
import android.graphics.*
import java.io.*
import java.nio.*
/** Debug emulator-only generated media. No camera, microphone, network socket or household credential. */
class EmulatorStream(val node:MeshNode,val video:Boolean){
 val input=PipedInputStream(131072);private val output=PipedOutputStream(input);@Volatile private var active=true
 init{require(android.os.Build.HARDWARE in listOf("ranchu","goldfish")&&(node.app.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)!=0)
  node.pool.submit{try{if(video){val images=(0..1).map{i->val image=Bitmap.createBitmap(320,240,Bitmap.Config.ARGB_8888);val canvas=Canvas(image);canvas.drawColor(if(i==0)Color.DKGRAY else Color.LTGRAY);canvas.drawRect((30+i*80).toFloat(),60f,(100+i*80).toFloat(),180f,Paint().apply{color=Color.BLUE});val bytes=ByteArrayOutputStream();image.compress(Bitmap.CompressFormat.JPEG,70,bytes);image.recycle();bytes.toByteArray()};var index=0;while(active&&node.running){val bytes=images[(index++/10)%2];output.write(("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "+bytes.size+"\r\n\r\n").toByteArray());output.write(bytes);output.write("\r\n".toByteArray());output.flush();Thread.sleep(100)}}else{val header=ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);header.put("RIFF".toByteArray()).putInt(Int.MAX_VALUE).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16).put("data".toByteArray()).putInt(Int.MAX_VALUE);output.write(header.array());while(active&&node.running){output.write(ByteArray(1024));output.flush();Thread.sleep(32)}}}catch(_:Exception){}finally{runCatching{output.close()}}}
 }
 fun close(){active=false;runCatching{input.close()};runCatching{output.close()}}
}
