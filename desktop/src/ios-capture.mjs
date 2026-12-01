import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {Media} from './media.mjs';
import {dueVideoEventReviews,markVideoEventReview} from './video-event-lifecycle.mjs';

export async function receiveIOSClip(node, payload, sender) {
 const peer=node.mesh.live().find(peer=>peer.id===sender);
 if(!node.mesh.members.has(sender)||peer?.resources?.platform!=='ios')throw Error('画面分析需要在线认证的 iPhone 终端');
 const {start_ms:start,end_ms:end,frames:rows}=payload;
 const now=Date.now();
 const metadata=Array.isArray(rows)&&rows.length<=6?rows.map(frame=>({
  time:frame?.time_ms,size:typeof frame?.jpeg==='string'?frame.jpeg.length:0
 })):null;
 const problem=rules.captureClipProblem(start,end,metadata,now);
 if(problem)throw Error(problem==='clip'?'画面片段无效':'画面帧无效');
 const frames=rows.map(({time_ms:time,jpeg,score})=>{
  if(!jpeg.startsWith('/9j/'))throw Error('画面帧无效');
  return {time,jpeg,score:Number.isFinite(score)?Math.max(0,Math.min(score,1)):0};
 });
 if(payload.reason==='attention_quick'){for(const frame of frames)node.attention.sample(sender,frame);return {accepted:true,quick_check:true}}
 const config=node.store.value('config/video',{});
 const enabled=config.cameras?.[sender]?.enabled??config.enabled;
 const attention=Object.values(node.store.prefix('config/attention/')).filter(row=>
  row.triggerMode!=='quick_check'&&!row.plan&&row.enabled!==false&&row.expiresAt>now&&(!row.camera||row.camera===sender));
 if((!enabled&&!attention.length)||node.store.value('config/model_runtime',{}).paused)return {accepted:false};
 if(payload.quick_check===true){
  if(!['event_change_check','open_event_review'].includes(payload.reason)||frames.length>4)
   throw Error('事件初筛片段无效');
  const openEvents=payload.reason==='open_event_review'?dueVideoEventReviews(node.store,sender,end,!!attention.length):undefined;
  if(openEvents&&!openEvents.length)return {accepted:false};
  return {accepted:!!node.harnessVideo?.screenChange(sender,{frames,start,end,reason:payload.reason,openEvents})};
 }
 node.iosCapture??=new Map();
 for(const [id,entry] of node.iosCapture)if(!entry.job&&entry.end<now-300000)node.iosCapture.delete(id);
 let entry=node.iosCapture.get(sender);
 if(!entry){
  if(node.iosCapture.size>=12)throw Error('画面分析来源过多');
  entry={media:new Media(node,sender),end:0};
  node.iosCapture.set(sender,entry);
 }
 if(entry.job||end<=entry.end)return {accepted:false};
 const reason=['stable_change_since_review','open_event_review'].includes(payload.reason)?payload.reason:'ios_foreground';
 const openEvents=reason==='open_event_review'?dueVideoEventReviews(node.store,sender,end,!!attention.length):undefined;
 if(openEvents&&!openEvents.length)return {accepted:false};
 if(node.harnessVideo?.enabled()){
  if(reason==='stable_change_since_review')return {accepted:true};
  entry.end=end;
  node.harnessVideo.collect({frames,start,end,reason,openEvents},entry.media,attention);
  return {accepted:true};
 }
 if(openEvents)markVideoEventReview(node.store,sender,end);
 entry.end=end;
 entry.job=entry.media.analyze(attention,{frames,start,end,reason,openEvents,remoteKeyframes:true},
  {meta:{audio_present:false,reason:'not_attached'}})
  .catch(error=>{if(node.running)node.record('video_error',{camera:sender,error:error.message})})
  .finally(()=>{entry.job=null});
 return {accepted:true};
}
