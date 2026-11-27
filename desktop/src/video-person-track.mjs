const MAX_GAP_MS=90000;
const POSE_BREAKS=new Set(['camera_repositioned','camera_rotated']);
export function personBounds(value){
 if(!Array.isArray(value)||value.length!==4||value.some(n=>!Number.isInteger(n)||n<0||n>999))return null;
 const [l,t,r,b]=value;
 return r-l>=25&&b-t>=25?value:null;
}
function overlap([l,t,r,b],[x,y,w,z]){
 return Math.max(0,Math.min(r,w)-Math.max(l,x))*Math.max(0,Math.min(b,z)-Math.max(t,y))/
  Math.min((r-l)*(b-t),(w-x)*(z-y));
}
function nearby(a,b){
 if(overlap(a,b)>=.22)return true;
 const ax=(a[0]+a[2])/2,ay=(a[1]+a[3])/2,bx=(b[0]+b[2])/2,by=(b[1]+b[3])/2;
 return Math.hypot(ax-bx,ay-by)<=Math.min(220,Math.max(75,Math.max(a[2]-a[0],b[2]-b[0])*.75));
}
export class VideoPersonTrack {
 constructor(){this.tracks=new Map()}
 clear(){this.tracks.clear()}
 candidates(start,pose,eligible){
  for(const [id,t] of this.tracks){
   if(start-t.at>MAX_GAP_MS||pose!==t.pose||!eligible(id))this.tracks.delete(id);
  }
  return [...this.tracks.values()].slice(0,8);
 }
 seedObserved(row,frame,pose){
  const body=personBounds(row.person_bbox_2d);
  if(body)this.tracks.set(row.member_id,{member_id:row.member_id,at:frame.time_ms,bbox_2d:body,pose,face_anchored:false,jpeg:frame.jpeg});
 }
 rememberModelPeople(analysis,frames,pose){
  if(analysis.occupancy==='empty'||POSE_BREAKS.has(analysis.scene_comparison?.type)||analysis.lens_obstruction?.coverage>=.5){
   this.clear();
   return;
  }
  const rows=(analysis.sightings||[]).filter(row=>row?.kind==='person'&&row.identity_basis==='video_model');
  for(const row of rows){
   if(row.person_track==='left'){this.tracks.delete(row.member_id);continue}
   const frame=frames[row.frame_no-1];
   if(frame&&row.visible!==false&&row.confidence>=.85&&rows.filter(other=>other.member_id===row.member_id).length===1){
    this.seedObserved(row,frame,pose);
   }
  }
 }
 update(analysis,frames,start,pose,prior,faces,reidentified,observedHeads=new Set()){
  const rows=(analysis.sightings||[]).filter(row=>row?.kind==='person');
  const broken=analysis.occupancy==='empty'||POSE_BREAKS.has(analysis.scene_comparison?.type)||analysis.lens_obstruction?.coverage>=.5;
  if(broken)this.clear();
  if(analysis.occupancy==='empty')return new Set();
  const detections=rows.map(row=>({row,body:personBounds(row.person_bbox_2d)})).filter(d=>d.body);
  const confirmed=new Set();
  for(const {row,body} of detections){
   const id=row.member_id;
   if(!id||row.visible===false||!(row.confidence>=.9&&row.confidence<=1)||row.person_track==='left'){
    if(id&&row.person_track==='left')this.tracks.delete(id);
    continue;
   }
   const at=start+row.frame_offset_ms;
   const frame=frames.reduce((best,f)=>!best||Math.abs(f.time_ms-at)<Math.abs(best.time_ms-at)?f:best,null);
   if(!frame||!Number.isFinite(at)||row.frame_offset_ms<0||Math.abs(frame.time_ms-at)>400)continue;
   const old=prior.find(entry=>entry.member_id===id);
   const matched=faces.has(id)||observedHeads.has(id)||reidentified.has(id)||(!broken&&old&&this.tracks.has(id)&&frame.time_ms>=old.at&&
    row.person_track==='continued'&&nearby(old.bbox_2d,body)&&
    !detections.some(other=>other.row!==row&&(other.row.member_id===id||overlap(body,other.body)>.28||nearby(old.bbox_2d,other.body)))&&
    !prior.some(other=>other.member_id!==id&&nearby(other.bbox_2d,body)));
   if(!matched){this.tracks.delete(id);continue}
   row.face_anchored=faces.has(id)||(!reidentified.has(id)&&old?.face_anchored===true);
   row.identity_basis=faces.has(id)?'face':observedHeads.has(id)?'observed_head':reidentified.has(id)?'appearance_review':'continuous_visual_track';
   confirmed.add(id);
   if(analysis.occupancy!=='empty')this.tracks.set(id,{member_id:id,at:frame.time_ms,bbox_2d:body,pose,face_anchored:row.face_anchored,jpeg:frame.jpeg});
  }
  for(const old of prior){
   if(!confirmed.has(old.member_id)&&detections.some(({row,body})=>row.visible!==false&&nearby(old.bbox_2d,body)))this.tracks.delete(old.member_id);
  }
  for(const row of rows)if(row.person_track==='left'&&row.member_id)this.tracks.delete(row.member_id);
  return confirmed;
 }
}
