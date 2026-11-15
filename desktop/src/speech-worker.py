import sys,json,base64,time,gc,traceback
from pathlib import Path
import numpy as np
import sherpa_onnx
root=Path(sys.argv[1]);recognizer=extractor=diarizer=None
legacy_model='eres2netv2-common'
trial_model='redimnet2-b3-cn'
trial_session=None

def speaker_model():
 return trial_model if (root/f'speakers/{trial_model}.onnx').is_file() else legacy_model

def trial_embedding(samples):
 global trial_session
 if len(samples)<16000:return None
 if trial_session is None:
  import onnxruntime as ort
  options=ort.SessionOptions();options.intra_op_num_threads=2
  trial_session=ort.InferenceSession(str(root/f'speakers/{trial_model}.onnx'),options,providers=['CPUExecutionProvider'])
 vector=trial_session.run(['embedding'],{'audio':samples[None,:]})[0][0]
 if not np.isfinite(vector).all():raise ValueError('Invalid speaker embedding')
 return vector.tolist()

def load(provider='cpu', asr=True, speaker=True):
 global recognizer,extractor,diarizer
 start=time.monotonic();base=root/'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'
 if asr and recognizer is None:recognizer=sherpa_onnx.OfflineRecognizer.from_sense_voice(model=str(base/'model.int8.onnx'),tokens=str(base/'tokens.txt'),num_threads=4,provider=provider,language='auto',use_itn=True)
 if speaker and extractor is None:extractor=sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(root/'speakers/eres2netv2.onnx'),num_threads=2,provider=provider))
 if speaker and diarizer is None:
  cfg=sherpa_onnx.OfflineSpeakerDiarizationConfig(segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(root/'speakers/segmentation.onnx')),num_threads=2,provider=provider),embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(root/'speakers/eres2netv2.onnx'),num_threads=2,provider=provider),clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1,threshold=.5),min_duration_on=.3,min_duration_off=.5)
  diarizer=sherpa_onnx.OfflineSpeakerDiarization(cfg)
 if speaker and speaker_model()==trial_model and trial_session is None:trial_embedding(np.zeros(16000,dtype=np.float32))
 return {'ready':True,'asr':recognizer is not None,'speaker':extractor is not None,'speaker_model':speaker_model() if extractor is not None else None,'diarization':diarizer is not None,'provider':provider,'load_ms':round((time.monotonic()-start)*1000)}
def embedding(samples):
 if extractor is None or len(samples)<16000:return None
 stream=extractor.create_stream();stream.accept_waveform(sample_rate=16000,waveform=samples);stream.input_finished()
 return np.asarray(extractor.compute(stream)).tolist() if extractor.is_ready(stream) else None

def recognize(samples):
 stream=recognizer.create_stream();stream.accept_waveform(16000,samples);recognizer.decode_stream(stream);return stream.result.text

def handle(b):
 global recognizer,extractor,diarizer,trial_session
 op=b.get('op')
 if op=='load':return load(b.get('provider','cpu'),b.get('asr',True),b.get('speaker',True))
 if op=='unload':
  if b.get('component') in (None,'asr'):recognizer=None
  if b.get('component') in (None,'speaker'):extractor=diarizer=trial_session=None
  gc.collect()
  return {'asr':recognizer is not None,'speaker':extractor is not None}
 raw=base64.b64decode(b['pcm'],validate=True)
 if len(raw)%2 or len(raw)>16000*2*60:raise ValueError('Audio must be PCM16 mono 16kHz, max 60s')
 samples=np.frombuffer(raw,dtype='<i2').astype(np.float32)/32768
 if op=='embedding':return {'embedding':embedding(samples) if extractor is not None else None}
 model=speaker_model() if extractor is not None else None
 extract=trial_embedding if model==trial_model else embedding
 if op=='identify_embedding':return {'embedding':extract(samples),'model':model}
 if recognizer is None:raise ValueError('Local transcription model is not loaded')
 began=time.monotonic();turns=list(diarizer.process(samples).sort_by_start_time()) if diarizer is not None and len(samples)>=16000 else []
 rows=[]
 if not turns:rows=[{'start':0,'end':len(samples)/16000,'local_speaker':'S01','text':recognize(samples),'embedding':extract(samples),'continuation_embedding':embedding(samples) if model==trial_model else None,'overlap':False}]
 clean={}
 for turn in turns:
  overlap=any(t.speaker!=turn.speaker and max(t.start,turn.start)<min(t.end,turn.end)-.1 for t in turns)
  if not overlap:clean.setdefault(turn.speaker,[]).append(samples[max(0,int(turn.start*16000)):min(len(samples),int(turn.end*16000))])
 pooled={speaker:np.concatenate(parts) for speaker,parts in clean.items()}
 vectors={speaker:extract(audio) for speaker,audio in pooled.items()}
 continuation={speaker:embedding(audio) for speaker,audio in pooled.items()} if model==trial_model else {}
 for turn in turns:
  start,end=max(0,int(turn.start*16000)),min(len(samples),int(turn.end*16000));part=samples[start:end]
  if len(part)<6400:continue
  overlap=any(t.speaker!=turn.speaker and max(t.start,turn.start)<min(t.end,turn.end)-.1 for t in turns)
  rows.append({'start':float(turn.start),'end':float(turn.end),'local_speaker':'S%02d'%(turn.speaker+1),'overlap':overlap,'text':recognize(part),'embedding':None if overlap else vectors.get(turn.speaker),'continuation_embedding':None if overlap else continuation.get(turn.speaker)})
 return {'text':'\n'.join(r['text'] for r in rows),'speakers':rows,'speaker_model':model,'audio_seconds':len(samples)/16000,'processing_ms':round((time.monotonic()-began)*1000),'asr_model':'sensevoice-builtin'}
for line in sys.stdin:
 try:
  b=json.loads(line);result=handle(b);print(json.dumps({'id':b['id'],'result':result},ensure_ascii=False),flush=True)
 except Exception as e:
  print(json.dumps({'id':b.get('id'),'error':str(e)},ensure_ascii=False),flush=True);traceback.print_exc(file=sys.stderr)
