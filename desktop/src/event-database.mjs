import {ReadCache} from './cache.mjs';
import {digest} from './crypto.mjs';
import videoRules from '../../app/src/main/assets/core/mesh-rules.js';
import {EntityRelations,entitiesFor,objectEvent,objectEventPrefix,relationPrefix,sceneEntityPrefix} from './entity-relations.mjs';
import{sceneChanges}from'./video-analysis.mjs';
const clean=(v,n=800)=>String(v??'').replace(/[\r\n\t]+/g,' ').replace(/\|/g,'｜').slice(0,n);
export const hasTranscriptText=value=>/[\p{L}\p{N}]/u.test(String(value??''));
export function archiveEventExcerpt(op,resolve){
 const compact=compactEvent(op,resolve), raw=op.value||{}, analysis=raw.analysis||{};
 const text=compact?.text||raw.text||raw.summary||analysis.summary||analysis.caption||raw.error||'';
 return {key:op.key,clock:op.clock,value:{
  kind:clean(compact?.kind||raw.kind,60),
  at:clean(compact?.at||raw.at||raw.timestamp,40),
  input_device:clean(compact?.input_device||raw.input_device||raw.camera,100),
  room:clean(compact?.room||raw.room,80),person:clean(compact?.person||raw.speaker?.name,80),
  text:clean(text,450)
 }};
}
const activityGroupKey="COALESCE(NULLIF(json_extract(payload,'$.activity_id'),''),k)";
const observationKinds=['scene','life_activity','life_journey'];
function eventTime(kind,value){
 const end=Math.trunc(Number(kind==='transcript'?value.end_ms:value.ended_ms));
 const raw=(kind==='scene'||kind==='transcript')&&Number.isSafeInteger(end)&&end>0?end
  :observationKinds.includes(kind)?value.at||value.timestamp:value.timestamp||value.at;
 if(!raw)return null;
 const time=new Date(raw);
 return Number.isFinite(time.getTime())?time.toISOString():null;
}
export function compactEvent(op,resolve=()=>undefined){
 const v=op.value;if(op.deleted||!v||typeof v!=='object'||Array.isArray(v))return null;
 if(op.key.startsWith(objectEventPrefix))return objectEvent(op,resolve);
 let kind,text;const key=op.key;
 if(key.startsWith('dialogue/')&&v.mode!=='archive'&&v.mode!=='wiki_merge'&&v.user){kind=v.turn_id&&resolve('events/command/'+v.turn_id)?'dialogue_result':'command';if(v.origin==='background_task'||v.speaker?.background_task){kind='background_task';text='系统任务（非住户新发言）：'+clean(v.user)}else text='住户指令：'+clean(v.user);if(v.reply)text+='；管家答复：'+clean(v.reply,400)}
 else if(key.startsWith('events/')){
  if(v.kind==='command_received'){kind='command';text='收到住户请求：'+clean(v.text)}
  else if(v.kind==='transcript'){if(v.filtered_echo||v.is_echo||v.enrollment_capture)return null;const heard=v.text||v.transcript||v.result?.text;if(!hasTranscriptText(heard))return null;kind='transcript';text='环境转写（不等同于给管家的指令）：'+clean(heard)}
  else if(v.kind==='video_observation'){kind='scene';let a=v.analysis;try{a??=JSON.parse(String(v.observation||'').trim().replace(/^```json\s*/,'').replace(/\s*```$/,''))}catch{}text=sceneChanges(a);if(!text)return null;text='画面变化：'+text}
  else if(v.kind==='life_activity'){
   kind='life_activity';text=clean(v.subject,80)+' · '+clean(v.activity_label||v.type,60)+' · '+(v.phase==='instant'?'即时完成':v.phase==='end'?'结束':v.phase==='context'?'观察到情境变化':v.phase==='update'?'更新':'开始');
   if(v.co_participants?.length)text+='；共同参与：'+v.co_participants.slice(0,4).map(person=>clean(person.name,60)).join('、');
   if(v.activity_context)text+='；情境：'+clean(v.activity_context,180);
  }
  else if(v.kind==='life_journey'){kind='life_journey';text=clean(v.subject,80)+' 先在'+clean(v.previous_room,60)+'出现，后在'+clean(v.room,60)+'出现；途经路线未知'}
  else if(v.kind==='resident_note'){kind='resident_note';text=clean(v.quote||v.note)}
  else if(v.kind==='incident'){if(v.confirmed!==true)return null;kind='incident';text='待核实异常：'+clean(v.caption||v.description||v.evidence||v.kind)}
  else if(['agent_tool','ui_operation','device_operation','operation_result','rule_execution'].includes(v.kind)){
   if(['archive','wiki_merge'].includes(v.mode)||String(v.operation_id||'').startsWith('care-question:'))return null;
   const a=v.arguments||{},tool=v.tool||v.kind;if(v.kind==='agent_tool'&&!['set_device_power','set_device_property','run_device_action','device_service','miio_request'].includes(tool))return null;
   if(tool==='miio_request'&&!['set_properties','action'].includes(a.method))return null;
   kind='operation';const target=a.did||a.device_id||a.entity_id||a.body?.entity_id||v.device||'';text='设备操作：'+clean(target,100)+'；'+clean(v.content||tool,100);if(typeof a.enabled==='boolean')text+='；'+(a.enabled?'开启':'关闭');if(a.property)text+='；属性='+clean(a.property,80);if(a.value!==undefined)text+='；值='+clean(JSON.stringify(a.value),100);const receipt=v.receipt||v.result||{};text+='；结果：'+clean(receipt.error||v.error||(receipt.ok===false?'失败':'已返回回执'),200)
  }else return null;
 }else return null;
 const at=eventTime(kind,v);if(!at)return null;
 const input=v.input_device||v.input_device_id||v.camera||v.source_device_id||op.node;
 const assignment=resolve('room-assignments/'+input),roomId=v.room_id||assignment?.room_id||'',room=v.room||resolve('rooms/'+roomId)?.name||'未设置房间';
 const speaker=['life_activity','life_journey'].includes(kind)?{name:v.subject,member_id:v.member_id}:v.speaker||{};return{event_id:key,id:op.id,source_key:key,source_clock:op.clock,at:new Date(at).toISOString(),day:new Date(Date.parse(at)+8*3600000).toISOString().slice(0,10),kind,person:speaker.name||v.actor||'未知用户',person_id:speaker.member_id||'',input_device:input,input_name:resolve('terminal-labels/'+input)?.name||input,room_id:roomId,room,text,owner:op.node,...(kind==='life_activity'?{activity_id:v.id,phase:v.phase,importance:v.importance,observed_ms:v.observed_ms,activity:v.type,activity_label:v.activity_label||'',co_participants:v.co_participants||[],activity_context:v.activity_context||'',person_text:v.person_text,person_refs:v.person_refs,object_refs:v.object_refs,confidence:v.confidence,verified_member:v.verified_member===true,started_ms:v.started_ms,ended_ms:v.ended_ms,closure_reason:v.closure_reason,evidence:v.evidence,first_evidence:v.first_evidence}: kind==='life_journey'?{previous_at:v.previous_at,previous_room:v.previous_room,previous_room_id:v.previous_room_id||"",evidence:v.evidence,first_evidence:v.first_evidence}:{})};
}

