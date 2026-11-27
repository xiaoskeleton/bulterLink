import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const kinds=new Set(['household','person','room','device','object']);
const roots={人物:'person',people:'person',房间:'room',rooms:'room',设备:'device',devices:'device',物品:'object',objects:'object'};
const clean=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const hash=v=>createHash('sha256').update(v).digest('hex').slice(0,24);
const token=v=>hash(clean(v,240).normalize('NFKC').toLowerCase());
const prefix=(kind,id)=>'family/knowledge/'+kind+'/'+token(id)+'/';
export const profileCategories=JSON.parse(readFileSync(new URL('../../app/src/main/assets/profile-categories.json',import.meta.url),'utf8'));
const legacyKinds=['summary','habit','preference','routine','merge_candidate'];

function profileVisible(row){
 return row.origin!=='archive'||row.maturity==='conclusion';
}
function categoryFor(kind,row){
 const catalog=profileCategories[kind];
 const legacy={habit:'usage',routine:'storage',preference:'usage'};
 return Object.hasOwn(catalog,row.type)?row.type:Object.hasOwn(catalog,legacy[row.type])?legacy[row.type]:'summary';
}
export class HouseholdRecords{
 constructor(node){this.node=node;this.store=node.store}
 categories(){return profileCategories}
 read({kind='household',id='',name='',limit=24,origin=''}={}){
  if(!kinds.has(kind))throw Error('资料类型无效');
  const subjects=kind==='household'?['family']:[clean(id,240),clean(name,240)].filter(Boolean);
  const records=[...new Map(subjects.flatMap(subject=>Object.entries(this.store.prefix(prefix(kind,subject),48)))).values()].filter(row=>profileVisible(row)&&(!origin||row.origin===origin))
   .sort((a,b)=>Number(b.confirmed)-Number(a.confirmed)||b.updated_ms-a.updated_ms||a.title.localeCompare(b.title,'zh-CN'));
  return {records:records.slice(0,Math.max(1,Math.min(48,Number(limit)||24)))};
 }
 async lookup({kind,id='',name='',query='',section='',limit=6,offset=0,record_id}={}){
  if(!kinds.has(kind))throw Error('资料类型无效');
  id=clean(id,240);name=clean(name,100);query=clean(query,100);
  const size=Math.max(1,Math.min(12,Math.floor(Number(limit)||6)));
  const start=Math.max(0,Math.min(8192,Math.floor(Number(offset)||0)));
  const domain=this.node.domain;
  const catalog=kind==='person'?Object.entries(this.store.prefix('people/%/profile',200))
   .filter(([,p])=>!p.deleted&&!['merged','removed'].includes(p.status)).map(([key,p])=>({...p,id:key.split('/')[1]})):
   kind==='room'?domain.rooms():kind==='device'?(await domain.devices()).devices:[];
  const fields=['id','name','kind','room','room_id','source','model','category','color','feature','position','camera','at_ms',
   'status','nickname','gender','birthday','relation','relationship','notes','description','bio','role','species','breed','details'];
  const basic=row=>Object.fromEntries(fields.flatMap(key=>typeof row[key]==='string'?[[key,row[key].slice(0,180)]]:
   typeof row[key]==='number'?[[key,row[key]]]:[]));
  const includes=(s,needle)=>String(s||'').toLowerCase().includes(needle.toLowerCase());
  const exactName=row=>String(row.name||'').toLowerCase()===name.toLowerCase();
  const matches=catalog.filter(row=>id?row.id===id:includes(row.name,name||query))
   .sort((a,b)=>Number(exactName(b))-Number(exactName(a))||String(a.name||'').localeCompare(String(b.name||''),'zh-CN'));
  if(kind==='object'&&!id&&!record_id){
   const list=this.node.timeline.sceneKnowledge.objectList({query:name||query,offset:start,limit:size,include_images:false});
   return {kind,entities:list.items.map(basic),has_more:list.has_more,next_offset:list.next_offset};
  }
  const exact=matches.filter(exactName),entity=id?matches[0]:exact.length===1?exact[0]:undefined;
  if(!['household','object'].includes(kind)&&!id&&(!name||exact.length>1||!entity&&matches.length)){
   return {kind,entities:matches.slice(start,start+size).map(basic),has_more:matches.length>start+size,next_offset:start+size};
  }
  const entityId=id||entity?.id||'',entityName=entity?.name||name;
  const archivedObject=kind==='object'&&entityId.startsWith('scene/object/');
  const objectIndex=archivedObject?this.node.timeline.sceneKnowledge.objectProfileIndex(entityId):undefined;
  const prefixes=[...new Set((kind==='household'?['family']:[entityId,entityName,...(objectIndex?.profileIds||[])])
   .filter(Boolean).map(subject=>prefix(kind,subject)))];
  const organized=objectIndex?.organized,organizedId='organized-'+hash(entityId);
  const objects=this.node.timeline.sceneKnowledge;
  const edits=archivedObject?objects.objectEdits(objects.objectIdentity(entityId)):{};
  const residentId='resident-'+hash(entityId);
  const resident=edits.body?{title:'物品档案',body:edits.body,origin:'resident',confirmed:true}:undefined;
  const meta=(key,row)=>({record_id:key,title:clean(row.title,120),section:categoryFor(kind,row),origin:row.origin,
   confirmed:!!row.confirmed,updated_ms:row.updated_ms,body_chars:String(row.body||'').length});
  const objectEntity=archivedObject?this.store.value('scene/object-meta/'+entityId.split('/')[2])?.[entityId]:undefined;
  const core=this.store.eventDb?.relations?.core(kind,entityId,objectIndex?.profileIds);
  const result={kind,id:entityId,name:edits.name||entityName||objectEntity?.name||'',core:core&&Object.keys(core).length?core:undefined,entity:entity?basic(entity):objectEntity?basic({...objectEntity,id:entityId}):undefined};
  if(record_id){
   const record=record_id===residentId?resident:record_id===organizedId?organized:prefixes.some(stem=>record_id.startsWith(stem))?this.store.value(record_id):undefined;
   if(!record||!profileVisible(record))throw Error('记录已变更或不属于该实体，请重新查看资料目录');
   const body=String(record.body||'');
   return {...result,record:{...meta(record_id,record),body:body.slice(start,start+2000),evidence:record.evidence},has_more:body.length>start+2000,next_offset:start+2000};
  }
  const records=[];
  let matched=0;
  const collect=(key,row)=>{
   if(!profileVisible(row))return;
   if(section&&categoryFor(kind,row)!==section&&row.type!==section)return;
   if(query&&!includes(row.title,query)&&!includes(row.body,query))return;
   if(matched++>=start)records.push(meta(key,row));
  };
  if(resident)collect(residentId,resident);
  if(organized)collect(organizedId,organized);
  const statement=this.store.statement('SELECT k,json FROM kv INDEXED BY kv_key_live WHERE k>=? AND k<? AND deleted=0 ORDER BY k');
  for(const stem of prefixes){
   if(records.length>size)break;
   for(const row of statement.iterate(stem,stem.slice(0,-1)+'0')){
    const value=JSON.parse(row.json).value;
    if(value)collect(row.k,value);
    if(records.length>size)break;
   }
  }
  return {...result,records:records.slice(0,size),has_more:records.length>size,next_offset:start+size};
 }
 evidence(keys,member){
  let images=0;
  return {records:(Array.isArray(keys)?keys:[]).slice(0,8).filter(key=>typeof key==="string"&&key.startsWith("events/")).flatMap(key=>{
   const event=this.store.value(key);
   if(!event)return [];
   const record={key,kind:event.kind,at:event.at,text:clean(event.text||event.analysis?.caption||event.title,1500)};
   const photoKey=member&&images<2?rules.clothingEvidenceKey(event,member):'';
   const photo=photoKey?this.store.value(photoKey):null;
   if(photo?.jpeg&&photo.jpeg.length<=100000){
    record.image={jpeg:photo.jpeg,at_ms:photo.at};
    images++;
   }
   return [record];
  })};
 }
 importDocument(path,text,updated=0){
  if(!text?.trim()||!/\.md$/i.test(path))return false;
  const parts=path.split('/'),entity=parts.length>=3&&roots[parts[0]],kind=entity||'household';
  const id=entity?parts[1]:'family', title=parts.at(-1).replace(/\.md$/i,'');
  const key=prefix(kind,id)+'legacy-'+hash(path+'\\0'+text);
  if(this.store.op(key))return false;
  this.store.put(key,{kind,entity_id:id,title,body:text,format:'markdown',source_path:path,confirmed:false,origin:'import',updated_ms:updated||0});
  return true;
 }
 corrections(){return this.read({limit:48}).records.filter(row=>row.origin==="perception"||row.title.includes("感知纠错")).slice(0,6).map(row=>row.body).join("\n").slice(0,3000)}
 async migrate(){
  let after='',migrated=0;
  do{
   const page=this.store.fileList('',false,{limit:32,after});
   for(const path of page.files||[]){
    const row=this.store.fileRead(path);
    if(row.exists&&!row.truncated&&this.importDocument(path,row.text,row.modified_ms))migrated++;
   }
   const next=page.has_more?page.next_after:'';
   if(next===after)break;
   after=next;
   if(after)await new Promise(resolve=>setImmediate(resolve));
  }while(after);
  return migrated;
 }
 confirm({kind='household',id='family',title,body,quote,source='resident'}){
  if(!kinds.has(kind)||!clean(id,240)||!clean(body,3000)||!clean(quote,500))throw Error('住户资料缺少原话或正文');
  const record={kind,entity_id:id,title:clean(title,100)||'住户确认',body:clean(body,3000),quote:clean(quote,500),origin:source,confirmed:true,updated_ms:Date.now()};
  this.store.put(prefix(kind,id)+'resident-'+hash(record.title+'\\0'+record.body),record);
  return {saved:true};
 }
 plan(records,sources,at,profileEvidence){
  if(!Array.isArray(records)||records.length>16)throw Error('归档每批最多提交16条资料');
  const indexed=profileEvidence&&new Map(profileEvidence.map(row=>[row.source_key,row]));
  const allowed=new Set((profileEvidence||sources).map(row=>row.source_key));
  const grouped=new Map();
  for(const [recordIndex,row] of records.entries()){
   if(!row||typeof row!=='object')throw Error('records 每条资料必须是对象');
   const kind=row.kind,id=kind==='household'?'family':clean(row.entity_id,240),type=row.type,title=clean(row.title,100),body=clean(row.body,3000);
   const evidence=Array.isArray(row.evidence)?[...new Set(row.evidence)]:[];
   if(!kinds.has(kind)||!(legacyKinds.includes(type)||Object.hasOwn(profileCategories[kind],type))||!id||!title||!body||evidence.length<1||evidence.length>8)throw Error('归档资料必须包含实体、标题、正文和本批事件键');
   const invalid=row.evidence.findIndex(key=>!allowed.has(key));
   if(invalid!==-1)throw Error(`records[${recordIndex}].evidence[${invalid}] 不是可引用的本批事件键或档案观察证据；删除该引用，若其余证据不足则省略该条资料`);
   const key=prefix(kind,id)+'archive-'+hash(type+'\\0'+title);
   const group=grouped.get(key)||{value:{kind,entity_id:id,type,title,origin:'archive',confirmed:false,updated_ms:at},bodies:new Set(),evidence:new Set()};
   if(group.bodies.size&&!group.bodies.has(body)&&indexed)throw Error('同一主题只接受一条归纳结论，请合成一条并引用多次观察');
   group.bodies.add(body);
   for(const ref of evidence)group.evidence.add(ref);
   grouped.set(key,group);
  }
  return [...grouped].map(([key,group])=>{
   const evidence=[...group.evidence],body=[...group.bodies].join('\n\n');
   if(body.length>3000||evidence.length>8)throw Error('合并同一档案主题后超过3000字或8条证据，请精简后重交');
   if(['habit','routine','preference','interest','tendency','clothing','storage'].includes(group.value.type)&&evidence.length<2)throw Error('规律和偏好需要至少两条独立事件依据');
   if(indexed){
    const {kind,entity_id:id}=group.value;
    const rows=evidence.map(key=>indexed.get(key));
    if(kind!=='household'&&rows.some(row=>!row.entities?.some(entity=>entity.kind===kind&&entity.id===id)))
     throw Error('档案结论的每条证据都必须关联同一实体 ID');
    const independent=rows.filter(row=>['life_activity','life_journey','object_interaction','scene','operation','resident_note'].includes(row.kind));
    const episodes=new Set(independent.map(row=>row.activity_id||row.source_key));
    const days=new Set(independent.map(row=>row.day||new Date(Date.parse(row.at)+28800000).toISOString().slice(0,10)));
    if(episodes.size<2||days.size<2)throw Error('详细档案只收录跨至少两天的独立事件支持的结论；单次现象保留在事件数据库，不提交 records');
   }
   return {key,value:{...group.value,body,evidence,maturity:'conclusion'}};
  });
 }
 apply(updates){
  for(const {key,value} of updates){
   if(!key.startsWith('family/knowledge/'))throw Error('无效的归档资料键');
   if((this.store.value(key)?.updated_ms||0)>=value.updated_ms)continue;
   this.store.put(key,value);
  }
 }
}
