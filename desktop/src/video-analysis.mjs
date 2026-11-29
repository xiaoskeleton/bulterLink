import{readFileSync}from'node:fs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
const briefText=(value,limit)=>typeof value==='string'?value.slice(0,limit):'';
export function briefPreviousAnalysis(analysis){
 if(!analysis||typeof analysis!=='object')return {caption:briefText(analysis,280)};
 analysis=rules.videoPreviousIdentitySafe(analysis);
 const select=(items,fields,max)=>Array.isArray(items)?items.slice(0,max).flatMap(item=>{
  if(typeof item==='string')return [item.slice(0,160)];
  if(!item||typeof item!=='object')return [];
  return [Object.fromEntries(fields.filter(k=>Object.hasOwn(item,k)).map(k=>[k,briefText(item[k],140)]))];
 }):[];
 return {caption:briefText(analysis.caption||analysis.summary,280),
  changes:select(analysis.changes,['subject','change','description','location','member_id'],6),
  activities:select(analysis.activities,['subject','member_id','type','status','target'],6),
  sightings:select(analysis.sightings,['name','kind','member_id','position'],8)};
}
export function isUnchangedObservation(analysis){
 if(analysis?.room_approaches?.length||analysis?.household_signals?.length||analysis?.control_gestures?.length)return false;
 return analysis?.no_change===true&&
  !['changes','event_operations','risks','baseline_updates'].some(key=>analysis[key]?.length)&&
  !analysis.rule_matches?.some(match=>match&&match.matches!==false)&&
  !analysis.sightings?.some(item=>item?.motion?.direct===true||item?.member_identity==='new'&&item?.member_id)&&
  !analysis.lens_obstruction&&!analysis.deep_analysis&&!analysis.screen_region&&!analysis.stillness_review?.length;
}
export function videoPromptContext(context){
 const empty=value=>value==null||(typeof value==='string'&&!value.trim())||(Array.isArray(value)&&!value.length);
 for(const key of ['room','previous','elapsed_seconds','guidance','temporary','rules','corrections','scene_reference','active_stillness','pending_person_tracks'])
  if(empty(context[key]))delete context[key];
 if(!context.screen_calibration_requested)delete context.screen_calibration_requested;
 if(context.previous){
  if(context.previous.camera===context.camera)delete context.previous.camera;
  for(const key of ['caption','changes','activities','sightings'])
   if(empty(context.previous.analysis?.[key]))delete context.previous.analysis?.[key];
 }
 return JSON.stringify(context);
}
export const routineVideoPrompt=readFileSync(new URL('../../app/src/main/assets/video-routine-prompt.txt',import.meta.url),'utf8');
export const videoPrompt=readFileSync(new URL('../../app/src/main/assets/video-analysis-prompt.txt',import.meta.url),'utf8');
export function detailReviewResult(raw,findRegion){
 const text=typeof raw==='string'?raw.trim():'';
 if(!text)throw Error('没有返回可核实的画面分析');
 if(!findRegion)return {review:text};
 let answer;
 try{answer=JSON.parse(text.replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,''))}catch{return {review:text}}
 if(typeof answer?.review!=='string'||!answer.review.trim())return {review:text};
 const result={review:answer.review.trim()};
 let region=answer.region;
 const box=answer.bbox_2d;
 if(Array.isArray(box)&&box.length===4&&box.every(n=>Number.isInteger(n)&&n>=0&&n<=999)){
  const [left,top,right,bottom]=box;
  if(right>left&&bottom>top){
   const x=Math.max(0,left-25),y=Math.max(0,top-25);
   region=[x/1000,y/1000,(Math.min(1000,right+25)-x)/1000,(Math.min(1000,bottom+25)-y)/1000];
  }
 }
 if(Array.isArray(region)&&region.length===4&&region.every(Number.isFinite)){
  const [x,y,w,h]=region;
  if(x>=0&&y>=0&&w>=.02&&h>=.02&&x+w<=1&&y+h<=1&&w*h<=.5)result.suggested_region=region;
 }
 return result;
}
export function resolveVideoMemberReferences(analysis,ids=[],continuityIds=[]){
 const allowed=new Set([...ids,...continuityIds].filter(Boolean));
 const resolve=row=>{
  if(!row||typeof row!=='object')return;
  const value=typeof row.member_id==='string'?row.member_id.trim():'';
  const alias=/^P([1-8])$/.exec(value);
  const stable=alias?ids[Number(alias[1])-1]:value;
  if(Object.hasOwn(row,'member_id'))row.member_id=allowed.has(stable)?stable:'';
 };
 for(const field of ['changes','sightings','activities','rule_matches','event_operations','household_signals','control_gestures'])
  for(const row of Array.isArray(analysis[field])?analysis[field]:[]){
   resolve(row);
   resolve(row?.motion);
   for(const partner of Array.isArray(row?.co_participants)?row.co_participants:[])resolve(partner);
  }
 return analysis;
}
function isEventOperation(row){
 return row&&['create','instant','update','end'].includes(row.action)&&
  (['low','normal','high'].includes(row.importance)||row.importance==null&&['update','end'].includes(row.action)&&
   typeof row.event_id==='string'&&row.event_id.trim())&&typeof row.detail==='string'&&row.detail.trim();
}
export function parseAnalysis(text,{eventReview=false,temporary=false}={}){
 let a;
 try{
  const raw=text.trim(), fenced=[...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  a=JSON.parse(fenced.length===1?fenced[0][1]:raw);
  if(Array.isArray(a)&&a.length===1&&!isEventOperation(a[0]))a=a[0];
 }catch{throw Error('视频模型返回了不完整或无效的 JSON');}
 const arrays=['changes','event_operations','activities','sightings','risks','rule_matches','baseline_updates','visible_objects','stillness_resolved','household_signals','control_gestures'];
 const objects=['scene_comparison','deep_analysis','lens_obstruction','related_view_request','screen_region','possible_incident','stillness_watch'];
 const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 if(Array.isArray(a)&&a.length&&a.every(isEventOperation))a={event_operations:a};
 if(isObject(a)&&isEventOperation(a)&&!Object.hasOwn(a,'event_operations'))a={event_operations:[a]};
 if(!isObject(a))throw Error('视频分析未返回有效结构化结果：顶层不是单个 JSON 对象');
 for(const key of arrays)if(a[key]===null)delete a[key];
 const invalid=arrays.filter(key=>Object.hasOwn(a,key)&&!Array.isArray(a[key]));
 if(invalid.length)throw Error('视频分析未返回有效结构化结果：应为数组的字段 '+invalid.join('、'));
 if(!(a.no_change===true||arrays.some(key=>Array.isArray(a[key]))||objects.some(key=>isObject(a[key]))||
   ['caption','summary','occupancy'].some(key=>briefText(a[key],280).trim())))
  throw Error('视频分析未返回有效结构化结果：缺少有效字段（返回键：'+Object.keys(a).slice(0,12).map(key=>key.replace(/[^a-z0-9_]/gi,'').slice(0,40)).filter(Boolean).join('、')+'）');
 a.schema_version=2;
 a.event_operations??=[];
 if(eventReview){
  const issue=rules.videoReviewIntervalProblem(a,temporary);
  if(issue)throw Error(issue);
 }
 const legacy=isObject(a.possible_incident)?a.possible_incident:null;
 if(legacy&&!(a.risks||[]).some(r=>r?.kind===legacy.kind&&r?.evidence===legacy.evidence))a.risks=[...(a.risks||[]),legacy];
 return a;
}
// Deliberate allow-list: never serialize caption/raw response/risk/delegation metadata here.
export function sceneChanges(a){if(!a||typeof a!=='object')return'';const changes=Array.isArray(a.changes)?a.changes:typeof a.changes==='string'?[a.changes]:[];return changes.map(c=>{if(typeof c==='string')return /^(无|没有)(明显|显著|新增|新)?变化[。!！\s]*$/.test(c.trim())?'':c.trim();if(!c||typeof c!=='object')return'';return [c.subject,c.change||c.description,c.location].filter(v=>typeof v==='string'&&v.trim()).map(v=>v.slice(0,300)).join('；')}).filter(Boolean).join('。').slice(0,900)}
