package com.xiaoyun.mesh
import org.json.*
import java.io.*
import java.net.*
import java.nio.*

/** Open HTTP streams are adapters, not a claim that proprietary Xiaomi/PPCS cameras expose these URLs. */
class ExternalConnection(val node:MeshNode,val source:String,val address:String){
 @Volatile private var connection:HttpURLConnection?=null
 private var fixture:EmulatorStream?=null
 fun open():InputStream{if(address in listOf("fixture://video","fixture://audio")){val stream=EmulatorStream(node,address.endsWith("video"));fixture=stream;return stream.input};val url=URL(address);require(url.protocol in listOf("http","https")&&url.userInfo==null);val c=url.openConnection() as HttpURLConnection;connection=c;node.connections.add(c);c.instanceFollowRedirects=false;c.connectTimeout=2500;c.readTimeout=5000
  val credentials=node.externalInputs.credentials(source);if(credentials!=null){val bearer=credentials.optString("bearer");if(bearer.isNotBlank())c.setRequestProperty("Authorization","Bearer "+bearer)else if(credentials.has("username"))c.setRequestProperty("Authorization","Basic "+android.util.Base64.encodeToString((credentials.getString("username")+":"+credentials.optString("password")).toByteArray(),android.util.Base64.NO_WRAP))}
  require(c.responseCode in 200..299){"外部音视频源 HTTP ${c.responseCode}"};return BufferedInputStream(c.inputStream,65536)
 }
 fun close(){fixture?.close();fixture=null;connection?.let{it.disconnect();node.connections.remove(it)};connection=null}
}
/** RIFF PCM16 mono/stereo WAV streams, resampled incrementally to the existing 16kHz pipeline. */
class WavStreamReader(val connection:ExternalConnection):PcmReader{
 override val state get()=android.media.AudioRecord.STATE_INITIALIZED
 private var input:DataInputStream?=null;private var rate=16000;private var channels=1;private val ready=java.util.ArrayDeque<Short>();private var last:Short?=null;private var position=0.0
 private fun intLE(bytes:ByteArray,offset:Int)=ByteBuffer.wrap(bytes,offset,4).order(ByteOrder.LITTLE_ENDIAN).int
 override fun startRecording(){val stream=DataInputStream(connection.open());input=stream;val head=ByteArray(12);stream.readFully(head);require(String(head,0,4)=="RIFF"&&String(head,8,4)=="WAVE"){"音频源需提供PCM WAV流"};var format=false;var total=12
  while(total<65536){val chunk=ByteArray(8);stream.readFully(chunk);val kind=String(chunk,0,4);val size=intLE(chunk,4);total+=8;if(kind=="data"){require(format){"WAV缺少fmt头"};return};require(size in 0..65536&&total+size<=65536){"WAV头过大"};val bytes=ByteArray(size);stream.readFully(bytes);if(size%2!=0)stream.readByte();total+=size+(size%2);if(kind=="fmt "){require(size>=16);val b=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);require(b.short.toInt()==1){"仅支持PCM WAV"};channels=b.short.toInt();rate=b.int;b.int;b.short;require(b.short.toInt()==16&&channels in 1..2&&rate in 8000..48000){"音频需为8–48kHz、单/双声道、16bit PCM"};format=true}}
  throw Exception("未发现WAV音轨")
 }
 override fun read(samples:ShortArray,offset:Int,count:Int):Int{val stream=input?:throw EOFException("音频源未连接");var copied=0;while(copied<count){if(ready.isEmpty()){val raw=ByteArray(512*channels*2);stream.readFully(raw);val b=ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);val mono=ShortArray(512+(if(last==null)0 else 1));var cursor=0;last?.let{mono[cursor++]=it};repeat(512){var sum=0;repeat(channels){sum+=b.short.toInt()};mono[cursor++]=(sum/channels).toShort()};while(position<mono.size-1){val index=position.toInt();val fraction=position-index;ready.add((mono[index]*(1-fraction)+mono[index+1]*fraction).toInt().coerceIn(-32768,32767).toShort());position+=rate/16000.0};position-=mono.size-1;last=mono.last()};while(ready.isNotEmpty()&&copied<count)samples[offset+copied++]=ready.removeFirst()};return copied}
 override fun stop(){connection.close();runCatching{input?.close()}}
 override fun release(){stop();input=null;ready.clear()}
}
object MjpegFrames{
 fun read(input:InputStream,active:()->Boolean,frame:(ByteArray)->Unit){var previous=-1;var bytes:ByteArrayOutputStream?=null;while(active()){val next=input.read();if(next<0)throw EOFException("视频源断开");if(bytes==null){if(previous==255&&next==216){bytes=ByteArrayOutputStream();bytes.write(255);bytes.write(216)}}else{bytes.write(next);require(bytes.size()<=4000000){"视频帧超过4MB"};if(previous==255&&next==217){frame(bytes.toByteArray());bytes=null}};previous=next}}
}
