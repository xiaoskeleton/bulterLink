package com.xiaoyun.mesh
/** Emulator-only regression: bursty reads must keep captured samples contiguous. */
object AudioCaptureClockChecks{
 fun run():Double{
  require(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
  val reader=MicrophoneReader(16000);val windows=AudioWindows();var end=0L
  try{reader.startRecording();val samples=ShortArray(512)
   repeat(210){i->val n=reader.read(samples,0,samples.size);require(n>0);val start=System.currentTimeMillis()-(System.nanoTime()-reader.lastReadStartNanos)/1000000;windows.add("clock","one",ByteArray(n*2),start);end=start+n*1000L/16000;if(i%4==0)Thread.sleep(24)}
   val coverage=windows.window("clock",end-4000,end).getDouble("coverage");require(coverage>=.97){"Capture sample clock coverage $coverage"};return coverage
  }finally{reader.stop();reader.release()}
 }
}
