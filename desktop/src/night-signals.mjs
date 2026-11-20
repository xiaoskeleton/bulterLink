import night from '../../app/src/main/assets/core/night-mode.js';
export class NightSignals {
 static destinations(node){
  const rows=Object.entries(node.store.value('config/night_mode',{}).nodes||{});
  const rooms=new Map();
  for(const [id,c]of rows)if(c.enabled&&c.lighting&&c.lightMode==='passage'){
   const room_id=node.domain.roomId(id);
   if(room_id)rooms.set(room_id,{room_id,name:node.domain.room(id)});
  }
  return [...rooms.values()];
 }
 constructor(node){this.n=node;this.cameras=new Map();this.sounds=new Map();}
 frame(id,luma,motion,at){
  const old=this.cameras.get(id);
  if(!luma?.length||old&&at-old.at<900)return;
  const stats=night.luminance(luma);
  const abrupt=old&&old.light>stats.light+25;
  this.cameras.set(id,{id,at,motion,...stats,monitoring:true,
   uncertain:stats.dark_fraction>.96&&stats.contrast<4||!!abrupt||!!(old?.uncertain&&at-old.uncertain_at<30000),
   uncertain_at:abrupt?at:old?.uncertain_at||0});
 }
 audio(id,bytes,at,playback){
  if(!bytes.length||at-(this.sounds.get(id)?.at||0)<200)return;
  let energy=0;for(let i=0;i+1<bytes.length;i+=2)energy+=(bytes.readInt16LE(i)/32768)**2;
  const rms=Math.sqrt(energy/(bytes.length/2));
  this.sounds.set(id,{id,at,dbfs:20*Math.log10(Math.max(rms,.000001)),playback:!!playback});
 }
 snapshot(){
  const room=row=>({...row,room_id:this.n.domain.roomId(row.id)});
  return{cameras:[...this.cameras.values()].map(room),audio:[...this.sounds.values()].map(room)};
 }
}
