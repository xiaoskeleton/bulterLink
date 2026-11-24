import {readFileSync} from 'node:fs';
import {observeNewMembers,verifyVideoPeople} from './observed-members.mjs';
import {parseAnalysis,resolveVideoMemberReferences} from './video-analysis.mjs';

const prompt=readFileSync(new URL('../../app/src/main/assets/camera-inventory-prompt.txt',import.meta.url),'utf8');

const livePrompt=readFileSync(new URL('../../app/src/main/assets/camera-inventory-live-prompt.txt',import.meta.url),'utf8');

export const inventoryVersion=3;
const hour=3600000;
export function inventoryDue(previous,roomId,pose,regionRevision,at){
 if(previous?.room_id!==roomId||previous.version!==inventoryVersion||previous.pose!==pose)return true;
 const elapsed=at-previous.at;
 if(previous.incomplete&&(previous.attempts||1)<3&&elapsed>=6*hour)return true;
 return previous.region_revision!==regionRevision&&elapsed>=24*hour;
}

export async function cameraInventory(node,camera,frame,{historical=false}={}){
 const room=node.domain.room(camera),roomId=node.domain.roomId(camera);
 if(!roomId)throw Error('请先为摄像头设置房间');
 const scene=node.timeline.sceneKnowledge;
 const at=frame.time_ms;
 const candidates=await scene.objectAnalysis(camera,at,frame.jpeg,false,true);
 const question=prompt+(historical?'':livePrompt)
  +'\n'+JSON.stringify({room,historical,frame_offsets_ms:[0],candidates:candidates.hints.candidates,nearby_catalog:candidates.hints.nearby_catalog})
 +(historical?'\n这是有采集时间的历史画面。本次只补物品档案，不识别人员和宠物。':'');
 let sent;
 const raw=await node.models.describe([{...frame,offset_ms:0}],question,{referenceCamera:camera,sceneReference:candidates.references,references:historical?[]:undefined,onMedia:value=>sent=value,maxTokens:8192});
 if(sent?.finish_reason==='length')throw Error('物品盘点结果超过输出窗口，等待重新盘点');
 // Some providers return the sightings as the top-level array.
 const payload=raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'');
 const normalized=payload.startsWith('[')?JSON.stringify({sightings:JSON.parse(payload)}):raw;
 const analysis=resolveVideoMemberReferences(parseAnalysis(normalized),sent?.member_reference_ids);
 if(analysis.invalid_frame===true)throw Error('当前画面为加载、离线或报错界面，等待有效画面');
 if(!Array.isArray(analysis.sightings))throw Error('物品盘点未返回 sightings 数组');
 for(const row of analysis.sightings)delete row.motion;
 if(!historical){
  await verifyVideoPeople(node,analysis,[frame],at,sent?.member_reference_ids||[]);
  await observeNewMembers(node,analysis,[frame],camera,at);
 }
 if(historical)analysis.sightings=analysis.sightings.filter(row=>row.kind==='object'&&row.identity==='new');
 const event=node.record('camera_inventory',{camera,room,room_id:roomId,at:new Date(at).toISOString(),historical,analysis});
 const saved=await scene.archive(camera,analysis,[frame],{event_key:event.key,source_device_id:camera,owner_node_id:node.id,from_ms:at,to_ms:at},candidates.anchors,candidates.hints,true);
 return {sightings:analysis.sightings||[],room,saved:saved||0,incomplete:analysis.inventory_incomplete===true};
}
