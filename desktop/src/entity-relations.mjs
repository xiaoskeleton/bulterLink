import {createHash,randomUUID} from 'node:crypto';

export const relationPrefix='family/relations/';
export const objectEventPrefix='scene/object-events/';
export const sceneEntityPrefix='scene/event-entities/';
export const sceneEntityKey=eventKey=>sceneEntityPrefix+hash(eventKey);
const kinds=new Set(['person','object','device','room','terminal']);
const clean=(s,n)=>typeof s==='string'?s.trim().slice(0,n):'';
const hash=s=>createHash('sha256').update(s).digest('hex').slice(0,24);
const actions={pickup:'拿起',put_down:'放下',use:'使用',drink:'使用饮水',move:'移动',carry_out:'带出',carry_in:'带入'};
export function objectEvent(op,resolve){
 const v=op.value, action=actions[v.action],time=new Date(v.at_ms);
 if(!action||!Number.isFinite(time.getTime())||!v.track_id||!v.event_key)return null;
 const at=time.toISOString(),person=resolve('people/'+v.member_id+'/profile')?.name||'未知用户';
 const roomId=v.room_id||resolve('room-assignments/'+v.camera)?.room_id||'';
 return {event_id:op.key,id:op.id,source_key:op.key,source_clock:op.clock,at,
  day:new Date(time.getTime()+28800000).toISOString().slice(0,10),kind:'object_interaction',person,person_id:v.member_id||'',
  input_device:v.camera||'',input_name:resolve('terminal-labels/'+v.camera)?.name||v.camera,room_id:roomId,room:v.room||'',
  text:person+action+v.name+(v.position?' · '+v.position:''),owner:op.node,object_id:v.track_id,object_name:v.name,
  action:v.action,position:v.position,evidence:{event_key:v.event_key},previous_event_key:v.previous_event_key};
}
export function entitiesFor(event,raw={},resolve=()=>undefined){
 const entities=[];
 const add=(kind,id,name,role)=>{
  if(!id)return;
  const entity={kind,id:String(id).slice(0,240),name:clean(name,100),role};
  if(!entities.some(e=>e.kind===kind&&e.id===entity.id&&e.role===role))entities.push(entity);
 };
 add('person',event.person_id,event.person,'actor');
 for(const row of (event.co_participants||[]).slice(0,8))add('person',row.member_id,row.name,'participant');
 add('room',event.room_id,event.room,'location');
 add('room',event.previous_room_id,event.previous_room,'previous_location');
 const source=event.input_device;
 const external=resolve('config/inputs')?.sources?.some(s=>s.id===source);
 add(external?'device':'terminal',source,event.input_name,'input');
 add('terminal',event.owner,resolve('terminal-labels/'+event.owner)?.name,'recording_node');
 add('object',event.object_id,event.object_name,'object');
 for(const item of (raw.event_objects||[]).slice(0,8))add('object',item.id,item.name,'object');
 if(event.kind==='scene')for(const row of (resolve(sceneEntityKey(event.source_key))?.objects||[]).slice(0,8))
  add('object',row.id,row.name,'observed');
 if(event.kind==='scene')for(const row of (raw.analysis?.sightings||[]).slice(0,24)){
  if(row.visible===true&&row.confidence>=.85)add('person',row.member_id,row.name,'observed');
 }
 if(event.kind==='operation'){
  const a=raw.arguments||raw.request||{};
  const target=a.did||a.device_id||a.entity_id||a.body?.entity_id||raw.device;
  add('device',target,raw.device_name,'target');
 }
 return entities;
}
function endpoint(raw){
 const kind=clean(raw?.kind,20),id=clean(raw?.id,240);
 if(!kinds.has(kind)||!id)throw Error('关系两端需指定实体类型和稳定 ID');
 return {kind,id,name:clean(raw.name,100)};
}

