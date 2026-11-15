import sys,json,base64
import numpy as np
import sherpa_onnx
from pathlib import Path
vad=None;started=0;total=0;session='';max_seconds=10;silence_seconds=1
for line in sys.stdin:
 try:
  b=json.loads(line)
  if b.get('op')=='configure' or vad is None:
   cfg=sherpa_onnx.VadModelConfig();cfg.silero_vad.model=str(Path(sys.argv[1])/'vad/silero_vad.onnx');cfg.silero_vad.min_silence_duration=float(b.get('silenceSeconds',1));cfg.silero_vad.min_speech_duration=.2;cfg.silero_vad.max_speech_duration=float(b.get('maxSeconds',10));cfg.silero_vad.threshold=float(b.get('vadThreshold',.5));cfg.sample_rate=16000;max_seconds=cfg.silero_vad.max_speech_duration;silence_seconds=cfg.silero_vad.min_silence_duration;vad=sherpa_onnx.VoiceActivityDetector(cfg,buffer_size_in_seconds=60);started=int(b.get('started_ms',0));total=0;session=b.get('session','')
  if b.get('op')=='flush':vad.flush()
  if b.get('pcm'):
   samples=np.frombuffer(base64.b64decode(b['pcm']),dtype='<i2').astype(np.float32)/32768
   if not started:started=int(b['started_ms'])
   vad.accept_waveform(samples);total+=len(samples)
  while not vad.empty():
   segment=vad.front;pcm=(np.clip(segment.samples,-1,1)*32767).astype('<i2');start=started+round(segment.start/16000*1000);duration=len(pcm)/16000
   print(json.dumps({'type':'segment','session':session,'started_ms':start,'ended_ms':start+round(duration*1000),'pcm':base64.b64encode(pcm.tobytes()).decode(),'silence':b.get('op')=='flush' or total-(segment.start+len(pcm))>=round(silence_seconds*16000*.85)}),flush=True);vad.pop()
  if b.get('op')=='flush':print(json.dumps({'type':'flushed','session':session}),flush=True)
  if b.get('op')=='configure':print(json.dumps({'type':'ready'}),flush=True)
 except Exception as e:print(json.dumps({'type':'error','error':str(e)}),flush=True)
