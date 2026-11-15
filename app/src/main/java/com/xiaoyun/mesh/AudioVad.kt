package com.xiaoyun.mesh
import com.k2fsa.sherpa.onnx.*
import java.io.File
class AudioVad(node:MeshNode){
 val model:Vad
 init{val file=File(node.app.filesDir,"models/vad/silero_vad.onnx");require(file.isFile){"缺少Silero语音检测模型，可在配置中明确选择RMS模式"};val c=VadModelConfig();c.sampleRate=16000;c.numThreads=1;c.provider="cpu";c.sileroVadModelConfig=SileroVadModelConfig().apply{model=file.path;windowSize=512;threshold=.5f;minSpeechDuration=.1f;minSilenceDuration=.1f};model=Vad(config=c)}
 fun probability(samples:FloatArray):Float=model.compute(if(samples.size==512)samples else samples.copyOf(512))
 fun close(){model.release()}
}
