import{ScheduleIndex}from'./schedule-index.mjs';
import{normalizePipeline}from'./model-identity.mjs';
import {WikiLinkIndex,wikiAlias,wikiText,ensureWikiName,validateWikiName} from './wiki-names.mjs';
import {DialogueIndex} from './dialogue-index.mjs';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync,renameSync,existsSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {digest} from './crypto.mjs';
import {Usage} from './usage.mjs';
import {EventDatabase} from './event-database.mjs';
import {ReadCache} from './cache.mjs';
export const clone=x=>structuredClone(x);
export function safePath(root,name){if(typeof name!=='string'||!name||name.includes('\0')||name.includes('\\')||name.split('/').some(x=>!x||x==='.'||x==='..')||path.isAbsolute(name)||/^[A-Za-z]:/.test(name))throw Error('文件路径无效');const result=path.resolve(root,...name.split('/'));if(!result.startsWith(path.resolve(root)+path.sep))throw Error('文件路径越界');return result}
function flatten(obj,prefix=[],out=new Map()){for(const[k,v]of Object.entries(obj)){if(['__proto__','constructor','prototype'].includes(k))throw Error('配置字段无效');if(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length)flatten(v,[...prefix,k],out);else out.set(JSON.stringify([...prefix,k]),v)}return out}
const ERROR_EVENT_SQL="(json_extract(json,'$.value.kind') GLOB '*_error*' OR json_extract(json,'$.value.kind') GLOB '*_failed' OR json_extract(json,'$.value.status') IN ('error','failed') OR (json_type(json,'$.value.error')='text' AND json_extract(json,'$.value.error')<>''))";
const shutdownMessages=JSON.parse(readFileSync(new URL('../../app/src/main/assets/core/shutdown-messages.json',import.meta.url),'utf8'));
const offlineMessages=JSON.parse(readFileSync(new URL('../../app/src/main/assets/core/camera-offline-messages.json',import.meta.url),'utf8'));
const CAMERA_OFFLINE_SQL="json_extract(json,'$.value.kind')='input_error' AND COALESCE(json_extract(json,'$.value.input_device'),json_extract(json,'$.value.camera'),'') GLOB 'xiaomi-camera-*' AND ("+offlineMessages.map(message=>"instr(lower(COALESCE(json_extract(json,'$.value.error'),'')),'"+message.replaceAll("'","''")+"')>0").join(' OR ')+")";
const ERROR_LOG_SQL=ERROR_EVENT_SQL+" AND COALESCE(NULLIF(trim(json_extract(json,'$.value.error')),''),NULLIF(trim(json_extract(json,'$.value.receipt.error')),''),NULLIF(trim(json_extract(json,'$.value.reason')),''),'') NOT IN ("+shutdownMessages.map(message=>"'"+message.replaceAll("'","''")+"'").join(',')+") AND NOT ("+CAMERA_OFFLINE_SQL+")";
const errorGroupFields=JSON.parse(readFileSync(new URL('../../app/src/main/assets/core/error-group-fields.json',import.meta.url),'utf8'));
const errorTextSql="COALESCE(NULLIF(json_extract(json,'$.value.error'),''),NULLIF(json_extract(json,'$.value.receipt.error'),''),NULLIF(json_extract(json,'$.value.reason'),''),NULLIF(json_extract(json,'$.value.status'),''),'执行异常')";
const errorGroupSql="json_array(COALESCE(json_extract(json,'$.node'),''),COALESCE(NULLIF(json_extract(json,'$.value.camera'),''),json_extract(json,'$.value.source_device_id'),''),"+errorGroupFields.map(field=>"COALESCE(CAST(json_extract(json,'$.value."+field+"') AS TEXT),'')").join(',')+","+errorTextSql+")";
export class Store {
 constructor(root,id,onChange=()=>{}){this.root=root;this.id=id;this.onChange=onChange;this.readCache=new ReadCache();this.prefixCache=new ReadCache({bytes:4*1024*1024,entries:64});this.statements=new Map();mkdirSync(root,{recursive:true});this.wiki=path.join(root,'wiki');mkdirSync(this.wiki,{recursive:true});this.db=new DatabaseSync(path.join(root,'mesh.db'));this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS ops(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,node TEXT,k TEXT,clock TEXT,json TEXT);
 CREATE INDEX IF NOT EXISTS op_clock ON ops(clock);CREATE INDEX IF NOT EXISTS op_key ON ops(k,clock);
 CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,clock TEXT,json TEXT,deleted INTEGER);
 CREATE INDEX IF NOT EXISTS kv_key_live ON kv(k,deleted);CREATE INDEX IF NOT EXISTS kv_live_clock ON kv(deleted,clock DESC);

