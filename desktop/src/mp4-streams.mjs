// Read the outgoing container, including the edit list that hides decoder preroll.
export function mp4Streams(bytes){
 const result={video_present:false,audio_present:false,audio_duration_ms:0};
 function *boxes(from,to){
  for(let pos=from;pos+8<=to;){
   let size=bytes.readUInt32BE(pos),header=8;
   const type=bytes.toString('ascii',pos+4,pos+8);
   if(size===1){
    if(pos+16>to)return;
    size=Number(bytes.readBigUInt64BE(pos+8));
    header=16;
   }
   if(size===0)size=to-pos;
   if(size<header||size>to-pos)return;
   yield {type,from:pos+header,to:pos+size};
   pos+=size;
  }
 }
 const children=box=>[...boxes(box.from,box.to)];
 const movie=[...boxes(0,bytes.length)].find(box=>box.type==='moov');
 if(!movie)return result;
 const movieBoxes=children(movie);
 function timing(box){
  if(!box||box.from>=box.to)return null;
  const wide=bytes[box.from]===1;
  const start=box.from+(wide?20:12);
  if(start+4+(wide?8:4)>box.to)return null;
  const scale=bytes.readUInt32BE(start);
  const ticks=wide?Number(bytes.readBigUInt64BE(start+4)):bytes.readUInt32BE(start+4);
  return scale?{scale,ticks}:null;
 }
 const movieScale=timing(movieBoxes.find(box=>box.type==='mvhd'))?.scale;
 function editedDuration(edit){
  if(!movieScale||!edit||edit.from+8>edit.to)return null;
  const wide=bytes[edit.from]===1;
  const width=wide?20:12;
  const entries=bytes.readUInt32BE(edit.from+4);
  let pos=edit.from+8,total=0;
  if(!entries||entries>(edit.to-pos)/width)return null;
  for(let i=0;i<entries;i++,pos+=width){
   const segment=wide?Number(bytes.readBigUInt64BE(pos)):bytes.readUInt32BE(pos);
   const mediaTime=wide?Number(bytes.readBigInt64BE(pos+8)):bytes.readInt32BE(pos+4);
   if(mediaTime>=0)total+=segment;
  }
  return total*1000/movieScale;
 }
 for(const track of movieBoxes.filter(box=>box.type==='trak')){
  const trackBoxes=children(track);
  const media=trackBoxes.find(box=>box.type==='mdia');
  if(!media)continue;
  const mediaBoxes=children(media);
  const handler=mediaBoxes.find(box=>box.type==='hdlr');
  if(!handler||handler.from+12>handler.to)continue;
  const kind=bytes.toString('ascii',handler.from+8,handler.from+12);
  if(kind==='vide'){result.video_present=true;continue}
  if(kind!=='soun')continue;
  const header=timing(mediaBoxes.find(box=>box.type==='mdhd'));
  const stored=header?1000*header.ticks/header.scale:0;
  const edits=trackBoxes.find(box=>box.type==='edts');
  const duration=editedDuration(edits&&children(edits).find(box=>box.type==='elst'));
  result.audio_present=true;
  result.audio_duration_ms=Math.max(result.audio_duration_ms,Math.round(duration??stored));
 }
 return result;
}
