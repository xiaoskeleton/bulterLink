import sampling from '../../app/src/main/assets/core/video-sampling.js';
import { reviewPreview, reviewSignature } from './video-tools.mjs';

export const cameraEvidenceTool = {type:'function',function:{
 name:'read_camera_frames',
 description:'读取单个机位的图片证据。point 读取指定毫秒时间或 current，changes 补读按变化排序筛选的关键帧，fixed 按数量均匀采样。使用实际拍摄时间和缺口核对动作顺序。',
 parameters:{type:'object',properties:{
  camera:{type:'string'},mode:{type:'string',enum:['point','changes','fixed']},
  at_ms:{anyOf:[{type:'integer'},{type:'string',enum:['current']}]},
  from_ms:{type:'integer'},to_ms:{type:'integer'},count:{type:'integer',minimum:1,maximum:12}
 },required:['camera','mode'],additionalProperties:false}
}};

function smallChanges(previous, current) {
 if (previous.length !== 2304 || previous.length !== current.length) return 0;
 let score=0;
 for (let i=0;i<previous.length;i++) score+=Math.max(0,Math.abs(previous[i]-current[i])-6);
 return score/previous.length;
}

export async function cameraEvidence(domain, request) {
 const camera = request.camera;
 if (typeof camera !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(camera)) throw Error('摄像头 ID 无效');
 const plan = sampling.samplingPlan(request, Date.now());
 const source = domain.n.inputs.source(camera);
 const room = source?.room || domain.room(camera) || '未分配';
 const device = source?.name || domain.terminalName(camera);
 const from = new Date(plan.times[0]).toISOString();
 const to = new Date(plan.times.at(-1)).toISOString();

 async function load(requested) {
  let frame;
  if (plan.current) frame = await domain.preview({camera}).catch(()=>null);
  else {
   const time = new Date(requested).toISOString();
   const result = await domain.cameraFrames({camera, from:time, to:time, max_frames:1, frame_detail:plan.mode});
   frame = result.frames[0];
  }
  if (!frame?.jpeg) return {requested_at_ms:requested, status:'unavailable'};
  const captured = Number.isSafeInteger(frame.captured_at_ms)?frame.captured_at_ms:
   frame.requested_frame_time?null:frame.time_ms??Date.parse(frame.captured_at||'');
  const actual = Number.isFinite(captured)?captured:null;
  const bytes = Buffer.from(frame.jpeg,'base64');
  const row = {camera, room, device, id:camera+'@'+(actual??requested), requested_at_ms:requested,
   captured_at_ms:actual, offset_ms:actual===null?null:actual-requested, source_precision:actual===null?'requested_only':'captured',
   status:'available', identity:actual??requested, bytes};
  if (plan.mode==='changes') row.signature = await reviewSignature(domain.n.project, bytes);
  return row;
 }
 const candidates=[];
 for (let i=0;i<plan.times.length;i+=3) {
  candidates.push(...await Promise.all(plan.times.slice(i,i+3).map(at=>load(at).catch(()=>
   ({requested_at_ms:at,status:'unavailable'})))));
 }
 const selected=plan.mode==='changes'?sampling.selectChanges(candidates,plan.limit,smallChanges):
  candidates.filter(row=>row.status==='available');
 const frames=[];
 for (const row of selected) {
  const {bytes, signature, identity, ...info}=row;
  const jpeg=request.mode==='point'?bytes:await reviewPreview(domain.n.project,bytes);
  frames.push({...info,quality:request.mode==='point'?'source':'preview_960x540',jpeg:jpeg.toString('base64')});
 }
 return {camera,room,device,from,to,frames,missing_at_ms:candidates.filter(row=>row.status!=='available')
  .map(row=>row.requested_at_ms)};
}