 CREATE INDEX IF NOT EXISTS kv_event_kind ON kv(json_extract(json,'$.value.kind'),clock DESC) WHERE deleted=0 AND k>='events/' AND k<'events0';
 CREATE INDEX IF NOT EXISTS kv_event_camera ON kv(json_extract(json,'$.value.camera'),clock DESC) WHERE deleted=0 AND k>='events/' AND k<'events0';
 CREATE INDEX IF NOT EXISTS kv_monitor_clock ON kv(clock DESC) WHERE deleted=0 AND k>='events/' AND k<'events0' AND json_extract(json,'$.value.kind') IN ('video_observation','video_error','video_structured_error','rule_execution','rule_error');
 CREATE INDEX IF NOT EXISTS kv_monitor_camera_clock ON kv(json_extract(json,'$.value.camera'),clock DESC) WHERE deleted=0 AND k>='events/' AND k<'events0' AND json_extract(json,'$.value.kind') IN ('video_observation','video_error','video_structured_error','rule_execution','rule_error');
 CREATE INDEX IF NOT EXISTS kv_error_clock ON kv(clock DESC) WHERE deleted=0 AND k>='events/' AND k<'events0' AND ${ERROR_EVENT_SQL};
 CREATE INDEX IF NOT EXISTS kv_dialogue_person ON kv(COALESCE(json_extract(json,'$.value.speaker.member_id'),json_extract(json,'$.value.speaker.conversation_voice_id'),json_extract(json,'$.value.speaker.voice_session_id')),json_extract(json,'$.value.at')) WHERE deleted=0 AND k>='dialogue/' AND k<'dialogue0';
 CREATE INDEX IF NOT EXISTS op_source_cursor ON ops(k,seq);
 CREATE TABLE IF NOT EXISTS local_meta(k TEXT PRIMARY KEY,json TEXT);
 CREATE TABLE IF NOT EXISTS action_votes(id TEXT PRIMARY KEY,request TEXT,owner TEXT,token TEXT,status TEXT,result TEXT);
 CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY,request TEXT,status TEXT,result TEXT);
 CREATE TABLE IF NOT EXISTS voice_claims(fingerprint TEXT PRIMARY KEY,owner TEXT,request_id TEXT,started INTEGER,seen INTEGER);`);this.lastClock=Number(this.statement('SELECT clock FROM ops ORDER BY clock DESC LIMIT 1').get()?.clock?.slice(0,16)||0);this.dialogueIndex=new DialogueIndex(this);this.usage=new Usage(this);this.eventDb=new EventDatabase(this);this.eventDb.start();this.wikiLinks=new WikiLinkIndex(this);this.scheduleIndex=new ScheduleIndex(this)}
 statement(sql){let s=this.statements.get(sql);if(s)return s;if(this.statements.size>=64)this.statements.delete(this.statements.keys().next().value);s=this.db.prepare(sql);this.statements.set(sql,s);return s}
 resetErrorUnread(){
  this.put('records/error-reset',{epoch:randomUUID()});
  return this.errorUnread();
 }
 errorUnread(markRead=false){
  const stem='records/error-read/',key=stem+this.id;
  const where="deleted=0 AND k>='events/' AND k<'events0' AND "+ERROR_LOG_SQL;
  const epoch=this.value('records/error-reset',{}).epoch||'';
  let readThrough=this.statement("SELECT MAX(json_extract(json,'$.value.through')) AS through FROM kv WHERE deleted=0 AND k>=? AND k<? AND COALESCE(json_extract(json,'$.value.epoch'),'')=?")
   .get(stem,'records/error-read0',epoch)?.through||'';
  if(markRead){
   const latest=this.statement('SELECT clock FROM kv WHERE '+where+' ORDER BY clock DESC LIMIT 1').get()?.clock;
   if(latest&&latest>readThrough){this.put(key,{through:latest,epoch});readThrough=latest}
  }
  return {unread:this.statement('SELECT COUNT(*) AS count FROM kv WHERE '+where+' AND clock>?').get(readThrough).count,index_ready:true};
 }
 errorQuery({before='',limit=40,kind='',query='',grouped=false}={}){
  const where=["deleted=0","k>='events/'","k<'events0'",ERROR_LOG_SQL],args=[];
  for(const [value,sql] of [[grouped?'':before,'clock<?'],[kind,"json_extract(json,'$.value.kind')=?"],[query,'instr(lower(json),lower(?))>0']]){
   if(value){where.push(sql);args.push(String(value).slice(0,200))}
  }
  const count=Math.max(1,Math.min(100,Math.trunc(Number(limit)||40)));
  const select=grouped?'json,MAX(clock) AS clock,COUNT(*) AS occurrences':'json,clock';
  const table=grouped?'kv INDEXED BY kv_error_clock':'kv';
  let sql='SELECT '+select+' FROM '+table+' WHERE '+where.join(' AND ');
  if(grouped){
   sql+=' GROUP BY '+errorGroupSql;
   if(before){sql+=' HAVING MAX(clock)<?';args.push(String(before).slice(0,200))}
  }
  const rows=this.statement(sql+' ORDER BY clock DESC LIMIT ?').all(...args,count+1);
  const page=rows.slice(0,count);
  return {records:page.map(row=>{
   const {value:v,node,key}=JSON.parse(row.json);
   const record=this.errorRecord(v,node,key);
   return grouped?{...record,occurrences:row.occurrences}:record;
  }),before:page.at(-1)?.clock||'',has_more:rows.length>count};
 }
 errorRecord(v,node,key,detail=false){
  const redact=value=>String(value??'').replace(/(Bearer\s+|(?:api[_-]?key|token|password|authorization)\s*[:=]\s*)[^\s,;]+/gi,'$1[已隐藏]');
  const record={key,kind:v.kind,at:v.timestamp||v.at,node,camera:v.camera||v.source_device_id||v.input_device,stage:v.stage,model:v.model,
   message:redact(v.error||v.receipt?.error||v.reason||v.status||'执行异常').slice(0,detail?8000:1000)};
  if(detail)for(const field of ['status','code','error_code','http_status','reason','call_id','turn_id','elapsed_ms','finish_reason','started_ms','ended_ms','provider']){
   if(['string','number'].includes(typeof v[field]))record[field]=redact(v[field]).slice(0,1000);
  }
  return record;
 }
 errorDetail(key){
  const row=this.statement("SELECT json FROM kv WHERE k=? AND deleted=0 AND k>='events/' AND k<'events0' AND "+ERROR_LOG_SQL).get(key||'');
  if(!row)throw Error('异常记录不存在');
  const {value,node}=JSON.parse(row.json);
  return this.errorRecord(value,node,key,true);
 }
 monitorQuery({camera,before,from,to,query,limit}){
  const clauses=["deleted=0","k>='events/'","k<'events0'","json_extract(json,'$.value.kind') IN ('video_observation','video_error','video_structured_error','rule_execution','rule_error')"],args=[];
  for(const [value,where] of [[camera,"json_extract(json,'$.value.camera')=?"],[before,'clock<?'],[from,"COALESCE(json_extract(json,'$.value.at'),json_extract(json,'$.value.timestamp'))>=?"],[to,"COALESCE(json_extract(json,'$.value.at'),json_extract(json,'$.value.timestamp'))<=?"],[query,'instr(json,?)>0']]){
   if(value){clauses.push(where);args.push(value)}
  }
  clauses.push("json_extract(json,'$.value.kind') IN ('video_observation','rule_execution')");
  const index=camera?'kv_monitor_camera_clock':'kv_monitor_clock';
  return this.statement('SELECT json FROM kv INDEXED BY '+index+' WHERE '+clauses.join(' AND ')+' ORDER BY clock DESC LIMIT ?').all(...args,limit).map(r=>JSON.parse(r.json));
 }
 invalidate(key){this.readCache.delete('op:'+key);for(const cacheKey of [...this.prefixCache.map.keys()]){const pattern=JSON.parse(cacheKey)[1],re=new RegExp('^'+pattern.split('%').map(x=>x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*'));if(re.test(key))this.prefixCache.delete(cacheKey)}}
 keys(prefix,limit=1000,after='',wikiOnly=false){const stem=prefix.split('%')[0],chars=Array.from(stem),last=chars.pop(),upper=last?chars.join('')+String.fromCodePoint(last.codePointAt(0)+1):'\u{10ffff}',pattern=prefix.replaceAll('^','^^').replaceAll('_','^_')+'%';return this.statement("SELECT k,clock FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? AND k>? AND k LIKE ? ESCAPE '^'"+(wikiOnly?" AND k GLOB '*.md' AND k NOT GLOB 'wiki/raw/*' AND k NOT GLOB 'wiki/archive-input/*'":"")+" ORDER BY k LIMIT ?").all(stem,upper,after,pattern,Math.min(50000,Math.max(1,limit)))}
 eventQuery({kinds=[],camera,before,from,to,query,limit=40,offset=0}={}){const clauses=["deleted=0","k>='events/'","k<'events0'"],args=[];if(kinds.length){clauses.push("json_extract(json,'$.value.kind') IN ("+kinds.map(()=>'?').join(',')+")");args.push(...kinds)}if(camera){clauses.push("json_extract(json,'$.value.camera')=?");args.push(camera)}if(before){clauses.push('clock<?');args.push(before)}if(from){clauses.push("COALESCE(json_extract(json,'$.value.timestamp'),json_extract(json,'$.value.at'))>=?");args.push(from)}if(to){clauses.push("COALESCE(json_extract(json,'$.value.timestamp'),json_extract(json,'$.value.at'))<=?");args.push(to)}if(query){clauses.push('instr(json,?)>0');args.push(query)}args.push(Math.min(1000,Math.max(1,limit)),Math.max(0,offset));return this.statement('SELECT json FROM kv WHERE '+clauses.join(' AND ')+' ORDER BY clock DESC LIMIT ? OFFSET ?').all(...args).map(r=>JSON.parse(r.json))}
 records(prefix,{limit=40,offset=0,from,to,source}={}){const stem=prefix,upper=stem.slice(0,-1)+String.fromCodePoint(stem.codePointAt(stem.length-1)+1),clauses=['deleted=0','k>=?','k<?'],args=[stem,upper];if(from){clauses.push("COALESCE(json_extract(json,'$.value.at'),json_extract(json,'$.value.timestamp'))>=?");args.push(from)}if(to){clauses.push("COALESCE(json_extract(json,'$.value.at'),json_extract(json,'$.value.timestamp'))<=?");args.push(to)}if(source&&source!=='all'){clauses.push("COALESCE(json_extract(json,'$.value.input_device'),json_extract(json,'$.value.input_device_id'),json_extract(json,'$.value.camera'),json_extract(json,'$.node'))=?");args.push(source)}args.push(Math.min(1000,Math.max(1,limit)),Math.max(0,offset));return this.statement('SELECT json FROM kv WHERE '+clauses.join(' AND ')+' ORDER BY clock DESC LIMIT ? OFFSET ?').all(...args).map(r=>JSON.parse(r.json))}
 recordingQuery(owner,{camera,from,to,limit=100,offset=0}={}){const prefix='recordings/index/'+owner+'/',clauses=['deleted=0','k>=?','k<?'],args=[prefix,prefix.slice(0,-1)+'0'];if(camera){clauses.push("json_extract(json,'$.value.device')=?");args.push(camera)}if(from){clauses.push("json_extract(json,'$.value.ended_ms')>=?");args.push(from)}if(to){clauses.push("json_extract(json,'$.value.started_ms')<=?");args.push(to)}args.push(Math.min(1000,Math.max(1,limit)),Math.max(0,offset));return this.statement('SELECT json FROM kv INDEXED BY kv_key_live WHERE '+clauses.join(' AND ')+" ORDER BY json_extract(json,'$.value.started_ms') DESC LIMIT ? OFFSET ?").all(...args).map(r=>JSON.parse(r.json).value)}
 dialogueFor(person,from){return this.dialogueIndex.query(person,from)}
 meta(k,fallback){const row=this.statement('SELECT json FROM local_meta WHERE k=?').get(k);return row?JSON.parse(row.json):fallback}
 setMeta(k,v){this.statement('INSERT OR REPLACE INTO local_meta VALUES(?,?)').run(k,JSON.stringify(v))}
 clock(){this.lastClock=Math.max(Date.now(),this.lastClock+1);return String(this.lastClock).padStart(16,'0')+':'+this.id+':'+randomUUID()}
 op(k){const key='op:'+k,cached=this.readCache.get(key);if(cached!==undefined)return cached;const r=this.statement('SELECT json FROM kv WHERE k=?').get(k);if(!r)return;const value=JSON.parse(r.json);this.readCache.set(key,value);return value}
 value(k,fallback){const op=this.op(k);return op&&!op.deleted?clone(op.value):fallback}
 prefix(prefix,limit=1000,compact=false){const cacheKey=JSON.stringify(['prefix',prefix,limit,compact]),cached=this.prefixCache.get(cacheKey);if(cached!==undefined)return cached;const literal=prefix.split('%')[0],chars=Array.from(literal),last=chars.pop(),upper=last?chars.join('')+String.fromCodePoint(last.codePointAt(0)+1):'\u{10ffff}',pattern=prefix.replaceAll('^','^^').replaceAll('_','^_')+'%';const rows=this.statement("SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>=? AND k<? AND k LIKE ? ESCAPE '^' ORDER BY clock DESC LIMIT ?").all(literal,upper,pattern,Math.max(1,Math.min(50000,limit)));const result=Object.fromEntries(rows.map(r=>{const o=JSON.parse(r.json);if(compact&&o.value&&typeof o.value==='object'){if(o.value.data)o.value.has_media=true;delete o.value.data;delete o.value.embedding;delete o.value.samples}return[o.key,o.value]}));this.prefixCache.set(cacheKey,result,10000);return result}
 lastSeq(){return this.statement('SELECT COALESCE(MAX(seq),0) AS n FROM ops').get().n}
 count(){return this.statement('SELECT count(*) AS n FROM ops').get().n}
 put(key,value,{deleted=false,base_clock,parent_clocks}={}){if(key.startsWith('wiki/'))this.beforeWikiMutation?.(key,value,{deleted,base_clock,parent_clocks});const op={id:randomUUID(),node:this.id,key,clock:this.clock(),value,deleted};if(base_clock!==undefined)op.base_clock=base_clock;if(parent_clocks?.length)op.parent_clocks=[...new Set(parent_clocks)].slice(0,8);this.merge([op]);return op}
 ancestor(older,newer){const queue=[newer.base_clock,...(newer.parent_clocks||[])].filter(Boolean),seen=new Set();while(queue.length&&seen.size<256){const clock=queue.shift();if(clock===older.clock)return true;if(seen.has(clock))continue;seen.add(clock);const r=this.statement('SELECT json FROM ops WHERE clock=? LIMIT 1').get(clock);if(r){const p=JSON.parse(r.json);queue.push(...[p.base_clock,...(p.parent_clocks||[])].filter(Boolean))}}return false}

 merge(items){if(!Array.isArray(items)||items.length>128)throw Error('同步批次无效');const changed=[],sections=new Set(),conflicts=[];this.db.exec('BEGIN IMMEDIATE');try{for(const o of items){if(!o||typeof o.id!=='string'||typeof o.node!=='string'||typeof o.key!=='string'||o.key.length>512||!/^\d{16}:[^:]+:.+/.test(o.clock)||Buffer.byteLength(JSON.stringify(o))>1000000)throw Error('同步记录无效');if(o.key.startsWith('wiki/'))safePath(this.wiki,o.key.slice(5));if(this.statement('SELECT 1 FROM ops WHERE id=?').get(o.id))continue;const old=this.op(o.key);const result=this.statement('INSERT OR IGNORE INTO ops(id,node,k,clock,json) VALUES(?,?,?,?,?)').run(o.id,o.node,o.key,o.clock,JSON.stringify(o));if(!result.changes)continue;this.lastClock=Math.max(this.lastClock,Number(o.clock.slice(0,16)));if(o.key.startsWith('wiki/')&&this.canonicalWikiPath(o.key.slice(5))===o.key.slice(5)&&old&&old.node!==o.node&&old.id!==o.id&&JSON.stringify(old.value)!==JSON.stringify(o.value)&&!this.ancestor(old,o)&&!this.ancestor(o,old))conflicts.push([old,o]);if(!old||o.clock>old.clock){this.statement('INSERT OR REPLACE INTO kv VALUES(?,?,?,?)').run(o.key,o.clock,JSON.stringify(o),o.deleted?1:0);this.invalidate(o.key);this.dialogueIndex?.accept(o);this.usage?.accept(o);this.eventDb?.accept(o);this.wikiLinks?.accept(o);this.scheduleIndex?.accept(o);changed.push(o);if(o.key.startsWith('config-fields/'))sections.add(o.key.split('/')[1])}}this.db.exec('COMMIT')}catch(e){this.db.exec('ROLLBACK');this.readCache.clear();this.prefixCache.clear();throw e}
 for(const section of sections)this.rebuildConfig(section);for(const o of changed){if(o.key.startsWith('wiki/'))this.materializeWiki(o);this.onChange(o)}for(const [a,b]of conflicts){const key='conflicts/wiki/'+digest([a.id,b.id].sort().join(':')).slice(0,32);if(!this.op(key))this.put(key,{path:a.key.slice(5),status:a.deleted||b.deleted?'needs_review':'pending',at:new Date().toISOString(),versions:[a,b],sources:[a.id,b.id]})}return changed.length}
 materializeWiki(op){const name=safePath(this.wiki,op.key.slice(5));if(op.deleted)return;mkdirSync(path.dirname(name),{recursive:true});const tmp=name+'.mesh-tmp';writeFileSync(tmp,typeof op.value==='string'?op.value:JSON.stringify(op.value));renameSync(tmp,name)}
 page(cursor=0,limit=64,through=Number.MAX_SAFE_INTEGER){let next=Number(cursor),bytes=0;const ops=[];for(const row of this.statement('SELECT seq,json FROM ops WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?').all(next,through,Math.min(128,limit))){const size=Buffer.byteLength(row.json);if(bytes+size>1000000&&ops.length)break;ops.push(JSON.parse(row.json));bytes+=size;next=row.seq}return{ops,cursor:next,has_more:!!this.statement('SELECT 1 FROM ops WHERE seq>? AND seq<=? LIMIT 1').get(next,through)}}
 configure(section,value,{patch=false,base}={}){if(section==='video'){for(const c of[value,...Object.values(value.cameras||{})]){if(c.clipSeconds!==undefined&&!(c.clipSeconds>=.333&&c.clipSeconds<=4))throw Error('视频片段上限为4秒');if(c.settleSeconds!==undefined&&!(c.settleSeconds>=.333&&c.settleSeconds<=4))throw Error('静止断片时长应在0.333–4秒');if(c.changeThreshold!==undefined&&!(patch&&c.changeThreshold===null)&&!(c.changeThreshold>=.001&&c.changeThreshold<=1))throw Error('变化阈值应在0.001–1')}}if(!/^[a-z][a-z0-9_-]{0,40}$/i.test(section))throw Error('配置类别无效');const old=base??this.value('config/'+section,{});const merge=(a,b)=>{const o=clone(a);for(const[k,v]of Object.entries(b)){if(['__proto__','constructor','prototype'].includes(k))throw Error('配置字段无效');if(v===null)delete o[k];else o[k]=v&&typeof v==='object'&&!Array.isArray(v)?merge(o[k]&&typeof o[k]==='object'?o[k]:{},v):v}return o};let next=patch?merge(old,value):value;if(section==='pipeline')next=normalizePipeline(next);if(section==='voice'&&(!(Number(next.maxSeconds??10)>=2&&Number(next.maxSeconds??10)<=30)||!(Number(next.silenceSeconds??1)>=.3&&Number(next.silenceSeconds??1)<=3)||Number(next.silenceSeconds??1)>=Number(next.maxSeconds??10)))throw Error('转写切片或静音断句时长无效');if(section==='video'&&(!(Number(next.storageGB??10)>=.1&&Number(next.storageGB??10)<=1000)||!(Number(next.retentionDays??7)>=1&&Number(next.retentionDays??7)<=30)||!(Number(next.intervalSeconds??60)>=4&&Number(next.intervalSeconds??60)<=600)))throw Error('录像预算、保留天数或分析周期无效');if(section==='archive'&&(!(Number(next.intervalMinutes??120)>=30&&Number(next.intervalMinutes??120)<=1440)||!(Number(next.contextWindowTokens??128000)>=4096&&Number(next.contextWindowTokens??128000)<=1000000)||!(Number(next.batchInputTokens??96000)>=512&&Number(next.batchInputTokens??96000)<=Number(next.contextWindowTokens??128000)-Number(next.reserveTokens??8192))))throw Error('归档周期或上下文预算无效，需保留系统、工具与输出空间');if(section==='wiki'&&!(Number(next.stabilizeSeconds??300)>=10&&Number(next.stabilizeSeconds??300)<=600))throw Error('组网稳定等待需在10至600秒之间');if(section==='tts'&&!(Number(next.speed??1)>=.5&&Number(next.speed??1)<=2))throw Error('语速需在0.5–2之间');if(section==='inputs'){if(!Array.isArray(next.sources)||next.sources.length>8)throw Error('最多配置8个外部输入源');const ids=new Set();for(const s of next.sources){if(!/^[A-Za-z0-9_-]{1,80}$/.test(s.id)||ids.has(s.id)||this.meta('members',[this.id]).includes(s.id))throw Error('输入源稳定ID无效或重复');ids.add(s.id);if(s.xiaomiDid!==undefined){if(typeof s.xiaomiDid!=='string'||!/^[A-Za-z0-9_-]{1,66}$/.test(s.xiaomiDid)||s.id!=='xiaomi-camera-'+s.xiaomiDid||s.videoUrl||s.audioUrl)throw Error('小米摄像头来源无效');continue}if(!s.videoUrl&&!s.audioUrl)throw Error('请至少填写视频或音频地址');for(const address of [s.videoUrl,s.audioUrl].filter(Boolean)){const u=new URL(address);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search)throw Error('流地址不能包含账号、令牌或查询参数')}}}if(/"(?:apiKey|password|modelKey|visionKey|haToken)"\s*:/i.test(JSON.stringify(next)))throw Error('密钥请保存在授权页，不写普通配置');if(section==='voice'&&next.assistantName&&!/^[\p{L}\p{N}]{1,12}$/u.test(next.assistantName))throw Error('助手名称需为1–12个文字或数字');const a=flatten(old),b=flatten(next),ops=[];for(const k of new Set([...a.keys(),...b.keys()]))if(JSON.stringify(a.get(k))!==JSON.stringify(b.get(k)))ops.push({id:randomUUID(),node:this.id,key:'config-fields/'+section+'/'+Buffer.from(k).toString('base64url'),clock:this.clock(),value:{path:JSON.parse(k),data:b.get(k)??null}});for(let i=0;i<ops.length;i+=128)this.merge(ops.slice(i,i+128));return{ok:true,changed_fields:ops.length}}
 rebuildConfig(section){const key='config/'+section,root=this.op(key),baseClock=root?.id?.startsWith('config-view:')?root.base_clock||'':root?.clock||'',v=clone(root?.value||{});let clock=baseClock;const rows=Object.keys(this.prefix('config-fields/'+section+'/',10000)).map(k=>this.op(k)).filter(o=>o.clock>baseClock).sort((a,b)=>a.clock.localeCompare(b.clock));for(const row of rows){const fields=row.value.path;if(!Array.isArray(fields)||!fields.length||fields.some(f=>['__proto__','constructor','prototype'].includes(f)))continue;let target=v;for(const name of fields.slice(0,-1))target=target[name]=target[name]&&typeof target[name]==='object'&&!Array.isArray(target[name])?target[name]:{};if(row.value.data===null)delete target[fields.at(-1)];else target[fields.at(-1)]=clone(row.value.data);clock=row.clock}if(rows.length){this.statement('INSERT OR REPLACE INTO kv VALUES(?,?,?,0)').run(key,clock,JSON.stringify({id:'config-view:'+section,node:this.id,key,clock,base_clock:baseClock,value:v}));this.invalidate(key)}}
 fileRead(name,options={}){if(!options.legacy&&this.gitWiki?.legacyEnabled())return this.gitWiki.read(name);name=this.canonicalWikiPath(name);safePath(this.wiki,name);const o=this.op('wiki/'+name),exists=!!o&&!o.deleted,text=exists?String(o.value):'';return{path:name,text:text.slice(0,60000),exists,clock:o?.clock||'',modified_ms:Number(o?.clock.slice(0,16)||0),truncated:text.length>60000}}
 fileWrite(name,text,expected,parentClocks=[]){if(this.gitWiki?.legacyEnabled())return this.gitWiki.write({path:name,text,expected_clock:expected});ensureWikiName(this,name,text);name=this.canonicalWikiPath(name);validateWikiName(this,name);text=wikiText(this,text);safePath(this.wiki,name);if(typeof text!=='string'||Buffer.byteLength(text)>500000)throw Error('单页过大或内容无效');const old=this.op('wiki/'+name);if(expected!==undefined&&(old?.clock||'')!==expected)throw Error('文件已有更新，请合并后重试');const op=this.put('wiki/'+name,text,{base_clock:old?.clock||'',parent_clocks:parentClocks});return{ok:true,clock:op.clock}}
 canonicalWikiPath(name){const resolved=wikiAlias(this,name);if(resolved!==name)return resolved;const parts=name.split('/'),alias=parts[0]==='people'?parts[1]:parts[0],people=this.statement("SELECT k,json_extract(json,'$.value.id') id FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>='people/' AND k<'people0' AND k LIKE 'people/%/profile' AND json_extract(json,'$.value.name')=? LIMIT 2").all(alias).map(r=>({id:r.id||r.k.split('/')[1]}));if(people.length!==1)return name;return wikiAlias(this,'people/'+people[0].id+'/'+parts.slice(parts[0]==='people'?2:1).join('/'))}
 fileList(prefix='',raw=false,{limit=1000,after='',legacy=false}={}){if(!legacy&&!raw&&this.gitWiki?.legacyEnabled())return this.gitWiki.list({prefix,limit,after});if(prefix)prefix=this.canonicalWikiPath(prefix);if(prefix)safePath(this.wiki,prefix);const rows=this.keys('wiki/'+prefix,Math.min(50000,limit+1),after?'wiki/'+after:'',!raw),page=rows.slice(0,limit);return{files:page.map(r=>r.k.slice(5)).filter(name=>raw||this.canonicalWikiPath(name)===name),has_more:rows.length>limit,next_after:page.at(-1)?.k.slice(5)||''}}

 close(){this.scheduleIndex?.close();this.wikiLinks?.close();this.dialogueIndex?.close();this.eventDb?.close();this.usage?.close();this.db.close()}
}
