package com.xiaoyun.mesh
import android.media.*
interface PcmReader{
 val state:Int
 val lastReadStartNanos:Long get()=0L
 fun startRecording()
 fun read(samples:ShortArray,offset:Int,count:Int):Int
 fun stop()
 fun release()
}
class MicrophoneReader(size:Int,private val echoCancellation:Boolean=true):PcmReader{
 companion object{val aecAvailable by lazy{runCatching{android.media.audiofx.AcousticEchoCanceler.isAvailable()}.getOrDefault(false)}}
 private var source=MediaRecorder.AudioSource.VOICE_RECOGNITION
 private fun create(size:Int,echo:Boolean):AudioRecord{if(echo){val r=runCatching{AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,size)}.getOrNull();if(r?.state==AudioRecord.STATE_INITIALIZED){source=MediaRecorder.AudioSource.VOICE_COMMUNICATION;return r};r?.release()};return AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,size)}
 val recorder=create(size,echoCancellation)
 private val aec=if(echoCancellation&&aecAvailable)runCatching{android.media.audiofx.AcousticEchoCanceler.create(recorder.audioSessionId)?.apply{enabled=true}}.getOrNull()else null
 fun processingStatus()=org.json.JSONObject().put("engine",if(aec?.enabled==true)"android-aec"else if(echoCancellation)"system-communication"else"off").put("aec_available",aecAvailable).put("aec_enabled",aec?.enabled==true).put("source",if(source==MediaRecorder.AudioSource.VOICE_COMMUNICATION)"VOICE_COMMUNICATION"else"VOICE_RECOGNITION")
 private val hardwareStamp=AudioTimestamp()
 private var framesRead=0L
 private var nextSampleNanos=0L
 override var lastReadStartNanos=0L;private set
 override val state get()=recorder.state
 override fun startRecording(){framesRead=0;nextSampleNanos=0;lastReadStartNanos=0;recorder.startRecording()}
 override fun read(samples:ShortArray,offset:Int,count:Int):Int{
  val n=recorder.read(samples,offset,count);if(n<=0)return n
  framesRead+=n;val duration=n*1000000000L/16000
  val hardware=recorder.getTimestamp(hardwareStamp,AudioTimestamp.TIMEBASE_MONOTONIC)==AudioRecord.SUCCESS
  val end=if(hardware)hardwareStamp.nanoTime+(framesRead-hardwareStamp.framePosition)*1000000000L/16000 else if(nextSampleNanos>0)nextSampleNanos+duration else System.nanoTime()
  lastReadStartNanos=end-duration;nextSampleNanos=end;return n
 }
 override fun stop()=recorder.stop()
 override fun release(){aec?.release();recorder.release()}
}
