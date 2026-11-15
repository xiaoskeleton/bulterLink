package com.xiaoyun.mesh
import java.nio.ByteBuffer
import java.nio.ByteOrder
/** Streaming WAV commonly uses 0x7fffffff for unknown RIFF/data lengths. */
object CloudWav{
 fun normalize(input:ByteArray):ByteArray{require(input.size in 44..8000000){"语音模型未返回有效WAV音频"};val bytes=input.copyOf();
  fun tag(at:Int)=String(bytes,at,4,Charsets.US_ASCII)
  require(tag(0)=="RIFF"&&tag(8)=="WAVE"){"语音模型未返回WAV音频"};val b=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);var pos=12;var align=0;var chunks=0
  while(pos+8<=bytes.size&&chunks++<64){val length=b.getInt(pos+4).toLong()and 0xffffffffL;val available=bytes.size-pos-8
   if(tag(pos)=="fmt "){require(length>=16&&length<=available);align=b.getShort(pos+20).toInt()and 65535;require(align in 1..16)}
   if(tag(pos)=="data"){require(align>0);val actual=minOf(length,available.toLong()).toInt()/align*align;require(actual>0){"语音模型返回空音频"};b.putInt(4,bytes.size-8);b.putInt(pos+4,actual);return bytes}
   require(length<=available);pos+=8+length.toInt()+(length.toInt()and 1)
  };throw IllegalArgumentException("语音模型WAV缺少有效音轨")
 }
 fun deviceCheck(node:MeshNode):org.json.JSONObject{require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"));val source=java.io.File(node.app.filesDir,"test-results/qwen-tts-probe-194.bin");val fixed=java.io.File(node.app.cacheDir,"qwen-wav-check194.wav");try{fixed.writeBytes(normalize(source.readBytes()));val w=com.k2fsa.sherpa.onnx.WaveReader.readWave(fixed.path);require(w.samples.isNotEmpty());return org.json.JSONObject().put("stream_audio_decoded",true).put("samples",w.samples.size).put("rate",w.sampleRate).put("physical_writes",0)}finally{fixed.delete()}}
 fun checks():org.json.JSONObject{val a=ByteArray(52);val b=ByteBuffer.wrap(a).order(ByteOrder.LITTLE_ENDIAN);for((at,s)in listOf(0 to "RIFF",8 to "WAVE",12 to "fmt ",36 to "data"))s.toByteArray().copyInto(a,at);b.putInt(4,0x7fffffbf);b.putInt(16,16);b.putShort(20,1);b.putShort(22,1);b.putInt(24,24000);b.putInt(28,48000);b.putShort(32,2);b.putShort(34,16);b.putInt(40,0x7fffffff);val fixed=ByteBuffer.wrap(normalize(a)).order(ByteOrder.LITTLE_ENDIAN);require(fixed.getInt(4)==44&&fixed.getInt(40)==8);require(runCatching{normalize(ByteArray(10))}.isFailure);return org.json.JSONObject().put("stream_length_repaired",true).put("truncated_header_rejected",true)}
}
