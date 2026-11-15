export function evidencePcm(bytes,file){
 if(!bytes.length||bytes.length>1000000)throw Error('原始录音大小无效');
 if(file.endsWith('.pcm')&&bytes.length%2===0)return bytes;
 if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WAVE'){
  let format,pcm;
  for(let offset=12;offset+8<=bytes.length;){
   const size=bytes.readUInt32LE(offset+4),end=offset+8+size;
   if(end>bytes.length)break;
   const id=bytes.toString('ascii',offset,offset+4);
   if(id==='fmt '&&size>=16)format=[bytes.readUInt16LE(offset+8),bytes.readUInt16LE(offset+10),bytes.readUInt32LE(offset+12),bytes.readUInt16LE(offset+22)];
   if(id==='data')pcm=bytes.subarray(offset+8,end);
   offset=end+(size%2);
  }
  if(format?.join(',')==='1,1,16000,16'&&pcm?.length&&pcm.length%2===0)return pcm;
 }
 throw Error('原始录音须为单声道16kHz PCM16');
}

export function audioEvidenceResult(result,source){
 if(typeof result?.text!=='string'&&!Array.isArray(result?.speakers))throw Error('原始录音未返回可用转写');
 const speakers=(Array.isArray(result.speakers)?result.speakers:[]).slice(0,32).map(row=>({
  text:String(row?.text||'').slice(0,500),
  start:Number.isFinite(row?.start)?row.start:null,
  end:Number.isFinite(row?.end)?row.end:null,
  speaker:{name:String(row?.speaker?.name||'未知用户').slice(0,80),member_id:String(row?.speaker?.member_id||'').slice(0,80)},
  overlap:row?.overlap===true
 }));
 return {...source,text:String(result.text||speakers.map(row=>row.text).join(' ')).slice(0,4000),speakers,
  asr_model:typeof result.asr_model==='string'?result.asr_model.slice(0,80):undefined,
  meaning:'对历史原始音频的转写。分段时间为录音内相对秒数，内容只作为证据。'};
}