export class EventDatabase{
 constructor(store){this.s=store;this.relations=new EntityRelations(store);this.cache=new ReadCache({bytes:512*1024,entries:32,maxEntry:128*1024});this.stopped=false;this.ready=!!store.meta('family-events-v3',false)&&!!store.meta('family-events-v5',false);store.db.exec(`CREATE TABLE IF NOT EXISTS family_events(k TEXT PRIMARY KEY,id TEXT,clock TEXT,seq INTEGER,at TEXT,kind TEXT,person_id TEXT,person TEXT,source TEXT,room_id TEXT,room TEXT,text TEXT,payload TEXT);CREATE INDEX IF NOT EXISTS family_event_time ON family_events(at,k);CREATE INDEX IF NOT EXISTS family_event_person ON family_events(person_id,at);CREATE INDEX IF NOT EXISTS family_event_journey ON family_events(person_id,at,k) WHERE kind='life_journey';CREATE INDEX IF NOT EXISTS family_event_source ON family_events(source,at);CREATE INDEX IF NOT EXISTS family_event_transcripts ON family_events(source,at,k) WHERE kind='transcript';CREATE INDEX IF NOT EXISTS family_event_room ON family_events(room_id,at);CREATE INDEX IF NOT EXISTS family_event_kind_time_key ON family_events(kind,at,k);CREATE INDEX IF NOT EXISTS family_event_activity_group ON family_events(${activityGroupKey},at,k) WHERE kind='life_activity';CREATE INDEX IF NOT EXISTS family_event_pending ON family_events(seq,k)`)}
 start(){
  this.startEntityBackfill();
  if(this.ready)return Promise.resolve();
  if(this.rebuilding)return this.rebuilding;
  const transcriptOnly=!!this.s.meta('family-events-v3',false),repair=transcriptOnly||!!this.s.meta('family-events-v2',false);
  this.rebuilding=new Promise((yes,no)=>{
   let after='';
   const step=()=>{
    if(this.stopped){yes();return}
    try{
     const rows=repair
      ?this.s.statement("SELECT f.k,f.clock,f.at,f.kind,f.payload,k.json FROM family_events f JOIN kv k ON k.k=f.k AND k.clock=f.clock AND k.deleted=0 WHERE f.k>? AND "+(transcriptOnly?"f.kind='transcript'":"f.kind IN ('scene','life_activity','life_journey','transcript')")+" ORDER BY f.k LIMIT 128").all(after)
      :this.s.statement("SELECT k,json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>? AND k>='dialogue/' AND k<'events0' AND (k<'dialogue0' OR k>='events/') ORDER BY k LIMIT 128").all(after);
     for(const row of rows){
      const op=JSON.parse(row.json);
      if(!repair){this.accept(op);continue}
      if(row.kind==='transcript'&&!hasTranscriptText(op.value.text||op.value.transcript||op.value.result?.text)){
       this.s.statement('DELETE FROM family_events WHERE k=? AND clock=?').run(row.k,row.clock);
       continue;
      }
      const at=eventTime(row.kind,op.value);
      if(!at||at===row.at)continue;
      const payload=JSON.parse(row.payload);
      payload.at=at;
      payload.day=new Date(Date.parse(at)+8*3600000).toISOString().slice(0,10);
      this.s.statement('UPDATE family_events SET at=?,payload=? WHERE k=? AND clock=?').run(at,JSON.stringify(payload),row.k,row.clock);
      this.cache.clear();
     }
     if(rows.length===128){after=rows.at(-1).k;this.timer=setImmediate(step)}
     else{this.s.setMeta('family-events-v2',true);this.s.setMeta('family-events-v3',true);this.s.setMeta('family-events-v4',true);this.s.setMeta('family-events-v5',true);this.cache.clear();this.ready=true;yes()}
    }catch(e){no(e)}
   };
   this.timer=setImmediate(step);
  });
  this.rebuilding.catch(()=>{});
  return this.rebuilding;
 }
 startEntityBackfill(){
  if(this.entityTimer||this.s.meta('family-entity-index-v1',false))return;
  let phase=0,after='';
  const prefixes=['dialogue/','events/',objectEventPrefix,relationPrefix];
  const step=()=>{
   if(this.stopped)return;
   try{
    const stem=prefixes[phase],args=[stem,stem.slice(0,-1)+'0',after];
    const projected=phase<2&&this.ready;
    const rows=this.s.statement(projected?
     'SELECT v.json FROM family_events f JOIN kv v ON v.k=f.k AND v.clock=f.clock AND v.deleted=0 WHERE f.k>=? AND f.k<? AND f.k>? ORDER BY f.k LIMIT 128':
     'SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? AND k>? ORDER BY k LIMIT 128').all(...args);
    for(const row of rows)this.accept(JSON.parse(row.json));
    if(rows.length===128)after=JSON.parse(rows.at(-1).json).key;
    else{phase++;after=''}
    if(phase<prefixes.length)this.entityTimer=setImmediate(step);
    else{this.s.setMeta('family-entity-index-v1',true);this.cache.clear();this.entityTimer=null}
   }catch(error){this.entityTimer=null;console.error('Family entity index:',error.message)}
  };
  this.entityTimer=setImmediate(step);
 }
 accept(op){
  if(op.key.startsWith(sceneEntityPrefix)){
   const original=typeof op.value?.event_key==='string'&&op.value.event_key.startsWith('events/')?this.s.op(op.value.event_key):null;
   if(original?.value?.kind==='video_observation')this.accept(original);
   return;
  }
  if(op.key.startsWith(relationPrefix)){this.relations.accept(op);return}
  if(!op.key.startsWith('events/')&&!op.key.startsWith('dialogue/')&&!op.key.startsWith(objectEventPrefix))return;
  this.cache.clear();const resolve=k=>this.s.value(k);
  const e=compactEvent(op,resolve);
  if(e)e.entities=entitiesFor(e,op.value,resolve);
  this.relations.indexEvent(op.key,e?.entities||[]);
  if(!e){this.s.statement('DELETE FROM family_events WHERE k=?').run(op.key);return}const seq=this.s.statement('SELECT seq FROM ops WHERE id=?').get(op.id)?.seq||0;this.s.statement('INSERT OR REPLACE INTO family_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(op.key,op.id,op.clock,seq,e.at,e.kind,e.person_id,e.person,e.input_device,e.room_id,e.room,e.text,JSON.stringify(e))}
 archivePage({prefix='events/',from,to,query,cursor=0,limit=6},keys){
  if(!prefix)throw Error('事件前缀不能为空');
  const size=Math.max(1,Math.min(6,Math.floor(Number(limit)||6)));
  const after=Math.max(0,Math.trunc(Number(cursor)||0));
  const clauses=['seq>?','k>=?','k<?'];
  const args=[after,prefix,prefix.slice(0,-1)+String.fromCodePoint(prefix.codePointAt(prefix.length-1)+1)];
  if(keys){
   clauses.push(keys.length?'k IN ('+keys.map(()=>'?').join(',')+')':'0');
   args.push(...keys);
  }
  for(const [value,operator] of [[from,'>='],[to,'<=']]){
   if(!value)continue;
   clauses.push('at'+operator+'?');
   args.push(new Date(value).toISOString());
  }
  if(query){
   clauses.push("instr(lower(text||' '||person||' '||room),lower(?))>0");
   args.push(String(query).slice(0,200));
  }
  const source=from&&to&&!keys?'family_events INDEXED BY family_event_time':'family_events';
  const rows=this.s.statement('SELECT seq,k,clock,kind,at,source,room,person,text FROM '+source+' WHERE '+
   clauses.join(' AND ')+' ORDER BY seq,k LIMIT ?').all(...args,size+1);
  const page=rows.slice(0,size);
  const records=page.map(row=>({key:row.k,clock:row.clock,value:{
   kind:row.kind,at:row.at,input_device:row.source,room:row.room,person:row.person,text:clean(row.text,450)
  }}));
  return {records,cursor:page.at(-1)?.seq??after,has_more:rows.length>size,view:'evidence_excerpt',index_ready:this.ready};
 }
 activityPerson(row){
  const id=videoRules.videoPersonMarker(row.person);
  if(row.kind!=='life_activity'||!/^U[a-f0-9]{12}$/.test(id)||row.person_refs?.[id])return row;
  const known=this.s.value('internal/pending-person/resolved/'+id);
  const profile=known&&this.s.value('people/'+known.member_id+'/profile');
  const track=this.s.value('internal/pending-person/state/'+id+'/'+digest(row.input_device).slice(0,16));
  const original=row.activity_id&&this.s.statement("SELECT json_extract(payload,'$.person_refs') AS refs FROM family_events WHERE kind='life_activity' AND "+activityGroupKey+"=? AND person=? AND json_extract(payload,'$.person_refs') IS NOT NULL ORDER BY at,k LIMIT 1").get(row.activity_id,row.person);
  const previous=original&&JSON.parse(original.refs)?.[id];
  const label=previous?.display||previous?.label||track?.label;
  const ref=profile?.name?{id,member_id:profile.id,name:profile.name,label}:label?{id,label}:null;
  return ref?{...row,person_refs:{...row.person_refs,[id]:ref}}:row;
 }
 activities({kind='life_activity',group='',from,room='',importance='',before,limit,entities,person='',person_aliases=[],room_alias='',device='',started_ms,observed_at}={}){
  if(!['life_activity','life_journey','related'].includes(kind))throw Error('无效的生活事件类别');
  const count=Math.min(100,Math.max(1,Math.trunc(Number(limit)||20)));
  const cutoff=from?new Date(from).toISOString():'';
  const cacheKey='activities:'+JSON.stringify([kind,group,cutoff,room,importance,before,count,entities,person,person_aliases,room_alias,device,started_ms,observed_at]);
  const cached=this.cache.get(cacheKey);if(cached)return cached;
  const groups=new Map(),nodes=[];
  const related=kind==='related';
  const relatedEntities=entities?.map(entity=>entity.kind==='person'?{...entity,_aliases:Array.isArray(person_aliases)?person_aliases.filter(id=>typeof id==='string').slice(0,47):[]}:entity);
  const filters=this.relations.filters(relatedEntities,'family_event_entities','family_events.k');
  const matchParams=[...filters.params,person,person,room_alias,room_alias,device,device];
  const match=related?'(('+ (filters.clauses.join(' AND ')||'0')+') OR (?<>\'\' AND person=?) OR (?<>\'\' AND room=?) OR (?<>\'\' AND source=?))':'1';
  const lower=group&&Number(started_ms)>0?new Date(Number(started_ms)).toISOString():cutoff;
  const upper=group&&observed_at?new Date(observed_at).toISOString():'9999';
  const compact=!related&&!group;
  const columns=compact?`k AS source_key,at,kind,room,${activityGroupKey} AS activity_id,
   json_extract(payload,'$.started_ms') AS started_ms,json_extract(payload,'$.ended_ms') AS ended_ms,
   json_extract(payload,'$.previous_at') AS previous_at,json_extract(payload,'$.previous_room') AS previous_room,
   json_extract(payload,'$.phase') AS phase,json_extract(payload,'$.importance') AS importance`:'payload';
  const directGroup=kind==='life_activity'&&!!group;
  const seek=before?' AND (at,k)<(?,?)':'';
  const rows=directGroup
   ?this.s.statement(`SELECT payload,1 AS related FROM family_events WHERE kind='life_activity' AND ${activityGroupKey}=? AND at>=? AND at<=?${seek} ORDER BY at DESC,k DESC LIMIT ?`)
    .iterate(group,lower,upper,...(before?[before.at,before.key]:[]),count+1)
   :related
   ?this.s.statement(`SELECT payload,${match} AS related FROM family_events WHERE at>=? AND (kind='life_activity' OR ${match}) ORDER BY at DESC,k DESC`)
    .iterate(...matchParams,cutoff,...matchParams)
   :this.s.statement(`SELECT ${columns},1 AS related FROM family_events WHERE kind=? AND at>=? AND at<=? ORDER BY at DESC,k DESC`).iterate(kind,lower,upper);
  const earlier=(row,key)=>!before||row.at<before.at||(row.at===before.at&&key<before.key);
  function mergeNode(summary,row,matches){
   const at=Date.parse(row.at);
   summary.related ||= matches;
   const start=row.kind==='life_journey'?Date.parse(row.previous_at):Number(row.started_ms);
   summary.start=Math.min(summary.start,Number.isFinite(start)&&start>0?start:at);
   if(summary.end===null&&(['end','instant'].includes(row.phase)||row.kind!=='life_activity'))summary.end=Number(row.ended_ms)||at;
   for(const name of [row.previous_room,row.room]){
    if(name&&name!=='未设置房间')summary.rooms.set(name,at);
   }
  }
  for(const item of rows){
   const row=compact?item:JSON.parse(item.payload),key=row.activity_id||row.source_key;
   if(group){
    if(key===group&&earlier(row,row.source_key))nodes.push({...this.activityPerson(row),camera:row.input_device});
    if(nodes.length>count)break;
    continue;
   }
   let summary=groups.get(key);
   if(!summary){
    if(row.at<cutoff)continue;
    summary={row,start:Infinity,end:null,rooms:new Map(),related:false};
    groups.set(key,summary);
   }
   mergeNode(summary,row,!!item.related);
  }
  let result;
  if(group){
   const selected=nodes.slice(0,count),last=selected.at(-1);
   result={nodes:selected,before:nodes.length>count?{at:last.at,key:last.source_key}:null};
  }else{
   let oldest=Date.parse(cutoff);
   for(const summary of groups.values())if(summary.row.kind==='life_activity')oldest=Math.min(oldest,summary.start);
   if(oldest<Date.parse(cutoff)){
    const history=this.s.statement(`SELECT ${columns},${match} AS related FROM family_events WHERE kind='life_activity' AND at>=? AND at<? ORDER BY at DESC,k DESC`)
     .iterate(...(related?matchParams:[]),new Date(oldest).toISOString(),cutoff);
    for(const item of history){
     const row=compact?item:JSON.parse(item.payload),summary=groups.get(row.activity_id);
     if(summary)mergeNode(summary,row,!!item.related);
    }
   }
   const records=[],rooms=new Set();
   for(const [key,{row,start,end,rooms:places,related:matches}] of groups){
    if(!matches)continue;
    const names=[...places.keys()].sort((a,b)=>places.get(a)-places.get(b));
    for(const name of names)rooms.add(name);
    const rating=['low','normal','high'].includes(row.importance)?row.importance:'unrated';
    if((importance&&rating!==importance)||(room&&!places.has(room))||!earlier(row,row.source_key)||records.length>count)continue;
    const full=compact?JSON.parse(this.s.statement('SELECT payload FROM family_events WHERE k=?').get(row.source_key).payload):row;
    records.push({...this.activityPerson(full),activity_group:key,started_ms:start,ended_ms:end,rooms:names});
   }
   const selected=records.slice(0,count),last=selected.at(-1);
   result={records:selected,rooms:[...rooms],has_more:records.length>count,before:last?{at:last.at,key:last.source_key}:null,index_ready:this.ready};
  }
  this.cache.set(cacheKey,result,2000);
  return result;
 }
 query(b={},archiveKeys){const cacheKey=JSON.stringify([b,archiveKeys]),cached=this.cache.get(cacheKey);if(cached)return cached;const {clauses,args}=(()=>{const f=this.relations.filters(b.entities,'family_event_entities','family_events.k');return {clauses:['1=1',...f.clauses],args:f.params}})();if(archiveKeys){clauses.push(archiveKeys.length?'k IN ('+archiveKeys.map(()=>'?').join(',')+')':'0');args.push(...archiveKeys)}if(b.from){clauses.push('at>=?');args.push(new Date(b.from).toISOString())}if(b.to){clauses.push('at<=?');args.push(new Date(b.to).toISOString())}for(const [field,col]of[['kind','kind'],['event_id','k'],['device','source']])if(b[field]){clauses.push(col+'=?');args.push(b[field])}if(b.speaker){clauses.push('person_id=?');args.push(b.speaker==='__unknown__'?'':String(b.speaker))}for(const [field,a,c]of[['person','person_id','person'],['room','room_id','room']])if(b[field]){clauses.push('('+a+'=? OR '+c+'=?)');args.push(b[field],b[field])}if(b.query){clauses.push('instr(text,?)>0');args.push(String(b.query).slice(0,200))}if(b.before){const cursor=JSON.parse(Buffer.from(b.before,'base64url').toString());clauses.push('(at<? OR (at=? AND k<?))');args.push(cursor.at,cursor.at,cursor.key)}const limit=Math.min(100,Math.max(1,Number(b.limit)||30)),rows=this.s.statement('SELECT payload FROM family_events WHERE '+clauses.join(' AND ')+' ORDER BY at DESC,k DESC LIMIT ?').all(...args,limit+1).map(r=>JSON.parse(r.payload)),selected=rows.slice(0,limit),last=selected.at(-1);const result={records:b.captions===true&&b.kind==='transcript'&&b.device?selected.map(row=>({...row,caption:this.caption(row.source_key)})):selected,index_ready:this.ready,entity_index_ready:!!this.s.meta('family-entity-index-v1',false),has_more:rows.length>limit,before:last?Buffer.from(JSON.stringify({at:last.at,key:last.source_key})).toString('base64url'):'',scope:'本终端已收到的全网同步事件；原始来源不受模型改写',queried_node:this.s.id};this.cache.set(cacheKey,result,2000);return result}
 caption(key){
  const row=this.s.value(key,{}),speaker=row.speaker||{},text=String(row.text||row.transcript||row.result?.text||'').trim();
  if(!hasTranscriptText(text))return null;
  return {text,speaker:speaker.member_id&&speaker.name?speaker.name:speaker.candidate_name?'疑似'+speaker.candidate_name:'未知用户',
   speaker_key:speaker.member_id||speaker.voice_session_id||row.local_speaker||'unknown',
   start_ms:row.start_ms??null,end_ms:row.end_ms??null};
 }
 activityHistory(person,from){
  return this.s.statement("SELECT payload FROM family_events WHERE person_id=? AND kind='life_activity' AND at>=? ORDER BY at DESC,k DESC LIMIT 384").all(person,from).map(row=>JSON.parse(row.payload));
 }
 journeyHistory(person,from,before){
  return this.s.statement("SELECT payload FROM family_events WHERE person_id=? AND kind='life_journey' AND at>=? AND at<? ORDER BY at DESC,k DESC LIMIT 384")
   .all(person,from,before).map(row=>JSON.parse(row.payload));
 }
 pending(through,after='',limit=128,scope='all'){
  const filter=scope==='interactions'?" AND j.kind='object_interaction' AND j.person_id<>''":scope==='structured'?" AND j.kind<>'transcript' AND (j.kind<>'object_interaction' OR j.person_id='')":scope==='transcript'?" AND j.kind='transcript'":'';
  return this.s.statement("SELECT j.payload,j.seq FROM family_events j WHERE seq<=? AND k>?"+filter+" AND NOT EXISTS(SELECT 1 FROM kv p WHERE p.k='archive/processed/'||j.id AND p.deleted=0) ORDER BY k LIMIT ?").all(through,after,limit).map(r=>({...JSON.parse(r.payload),seq:r.seq}));
 }
 close(){this.stopped=true;clearImmediate(this.timer);clearImmediate(this.entityTimer)}
}
