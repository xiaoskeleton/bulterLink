import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import {desktopPython} from './desktop-platform.mjs';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {ffmpeg} from './video-tools.mjs';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ObjectTracks} from './object-tracks.mjs';
import {fixedObject,fixedObjectMatch,objectAnchors,objectFamily,objectLabel,physicalPosition,positionKey} from './object-identity.mjs';
import {sceneEntityKey} from './entity-relations.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex').slice(0,24);
const label=value=>typeof value==='string'?value.trim().slice(0,100):'';
export const sceneLabel=value=>label(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const maxImageBytes=16000;
const objectKey=(camera,name)=>'scene/object/'+camera+'/'+hash(sceneLabel(name));
const mapPrompt=readFileSync(new URL('../../app/src/main/assets/scene-mapping-prompt.txt',import.meta.url),'utf8');
const overlapPrompt=readFileSync(new URL('../../app/src/main/assets/scene-overlap-prompt.txt',import.meta.url),'utf8');
const revealPrompt=readFileSync(new URL('../../app/src/main/assets/scene-reveal-prompt.txt',import.meta.url),'utf8');
const objectCategories=JSON.parse(readFileSync(new URL('../../app/src/main/assets/object-categories.json',import.meta.url),'utf8'))
 .map(({name,pattern})=>({name,pattern:pattern?new RegExp(pattern,'gu'):null}));
function objectCategory(name){
 let index=objectCategories.length-1,longest=0;
 for(const [i,entry] of objectCategories.entries()){
  if(!entry.pattern)continue;
  for(const match of name.matchAll(entry.pattern)){
   if(match[0].length>longest){longest=match[0].length;index=i}
  }
 }
 return index;
}
class ObjectUnavailable extends Error {}
const archiveId=/^scene\/object\/[A-Za-z0-9_.:-]{1,128}\/[0-9a-f]{24}(?:\/[0-9a-f]{24})?$/;
function objectOverlay(project,jpeg,rows){
 return new Promise(resolve=>{
  const child=spawn(desktopPython(project),[fileURLToPath(new URL('./object-overlay.py',import.meta.url))],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const chunks=[];let size=0;
  const timer=setTimeout(()=>{child.kill();resolve(null)},4000);
  child.stdout.on('data',chunk=>{size+=chunk.length;if(size>900000)child.kill();else chunks.push(chunk)});
  child.on('error',()=>{clearTimeout(timer);resolve(null)});
  child.on('close',code=>{clearTimeout(timer);try{resolve(code===0?JSON.parse(Buffer.concat(chunks)):null)}catch{resolve(null)}});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({jpeg,rows}));
 });
}
const mapKey='scene/household';
const mapAttempt='scene/map-attempt';
const stableMs=60000;
const items=(value,max)=>Array.isArray(value)?value.filter(x=>x&&typeof x==='object').slice(0,max):[];
const labels=(value,max)=>Array.isArray(value)?[...new Set(value.map(label).filter(Boolean))].slice(0,max):[];

function regionalSighting(analysis,region){
 const [left,top,right,bottom]=region.bbox_2d;
 return items(analysis?.sightings,16).find(x=>{
  const bounds=box(x.bbox_2d);
  if(!bounds||x.visible===false)return false;
  const cx=(bounds[0]+bounds[2]/2)*1000,cy=(bounds[1]+bounds[3]/2)*1000;
  return cx>=left&&cx<=right&&cy>=top&&cy<=bottom;
 });
}

function revealScore(analysis,region){
 const name=sceneLabel(region.name);
 const changes=items(analysis?.changes,12);
 const suggestions=items(analysis?.baseline_updates,8);
 if(suggestions.some(x=>sceneLabel(x.region)===name&&x.visibility==='visible'))return 3;
 if(changes.some(x=>sceneLabel(x.location).includes(name)))return 2;
 if(!changes.length)return 0;
 if(regionalSighting(analysis,region))return 2;
 return changes.some(x=>sceneLabel(x.location))?0:1;
}

export function box(value){
 if(!Array.isArray(value)||value.length!==4||value.some(n=>!Number.isInteger(n)||n<0||n>999))return null;
 const [l,t,r,b]=value;
 if(r-l<25||b-t<25||(r-l)*(b-t)>500000)return null;
 return [l/1000,t/1000,(r-l)/1000,(b-t)/1000];
}

export function crop(project,jpeg,region){
 const [x,y,w,h]=region;
 const filter=`crop=iw*${w}:ih*${h}:iw*${x}:ih*${y},scale='min(320,iw)':'min(320,ih)':force_original_aspect_ratio=decrease`;
 return new Promise(resolve=>{
  const p=spawn(ffmpeg(project),['-v','error','-i','pipe:0','-frames:v','1','-vf',filter,'-q:v','8','-f','image2pipe','-vcodec','mjpeg','pipe:1'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const output=[];let size=0;
  p.stdout.on('data',chunk=>{size+=chunk.length;if(size>maxImageBytes)p.kill();else output.push(chunk)});
  p.stdin.on('error',()=>{});
  p.on('error',()=>resolve(null));
  p.on('close',code=>resolve(code===0&&size>100&&size<=maxImageBytes?Buffer.concat(output).toString('base64'):null));
  p.stdin.end(jpeg);
 });
}

export class SceneKnowledge{
 constructor(node){this.node=node;this.tracks=new ObjectTracks(node.store)}
 summary(camera){
  const s=this.node.store.value('scene/regions/'+camera,{});
  const map=this.node.store.value(mapKey,{});
  const pose=this.node.store.value('scene/pose/'+camera,{});
  const valid=!pose.pending&&(pose.revision||0)===(s.pose||0);
  const coverage=!pose.pending&&(pose.revision||0)===map.cameras?.[camera]?.pose?map.cameras[camera].regions:[];
  return {regions:valid?Object.values(s.regions||{}).slice(0,12):[],revision:s.revision||0,pending:!!pose.pending,calibration_state:pose.manual_ms?(pose.pending?"waiting_frame":map.cameras?.[camera]?.pose===pose.revision?"ready":"mapping"):null,coverage,
   related:this.related(camera).slice(0,4)};
 }
 context(camera,compact=false){
  const {regions,coverage,related}=this.summary(camera);
  if(compact)return {regions:regions.slice(0,4).map(r=>({name:r.name,visibility:r.visibility,layout:r.layout?.description?.slice(0,100)}))};
  return {
   regions:regions.slice(0,6).map(r=>({name:r.name,visibility:r.visibility,last_seen:r.last_seen?.description,
    layout:r.layout?.description,pending_layout:r.pending_layout?.description})),
   coverage:coverage.map(r=>({name:r.name,bbox_2d:r.bbox_2d,occluders:r.occluders,visibility:r.visibility,
    historical_reveal:r.historical_reveal?{description:r.historical_reveal.description,at:r.historical_reveal.captured_at}:undefined})),
   related:related.map(({a,b})=>({a,b})),
   object_tracks:this.tracks.context(camera,Date.now())
  };
 }
 manualRecalibrate(camera){
  const targets=this.activeCameras().filter(t=>!camera||t.id===camera);
  if(!targets.length)throw Error('请先开启要校准的摄像头视频');
  const now=Date.now();
  for(const t of targets){
   const key='scene/pose/'+t.id,old=this.node.store.value(key,{});
   if(old.pending&&old.manual_ms)continue;
   this.node.store.put(key,{...old,pending:true,detected_ms:now,manual_ms:now});
  }
  return {requested:true,cameras:targets.map(t=>t.id)};
 }
 activeCameras(){
  return this.node.domain.terminals().filter(t=>t.online&&t.trusted&&t.resources?.preview===true&&
   (t.resources.capture?.running===true||t.resources.capture?.camera===true||t.external===true&&t.resources.camera===true))
   .sort((a,b)=>a.id.localeCompare(b.id)).slice(0,20);
 }
 manualSince(camera){
  const pose=this.node.store.value('scene/pose/'+camera,{});
  return pose.pending?pose.manual_ms||0:0;
 }
 observePose(camera,verdict,at){
  const key='scene/pose/'+camera,old=this.node.store.value(key,{});
  if(old.pending&&old.manual_ms||verdict?.type!=='camera_repositioned'||!(verdict.confidence>=.92&&verdict.confidence<=1)||at<=(old.detected_ms||0))return;
  this.node.store.put(key,{revision:old.revision||0,pending:true,detected_ms:at});
 }
 settlePose(camera,stableAt,manualFrameSaved=false){
  const key='scene/pose/'+camera,old=this.node.store.value(key,{});
  if(!old.pending||(old.manual_ms?!manualFrameSaved||stableAt<old.manual_ms:stableAt<old.detected_ms+stableMs))return;
  this.node.store.put(key,{...old,revision:(old.revision||0)+1,pending:false,calibrated_ms:stableAt});
 }
 related(camera){
  const map=this.node.store.value(mapKey,{});
  const generation=id=>this.node.store.value('scene/pose/'+id,{});
  return (map.overlaps||[]).filter(edge=>{
   if(edge.status!=='confirmed'||!([edge.a.id,edge.b.id].includes(camera)))return false;
   return [edge.a.id,edge.b.id].every(id=>{const pose=generation(id);return !pose.pending&&(pose.revision||0)===map.cameras[id]?.pose});
  });
 }
 async companion(camera,request,from,to){
  if(!request?.region||typeof request.reason!=='string'||!request.reason.trim())return [];
  const match=this.related(camera).map(e=>e.a.id===camera?[e.a,e.b]:[e.b,e.a])
   .find(([primary])=>sceneLabel(primary.region)===sceneLabel(request.region));
  if(!match)return [];
  const [,peer]=match;
  try{
   const frames=await this.node.domain.cameraFrames({device:peer.id,from:new Date(from).toISOString(),to:new Date(to).toISOString(),max_frames:1});
   const frame=frames.frames.find(f=>f.jpeg&&f.time_ms>=from-500&&f.time_ms<=to+500);
   if(!frame)return [];
   const at=new Date(frame.time_ms).toISOString();
   return {items:[{type:'text',text:`辅助机位 ${peer.id}，区域 ${peer.region}，时间 ${at}。仅补证：${label(request.reason)}。核对目标和时间后再关联。`},
    {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+frame.jpeg}}],evidence:{camera:peer.id,at,region:peer.region}};
  }catch{return []}
 }
 async quietReview(camera,frame,baseline,previous){
  const n=this.node,at=frame.time;
  if(!baseline.quietSince||at-baseline.quietSince<180000||n.store.value('config/model_runtime',{}).paused)return;
  const prior=previous?.analysis||{};
  const obstruction=prior.lens_obstruction;
  const checkObstruction=obstruction?.kind==='object'&&obstruction.coverage>=.6&&obstruction.confidence>=.95&&
   at-previous.time_ms>=180000&&baseline.quietSince>=previous.time_ms-5000;
  const checkingEmpty=prior.occupancy==='empty'&&previous.time_ms>=baseline.quietSince-5000;
  if(!checkObstruction&&!checkingEmpty)return;
  const ref=baseline.reference(at);
  if(!ref?.image)return;
  const key='scene/quiet-review/'+camera;
  const day=new Date(at+8*3600000).toISOString().slice(0,10);
  if(n.store.value(key,{})?.day===day)return;
  n.store.put(key,{day,at});
  const question='第一张是当前画面，第二张是同机位旧基准。只依据可见证据返回JSON，字段 occupancy 为 empty/present/unknown，baseline_updates 为数组，每项有 region、type（addition/layout_change/visibility）、visibility（visible/occluded/unknown）、description、confidence。光照、人物、机位移动时勿建议修改区域。若当前确有物体贴近镜头挡住大幅画面，补充 lens_obstruction 字段，含 kind:object、coverage 和 confidence，证据不足时省略。';
  const raw=await n.models.describe([{jpeg:frame.jpeg},{jpeg:ref.image}],question,{references:[]});
  const result=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
  const event=n.record('scene_baseline_review',{camera,at:new Date(at).toISOString(),started_ms:at,ended_ms:at,analysis:result});
  if(result.occupancy==='empty')this.recordRegions(camera,result,{event_key:event.key,source_device_id:camera,owner_node_id:n.id,from_ms:at,to_ms:at});
  const blocked=result.lens_obstruction;
  if(checkObstruction&&blocked?.kind==='object'&&blocked.coverage>=.6&&blocked.confidence>=.95){
   const room=n.domain.roomId(camera);
   const target=n.timeline.careOutput(camera,room);
   if(target)await n.speech({device:target,text:'摄像头前面好像被挡住了，方便时可以看一下。'});
  }
 }
 async tick(){
  void this.syncObjectPhotos();
  const n=this.node,now=Date.now();
  if(n.harnessVideo?.enabled())return;
  if(this.mapping||!n.running||!n.mesh.joined||n.mesh.leader!==n.id||n.store.value('config/model_runtime',{}).paused)return;
  const active=this.activeCameras();
  const ids=active.map(t=>t.id);
  const poses=Object.fromEntries(ids.map(id=>[id,n.store.value('scene/pose/'+id,{})]));
  const state=JSON.stringify(ids.map(id=>[id,poses[id].revision||0,!!poses[id].pending]));
  if(this.roster!==state){this.roster=state;this.stableSince=now;return}
  const previous=n.store.value(mapKey,{});
  const updated=active.filter(t=>!poses[t.id].pending&&(previous.cameras?.[t.id]?.pose!==(poses[t.id].revision||0)||!Array.isArray(previous.cameras?.[t.id]?.motion_regions)));
  const lastAttempt=n.store.value(mapAttempt,{}).at||0;
  const manual=updated.some(t=>poses[t.id].manual_ms&&poses[t.id].calibrated_ms>lastAttempt);
  if(!updated.length||!manual&&(now-this.stableSince<stableMs||now-lastAttempt<15*60000))return;
  this.mapping=true;
  try{
   await n.mesh.withLease('scene-map',async()=>{
    const candidates=previous.cameras?active.filter(t=>updated.some(x=>x.id===t.id||!x.room_id||!t.room_id||x.room_id===t.room_id)||
      (previous.overlaps||[]).some(e=>[e.a.id,e.b.id].includes(t.id)&&updated.some(x=>[e.a.id,e.b.id].includes(x.id)))):active;
    const snapshots=await Promise.all(candidates.filter(t=>!poses[t.id].pending).map(async t=>{
     try{
      const frame=await n.domain.preview({device:t.id});
      const jpeg=frame.jpeg||frame.image;
      return typeof jpeg==='string'&&jpeg.length<=900000?{id:t.id,room:t.room||'',pose:poses[t.id].revision||0,at:frame.captured_at||new Date().toISOString(),jpeg}:null;
     }catch{return null}
    }));
    const available=snapshots.filter(Boolean);
    if(!updated.some(t=>available.some(f=>f.id===t.id)))return;
    n.store.put(mapAttempt,{at:Date.now()});
    const metadata=available.map(({jpeg,...frame})=>frame);
    const question=mapPrompt+(metadata.length>1?'\n'+overlapPrompt:'')+'\n'+JSON.stringify({cameras:metadata,changed_cameras:updated.map(t=>t.id),previous_overview:previous.overview||''});
    const response=await n.models.describe(available,question,{references:[],maxTokens:4096});
    const isCurrent=()=>n.running&&n.mesh.leader===n.id&&!metadata.some(f=>{
     const p=n.store.value('scene/pose/'+f.id,{});
     return p.pending||(p.revision||0)!==f.pose;
    });
    if(!isCurrent())return;
    const parsed=JSON.parse(response.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
    const reveals=await this.reviewOcclusions(available,parsed,poses).catch(error=>{
     n.log?.('scene_reveal',error.message);
     return new Map();
    });
    if(isCurrent())this.saveMap(previous,metadata,parsed,reveals);
   });
  }finally{this.mapping=false}
 }
 async reviewOcclusions(snapshots,result,poses){
  const n=this.node,frames=[],metadata=[],reveals=new Map();
  if(!n.store.eventQuery)return reveals;
  for(const camera of items(result?.cameras,20)){
   if(metadata.length>=4)break;
   const current=snapshots.find(x=>x.id===camera.id);
   const at=Date.parse(current?.at);
   if(!Number.isFinite(at))continue;
   const occluded=items(camera.regions,6).filter(r=>r.visibility==='occluded'&&sceneLabel(r.name)&&box(r.bbox_2d));
   if(!occluded.length)continue;
   const since=Math.max(at-60*60000,poses[camera.id]?.calibrated_ms||0);
   const events=n.store.eventQuery({kinds:['video_observation'],camera:camera.id,from:new Date(since).toISOString(),to:current.at,limit:24})
    .sort((a,b)=>Number(b.value.ended_ms)-Number(a.value.ended_ms));
   const movement=events.find(e=>e.value.analysis?.scene_comparison?.type==='camera_repositioned');
   const cutoff=Math.max(since,movement?.value.ended_ms||0);
   for(const region of occluded){
    if(metadata.length>=4)break;
    const ranked=events.filter(e=>e.value.started_ms>cutoff&&e.value.ended_ms<at&&e.value.frames?.length)
     .map(e=>({event:e,score:revealScore(e.value.analysis,region)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    for(const {event,score} of ranked.slice(0,2)){
     if(metadata.length>=4)break;
     const frameTimes=event.value.frames.map(f=>f.time_ms??Date.parse(f.captured_at));
     const offset=regionalSighting(event.value.analysis,region)?.frame_offset_ms;
     const target=event.value.started_ms+offset;
     const index=Number.isInteger(offset)&&offset>=0&&target<=event.value.ended_ms?
      frameTimes.reduce((best,time,i)=>Number.isFinite(time)&&(best<0||Math.abs(time-target)<Math.abs(frameTimes[best]-target))?i:best,-1):
      Math.floor(frameTimes.length/2);
     if(index<0)continue;
     const frameTime=frameTimes[index];
     if(!Number.isFinite(frameTime)||frameTime<=cutoff||frameTime>=at||frameTime<event.value.started_ms||frameTime>event.value.ended_ms)continue;
     const read=await n.domain.route('monitor.frame',{event_key:event.key,owner_node_id:event.node,index}).catch(()=>null);
     const jpeg=read?.jpeg||read?.data;
     if(typeof jpeg!=='string'||!jpeg.length||jpeg.length>900000)continue;
     const candidate_id=metadata.length+1;
     metadata.push({candidate_id,camera:camera.id,region:label(region.name),bbox_2d:region.bbox_2d,current_at:current.at,
      captured_at:new Date(frameTime).toISOString(),event_key:event.key,owner_node_id:event.node,index});
     frames.push({jpeg:current.jpeg},{jpeg:jpeg.replace(/^data:image\/jpeg;base64,/,'')});
     if(score===1)break;
    }
   }
  }
  if(!metadata.length)return reveals;
  const raw=await n.models.describe(frames,revealPrompt+'\n'+JSON.stringify(metadata),{references:[],maxTokens:900});
  const resultJson=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
  for(const row of items(resultJson?.reveals,4)){
   const source=metadata.find(x=>x.candidate_id===row.candidate_id);
   const description=label(row.description);
   if(!source||!description||!(row.confidence>=.9&&row.confidence<=1))continue;
   const key=source.camera+'|'+sceneLabel(source.region);
   const old=reveals.get(key);
   if(!old||source.captured_at>old.captured_at)reveals.set(key,{...source,description,confidence:row.confidence});
  }
  return reveals;
 }
 saveMap(previous,metadata,result,reveals=new Map()){
  const current=new Map(metadata.map(f=>[f.id,f])),cameras={...previous.cameras};
  for(const row of items(result?.cameras,20)){
   const input=current.get(row.id);
   if(!input)continue;
   const regions=items(row.regions,6).filter(r=>label(r.name)&&Array.isArray(r.bbox_2d)&&r.bbox_2d.length===4&&
    r.bbox_2d.every(n=>Number.isInteger(n)&&n>=0&&n<=999)&&r.bbox_2d[2]>r.bbox_2d[0]&&r.bbox_2d[3]>r.bbox_2d[1])
    .map(r=>{
     const before=previous.cameras?.[row.id];
     const historic=reveals.get(row.id+'|'+sceneLabel(r.name))||(before?.pose===input.pose?
      before.regions.find(x=>sceneLabel(x.name)===sceneLabel(r.name))?.historical_reveal:null);
     return {name:label(r.name),bbox_2d:r.bbox_2d,description:label(r.description),occluders:labels(r.occluders,4),
      visibility:['visible','occluded'].includes(r.visibility)?r.visibility:'unknown',...(historic?{historical_reveal:historic}:{})};
    });
   if(regions.length)cameras[row.id]={...input,anchors:labels(row.anchors,6),regions,
    motion_regions:Array.isArray(row.motion_regions)?meshRules.normalizeMotionRegions(row.motion_regions):
     previous.cameras?.[row.id]?.pose===input.pose?previous.cameras[row.id].motion_regions:undefined};
  }
  const next=new Map();
  const relationKey=e=>[e.a.id+':'+sceneLabel(e.a.region),e.b.id+':'+sceneLabel(e.b.region)].sort().join('|');
  for(const edge of previous.overlaps||[])if([edge.a.id,edge.b.id].every(id=>cameras[id]?.pose===previous.cameras?.[id]?.pose))next.set(relationKey(edge),edge);
  for(const edge of items(result?.overlaps,50)){
   if(edge.a?.id===edge.b?.id||!current.has(edge.a?.id)||!current.has(edge.b?.id)||!(edge.confidence>=.75&&edge.confidence<=1))continue;
   if(![edge.a,edge.b].every(x=>cameras[x.id]?.regions.some(r=>sceneLabel(r.name)===sceneLabel(x.region))))continue;
   const anchors=labels(edge.anchors,6);
   if(!anchors.length)continue;
   const record={a:{id:edge.a.id,region:label(edge.a.region)},b:{id:edge.b.id,region:label(edge.b.region)},anchors,confidence:edge.confidence,status:'candidate'};
   const key=relationKey(record),prior=next.get(key);
   if(prior?.status==='confirmed')continue;
   if(anchors.length>=2&&edge.confidence>=.95)record.status='confirmed';
   next.set(key,record);
  }
  const connections=items(result?.connections,32).filter(x=>label(x.from)&&label(x.to)&&label(x.evidence)&&x.confidence>=.9&&x.confidence<=1)
   .map(x=>({from:label(x.from),to:label(x.to),evidence:label(x.evidence),confidence:x.confidence}));
  const mergedConnections=[...(previous.connections||[]),...connections];
  if(!metadata.some(f=>cameras[f.id]?.at===f.at))throw Error('机位建图未返回可验证区域');
  this.node.store.put(mapKey,{updated_ms:Date.now(),cameras,overlaps:[...next.values()].slice(0,64),
   connections:[...new Map(mergedConnections.map(x=>[x.from+'|'+x.to,x])).values()].slice(0,32),overview:label(result.overview)||previous.overview||''});
 }
 recordRegions(camera,analysis,evidence){
  const key='scene/regions/'+camera,stored=this.node.store.value(key,{}),pose=this.node.store.value('scene/pose/'+camera,{});
  if(pose.pending||evidence.to_ms<(pose.calibrated_ms||0))return;
  const old=(stored.pose||0)===(pose.revision||0)?stored:{};
  const regions={...old.regions};
  if(evidence.to_ms<=(old.updated_ms||0))return;
  let changed=false;
  for(const row of Array.isArray(analysis.baseline_updates)?analysis.baseline_updates.slice(0,8):[]){
   const name=label(row?.region),id=sceneLabel(name),kind=row?.type,visible=row?.visibility;
   if(!id||!['addition','layout_change','visibility'].includes(kind)||!['visible','occluded','unknown'].includes(visible)||!(row.confidence>=.85&&row.confidence<=1))continue;
   const description=label(row.description),previous=regions[id]||{};
   const next={...previous,name,visibility:visible,observed_ms:evidence.to_ms,evidence};
   if(visible==='visible'&&description&&kind==='addition')next.last_seen={description,evidence};
   if(visible==='visible'&&description&&kind==='layout_change'){
    const pending=previous.pending_layout;
    if(pending&&pending.description===description&&evidence.from_ms>=pending.evidence.to_ms+30000){
     next.layout={description,evidence};delete next.pending_layout;
    }else if(pending?.description!==description&&previous.layout?.description!==description)next.pending_layout={description,evidence};
   }
   regions[id]=next;changed=true;
  }
  if(changed){
   const rows=Object.entries(regions).sort((a,b)=>b[1].observed_ms-a[1].observed_ms).slice(0,32);
   this.node.store.put(key,{pose:pose.revision||0,revision:(old.revision||0)+1,updated_ms:evidence.to_ms,regions:Object.fromEntries(rows)});
  }
 }
 nearbyObjects(camera,at=Date.now(),name='',inventory=false){
  const roomId=this.node.domain?.roomId?.(camera)||'';
  if(!roomId)return [];
  const groups=this.objectMergeGroups(),deleted=this.deletedObjectRoots(groups),rows=[];
  const edits=inventory?this.node.store.prefix('scene/object-edits/',4096):null;
  const catalogs=Object.entries(this.node.store.prefix?.('scene/object-index/',64)||{});
  const related=new Set(this.related(camera).map(edge=>edge.a.id===camera?edge.b.id:edge.a.id));
  for(const [catalogKey,catalog] of catalogs){
   const source=catalogKey.slice('scene/object-index/'.length);
   const sourceRoom=this.node.domain?.roomId?.(source)||'';
   if(source!==camera&&sourceRoom!==roomId&&!related.has(source))continue;
   const metadata=this.node.store.value('scene/object-meta/'+source,{});
   const recent=Object.entries(catalog).sort((a,b)=>b[1]-a[1]);
   for(const [id,seen] of recent){
    if(seen>at)continue;
    const meta=metadata[id];
    if(!meta?.name||name&&objectFamily(meta.name)!==objectFamily(name)||deleted.has(this.objectRoot(id,groups,meta)))continue;
    const latest=this.node.store.value('scene/object-last/'+source+'/'+hash(id),{});
    const position=physicalPosition(latest.at_ms<=at?latest.position||meta.position:meta.position);
    const observedRoom=meta.room_id||sourceRoom;
    if(!position||observedRoom!==roomId)continue;
    rows.push({id,camera:source,room_id:observedRoom,room:meta.room||this.node.domain?.room(source)||'',position,
     name:meta.name,color:meta.color,feature:meta.feature,track_id:meta.track_id,at_ms:seen,
     ...(edits?this.objectEdits(this.objectIdentity(id,groups,meta,false),edits,['name','color','feature']):{})});
   }
  }
  rows.sort((a,b)=>b.at_ms-a.at_ms);
  const unique=new Map();
  for(const row of rows){const root=this.objectRoot(row.id,groups,row);if(!unique.has(root))unique.set(root,row);}
  const distinct=[...unique.values()];
  return inventory?distinct:distinct.slice(0,name?12:32);
 }
 async objectAnalysis(camera,firstAt,jpeg,compact=false,inventory=false,ongoingEvents=[]){
  const recent=this.tracks.context(camera,firstAt);
  const pose=this.node.store.value("scene/pose/"+camera,{})?.revision||0;
  const local=Object.values(this.node.store.prefix?.("scene/object-last/"+camera+"/",48)||{}).filter(row=>row.at_ms<=firstAt&&firstAt-row.at_ms<=86400000&&row.pose===pose);
  const remote=recent.filter(row=>row.camera!==camera).flatMap(row=>Object.values(this.node.store.prefix?.("scene/object-last/"+row.camera+"/",24)||{}).filter(last=>last.track_id===row.track_id&&last.at_ms<=firstAt).slice(0,1));
  const cameras=Object.values(this.node.store.prefix?.("observations/latest/",12)||{}).filter(row=>row.camera!==camera&&firstAt-Date.parse(row.at)>=0&&firstAt-Date.parse(row.at)<=90000).slice(0,3).map(row=>({camera:row.camera,at:row.at,objects:(row.analysis?.sightings||[]).filter(item=>item.kind==="object"&&item.motion?.direct).slice(0,5).map(item=>({name:item.name,position:item.position,action:item.motion.action,member_id:item.motion.member_id}))}));
  const used=new Set(), rows=[],groups=this.objectMergeGroups(),deleted=this.deletedObjectRoots(groups);
  for(const entry of compact?local:[...local,...remote]){
   if(rows.length>=(compact?4:8))break;
   const ref=entry.track_id?'track:'+entry.track_id:entry.archive_key,root=groups.get(ref)||ref;
   if(deleted.has(root))continue;
   const id=entry.track_id||hash(entry.archive_key);
   if(used.has(root))continue;
   const original=this.node.store.value("scene/object-original/"+entry.frame_id);
   if(!original?.jpeg||!box(entry.box))continue;
   used.add(root);rows.push({...entry,object_id:id,label:"O"+rows.length,jpeg:original.jpeg,same_camera:entry.camera===camera});
  }
  const overlay=jpeg&&rows.length?await objectOverlay(this.node.project,jpeg,rows):null;
  const references=[];
  if(overlay?.first)references.push({type:"text",text:"本段首帧的已对齐物品框。"}, {type:"image_url",image_url:{url:"data:image/jpeg;base64,"+overlay.first}});
  if(!compact&&overlay?.history)references.push({type:"text",text:"历史物品参考图。同一历史帧的物品共用画格；不同帧只展示带编号的局部。只供核对。"}, {type:"image_url",image_url:{url:"data:image/jpeg;base64,"+overlay.history}});
  const candidates=rows.map(({label,name,object_id,archive_key,track_id,camera,position,box,at_ms})=>({label,name,object_id,archive_id:archive_key,track_id,camera,position,bbox_2d:box,at_ms,status:overlay?.confirmed?.includes(label)?"aligned_on_first_frame":"historical_candidate",
   core:compact?undefined:this.node.store.eventDb?.relations?.core('object',object_id,[rows.find(r=>r.object_id===object_id)?.archive_key].filter(Boolean),firstAt)}));
  const anchors=rows.filter(row=>overlay?.confirmed?.includes(row.label)).map(({object_id,archive_key,name,box})=>({object_id,archive_key,name,box}));
  const eventIds=[...new Set(ongoingEvents.flatMap(event=>(event.objects||[]).map(item=>item.id)))].filter(id=>/^[a-f0-9]{24}$/.test(id)).slice(0,8);
  const eventCatalog=eventIds.flatMap(track_id=>{
   const id=Object.values(this.node.store.prefix('scene/object-media/'+track_id+'/',1))[0]?.key;
   const item=id&&this.node.store.value(id);
   return item?.name&&!deleted.has(this.objectRoot(id,groups,item))?[{id,track_id,name:item.name,color:item.color,feature:item.feature,position:item.position,ongoing_event:true}]:[];
  });
  const nearby=this.nearbyObjects(camera,firstAt,'',inventory);
  const catalog=eventCatalog.length?[...new Map([...eventCatalog,...nearby.filter(item=>!eventCatalog.some(event=>event.track_id===item.track_id))].map(item=>[item.id,item])).values()].slice(0,32):nearby;
  return {hints:{first_at_ms:firstAt,candidates,nearby_catalog:catalog,recent_other_cameras:cameras,motion:recent},references,anchors};
 }
 rememberObjectFrame(camera,key,track_id,name,position,bounds,frame){
  const frame_id=hash(camera+':'+frame.time_ms),rowKey='scene/object-original/'+frame_id;
  if(frame.jpeg.length<=420000&&!this.node.store.value(rowKey)){
   this.node.store.put(rowKey,{jpeg:frame.jpeg,camera,at_ms:frame.time_ms});
   const indexKey='scene/object-original-index/'+camera,old=this.node.store.value(indexKey,{})||{};
   const entries=Object.entries({...old,[frame_id]:frame.time_ms}).sort((a,b)=>b[1]-a[1]);
   for(const [expired] of entries.slice(48))this.node.store.put('scene/object-original/'+expired,null,{deleted:true});
   this.node.store.put(indexKey,Object.fromEntries(entries.slice(0,48)));
  }
  const lastKey='scene/object-last/'+camera+'/'+hash(key),previous=this.node.store.value(lastKey);
  if(!previous||previous.at_ms<frame.time_ms){
   this.node.store.put(lastKey,{frame_id,archive_key:key,track_id,name,position,box:bounds,camera,at_ms:frame.time_ms,pose:(this.node.store.value('scene/pose/'+camera,{})?.revision||0)});
   const keys=Object.keys(this.node.store.prefix?.('scene/object-last/'+camera+'/',129)||{});
   for(const expired of keys.slice(128))this.node.store.put(expired,null,{deleted:true});
  }
 }
 async archive(camera,analysis,frames,evidence,anchors=[],hints,inventory=false){
  const objects=Array.isArray(analysis.sightings)?analysis.sightings:[];
  const groups=this.objectMergeGroups(),deleted=this.deletedObjectRoots(groups);
  const offered=new Map();
  for(const item of [...(hints?.candidates||[]),...(hints?.nearby_catalog||[])]){
   const key=item.id||item.archive_id;
   if(key)for(const alias of [key,item.object_id,item.track_id].filter(Boolean))offered.set(alias,key);
  }
  for(const motion of hints?.motion||[]){
   const media=Object.values(this.node.store.prefix('scene/object-media/'+motion.track_id+'/',1))[0];
   if(media?.key)offered.set(motion.track_id,media.key);
  }
  const aligned=hints?new Map():objectAnchors(objects,anchors,camera);
  if(hints)for(const [index,row] of objects.entries()){
   if(row?.kind!=='object'||row.visible!==true||!meshRules.reliableVideoObject(row)||row.identity!=='existing'||typeof row.identity_evidence!=='string'||!row.identity_evidence.trim())continue;
   const archive_key=offered.get(row.object_id||row.catalog_match_id);
   if(!archive_key)continue;
   const record=this.node.store.value(archive_key);
   if(record?.name&&!deleted.has(this.objectRoot(archive_key,groups,record)))
    aligned.set(index,{archive_key,track_id:record.track_id||hash(archive_key),name:record.name});
  }
  if(hints&&evidence.from_ms<=hints.first_at_ms){
   const firstFrameRows=objects.map(row=>row?.kind==='object'&&row.visible===true&&Number(row.confidence)>=.85&&
    Math.abs(evidence.from_ms+row.frame_offset_ms-hints.first_at_ms)<=400?row:{});
   for(const [index,anchor] of objectAnchors(firstFrameRows,anchors,camera)){
    if(aligned.has(index)||objects[index].identity!=='new'||objects[index].distinct_from?.length)continue;
    const record=this.node.store.value(anchor.archive_key);
    if(record?.name&&!deleted.has(this.objectRoot(anchor.archive_key,groups,record)))
     aligned.set(index,{...anchor,track_id:record.track_id||hash(anchor.archive_key)});
   }
  }
  const ambiguous=new Set();
  if(hints){
   const counts=new Map();
   for(const a of aligned.values()){const root=this.objectRoot(a.archive_key,groups);counts.set(root,(counts.get(root)||0)+1);}
   for(const [index,a] of aligned)if(counts.get(this.objectRoot(a.archive_key,groups))!==1){aligned.delete(index);ambiguous.add(index)}
  }
  for(const [index,anchor] of aligned){
   const record=this.node.store.value(anchor.archive_key);
   if(!record?.name)aligned.delete(index);
   else aligned.set(index,{...anchor,track_id:record.track_id||anchor.track_id});
  }
  const room_id=this.node.domain?.roomId?.(camera)||'',room=this.node.domain?.room(camera)||'';
  const motionRows=hints?objects.map((row,i)=>!ambiguous.has(i)&&(aligned.has(i)||row?.identity==='new'&&row.identity_evidence?.trim?.())?row:null):objects;
  const links=motionRows.some(row=>row?.motion)?this.tracks.observe(motionRows,camera,room,{...evidence,room_id},aligned,!!hints):new Map();
  const pose=this.node.store.value('scene/pose/'+camera,{}),used=new Set(),observed=new Map();
  if(!room_id||!room)return;
  const fixedPrior=hints?[]:Object.values(this.node.store.prefix?.('scene/object-last/'+camera+'/',128)||{})
   .filter(row=>fixedObject(row.name)&&this.node.store.value(row.archive_key)?.name&&!deleted.has(this.objectRoot(row.archive_key,groups)));
  const candidates=objects.map((row,index)=>({row,index,track_id:links.get(index)}));
  const eligible=candidates.filter(({row:x})=>x?.kind==='object'&&x.visible===true&&meshRules.reliableVideoObject(x)&&box(x.bbox_2d)&&sceneLabel(x.name));
  for(const {row,index,track_id:movementTrack} of inventory?eligible:eligible.slice(0,6)){
   const offset=row.frame_offset_ms;
   if(!Number.isInteger(offset)||offset<0||evidence.from_ms+offset>evidence.to_ms)continue;
   const target=evidence.from_ms+offset;
   const frame=frames.reduce((best,f)=>!best||Math.abs(f.time_ms-target)<Math.abs(best.time_ms-target)?f:best,null);
   if(!frame||Math.abs(frame.time_ms-target)>(row.frame_no?0:400))continue;
   const anchor=aligned.get(index);
   if(ambiguous.has(index))continue;
   if(hints&&!anchor&&(row.identity!=='new'||typeof row.identity_evidence!=='string'||!row.identity_evidence.trim()))continue;
   const fixed=!hints&&!pose.pending?fixedObjectMatch(row,fixedPrior,{camera,pose:pose.revision||0,at:frame.time_ms,used}):null;
   const position=physicalPosition(row.room_position||row.position);
   if(!position||position===room)continue;
   const nearby=hints?[]:this.nearbyObjects(camera,frame.time_ms,row.name);
   const samePlace=nearby.filter(item=>positionKey(item.position)===positionKey(position));
   const catalogMatch=nearby.find(item=>item.id===row.catalog_match_id);
   const explicitMatch=catalogMatch&&row.catalog_match_confidence>=.95&&
    (catalogMatch.track_id&&catalogMatch.track_id===movementTrack||
     positionKey(catalogMatch.position)===positionKey(position)&&(fixedObject(row.name)||row.same_item===true&&
      catalogMatch.feature&&sceneLabel(catalogMatch.feature)===sceneLabel(row.feature)));
   const simultaneous=objects.filter(other=>objectLabel(other.name)===objectLabel(row.name)&&
    positionKey(other.room_position||other.position)===positionKey(position)).length>1;
   const fixedAtPlace=fixedObject(row.name)&&samePlace.length===1&&!simultaneous&&!row.distinct_from?.includes(samePlace[0].id)?samePlace[0]:null;
   const spatial=explicitMatch?catalogMatch:fixedAtPlace;
   const crossCamera=anchor&&anchor.archive_key.split('/')[2]!==camera;
   const existingKey=(!crossCamera&&anchor?.archive_key)||fixed?.archive_key||(spatial?.camera===camera?spatial.id:null);
   const continuedTrack=movementTrack&&Object.keys(this.node.store.prefix?.('scene/object-media/'+movementTrack+'/',1)||{}).length>0;
   if(!existingKey&&!spatial&&!continuedTrack&&samePlace.length&&
    !(row.distinct_from?.length&&samePlace.every(item=>row.distinct_from.includes(item.id))))continue;
   const existing=existingKey&&!used.has(existingKey)?this.node.store.value(existingKey):null;
   const name=existing?.name||anchor?.name||label(row.name),color=label(row.color)||existing?.color||'',feature=label(row.feature)||existing?.feature||'',region=box(row.bbox_2d);
   const track_id=movementTrack||anchor?.track_id||existing?.track_id||undefined;
   const key=existing?.name?existingKey:objectKey(camera,name)+(track_id?'/'+track_id:hints?'/'+hash(evidence.event_key+':'+index):fixedObject(name)?'/'+hash((pose.revision||0)+':'+JSON.stringify(row.bbox_2d)):
    '/'+hash(room_id+'|'+positionKey(position)+'|'+sceneLabel(color)+'|'+sceneLabel(feature)+
     (simultaneous||row.distinct_from?.length?'|'+JSON.stringify(row.bbox_2d):'')));
   used.add(key);
   if(this.node.store.value(key)?.name)observed.set(key,{id:key,name});
   this.rememberObjectFrame(camera,key,track_id,name,position,row.bbox_2d,frame);
   if(existing?.name&&(existing.track_id!==track_id&&track_id||existing.position!==position||existing.room_id!==room_id)){
    const changedTrack=track_id&&existing.track_id!==track_id;
    const previousRef=existing.track_id?'track:'+existing.track_id:key,nextRef='track:'+track_id;
    if(changedTrack&&previousRef!==nextRef){
     const refs=[previousRef,nextRef].sort();
     this.node.store.put('scene/object-merge/'+hash(refs.join('|')),{a:refs[0],b:refs[1],refs});
    }
    this.node.store.put(key,{...existing,track_id,position,room,room_id});
    const metaKey='scene/object-meta/'+camera,meta=this.node.store.value(metaKey,{});
    this.node.store.put(metaKey,{...meta,[key]:{name,color,feature,track_id,position,room,room_id}});
    if(changedTrack)this.node.store.put('scene/object-media/'+track_id+'/'+hash(key),{key});
   }
   const angle=['front','side','top','rear'].includes(row.view_angle)?row.view_angle:'unknown';
   const quality=Number(row.crop_quality);
   if(!Number.isFinite(quality)||quality<.65||quality>1)continue;
   const old=this.node.store.value(key,{}),images=old.label===sceneLabel(name)?old.images||[]:[];
   const prior=images.find(x=>x.angle===angle);
   if(prior&&prior.quality>=quality-.03){
    if(spatial?.id&&spatial.id!==key)this.mergeObjects(spatial.id,key);
    if(crossCamera)this.mergeObjects(anchor.archive_key,key);
    continue;
   }
   const jpeg=await crop(this.node.project,Buffer.from(frame.jpeg,'base64'),region);
   if(!jpeg)continue;
   this.retainObjectPhoto(camera,frame.time_ms,frame.jpeg);
   const image={id:hash(evidence.event_key+':'+key+':'+angle),angle,quality,at_ms:frame.time_ms,region,evidence,jpeg};
   const current=this.node.store.value(key,{});
   const live=current.label===sceneLabel(name)?current.images||[]:[];
   if(live.some(x=>x.angle===angle&&x.quality>=quality-.03))continue;
   observed.set(key,{id:key,name});
   this.node.store.put(key,{name,label:sceneLabel(name),color,feature,camera,track_id,position,room,room_id,images:[image,...live.filter(x=>x.angle!==angle)].sort((a,b)=>b.quality-a.quality).slice(0,3)});
   const catalogKey='scene/object-index/'+camera;
   const catalog={...this.node.store.value(catalogKey,{}),[key]:frame.time_ms};
   const ordered=Object.entries(catalog).sort((a,b)=>b[1]-a[1]);
   for(const [expired] of ordered.slice(128))this.node.store.put(expired,null,{deleted:true});
   this.node.store.put(catalogKey,Object.fromEntries(ordered.slice(0,128)));
   const metadataKey='scene/object-meta/'+camera,metadata={...this.node.store.value(metadataKey,{}),[key]:{name,color,feature,track_id,position,room,room_id}};
   this.node.store.put(metadataKey,Object.fromEntries(ordered.slice(0,128).filter(([id])=>metadata[id]).map(([id])=>[id,metadata[id]])));
   if(spatial?.id&&spatial.id!==key)this.mergeObjects(spatial.id,key);
   if(crossCamera)this.mergeObjects(anchor.archive_key,key);
   if(track_id){
    this.node.store.put('scene/object-media/'+track_id+'/'+hash(key),{key});
    if(anchor&&anchor.archive_key!==key&&!used.has(anchor.archive_key)&&this.node.store.value(anchor.archive_key)?.name)this.mergeObjects(anchor.archive_key,key);
   }
  }
  if(observed.size&&evidence.event_key?.startsWith('events/'))this.node.store.put(sceneEntityKey(evidence.event_key),
   {event_key:evidence.event_key,objects:[...observed.values()]});
  return observed.size;
 }
 objectList({query='',type='',category='',room_id:roomFilter='',offset=0,limit=16,include_images=true}={}){
  const groups=this.objectMergeGroups(),edits=this.node.store.prefix('scene/object-edits/',4096);
  const catalogRevision=hash(JSON.stringify([...groups].sort())+Object.keys(this.node.store.prefix('scene/object-hidden/',50000)).sort().join('|'));
  const rooms=this.node.domain?.rooms?.()||[],roomNames=new Map(rooms.map(room=>[room.id,room.name])),canonicalRooms=new Map();
  const legacyRooms=new Map();
  for(const room of rooms)legacyRooms.set(room.name,legacyRooms.has(room.name)?'':room.id);
  const needle=sceneLabel(query),terms=label(query).split(/[的\s]+/u).map(sceneLabel).filter(Boolean),all=[];
  for(const [catalogKey,catalog] of Object.entries(this.node.store.prefix('scene/object-index/',64))){
   const metadata=this.node.store.value(catalogKey.replace('object-index/','object-meta/'),{});
   for(const [key,entry] of Object.entries(catalog)){
    if(!key.startsWith('scene/object/'))continue;
    const meta=metadata[key]||this.node.store.value(key);
    if(!meta?.name)continue;
    const {track_id}=meta;
    if(meta.room_id&&!canonicalRooms.has(meta.room_id))canonicalRooms.set(meta.room_id,this.node.domain?.canonicalRoom?.(meta.room_id)||meta.room_id);
    const room_id=canonicalRooms.get(meta.room_id)||legacyRooms.get(meta.room)||'';
    const room=roomNames.get(room_id)||meta.room||'';
    const corrected=this.objectEdits(this.objectIdentity(key,groups,meta,false),edits,['name','color','feature','position']);
    const {name,color='',feature='',position}={...meta,...corrected};
    const group=objectCategory(name),categoryName=objectCategories[group].name;
    const searchable=sceneLabel(name+' '+color+' '+feature+' '+categoryName);
    const matches=(!type||type===name)&&(!needle||searchable.includes(needle)||terms.length>1&&terms.every(term=>searchable.includes(term)));
    all.push({key,name,color,feature,track_id,position,room,room_id,category:categoryName,group,at_ms:entry,matches});
   }
  }
  all.sort((a,b)=>a.group-b.group||a.name.localeCompare(b.name,'zh-CN')||b.at_ms-a.at_ms||a.key.localeCompare(b.key));
  const deleted=this.deletedObjectRoots(groups),jobs=this.objectJobs(groups),grouped=new Map();
  for(const row of all){
   const ref=row.track_id?'track:'+row.track_id:row.key,id=groups.get(ref)||ref;
   if(deleted.has(id))continue;
   const existing=grouped.get(id);
   if(existing){
    const matches=existing.matches||row.matches;
    if(row.at_ms>existing.at_ms)grouped.set(id,{...row,matches});else existing.matches=matches;
   }else grouped.set(id,row);
  }
  const roomOptions=new Map(rooms.map(r=>[r.id,r.name]));
  for(const row of grouped.values())if(row.room_id&&row.room)roomOptions.set(row.room_id,row.room);
  const inRoom=[...grouped.values()].filter(row=>!roomFilter||(row.room_id||'__unassigned__')===roomFilter);
  const counts={};
  for(const row of inRoom)counts[row.category]=(counts[row.category]||0)+1;
  const unique=inRoom.filter(row=>row.matches&&(!category||category===row.category))
   .sort((a,b)=>a.group-b.group||a.name.localeCompare(b.name,'zh-CN')||b.at_ms-a.at_ms||a.key.localeCompare(b.key));
  const start=Math.max(0,Math.floor(Number(offset)||0)),size=Math.max(1,Math.min(16,Math.floor(Number(limit)||16)));
  const items=unique.slice(start,start+size).flatMap(({key,group,matches,...meta})=>{
   if(!include_images)return [{...meta,id:key,camera:key.split('/')[2]}];
   const row=this.node.store.value(key),job=jobs.get(this.objectRoot(key,groups,row));
   const cover=job?.result?.cover,chosen=cover&&this.node.store.value(cover.key);
   const image=chosen?.images?.find(photo=>hash(photo.jpeg)===cover.id)||row?.images?.[0];
   return image?.jpeg?[{...meta,id:key,camera:image===row.images[0]?row.camera:chosen?.camera||row.camera,jpeg:image.jpeg,organization_pending:job?.pending===true}]:[];
  });
  return {items,categories:objectCategories.map(entry=>entry.name),category_counts:counts,total:inRoom.length,rooms:[...roomOptions].map(([id,name])=>({id,name})),has_unassigned:[...grouped.values()].some(row=>!row.room_id),catalog_revision:catalogRevision,next_offset:start+size,has_more:start+size<unique.length};
 }
 objectEdges(){
  return Object.entries(this.node.store.prefix?.('scene/object-merge/',50000)||{});
 }
 objectMergeGroups(){
  const groups=new Map();
  const root=ref=>{while(groups.has(ref))ref=groups.get(ref);return ref};
  for(const [,edge] of this.objectEdges()){
   const roots=[...new Set((edge.refs||[edge.a,edge.b]).filter(Boolean).map(root))].sort();
   for(const other of roots.slice(1))groups.set(other,roots[0]);
  }
  for(const ref of groups.keys())groups.set(ref,root(ref));
  return groups;
 }
 objectRoot(id,groups,row=this.node.store.value(id)){
  const ref=row?.track_id?'track:'+row.track_id:id;
  return groups.get(ref)||ref;
 }
 deletedObjectRoots(groups){
  return new Set(Object.values(this.node.store.prefix?.('scene/object-hidden/',50000)||{}).map(({ref})=>groups.get(ref)||ref));
 }
 objectIdentity(id,groups=this.objectMergeGroups(),row,readCard=true){
  const track=/^[a-f0-9]{24}$/.test(id||''),ref=track?'track:'+id:this.objectRoot(id,groups,row);
  const root=groups.get(ref)||ref;
  const refs=[root,...[...groups].filter(([,target])=>target===root).map(([alias])=>alias).sort()];
  const aliases=refs.map(key=>key.startsWith('track:')?key.slice(6):key);
  const cards=refs.flatMap(key=>key.startsWith('track:')?
   Object.values(this.node.store.prefix('scene/object-media/'+key.slice(6)+'/',16)).map(row=>row.key).sort():[key]);
  const card=readCard?[...new Set(cards)].find(key=>this.node.store.value(key)?.name):undefined;
  return {id:card||(root.startsWith('track:')?root.slice(6):root),aliases:[...new Set([...aliases,...cards])]};
 }
 objectEdits(identity,index,fields=['name','body','color','feature','position','provenance']){
  const entries=identity.aliases.flatMap(id=>fields.flatMap(field=>{
   const key='scene/object-edits/'+hash(id)+'/'+field;
   return [key.replace('object-edits/','object-archive-edits/'),key].flatMap((key,i)=>{
    if(index&&i&&!Object.hasOwn(index,key))return [];
    const op=this.node.store.op(key);
    return op?.value?[{...op.value,field,clock:op.clock,resident:i}]:[];
   });
  })).sort((a,b)=>a.resident-b.resident||a.clock.localeCompare(b.clock));
  return Object.fromEntries(entries.map(({field,text})=>[field,text]));
 }
 editObject({id,name,body,provenance}){
  const identity=this.objectIdentity(id);
  this.objectContext(identity.id);
  const updates=[];
  if(name!==undefined){
   if(typeof name!=='string'||!name.trim()||name.trim().length>80)throw Error('物品名称须为 1 到 80 个字');
   updates.push(['name',name.trim()]);
  }
  if(body!==undefined){
   if(typeof body!=='string'||body.trim().length>6000)throw Error('详细档案最多 6000 字');
   updates.push(['body',body.trim()]);
  }
  if(provenance!==undefined){
   if(typeof provenance!=='string'||provenance.trim().length>400)throw Error('来源说明最多 400 字');
   updates.push(['provenance',provenance.trim()]);
  }
  for(const [field,text] of updates)this.node.store.put('scene/object-edits/'+hash(identity.id)+'/'+field,{text});
  return {saved:true,...this.objectEdits(identity)};
 }
 objectJobs(groups){
  const jobs=new Map();
  for(const [key,job] of this.objectEdges()){
   if(!job.object_id)continue;
   const ref=job.refs[0],root=groups.get(ref)||ref,previous=jobs.get(root);
   if(previous&&(previous.at_ms>job.at_ms||previous.at_ms===job.at_ms&&previous.key>key))continue;
   const result=this.node.store.value(key.replace('object-merge/','object-organized/'));
   jobs.set(root,{...job,key,result,pending:!result});
  }
  return jobs;
 }
 mergeObjects(a,b,evidence){
  const explicit=Array.isArray(a),ids=explicit?a:[a,b];
  if(ids.length<2||ids.length>20)throw Error('请选择 2 到 20 个物品');
  const groups=this.objectMergeGroups(),deleted=this.deletedObjectRoots(groups);
  let hidden=false;
  const refs=[...new Set(ids.map(id=>{
   if(/^[a-f0-9]{24}$/.test(id||'')&&this.tracks.events(id).length){
    const root=groups.get('track:'+id)||'track:'+id;
    if(deleted.has(root))hidden=true;
    return root;
   }
   const row=typeof id==='string'&&archiveId.test(id)?this.node.store.value(id):null;
   if(!row?.name)throw Error('物品已不在档案中');
   const root=this.objectRoot(id,groups,row);
   if(deleted.has(root))hidden=true;
   return root;
  }))].sort();
  if(hidden){if(explicit)throw Error('物品已删除');return {merged:false};}
  if(refs.length>1)this.node.store.put('scene/object-merge/'+hash(refs.join('|')),{a:refs[0],b:refs[1],refs,...(explicit?{object_id:ids.find(id=>archiveId.test(id)),at_ms:Date.now(),evidence}:{})});
  return {merged:true,organization_pending:explicit&&refs.length>1};
 }
 deleteObject(id){
  if(typeof id!=='string'||!archiveId.test(id)||!this.node.store.value(id)?.name)throw Error('物品已不在档案中');
  const ref=this.objectRoot(id,this.objectMergeGroups());
  this.node.store.put('scene/object-hidden/'+hash(ref),{ref});
  return {deleted:true};
 }
 objectDuplicateBatch(){
  const catalogs=this.node.store.prefix('scene/object-index/',64), groups=this.objectMergeGroups(), deleted=this.deletedObjectRoots(groups), rooms=new Map();
  for(const [catalogKey,index] of Object.entries(catalogs)){
   const camera=catalogKey.slice('scene/object-index/'.length), meta=this.node.store.value('scene/object-meta/'+camera,{});
   for(const [id,at_ms] of Object.entries(index)){
    const row=meta[id]||this.node.store.value(id);if(!row?.name)continue;
    const room_id=row.room_id||this.node.domain.roomId(camera);if(!room_id)continue;
    const root=this.objectRoot(id,groups,row);if(deleted.has(root))continue;
    if(!rooms.has(room_id))rooms.set(room_id,new Map());
    const items=rooms.get(room_id);
    if(!items.has(root)||items.get(root).at_ms<at_ms)items.set(root,{id,name:row.name,position:row.position,feature:row.feature,color:row.color,room:row.room,camera,at_ms});
   }
  }
  const relations=this.node.store.eventDb?.relations.list({entities:[{kind:'object'}],limit:50}).relations||[];
  for(const endpoint of relations.flatMap(row=>[row.from,row.to])){
   if(endpoint.kind!=='object'||!(/^[a-f0-9]{24}$/.test(endpoint.id)))continue;
   const root=groups.get('track:'+endpoint.id)||'track:'+endpoint.id;
   const seen=this.tracks.events(endpoint.id)[0];if(!seen||deleted.has(root))continue;
   const roomId=seen.room_id||this.node.domain.roomId(seen.camera);if(!roomId)continue;
   if(!rooms.has(roomId))rooms.set(roomId,new Map());
   if(!rooms.get(roomId).has(root)){
    const {name,position,room,camera,at_ms}=seen;
    rooms.get(roomId).set(root,{id:endpoint.id,name,position,room,camera,at_ms});
   }
  }
  const catalogsByRoom=[...rooms].sort(([a],[b])=>a.localeCompare(b));
  for(const [room_id,items] of catalogsByRoom){
   const rows=[...items.values()].sort((a,b)=>objectFamily(a.name).localeCompare(objectFamily(b.name),'zh-CN')||a.id.localeCompare(b.id));
   const fresh=rows.filter(row=>!this.node.store.value('archive/object-reviewed/'+hash(row.id))).slice(0,16);
   if(!fresh.length)continue;
   const candidates=[...fresh,...rows.filter(row=>!fresh.includes(row))].map(row=>{
    const edits=this.objectEdits(this.objectIdentity(row.id,groups));
    const {body,...labels}=edits;
    return {...row,...labels,...(body?{description:edits.body.slice(0,120)}:{})};
   });
   const new_ids=fresh.map(row=>row.id),key='archive/object-review/'+hash(JSON.stringify(new_ids));
   return {key,room_id,new_ids,candidates};
  }
  return null;
 }
 async objectDuplicateEvidenceSheet(job,ids,includeImage,original){
  const unique=[...new Set(ids)];
  if(!unique.length||unique.length>12)throw Error('每次请选择 1 到 12 个物品');
  if(original){
   if(unique.length!==1||!archiveId.test(unique[0])||!job?.candidates.some(item=>item.id===unique[0]))throw Error('请选择本批的一件物品');
   const id=unique[0],photo=this.objectDetail(id).images[0];
   if(!photo)throw Error('该物品没有可核对的照片');
   const {jpeg,...frame}=await this.objectPhotoOriginal(id,photo.id);
   return {data:{id,photo_id:photo.id,...frame},images:['data:image/jpeg;base64,'+jpeg]};
  }
  const results=await Promise.all(unique.map(id=>this.objectDuplicateEvidence(job,id,includeImage)));
  const pictures=results.flatMap(result=>result.images.map(url=>({id:result.data.id,jpeg:url.split(',')[1]})));
  if(!pictures.length)return {data:{items:results.map(row=>row.data)}};
  const sheet=await this.node.models.memberReferences.sheet(pictures.map(row=>row.jpeg),{objectGrid:true});
  return {data:{items:results.map(row=>row.data),photo_grid:{columns:sheet.columns,tiles:sheet.indices.map(i=>pictures[i].id)}},
   images:['data:image/jpeg;base64,'+sheet.data]};
 }
 async objectDuplicateEvidence(job,id,includeImage){
  if(!job?.candidates.some(item=>item.id===id))throw Error('请选择本批目录中的物品');
  if(/^[a-f0-9]{24}$/.test(id)){
   const events=this.tracks.events(id).slice(0,8),photo=includeImage?await this.objectSummary(id):null;
   return {data:{id,events},images:photo?.image?['data:image/jpeg;base64,'+photo.image]:[]};
  }
  const detail=this.objectDetail(id,false,false),last=detail.last_seen,photo=detail.images[0];
  return {data:{id,events:detail.events.slice(0,8),last_seen:last&&{position:last.position,at_ms:last.at_ms,box:last.box,camera:last.camera},
   photo_evidence:photo?.evidence?.event_key},images:includeImage&&photo?.jpeg?['data:image/jpeg;base64,'+photo.jpeg]:[]};
 }
 objectDuplicatePlan(job,merges=[],corrections=[]){
  if(!Array.isArray(merges))throw Error('物品合并必须提交为数组');
  const allowed=new Set(job.candidates.map(row=>row.id)),used=new Set();
  for(const {ids,evidence} of merges){
   if(!Array.isArray(ids)||ids.length<2||ids.length>12||typeof evidence!=='string'||!evidence.trim()||evidence.length>400||
    ids.some(id=>!allowed.has(id)||!this.node.store.value(id)?.name&&!this.tracks.events(id).length))throw Error('合并需要本批目录中的物品编号和具体证据');
   for(const id of ids){if(used.has(id))throw Error('同一物品只能属于一个合并组');used.add(id);}
  }
  if(!Array.isArray(corrections)||corrections.length>16)throw Error('本批最多修订 16 件物品');
  for(const row of corrections){
   const {id,action,evidence,...fields}=row;
   if(action==='reframe'){
    if(!allowed.has(id)||!archiveId.test(id)||!box(row.bbox_2d)||!this.objectDetail(id).images.some(photo=>photo.id===row.photo_id))
     throw Error('校正框需要本批物品、有效原图编号和新框');
    continue;
   }
   if(!allowed.has(id)||used.has(id)||typeof evidence!=='string'||!evidence.trim()||evidence.length>400||
     !['remove','edit'].includes(action))throw Error('修订需要本批独立物品 ID 和具体证据');
   const values=Object.entries(fields);
   if(action==='remove'?values.length:!values.length||values.some(([key,value])=>
    !['name','color','feature','position'].includes(key)||typeof value!=='string'||!value.trim()||value.length>120))
    throw Error('校正仅接受名称、颜色、特征和位置；删除无需填写标注');
   used.add(id);
  }
  return {key:job.key,new_ids:job.new_ids,merges,corrections};
 }
 async finishObjectDuplicates(plan){
  for(const row of (plan.corrections||[]).filter(row=>row.action==='reframe')){
   const photo=this.objectDetail(row.id).images.find(photo=>photo.id===row.photo_id);
   if(!photo)continue;
   const {jpeg:original}=await this.objectPhotoOriginal(row.id,photo.id).catch(()=>({}));
   if(!original)continue;
   const region=box(row.bbox_2d),jpeg=await crop(this.node.project,Buffer.from(original,'base64'),region);
   if(!jpeg)continue;
   const key=photo.archive_key,record=this.node.store.value(key);
   if(!record?.images?.some(image=>image.at_ms===photo.at_ms&&image.jpeg===photo.jpeg))continue;
   this.node.store.put(key,{...record,images:record.images.map(image=>image.at_ms===photo.at_ms&&image.jpeg===photo.jpeg
    ?{...image,region,jpeg,photo_id:photo.id}:image)});
   const lastKey='scene/object-last/'+photo.camera+'/'+hash(key),last=this.node.store.value(lastKey);
   if(last?.at_ms===photo.at_ms)this.node.store.put(lastKey,{...last,box:row.bbox_2d});
  }
  for(const merge of plan.merges){
   const groups=this.objectMergeGroups(),deleted=this.deletedObjectRoots(groups);
   if(merge.ids.every(id=>(this.node.store.value(id)?.name||this.tracks.events(id).length)&&!deleted.has(this.objectRoot(/^[a-f0-9]{24}$/.test(id)?'track:'+id:id,groups))))this.mergeObjects(merge.ids,undefined,merge.evidence);
  }
  for(const {id,action,evidence,...fields} of plan.corrections||[]){
   if(action==='reframe')continue;
   const groups=this.objectMergeGroups();
   const root=this.objectRoot(archiveId.test(id)?id:'track:'+id,groups);
   if(this.deletedObjectRoots(groups).has(root))continue;
   if(action==='remove')this.node.store.put('scene/object-hidden/'+hash(root),{ref:root,evidence,origin:'archive'});
   else for(const [field,text] of Object.entries(fields)){
    const key='scene/object-archive-edits/'+hash(id)+'/'+field,previous=this.node.store.value(key);
    if(previous?.text!==text.trim()||previous.evidence!==evidence)this.node.store.put(key,{text:text.trim(),evidence});
   }
  }
  for(const id of plan.new_ids)this.node.store.put('archive/object-reviewed/'+hash(id),{at_ms:Date.now()});
  this.node.store.put(plan.key,{at_ms:Date.now(),merges:plan.merges});
 }
 pendingObjectOrganization(){
  const groups=this.objectMergeGroups(),deleted=this.deletedObjectRoots(groups);
  for(const [root,job] of this.objectJobs(groups)){
   if(deleted.has(root)||!job.pending||!this.node.store.value(job.object_id)?.name)continue;
   const detail=this.objectDetail(job.object_id),record=this.node.store.value(job.object_id);
   const profiles=detail.profile_ids.flatMap(id=>this.node.knowledge?.read({kind:'object',id,limit:8}).records||[]);
   return {key:job.key,name:record.name,photos:detail.images.map(({jpeg,...image})=>image),events:detail.events.slice(0,8),
    attributes:[record.color,record.feature].filter(Boolean),profiles:[...new Map(profiles.map(row=>[row.title+'\n'+row.body,{title:row.title,body:row.body}])).values()].slice(0,12).map(row=>({...row,body:row.body.slice(0,300)}))};
  }
  return null;
 }
 objectOrganizationPlan(job,result){
  const summary=typeof result?.summary==='string'?result.summary.trim():'',ids=result?.image_ids;
  if(!summary||summary.length>1000||!Array.isArray(ids)||ids.length>4||new Set(ids).size!==ids.length||
     (job.photos.length>0&&!ids.length)||ids.some(id=>!job.photos.some(photo=>photo.id===id)))throw Error('请提交归纳说明和有效的照片编号');
  const first=job.photos.find(photo=>photo.id===ids[0]);
  return {key:job.key,summary,image_ids:ids,cover:first&&{key:first.archive_key,id:first.id}};
 }
 finishObjectOrganization(plan){
  const groups=this.objectMergeGroups(),job=this.node.store.value(plan.key),ref=job?.refs?.[0];
  if(!ref)return;
  const root=groups.get(ref)||ref;
  if(this.objectJobs(groups).get(root)?.key===plan.key&&!this.deletedObjectRoots(groups).has(root))
   this.node.store.put(plan.key.replace('object-merge/','object-organized/'),{summary:plan.summary,image_ids:plan.image_ids,cover:plan.cover,updated_ms:Date.now()});
 }
 objectContext(id){
  if(typeof id!=='string'||!archiveId.test(id))throw new ObjectUnavailable('物品编号无效');
  const row=this.node.store.value(id);
  if(!row?.name)throw new ObjectUnavailable('物品已不在档案中');
  const ref=row.track_id?'track:'+row.track_id:id,groups=this.objectMergeGroups(),root=groups.get(ref)||ref;
  const refs=[...new Set([root,ref,...[...groups].filter(([,group])=>group===root).map(([key])=>key)])];
  if(this.deletedObjectRoots(groups).has(root))throw new ObjectUnavailable('物品已删除');
  const job=this.objectJobs(groups).get(root),organized=job?.result;
  const trackIds=refs.filter(key=>key.startsWith('track:')).map(key=>key.slice(6));
  const keys=[...refs.filter(key=>archiveId.test(key)),...trackIds.flatMap(track=>
   Object.values(this.node.store.prefix('scene/object-media/'+track+'/',16)).map(x=>x.key))].slice(0,32);
  return {keys,trackIds,job,organized,profileIds:[...new Set([...trackIds,id,...keys])]};
 }
 retainObjectPhoto(camera,at,jpeg){
  const key='scene/object-photo-original/'+hash(camera+':'+at);
  if(jpeg&&jpeg.length<=1200000&&!this.node.store.value(key))this.node.store.put(key,{jpeg,at_ms:at});
 }
 async syncObjectPhotos(){
  const n=this.node;
  if(!n.running||this.photoSyncBusy||Date.now()<(this.nextPhotoSync||0))return;
  this.nextPhotoSync=Date.now()+5000;this.photoSyncBusy=true;
  try{
   const rows=n.store.statement("SELECT k,json FROM kv WHERE deleted=0 AND k>='scene/object/' AND k<'scene/object0' AND k>? ORDER BY k LIMIT 2").all(this.photoSyncCursor||'');
   this.photoSyncCursor=rows.at(-1)?.k||'';
   for(const row of rows){
    const card=JSON.parse(row.json).value;
    for(const photo of card.images||[]){
     const id=hash(card.camera+':'+photo.at_ms);
     if(n.store.value('scene/object-photo-original/'+id))continue;
     const cached=n.store.value('scene/object-original/'+id);
     if(cached?.jpeg){this.retainObjectPhoto(card.camera,photo.at_ms,cached.jpeg);continue;}
     const op=n.store.op(photo.evidence?.event_key||'');
     if(!op?.node||op.node!==n.id&&!n.mesh.live().some(peer=>peer.id===op.node))continue;
     const index=(op.value.frames||[]).findIndex(f=>(f.time_ms??Date.parse(f.captured_at))===photo.at_ms);
     if(index<0)continue;
     try{
      const frame=await n.domain.route('monitor.frame',{event_key:op.key,owner_node_id:op.node,index});
      this.retainObjectPhoto(card.camera,photo.at_ms,frame.jpeg);
     }catch{}
    }
   }
   if(!rows.length||Date.now()>=(this.nextPhotoRelationSync||0)){
    this.nextPhotoRelationSync=Date.now()+30000;
    const relations=n.store.eventDb.relations.list({entities:[{kind:'object'}],limit:8,offset:this.photoRelationOffset||0});
    this.photoRelationOffset=relations.has_more?relations.next_offset:0;
    const ids=[...new Set(relations.relations.flatMap(r=>[r.from,r.to]).filter(e=>e.kind==='object'&&/^[a-f0-9]{24}$/.test(e.id)).map(e=>e.id))];
    for(const id of ids){
     try{await this.objectSummary(id,true,true)}
     catch(error){if(!(error instanceof ObjectUnavailable))throw error;}
    }
   }
  }catch(e){n.log('object_photo_sync',e.message)}finally{this.photoSyncBusy=false}
 }
 objectEventPhoto({event_key,index}){
  const op=this.node.store.op(event_key),frame=op?.value?.frames?.[index];
  if(!frame)throw Error('本机没有这张原图');
  const at=frame.time_ms??Date.parse(frame.captured_at);
  const saved=this.node.store.value('scene/object-photo-original/'+hash(op.value.camera+':'+at));
  if(!saved?.jpeg)throw Error('原图尚未同步或已清理');
  return saved;
 }
 async objectPhotoOriginal(id,photoId){
  const identity=this.objectIdentity(id);
  if(!archiveId.test(identity.id))throw Error('物品照片不存在');
  const photo=this.objectDetail(identity.id).images.find(item=>item.id===photoId);
  if(!photo)throw Error('物品照片不存在或已更新');
  const region=photo.region;
  const bounds=region?.length===4?[region[0],region[1],region[0]+region[2],region[1]+region[3]].map(n=>Math.round(n*1000)):null;
  const hashId=hash(photo.camera+':'+photo.at_ms);
  const stored=this.node.store.value('scene/object-photo-original/'+hashId)||this.node.store.value('scene/object-original/'+hashId);
  if(stored?.jpeg)return {jpeg:stored.jpeg,box:bounds,at_ms:photo.at_ms};
  throw Error('原图尚未同步或已清理');
 }
 async objectSummary(id,gallery=false,backfill=false){
  const identity=this.objectIdentity(id),summary=this.objectDetail(identity.id,true);
  const {body,...labels}=this.objectEdits(identity);Object.assign(summary,labels);if(body)summary.summary=body;
  const photos=gallery&&archiveId.test(identity.id)?this.objectDetail(identity.id).images.map(({id:photo_id,jpeg,at_ms})=>({photo_id,jpeg,at_ms})):[];
  if(!gallery&&(summary.image||!summary.last_seen_ms))return summary;
  const observations=identity.aliases.flatMap(alias=>this.tracks.events(alias)).sort((a,b)=>b.at_ms-a.at_ms).slice(0,3);
  for(const seen of observations){
   if(photos.length>=4)break;
   const op=this.node.store.op(seen.event_key),event=op?.value,frames=event?.frames||[];
   if(op?.deleted||event?.kind!=='video_observation'||!frames.length)continue;
   const row=event.analysis?.sightings?.find((_,i)=>hash(seen.event_key+':'+i)===seen.id);
   const target=Number.isFinite(row?.frame_offset_ms)?event.started_ms+row.frame_offset_ms:seen.at_ms;
   const time=frame=>frame.time_ms??(Date.parse(frame.captured_at)||seen.at_ms);
   const index=frames.reduce((best,frame,i)=>Math.abs(time(frame)-target)<Math.abs(time(frames[best])-target)?i:best,0);
   try{
    const at=time(frames[index]),stored=this.node.store.value('scene/object-photo-original/'+hash(event.camera+':'+at));
    if(backfill&&(stored||op.node!==this.node.id&&!this.node.mesh.live().some(peer=>peer.id===op.node)))continue;
    const frame=stored||(backfill?await this.node.domain.route('monitor.frame',{event_key:seen.event_key,owner_node_id:op.node,index}):null);
    if(!frame?.jpeg)continue;
    if(backfill){this.retainObjectPhoto(event.camera,at,frame.jpeg);continue;}
    const region=Number.isFinite(row?.frame_offset_ms)&&Math.abs(time(frames[index])-target)<=(row.frame_no?0:400)&&box(row.bbox_2d);
    const image=region?await crop(this.node.project,Buffer.from(frame.jpeg,'base64'),region):null;
    const source=image?'object_crop':'event_frame',jpeg=image||frame.jpeg;
    const original={event_key:seen.event_key,owner_node_id:op.node,index,box:region?row.bbox_2d:undefined,at_ms:time(frames[index])};
    if(!gallery)return {...summary,image:jpeg,image_source:source,image_original:original};
    if(!photos.some(photo=>photo.jpeg===jpeg))photos.push({jpeg,source,original,at_ms:original.at_ms});
   }catch{}
  }
  return gallery?{...summary,images:photos}:summary;
 }
 objectDetail(id,summary=false,includeOriginal=true){
  if(summary&&/^[a-f0-9]{24}$/.test(id||'')){
   const resolved=this.objectIdentity(id).id,card=archiveId.test(resolved)?resolved:null;
   if(!card){const seen=this.tracks.events(id)[0];if(seen)return {name:seen.name,room:seen.room,position:seen.position,last_seen_ms:seen.at_ms};}
   else id=card;
  }
  const {keys,trackIds,job,organized,profileIds}=this.objectContext(id);
  const candidates=[...new Set([id,...keys])].flatMap(key=>{
   const record=this.node.store.value(key);
   return (record?.images||[]).map(image=>({...image,camera:record.camera,archive_key:key}));
  }).sort((a,b)=>b.quality-a.quality||b.at_ms-a.at_ms);
  const seen=new Set(),angles=new Set(),images=[];
  for(const item of candidates){
   const fingerprint=hash(item.jpeg);
   if(seen.has(fingerprint)||angles.has(item.angle))continue;
   seen.add(fingerprint);angles.add(item.angle);images.push({...item,id:item.photo_id||fingerprint});
  }
  const events=trackIds.flatMap(track=>this.tracks.events(track)).sort((a,b)=>b.at_ms-a.at_ms).slice(0,16).map(event=>({...event,
   member_name:event.member_id?this.node.store.value('people/'+event.member_id+'/profile')?.name:undefined}));
  const last_seen=[id,...keys].map(key=>{const camera=key.split('/')[2];return this.node.store.value('scene/object-last/'+camera+'/'+hash(key))}).filter(Boolean).sort((a,b)=>b.at_ms-a.at_ms)[0];
  if(summary){const record=this.node.store.value(id),photo=images.find(image=>image.id===organized?.image_ids?.[0])||images[0];return {name:record.name,room:record.room,position:last_seen?.position||record.position,color:record.color,feature:record.feature,image:photo?.jpeg,image_id:photo?.id,summary:organized?.summary};}
  const original=includeOriginal&&last_seen&&this.node.store.value('scene/object-original/'+last_seen.frame_id);
  const selected=(organized?.image_ids||[]).map(id=>images.find(image=>image.id===id)).filter(Boolean);
  return {images:(selected.length?selected:images).slice(0,4),events,organization_pending:!!job?.pending,organized,
   profile_ids:profileIds,last_seen:last_seen?{...last_seen,jpeg:original?.jpeg}:undefined};
 }
 objectProfileIndex(id){
  const {profileIds}=this.objectContext(id);
  return {profileIds};
 }
 objectProfile(id){
  const identity=this.objectIdentity(id),{profileIds,trackIds}=this.objectContext(identity.id);
  const edits=this.objectEdits(identity);
  const records=profileIds.flatMap(subject=>this.node.knowledge.read({kind:'object',id:subject,limit:24,origin:'archive'}).records);
  if(edits.body)records.unshift({title:'物品档案',body:edits.body,origin:'resident'});
  const origin=trackIds.map(track=>this.node.store.value('scene/object-origins/'+track)).filter(Boolean)
   .sort((a,b)=>a.at_ms-b.at_ms)[0];
  return {body:edits.body||'',provenance:edits.provenance||'',observed_origin:origin?{
   ...origin,member_name:origin.member_id?this.node.store.value('people/'+origin.member_id+'/profile')?.name:undefined
  }:undefined,records:[...new Map(records.map(row=>[row.title+'\n'+row.body,row])).values()].slice(0,24)};
 }
 references(name,cameras){
  const groups=this.objectMergeGroups(),deleted=this.deletedObjectRoots(groups);
  return [...new Set(cameras)].flatMap(camera=>{
   const base=objectKey(camera,name),catalog=this.node.store.value('scene/object-index/'+camera,{});
   const meta=this.node.store.value('scene/object-meta/'+camera,{});
   const keys=[base,...Object.keys(catalog).filter(key=>key!==base&&
    (key.startsWith(base+'/')||objectLabel(meta[key]?.name)===objectLabel(name)))].slice(0,12);
   return keys.flatMap(key=>{
    const row=this.node.store.value(key,{});
    if(!row.name||objectLabel(row.name)!==objectLabel(name)||deleted.has(this.objectRoot(key,groups,row)))return [];
    return (row.images||[]).map(image=>({...image,camera}));
   });
  }).sort((a,b)=>b.quality-a.quality||b.at_ms-a.at_ms).slice(0,4);
 }
 referenceItems(names,cameras){
  return [...new Set(names.map(label).filter(Boolean))].slice(0,2).flatMap(name=>
   this.references(name,cameras).slice(0,2).flatMap(ref=>[
    {type:'text',text:`历史物体参考：${name}，机位 ${ref.camera}，拍摄于 ${new Date(ref.at_ms).toISOString()}。只用于比对外观。`},
    {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+ref.jpeg}}
   ])
  );
 }
 async review(name,question){
  const frames=this.references(name,this.node.domain.terminals().map(t=>t.id));
  if(!frames.length)return {references:[],review:''};
  const prompt='这些是家庭物体的历史局部图，不代表当前物体位置。根据可见外观回答：'+label(question||name);
  const result=await this.node.models.describe(frames,prompt,{references:[]});
  return {review:result,references:frames.map(({jpeg,...metadata})=>metadata)};
 }
}