export class EntityRelations{
 constructor(store){
  this.s=store;
  store.db.exec(`CREATE TABLE IF NOT EXISTS family_event_entities(event_key TEXT,kind TEXT,entity_id TEXT,role TEXT,PRIMARY KEY(event_key,kind,entity_id,role));
  CREATE INDEX IF NOT EXISTS family_event_entity_lookup ON family_event_entities(kind,entity_id,event_key,role);
  CREATE TABLE IF NOT EXISTS family_relation_rows(id TEXT PRIMARY KEY,updated_ms INTEGER,payload TEXT);
  CREATE INDEX IF NOT EXISTS family_relation_time ON family_relation_rows(updated_ms,id);
  CREATE TABLE IF NOT EXISTS family_relation_entities(relation_id TEXT,kind TEXT,entity_id TEXT,PRIMARY KEY(relation_id,kind,entity_id));
  CREATE INDEX IF NOT EXISTS family_relation_entity_lookup ON family_relation_entities(kind,entity_id,relation_id);`);
 }
 indexEvent(key,entities){
  this.s.statement('DELETE FROM family_event_entities WHERE event_key=?').run(key);
  for(const e of entities)this.s.statement('INSERT OR IGNORE INTO family_event_entities VALUES(?,?,?,?)').run(key,e.kind,e.id,e.role);
 }
 filters(raw,table,key,aliases=()=>[]){ 
  const clauses=[],params=[];
  for(const entry of (Array.isArray(raw)?raw:[]).slice(0,8)){
   const kind=clean(entry?.kind,20),id=clean(entry?.id,240),role=clean(entry?.role,32);
   if(!kinds.has(kind))throw Error('实体类型无效');
   const ids=id?[...new Set([id,...(Array.isArray(entry._aliases)?entry._aliases:aliases(kind,id))])].slice(0,48):[];
   clauses.push('EXISTS (SELECT 1 FROM '+table+' e WHERE e.'+(table==='family_event_entities'?'event_key':'relation_id')+'='+key+' AND e.kind=?'+
    (ids.length?' AND e.entity_id IN ('+ids.map(()=>'?').join(',')+')':'')+(role&&table==='family_event_entities'?' AND e.role=?':'')+')');
   params.push(kind,...ids);if(role&&table==='family_event_entities')params.push(role);
  }
  return {clauses,params};
 }
 accept(op){
  if(!op.key.startsWith(relationPrefix))return;
  const id=op.key.slice(relationPrefix.length);
  this.s.statement('DELETE FROM family_relation_entities WHERE relation_id=?').run(id);
  if(op.deleted){this.s.statement('DELETE FROM family_relation_rows WHERE id=?').run(id);return}
  const row=op.value;
  if(!row?.from||!row?.to)return;
  this.s.statement('INSERT OR REPLACE INTO family_relation_rows VALUES(?,?,?)').run(id,row.updated_ms,JSON.stringify(row));
  for(const e of [row.from,row.to])this.s.statement('INSERT OR IGNORE INTO family_relation_entities VALUES(?,?,?)').run(id,e.kind,e.id);
 }
 list({entities=[],name='',offset=0,limit=12}={},aliases){
  const {clauses,params}=this.filters(entities,'family_relation_entities','r.id',aliases);
  if(name){clauses.push('instr(r.payload,?)>0');params.push(clean(name,100))}
  const size=Math.max(1,Math.min(50,Number(limit)||12)),start=Math.max(0,Math.min(8192,Number(offset)||0));
  const rows=this.s.statement('SELECT r.payload FROM family_relation_rows r WHERE '+(clauses.join(' AND ')||'1=1')+
   ' ORDER BY r.updated_ms DESC,r.id DESC LIMIT ? OFFSET ?').all(...params,size+1,start).map(r=>JSON.parse(r.payload));
  return {relations:rows.slice(0,size).map(({description,evidence,...r})=>({...r,evidence_count:evidence?.length||0})),has_more:rows.length>size,next_offset:start+size};
 }
 core(kind,id,aliases=[],before=Infinity){
  if(!['person','object'].includes(kind)||!id)return {};
  const ids=new Set([id,...aliases]);
  const rows=this.list({entities:[{kind,id,_aliases:aliases}],limit:50}).relations;
  const labels=kind==='person'?/^(夫妻|配偶|妻子|丈夫|婚姻关系)$/u:/^(持有|持有者|归属|所有者|拥有|属于|所有权)$/u;
  const matches=new Map(),key_relationships=[];
  for(const row of rows){
   if(row.updated_ms>before)continue;
   const side=row.from.kind===kind&&ids.has(row.from.id)?'from':'to';
   const counterpart=side==='from'?row.to:row.from;
   const name=counterpart.kind==='person'?this.s.value('people/'+counterpart.id+'/profile')?.name||counterpart.name:counterpart.name;
   const entry={id:counterpart.id,name,relation_id:row.id};
   const specialized=labels.test(row.name)&&counterpart.kind==='person'&&row.status==='confirmed';
   if(!(Array.isArray(row.core_targets)?row.core_targets.includes(side):specialized))continue;
   if(specialized)matches.set(counterpart.id,entry);
   else key_relationships.push({...entry,kind:counterpart.kind,relation:row.name,direction:side==='from'?'outgoing':'incoming',
    status:row.status,evidence_count:row.evidence_count});
  }
  const people=[...matches.values()].slice(0,4);
  return {...(people.length?{[kind==='person'?'spouses':'holders']:people}:{}),
   ...(key_relationships.length?{key_relationships:key_relationships.slice(0,8)}:{})};
 }
 objectUse(person,target){
  const rows=this.s.statement(`SELECT f.payload FROM family_event_entities p JOIN family_events f ON f.k=p.event_key
   WHERE p.kind='person' AND p.entity_id=? AND p.role='actor' AND f.kind='object_interaction' AND instr(f.text,?)>0
   ORDER BY f.at DESC,f.k DESC LIMIT 24`).all(person,target).map(r=>JSON.parse(r.payload)).filter(r=>r.object_name===target);
  const interactions=rows.slice(0,5).map(({object_id,action,at,person,position,evidence})=>({object_id,action,at,person,position,evidence}));
  const relations=this.list({entities:[{kind:'person',id:person},{kind:'object'}],limit:24}).relations
   .filter(r=>[r.from,r.to].some(e=>e.kind==='object'&&e.name===target)).slice(0,4);
  return {interactions,relations};
 }
 get(id){
  if(!/^[a-f0-9-]{24,36}$/.test(id||''))throw Error('关系 ID 无效');
  const row=this.s.value(relationPrefix+id);if(!row)throw Error('关系不存在');return row;
 }
 plan(input,source='resident',allowed=null,now=Date.now()){
  const from=endpoint(input.from),to=endpoint(input.to),name=clean(input.name,80),description=clean(input.description,1200);
  if(!name||!description||from.kind===to.kind&&from.id===to.id)throw Error('需填写关系名、说明和两个不同实体');
  const evidence=[...new Set((Array.isArray(input.evidence)?input.evidence:[]).map(e=>clean(e,280)).filter(Boolean))].slice(0,8);
  if(source==='archive'){
   if(!evidence.length)throw Error('evidence 至少引用一条本轮提供的事件');
   const invalid=input.evidence.findIndex(key=>!allowed.has(clean(key,280)));
   if(invalid!==-1)throw Error(`evidence[${invalid}] 未进入本轮证据范围；使用本批事件或已提供的历史观察，证据不足就省略该条关系`);
  }
  if(source==='resident'&&!evidence.every(k=>this.s.value(k)&&/^(events\/|dialogue\/|scene\/object-events\/)/.test(k)))throw Error('找不到所选证据');
  if(source==='archive'){
   const covered=new Set(evidence.flatMap(key=>(this.s.statement('SELECT kind,entity_id FROM family_event_entities WHERE event_key=?').all(key)).map(e=>e.kind+':'+e.entity_id)));
   if(![from,to].every(e=>covered.has(e.kind+':'+e.id)))throw Error('关系两端需要出现在所引用的事件里');
  }
  const id=source==='archive'?hash([from.kind,from.id,name,to.kind,to.id].join('\n')):input.id?this.get(input.id).id:randomUUID();
  const status=source==='resident'?(input.status==='inferred'?'inferred':'confirmed'):'inferred';
  const holding=/^(持有|持有者|归属|所有者|拥有|属于|所有权)$/u.test(name);
  const core_targets=Array.isArray(input.core_targets)?[...new Set(input.core_targets.filter(side=>
   (side==='from'||side==='to')&&(!holding||(side==='from'?from:to).kind==='object')))]:undefined;
  if(source==='archive'&&core_targets?.length&&evidence.length<2)throw Error('推断关系进入核心资料需要至少两条独立证据');
  return {id,from,to,name,description,evidence,status,source,updated_ms:now,...(core_targets?{core_targets}:{})};
 }
 apply(rows){
  for(const row of rows){
   const old=this.s.value(relationPrefix+row.id);
   if(row.source==='archive'&&(this.s.op(relationPrefix+row.id)?.deleted||old?.source==='resident'||old?.updated_ms>=row.updated_ms))continue;
   this.s.put(relationPrefix+row.id,row);
  }
 }
 remove(id){this.get(id);this.s.put(relationPrefix+id,null,{deleted:true});return {deleted:true}}
}
