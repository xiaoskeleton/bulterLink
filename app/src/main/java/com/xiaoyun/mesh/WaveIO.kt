package com.xiaoyun.mesh
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.io.File
object WaveIO{fun write(file:File,samples:FloatArray,rate:Int){file.parentFile?.mkdirs();val out=ByteBuffer.allocate(44+samples.size*2).order(ByteOrder.LITTLE_ENDIAN);out.put("RIFF".toByteArray());out.putInt(36+samples.size*2);out.put("WAVEfmt ".toByteArray());out.putInt(16);out.putShort(1);out.putShort(1);out.putInt(rate);out.putInt(rate*2);out.putShort(2);out.putShort(16);out.put("data".toByteArray());out.putInt(samples.size*2);for(v in samples)out.putShort((v.coerceIn(-1f,1f)*32767).toInt().toShort());file.writeBytes(out.array())}}
