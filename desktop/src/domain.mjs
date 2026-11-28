import {closeOpenHouseholdEvents} from './manual-event-close.mjs';
import night from '../../app/src/main/assets/core/night-mode.js';
import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import {DevicePresentations} from './device-presentation.mjs';
import {monitorRules,rulePath,stillnessPolicy} from './stillness-watch.mjs';
import {archiveEventExcerpt} from './event-database.mjs';
import {manageObservedMember} from './observed-members.mjs';
import {isUnchangedObservation} from './video-analysis.mjs';
import {readVideoEvent,videoObservationEvents} from './video-event-lifecycle.mjs';
import {savedBaseline} from './scene-baseline.mjs';
import {randomUUID} from 'node:crypto';
import {ReadCache} from './cache.mjs';
import {readFileSync,writeFileSync,mkdirSync,existsSync,statSync} from 'node:fs';
import path from 'node:path';
import {safePath} from './store.mjs';
import {cameraEvidence} from './camera-evidence.mjs';
const now=()=>new Date().toISOString(),validId=id=>{if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw Error('稳定ID无效');return id};
export class Domain {
 constructor(node){this.n=node;this.inventory=node.store.meta('device-inventory',[]);this.inventoryAt=0;this.owners=new Map();this.loading=null;this.assetsCache=new ReadCache({bytes:16*1024*1024,entries:64,maxEntry:2*1024*1024});this.devicePresentations=new DevicePresentations(node)}
 terminalName(id,fallback=''){return this.s.value('terminal-labels/'+id)?.name||fallback||('终端 '+id.slice(0,8))}
 get s(){return this.n.store} get mesh(){return this.n.mesh}
 dashboardLayout(){
  const existing=this.s.meta('dashboard-layout-local',null);
  if(existing)return existing;
  const initial=this.s.value('config/dashboard_layout',{rooms:{}});
  this.s.setMeta('dashboard-layout-local',initial);
  return initial;
 }
 saveDashboardLayout(change){
  const value=meshRules.dashboardLayout(this.dashboardLayout(),change);
  this.s.setMeta('dashboard-layout-local',value);
  return {value};
 }
 roomId(id,legacy=this.n.inputs?.source?.(id)?.room||''){const explicit=this.s.value('room-assignments/'+id);if(explicit)return this.canonicalRoom(explicit.room_id||'');const cloud=this.s.value('room-cloud-devices/'+id);if(cloud)return this.canonicalRoom(cloud.room_id);return legacy?this.rooms().find(r=>r.name===legacy)?.id||'':''}
 room(id,legacy=this.n.inputs?.source?.(id)?.room||''){const roomId=this.roomId(id,legacy);return roomId?this.rooms().find(r=>r.id===roomId)?.name||legacy||'':legacy||''}
 canonicalRoom(id){const alias=this.s.value('room-aliases/'+id);if(alias?.room_id)return alias.room_id;const room=this.s.value('rooms/'+id);if(room?.origin==='legacy'){const candidates=[...new Set(Object.values(this.s.prefix('rooms/',500)).filter(r=>r.origin==='xiaomi'&&(r.name===room.name||this.s.value('room-labels/'+r.id)?.name===room.name)).map(r=>this.canonicalRoom(r.id)))];if(candidates.length===1)return candidates[0]}if(room?.origin!=='xiaomi')return id;return Object.values(this.s.prefix('rooms/',500)).filter(r=>r.origin==='xiaomi'&&r.region===room.region&&r.cloud_home_id===room.cloud_home_id&&r.cloud_room_id===room.cloud_room_id).map(r=>r.id).sort()[0]||id}
 rooms(){const all=Object.values(this.s.prefix('rooms/',500)),seen=new Set();return all.filter(r=>{const id=this.canonicalRoom(r.id);if(seen.has(id)||r.id!==id)return false;seen.add(id);return true}).map(r=>({...r,name:this.s.value('room-labels/'+r.id)?.name||r.name})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'))}
 terminals(){const local={id:this.n.id,name:this.n.displayName(),self:true,online:this.n.running,trusted:true,room:this.room(this.n.id),room_id:this.roomId(this.n.id),resources:this.n.resources(),seenAt:Date.now()},seen=new Set([local.id]),out=[local];for(const p of this.mesh.peers.values()){if(!p.id||!p.trusted||!this.mesh.members.has(p.id)||this.n.membership?.removed(p.id)||seen.has(p.id))continue;seen.add(p.id);out.push({...p,self:false,paired:this.mesh.members.has(p.id),online:p.trusted&&p.resources?.service_running!==false&&Date.now()-(p.seenAt||0)<8000,room_id:this.roomId(p.id,p.resources?.room),room:this.room(p.id,p.resources?.room),name:this.terminalName(p.id,p.resources?.name||p.name)})}for(const source of this.n.inputs.status())out.push({id:source.id,name:source.name,room:this.room(source.id,source.room),room_id:this.roomId(source.id,source.room),external:true,trusted:true,online:source.online,owner_node_id:source.owner_node_id,resources:{...source,preview:source.camera}});for(const id of this.mesh.members)if(!this.n.membership?.removed(id)&&!seen.has(id))out.push({id,self:false,online:false,trusted:true,name:this.terminalName(id),resources:{},room:this.room(id),room_id:this.roomId(id)});return out}
 decorate(d){const id=d.did||d.id,room_id=this.roomId(id,d.room);return{...d,room_id,room:this.rooms().find(r=>r.id===room_id)?.name||d.room||''}}
 async devices(force=false,background=false){if(background&&!this.inventory.length)this.inventory=this.n.xiaomi.list();if(!force&&Date.now()-this.inventoryAt<5000)return this.withTerminals();if(this.loading){if(!background&&(force||!this.inventory.length))await this.loading;return this.withTerminals()}this.loading=(async()=>{const byId=new Map();for(const d of this.n.xiaomi.list())byId.set(d.did,this.decorate(d));if(this.n.private.haUrl&&this.n.private.haToken)try{const r=await this.ha({path:'states'});for(const d of r.items||[])byId.set(d.entity_id,this.decorate({...d,id:d.entity_id,name:d.attributes?.friendly_name||d.entity_id,source:'ha'}))}catch(e){this.n.health.home=e.message}await Promise.allSettled(this.mesh.live().map(async p=>{const r=await this.mesh.command(p.id,'devices',{},12000);for(const d of r.devices||[]){if(d.source==='mesh-terminal')continue;const id=d.did||d.id;this.owners.set(id,p.id);const old=byId.get(id);if(!old||old.connectivity==='offline')byId.set(id,this.decorate({...d,owner_node_id:p.id}))}}));if(byId.size||!this.inventory.length)this.inventory=[...byId.values()];this.inventoryAt=Date.now();this.n.store.setMeta('device-inventory',this.inventory);this.n.emit({type:'device_inventory_refreshed'})})().catch(e=>{this.n.log('device_inventory',e.message)}).finally(()=>this.loading=null);if(!background&&(force||!this.inventory.length))await this.loading;return this.withTerminals()}
 displayTerminals(){
  const entries=new Map(this.terminals().map(row=>[row.id,row]));
  for(const row of this.n.enrollment?.internetTerminals()||[]){
   if(!entries.has(row.id)||row.online&&!entries.get(row.id).online)
    entries.set(row.id,{...row,paired:true,resources:row.resources||{capture_supported:false}});
  }
  return [...entries.values()];
 }
 withTerminals(){return{devices:[...this.inventory.map(d=>this.decorate(d)),...this.displayTerminals().map(t=>({id:t.id,name:t.name,room:t.room,room_id:t.room_id,source:'mesh-terminal',state:t.online?'在线':'unavailable',connectivity:t.online?'online':'offline',terminal:t,common_fields:[]}))],ha_status:this.n.private.haToken?'ok':this.mesh.live().some(p=>p.resources?.home)?'ok':''}}
 async ha(b){if(!this.n.private.haUrl||!this.n.private.haToken){const p=this.mesh.live().find(p=>p.resources?.home);if(!p)throw Error('尚未授权 Home Assistant，也没有在线授权终端');return this.mesh.command(p.id,'ha',b)}if(!/^(states(?:\/[a-z_]+\.[a-zA-Z0-9_]+)?|services\/[a-z_]+\/[a-z_]+)$/.test(b.path))throw Error('HA接口路径无效');const write=b.path.startsWith('services/'),invoke=async()=>{const r=await fetch(this.n.private.haUrl.replace(/\/$/,'')+'/api/'+b.path,{method:write?'POST':'GET',headers:{Authorization:'Bearer '+this.n.private.haToken,'Content-Type':'application/json'},body:write?JSON.stringify(b.body||{}):undefined,signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('HA HTTP '+r.status);const data=await r.json();return Array.isArray(data)?{items:data}:data};if(!write)return invoke();const receipt=await this.mesh.execute(b.operationId||randomUUID(),{path:b.path,body:b.body},invoke,{local:true});this.inventoryAt=0;this.n.emit({type:'device_state_changed'});return receipt}
 async miio(b){if(b.operation==='list')return this.devices();const did=b.did||b.params?.[0]?.did;if([...this.n.xiaomi.inventory,...this.n.xiaomi.manual].some(d=>String(d.did)===String(did)))return b.operation==='spec'?this.n.xiaomi.spec(String(did)):this.n.xiaomi.rpc({...b,did:String(did)});const owner=this.owners.get(did)||this.inventory.find(d=>d.did===did)?.owner_node_id||this.mesh.live().find(p=>p.resources?.miio)?.id;if(!owner)throw Error('没有持有米家授权的在线终端');const result=await this.mesh.command(owner,'miio',b);if(['set_properties','action'].includes(b.method)){this.inventoryAt=0;this.n.emit({type:'device_state_changed'});this.devices(true).catch(()=>{})}return result}
 member(id){validId(id);const p=this.s.value('people/'+id+'/profile');if(!p)throw Error('成员不存在');return p}
 voices(id){const samples=new Map(),legacy=this.s.value('people/'+id+'/voiceprints',{}).samples||[];for(const v of legacy)samples.set(v.sample_id||v.id||JSON.stringify(v.embedding),v);const rows=this.s.statement("SELECT json FROM kv INDEXED BY kv_key_live WHERE k>=? AND k<?").all('people/'+id+'/voice-samples/','people/'+id+'/voice-samples0');for(const row of rows){const o=JSON.parse(row.json),sid=o.key.split('/').at(-1);if(o.deleted)samples.delete(sid);else samples.set(sid,o.value)}return[...samples.entries()].map(([id,v])=>({id,...v}))}
 media(id){return Object.values(this.s.prefix('people/'+id+'/media/')).map(m=>({...m,supplemental:meshRules.isSupplementalPortrait(m),source_label:this.sourceLabel(m.input_device_id),primary:['appearance','video'].some(k=>[m.id,m.avatar_media_id].filter(Boolean).includes(this.s.value('people/'+id+'/'+k)?.media_id))}))}
 sourceLabel(id){if(!this.sourceLabels||Date.now()-this.sourceLabelsAt>1000){this.sourceLabels=new Map(this.terminals().map(t=>[t.id,[t.room,t.name].filter(Boolean).join(' · ')]));this.sourceLabelsAt=Date.now()}return this.sourceLabels.get(id)||id||'来源未记录'}
 memberAssets(id){const member=this.member(id),voices=this.voices(id).map(v=>({id:v.sample_id||v.id,recorded_at:v.recorded_at,input_device_id:v.input_device_id,source_label:this.sourceLabel(v.input_device_id),enabled:v.enabled!==false,duration_ms:v.duration_ms,has_audio:!!v.audio_file&&(this.n.memberReplicas?.has({memberId:id,kind:'voice',id:v.sample_id||v.id})||v.audio_owner_id===this.n.id||this.mesh.live().some(p=>p.id===v.audio_owner_id)),audio_note:v.audio_file?'原始录音':'旧样本仅保存声纹特征'}));return{member,voices,media:this.media(id)}}
 memberSummary(){const members={};for(const[k,p]of Object.entries(this.s.prefix('people/%/profile',200))){const id=p.id||k.split('/')[1];if(!/^[A-Za-z0-9_-]+$/.test(id))continue;const m=this.media(id);members[id]={voices:this.voices(id).length,photos:m.filter(x=>x.type!=='video/mp4'&&!x.supplemental&&x.portrait_role!=='avatar').length,videos:m.filter(x=>x.type==='video/mp4').length}}return{members}}
 async assetRead(b,thumbnail=false){this.member(b.memberId);const replica=this.n.memberReplicas?.read(b);if(replica)return replica;const voice=b.kind==='voice',meta=voice?this.voices(b.memberId).find(s=>(s.sample_id||s.id)===b.id):this.s.value('people/'+b.memberId+'/media/'+b.id);if(!meta)throw Error('样本不存在');const owner=voice?meta.audio_owner_id:meta.asset_owner_id;if(owner&&owner!==this.n.id){if(b.localOnly)throw Error('本机没有该样本的本地副本');return this.mesh.command(owner,thumbnail?'member.assets.thumbnail':'member.assets.get',b)}if(!owner)throw Error('旧样本没有原件');const file=safePath(path.join(this.n.root,'members',b.memberId),voice?'voiceprints/'+meta.audio_file:'images/'+meta.file);if(!existsSync(file))throw Error('原件已不可用');const stat=statSync(file),cacheKey=file+':'+stat.mtimeMs+':'+stat.size,cached=this.assetsCache.get(cacheKey);if(cached)return cached;const bytes=readFileSync(file),result={type:voice?'audio/wav':meta.type,data:bytes.toString('base64')};this.assetsCache.set(cacheKey,result,300000);return result}
 async memberUpdate(b){this.member(b.memberId);if(b.action==='media.promote'){const stem='people/'+b.memberId+'/',key=stem+'media/'+b.id,meta=this.s.value(key);if(meta?.type!=='image/jpeg')throw Error('照片不存在');if(meshRules.isSupplementalPortrait(meta)){this.s.put(key,{...meta,supplemental:false});const appearance=this.s.value(stem+'appearance');if(appearance?.media_id===b.id)this.s.put(stem+'appearance',{...appearance,supplemental:false})}return{ok:true}}if(b.action==='media.primary'){const stem='people/'+b.memberId+'/media/',selected=this.s.value(stem+b.id);const meta=(selected?.avatar_media_id&&this.s.value(stem+selected.avatar_media_id))||selected;if(!meta)throw Error('照片不存在');this.s.put('people/'+b.memberId+'/'+(meta.type==='video/mp4'?'video':'appearance'),{...meta,media_id:meta.id,portrait_manual:true});return{ok:true}}if(b.action==='media.remove'){this.s.put('people/'+b.memberId+'/media/'+b.id,null,{deleted:true});for(const key of ['appearance','video'])if(this.s.value('people/'+b.memberId+'/'+key)?.media_id===b.id)this.s.put('people/'+b.memberId+'/'+key,null,{deleted:true});return{ok:true}}if(b.action.startsWith('voice.')){const sample=this.voices(b.memberId).find(v=>(v.sample_id||v.id)===b.id);if(!sample)throw Error('声纹不存在');this.s.put('people/'+b.memberId+'/voice-samples/'+b.id,{...sample,enabled:b.enabled},{deleted:b.action==='voice.remove'});return{ok:true}}throw Error('样本操作无效')}
 operationRecords(b){const filters=b.filters||{},limit=Math.min(b.limit||40,100),records=[];for(const[key,v]of [...this.s.records('operations/',{limit:Math.min(1000,(b.offset||0)+(b.limit||40)+100)}),...this.s.eventQuery({kinds:['agent_tool','ui_operation','operation_result','rule_execution','device_operation'],limit:Math.min(1000,(b.offset||0)+(b.limit||40)+100)})].map(o=>[o.key,o.value])){if(!['agent_tool','ui_operation','operation_result','rule_execution','device_operation'].includes(v.kind)&&!key.startsWith('operations/'))continue;if(v.tool&& !/device|miio|service|property|power|action/.test(v.tool))continue;const args=v.arguments||v.request||{},receipt=v.receipt||{},actor=v.speaker?.name||v.actor||'未记录',target=args.did||args.entity_id||args.body?.entity_id||v.device||'',device=this.inventory.find(d=>(d.did||d.id)===target)?.name||target||'家庭设备';const result=receipt.error?'失败：'+receipt.error:JSON.stringify(receipt).includes('"code":-')?'设备拒绝':'已受理';const row={id:key,actor,input:this.sourceLabel(v.input_device||v.input_device_id||v.node),device,device_id:target,event:v.kind==='rule_execution'?'自动规则':'设备操作',content:v.content||((args.enabled===false||args.params?.[0]?.value===false)?'关闭设备':(args.enabled===true||args.params?.[0]?.value===true)?'打开设备':v.tool||args.method||'操作设备'),result,at:v.at||v.timestamp};if(Object.entries(filters).every(([k,q])=>k==='device_id'?row.device_id===q:String(row[k]||'').includes(q)))records.push(row)}records.sort((a,b)=>(b.at||'').localeCompare(a.at||''));const offset=b.offset||0;return{records:records.slice(offset,offset+limit),next_offset:offset+limit,has_more:records.length>offset+limit}}
 eventRows(b={},archiveKeys){const prefix=b.prefix||'events/',upper=prefix.slice(0,-1)+String.fromCodePoint(prefix.codePointAt(prefix.length-1)+1),args=[b.cursor||0,prefix,upper],where=['seq>?','k>=?','k<?'];if(archiveKeys){where.push(archiveKeys.length?'k IN ('+archiveKeys.map(()=>'?').join(',')+')':'0');args.push(...archiveKeys)}if(b.from){where.push("COALESCE(json_extract(json,'$.value.timestamp'),json_extract(json,'$.value.at'))>=?");args.push(b.from)}if(b.to){where.push("COALESCE(json_extract(json,'$.value.timestamp'),json_extract(json,'$.value.at'))<=?");args.push(b.to)}if(b.query){where.push('instr(json,?)>0');args.push(b.query)}const limit=Math.max(1,Math.min(Math.floor(Number(b.limit)||40),b._archive_evidence===true?6:100)),rows=this.s.statement('SELECT seq,json FROM ops WHERE '+where.join(' AND ')+' ORDER BY seq LIMIT ?').all(...args,limit+1),selected=rows.slice(0,limit);return{records:selected.map(r=>{const event=JSON.parse(r.json);return b._archive_evidence===true?archiveEventExcerpt(event,key=>this.s.value(key)):event}),cursor:selected.at(-1)?.seq||b.cursor||0,has_more:rows.length>limit,...(b._archive_evidence===true?{view:'evidence_excerpt'}:{})}}

 localRecent(b){const selected=b.device||'all',limit=Math.min(b.limit||40,100),offset=b.offset||0,from=b.from||new Date(Date.now()-3600000).toISOString(),to=b.to||now(),rows=['events/','dialogue/','operations/'].flatMap(prefix=>this.s.records(prefix,{source:selected,from,to,limit:Math.min(1000,offset+limit+1)})).map(o=>({key:o.key,source_device_id:o.value.input_device||o.value.input_device_id||o.value.camera||o.node,owner_node_id:o.node,time:o.value.timestamp||o.value.at||'',record:o.value})).sort((a,b)=>b.time.localeCompare(a.time));return{records:rows.slice(offset,offset+limit),next_offset:offset+limit,has_more:rows.length>offset+limit,from,to,queried_node:this.n.id}}

 entityFilters(b){
  const entities=Array.isArray(b.entities)?b.entities.slice(0,8).map(({kind,id,role})=>{
   const aliases=kind==='object'&&id?this.n.timeline.sceneKnowledge.objectIdentity(id).aliases:[];
   return {kind,id,role,_aliases:aliases};
  }):[];
  return {...b,entities};
 }
 async queryEvents(b={},archiveKeys){const args={...this.entityFilters(b),from:b.from||(archiveKeys?undefined:new Date(Date.now()-86400000).toISOString()),limit:Math.min(100,b.limit||30)},local=this.s.eventDb.query(args,archiveKeys);if(archiveKeys)return {...local,scope:'仅本批事件和本轮入选的历史观察'};if(b.local_only)return local;
 const records=new Map(local.records.map(e=>[e.event_id,e])),sources=[{node:this.n.id,ok:true,index_ready:local.index_ready,has_more:local.has_more}];await Promise.allSettled(this.mesh.live().slice(0,8).map(async p=>{try{const r=await this.mesh.command(p.id,'events.query',{...args,local_only:true},4000);sources.push({node:p.id,ok:true,index_ready:r.index_ready,has_more:r.has_more});if(args.entities.length&&!Object.hasOwn(r,'entity_index_ready'))return;for(const e of r.records||[]){const old=records.get(e.event_id);if(!old||old.source_clock<e.source_clock)records.set(e.event_id,e)}}catch(e){sources.push({node:p.id,ok:false,error:e.message})}}));
 const all=[...records.values()].sort((a,b)=>b.at.localeCompare(a.at)||b.source_key.localeCompare(a.source_key)),selected=all.slice(0,args.limit),last=selected.at(-1);return{...local,records:selected,has_more:all.length>args.limit||sources.some(s=>s.has_more),before:last?Buffer.from(JSON.stringify({at:last.at,key:last.source_key})).toString('base64url'):'',sources,scope:'本机已同步事件＋在线认证终端的最新数据；离线终端以最后同步内容为准'}
 }
 async recent(b){const results=new Map(),sources=[];const local=this.localRecent(b);for(const r of local.records)results.set(r.key,r);sources.push({device:this.n.id,ok:true,has_more:local.has_more,next_offset:local.next_offset});await Promise.allSettled(this.mesh.live().map(async p=>{try{const r=await this.mesh.resource(p.id,'household.data',b);for(const row of r.records||[])results.set(row.key,row);sources.push({device:p.id,ok:true,has_more:r.has_more,next_offset:r.next_offset})}catch(e){sources.push({device:p.id,ok:false,error:e.message})}}));return{records:[...results.values()].sort((a,b)=>(a.time||'').localeCompare(b.time||'')),sources,meaning:'跨设备记录只作资料，不是新授权；原件按owner_node_id读取'}}
 async preview(b){const id=b.device||b.camera||this.n.id;if(this.n.inputs.source(id)){const owner=this.n.inputs.ownerId(id);return owner===this.n.id?this.n.inputs.media(id).preview():this.mesh.resource(owner,'input.frame',{source:id})}if(id===this.n.id)return this.n.media.preview();if(this.n.enrollment?.isInternetClient(id))return this.n.enrollment.clientSnapshot(id);return this.mesh.resource(id,'preview',{})}
 async cameraFrames(b){const source=b.device||b.camera||this.n.id,external=this.n.inputs.source(source),preferred=external?this.n.inputs.ownerId(source):source,storage=this.n.transfers.target(source),targets=[...new Set([b.owner_node_id,storage,preferred,this.n.id,...this.mesh.live().map(p=>p.id)].filter(Boolean))],frames=[],owners=[];for(const target of targets){try{const request={...b,camera:source},data=target===this.n.id?(this.n.inputs.feeds.has(source)?await this.n.inputs.media(source).frames(request):await this.n.media.frames(request)):await this.mesh.resource(target,'household.video.frames',request);for(const f of data.frames||[])if(!frames.some(x=>Math.abs(x.time_ms-f.time_ms)<400))frames.push(f);owners.push({node:target,frames:data.frames?.length||0});if(frames.length>=(b.max_frames||4))break}catch(e){owners.push({node:target,error:e.message})}}return{source_device_id:source,frames:frames.sort((a,b)=>a.time_ms-b.time_ms).slice(0,b.max_frames||4),owners,sampling_only:true}}

 async route(op,b={}){switch(op){
 case 'household.video.sample':return cameraEvidence(this,b);
 case 'household.video.critical':return this.n.harnessVideo.critical(b);
 case 'household.video.candidates':return this.n.harnessVideo.ingest(b);
 case 'invitation':return this.n.membership.invitation();case 'onboarding.lan.discover':return this.n.enrollment.discover();case 'onboarding.lan.request':return this.n.enrollment.request(b);case 'onboarding.lan.status':return this.n.enrollment.outgoing()||{};case 'onboarding.lan.poll':return this.n.enrollment.poll();case 'enrollment.decide':return this.n.enrollment.decide(b);case 'enrollment.decide.forward':return this.n.enrollment.decide(b,true);case 'onboarding.finish':return this.n.finishOnboarding(b);case 'onboarding.home':{if(!['models','home'].includes(this.n.private.setupStep))throw Error('当前不在新家庭引导中');this.n.private.setupStep='home';writeFileSync(path.join(this.n.root,'private.json'),JSON.stringify(this.n.private));return{saved:true}}case 'onboarding.complete':this.n.private.setupStep='done';writeFileSync(path.join(this.n.root,'private.json'),JSON.stringify(this.n.private));return{saved:true};case 'terminal.remove.preview':return this.n.membership.preview(b);case 'terminal.remove':return this.n.membership.remove(b);case 'terminal.removed':return this.n.membership.accept(b);case 'household.reset':return this.n.resetHousehold(b.mode);case 'terminal.rename':{const id=validId(b.device||this.n.id),name=String(b.name||'').trim();if(!name||name.length>40||/[\x00-\x1f]/.test(name))throw Error('终端名须为1至40个可显示字符');if(id!==this.n.id&&!this.mesh.members.has(id))throw Error('终端不属于本家庭');this.s.put('terminal-labels/'+id,{device_id:id,name,updated_at:now()});this.sourceLabelsAt=0;return{saved:true,device:id,name}}
 case 'terminal.capture':{const id=validId(b.device||this.n.id);if(this.n.enrollment?.isInternetClient(id))return this.n.enrollment.captureClient(id,b);if(id!==this.n.id&&!this.mesh.members.has(id))throw Error('终端不属于本家庭');const terminal=this.terminals().find(t=>t.id===id),old={audio:!!terminal?.resources?.microphone_active,video:!!terminal?.resources?.capture?.running||!!terminal?.resources?.capture?.camera||!!terminal?.resources?.recording,...terminal?.resources?.capture_desired,...this.s.value('config/terminal_capture',{}).nodes?.[id]};const desired={...old};for(const key of ['audio','video','sound'])if(key in b){if(typeof b[key]!=='boolean')throw Error('终端开关必须为布尔值');desired[key]=b[key]}if('facing'in b){if(id===this.n.id||!terminal?.resources?.camera_facings?.includes(b.facing))throw Error('此终端不支持所选摄像头');desired.facing=b.facing}this.s.configure('terminal_capture',{nodes:{[id]:desired}},{patch:true});if('video'in b)this.s.configure('video',{cameras:{[id]:{enabled:b.video}}},{patch:true});if(id!==this.n.id){const peer=this.mesh.live().find(p=>p.id===id);if(peer)return this.mesh.command(id,'terminal.capture',{...b,device:id});return{queued:true,device:id,desired}}if(b.sound===false)this.n.output?.stop();if('sound'in b&&!('audio'in b)&&!('video'in b)){this.n.emit({type:'terminal_capture_changed',device:id,desired});return{requested:true,device:id,desired}}this.s.configure('desktop_capture',{nodes:{[id]:desired}},{patch:true});this.n.capture.override=null;await this.n.capture.reconcile();this.n.emit({type:'changed',key:'config/terminal_capture'});return{requested:true,device:id,desired,background:true}}
 case 'model.trace.list':return b.device&&b.device!==this.n.id?this.mesh.resource(b.device,'model.trace.list',b):this.n.modelTraces.list(b);
 case 'model.trace.read':return b.device&&b.device!==this.n.id?this.mesh.resource(b.device,'model.trace.read',b):this.n.modelTraces.read(b);
 case 'task.media.open':return this.n.agent.media.open(b.media_id);
 case 'usage.stats':return this.s.usage.query(b);
 case 'relations.entities':{
  if(b.kind==='terminal')return{entities:this.terminals().filter(t=>!t.external&&t.name?.includes(String(b.query||'').slice(0,100))).slice(0,12)};
  const result=await this.n.knowledge.lookup({kind:b.kind,query:b.query,limit:12});
  return {entities:(result.entities||[]).filter(t=>b.kind!=='device'||t.source!=='mesh-terminal')};
 }
 case 'relations.list':{
  const page=this.s.eventDb.relations.list(this.entityFilters(b));
  const objects=this.n.timeline.sceneKnowledge,groups=objects.objectMergeGroups();
  const hidden=objects.deletedObjectRoots(groups);
  const resolve=e=>{if(e.kind!=='object')return e;if(hidden.has(objects.objectRoot(/^[a-f0-9]{24}$/.test(e.id)?'track:'+e.id:e.id,groups)))return null;const identity=objects.objectIdentity(e.id,groups);return {...e,id:identity.id,name:objects.objectEdits(identity).name||e.name}};
  return {...page,relations:page.relations.map(r=>({...r,from:resolve(r.from),to:resolve(r.to)})).filter(r=>r.from&&r.to)};
 }
 case 'relations.core':{
  const filter=this.entityFilters({entities:[{kind:b.kind,id:b.id}]}).entities[0];
  return this.s.eventDb.relations.core(filter.kind,filter.id,filter._aliases);
 }
 case 'relations.get':return this.s.eventDb.relations.get(b.id);
 case 'relations.save':{const row=this.s.eventDb.relations.plan(b);this.s.eventDb.relations.apply([row]);return row}
 case 'relations.delete':return this.s.eventDb.relations.remove(b.id);
 case 'state':{const value=this.n.state(b.view);if(!b.view||b.view==='总览')value.dashboard_layout=this.dashboardLayout();return value}case 'dashboard.snapshot':return{...await this.devices(false,true),rooms:this.rooms(),dashboard_layout:this.dashboardLayout()};case 'dashboard.layout.save':return this.saveDashboardLayout(b);case 'mesh.devices':return{devices:this.terminals()};case 'devices':return this.devices(b.refresh);case 'device.presentation.adapt':return this.devicePresentations.adapt(b);case 'ha':return this.ha(b);case 'miio':return this.miio(b);
 case 'rooms.list':return{rooms:this.rooms(),assignments:this.s.prefix('room-assignments/',2000),current_room_id:this.roomId(this.n.id),terminals:this.terminals()};
 case 'rooms.save':{const id=b.id||randomUUID();validId(id);const name=b.name?.trim();if(!name||name.length>40)throw Error('房间名称需1–40字');const old=this.s.value('rooms/'+id);if(old?.origin==='xiaomi')this.s.put('room-labels/'+id,{name});else this.s.put('rooms/'+id,{id,name,origin:'local'});return this.route('rooms.list')}
 case 'rooms.assign':{if(!b.target||b.target.includes('/')||b.target.length>150)throw Error('设备ID无效');if(b.room_id&&!this.rooms().some(r=>r.id===b.room_id))throw Error('房间不存在');const previous=this.roomId(b.target);this.s.put('room-assignments/'+b.target,{room_id:b.room_id||'',automatic:false});if(previous!==(b.room_id||''))this.n.record('terminal_room_changed',{target:b.target,from_room_id:previous,room_id:b.room_id||'',source:String(b.source||'api').slice(0,40)});return{saved:true}}
 case 'rooms.delete':{validId(b.id);if(b.move_to&&!this.rooms().some(r=>r.id===b.move_to)||b.move_to===b.id)throw Error('目标房间无效');for(const[k,v]of Object.entries(this.s.prefix('room-assignments/')))if(this.canonicalRoom(v.room_id)===b.id)this.s.put(k,{...v,room_id:b.move_to||''});this.s.put('rooms/'+b.id,null,{deleted:true});this.s.put('room-hidden/'+b.id,{hidden:true});return this.route('rooms.list')}
 case 'rooms.sync':{if(this.n.xiaomi.configured())return this.n.xiaomi.refreshRooms();const peer=this.mesh.live().find(p=>p.resources?.miio);if(!peer)throw Error('没有在线米家授权终端');return this.mesh.command(peer.id,op,b)}
 case 'household.region.initialize':{
  const existing=this.s.value('config/household',{}).weather_location;
  if(existing?.name)return{location:existing};
  const response=await fetch(meshRules.publicIPRegionEndpoint(),{signal:AbortSignal.timeout(4500),redirect:'error'});
  const location=response.ok?meshRules.publicIPRegion(await response.json()):null;
  if(!location)return{};
  const latest=this.s.value('config/household',{}).weather_location;
  if(latest?.name)return{location:latest};
  this.s.configure('household',{weather_location:location},{patch:true});
  return {location};
 }
 case 'config.read':return{key:b.key,value:this.s.value('config/'+b.key,{}),clock:this.s.op('config/'+b.key)?.clock||''};case 'configure':if(b.key==='dashboard_layout')throw Error('排布请保存至当前终端');if(b.key==='night_mode'){for(const c of Object.values(b.value?.nodes||{}))night.validate(c)}return this.s.configure(b.key,b.value,b);
 case 'put':{if(typeof b.key!=='string'||/^(?:private|secrets|vault)\//.test(b.key))throw Error('记录类型不可写');return b.key.startsWith('wiki/')?this.n.wikiWrites.submit({kind:'mutation',key:b.key,value:b.value,options:b,expected:this.s.op(b.key)?.clock||''}):this.s.put(b.key,b.value,b)}
 case 'wiki.index':case 'wiki.check':case 'wiki.maintain':{
  const leader=this.mesh.joined?this.mesh.leader:this.n.id;
  if(leader!==this.n.id){
   if(!b.local_only&&this.mesh.live().some(peer=>peer.id===leader&&peer.resources?.wiki_api===1))
    return this.mesh.command(leader,op,{...b,local_only:true});
   if(op==='wiki.maintain')throw Error('请等待支持 Wiki 的家庭主设备上线');
  }
  if(op==='wiki.index')return this.n.wiki.index(b.subject);
  if(op==='wiki.check')return this.n.wiki.check(b.argv,b.subject);
  const edit=()=>{
   if(this.mesh.joined&&this.mesh.leader!==this.n.id)throw Error('家庭主设备已切换');
   return this.n.wiki.maintain(b.argv,b.subject);
  };
  return this.mesh.joined?this.mesh.withLease('wiki-git-write',edit):edit();
 }
 case 'wiki.git.command':if(!this.n.wikiGit.enabled())throw Error('Wiki Git 未启用');return this.n.wikiGit.inspect(b.argv);case 'wiki.git.resolve':if(!this.n.wikiGit.enabled())throw Error('Wiki Git 未启用');return this.n.wikiGit.resolve(b);case 'file.list':return this.s.fileList(b.prefix||'',!!b.include_raw,{limit:Math.min(5000,b.limit||1000),after:b.after||''});case 'file.read':return{...this.s.fileRead(b.path,b),source_node_id:this.n.id,syncing:this.mesh.live().some(p=>p.syncing)};case 'file.write':return this.n.wikiWrites.write(b);
 case 'member.observed.manage':validId(b.memberId);if(b.target)validId(b.target);return manageObservedMember(this.n,b.memberId,b);
 case 'member.create':{const id=b.memberId||randomUUID();validId(id);const name=b.name?.trim();if(!name||name.length>80)throw Error('请填写成员称呼');const old=this.s.value('people/'+id+'/profile');if(['merged','removed'].includes(old?.status))throw Error('档案已移除或合并');if(b.promote===true&&old?.status!=='observed')throw Error('请选择陌生档案');const member={...old,id,name,kind:old?.kind||b.kind||'person',details:b.details||'',...(b.promote===true?{status:'family'}:{})};this.s.put('people/'+id+'/profile',member);return{member}}
 case 'member.assets.summary':return this.memberSummary();case 'member.assets.list':return this.memberAssets(b.memberId);case 'member.assets.get':return this.assetRead(b);case 'member.assets.thumbnail':return this.assetRead(b,true);
 case 'member.thumbnail':{const meta=this.s.value('people/'+b.memberId+'/appearance');if(!meta)throw Error('尚未录入形象');return this.assetRead({...b,id:meta.media_id||meta.id,kind:'media'},true)}
 case 'member.assets.update':return this.memberUpdate(b);case 'member.assets.play':{const asset=await this.assetRead(b);this.n.emit({type:'play_asset',asset_type:asset.type,data:asset.data});return{playing:true}}case 'member.assets.stop':this.n.emit({type:'stop_audio'});return{stopped:true};
 case 'member.enroll.voice':case 'member.enroll.media':{if(op==='member.enroll.media'&&b.photo!==undefined){this.member(b.memberId);return this.n.media.enroll(op,{...b,video:false})}const target=b.device||this.n.id;if(this.n.inputs.source(target)){const owner=this.n.inputs.ownerId(target);return owner===this.n.id?this.n.inputs.media(target).enroll(op,b):this.mesh.command(owner,op,b)}if(target!==this.n.id)return this.mesh.command(target,op,b);this.member(b.memberId);return this.n.media.enroll(op,b)}
 case 'records.errors.reset':return this.s.resetErrorUnread();case 'records.errors.detail':return this.s.errorDetail(b.key);case 'records.errors.unread':return this.s.errorUnread(b.mark_read===true);case 'records.errors':return this.s.errorQuery(b);case 'records.operations':return this.operationRecords(b);case 'scene.baseline.recalibrate':return this.n.timeline.sceneKnowledge.manualRecalibrate(b.camera);case 'scene.map':return this.s.value('scene/household',{});case 'scene.baseline.frame':{const camera=String(b.camera||this.n.id),owner=this.n.inputs.source(camera)?this.n.inputs.ownerId(camera):camera;if(owner!==this.n.id){if(b._local_only)throw Error('基准来源与当前终端不符');return this.mesh.resource(owner,'scene.baseline.frame',{camera,before_at_ms:b.before_at_ms,_local_only:true},b.timeout_ms===2500?2500:undefined);}return savedBaseline(this.n.root,camera,b.before_at_ms);}case 'scene.baseline':return this.n.timeline.sceneKnowledge.summary(String(b.camera||this.n.id));case 'life.object.merge':return this.n.timeline.sceneKnowledge.mergeObjects(b.ids??[b.a,b.b]);case 'life.object.edit':return this.n.timeline.sceneKnowledge.editObject(b);case 'life.object.delete':return this.n.timeline.sceneKnowledge.deleteObject(b.id);case 'life.object.profile':return this.n.timeline.sceneKnowledge.objectProfile(b.id);case 'life.object.event.photo':return this.n.timeline.sceneKnowledge.objectEventPhoto(b);case 'life.object.photo.original':return this.n.timeline.sceneKnowledge.objectPhotoOriginal(b.id,b.photo_id);case 'life.object.detail':return b.summary===true?this.n.timeline.sceneKnowledge.objectSummary(b.id,b.gallery===true):this.n.timeline.sceneKnowledge.objectDetail(b.id);case 'records.profile':return b.kind==='object'&&String(b.id).startsWith('scene/object/')?this.n.timeline.sceneKnowledge.objectProfile(b.id):this.n.knowledge.read(b);case 'records.evidence':return this.n.knowledge.evidence(b.keys,b.member);case 'life.object.list':return this.n.timeline.sceneKnowledge.objectList(b);case 'life.object.references':{const name=String(b.query||'').trim().slice(0,100);if(!name)throw Error('请输入物体名称');return {references:this.n.timeline.sceneKnowledge.references(name,this.terminals().map(t=>t.id)).map(({jpeg,...ref})=>b.include_images===true?{...ref,jpeg}:ref)}}case 'life.find':return this.n.timeline.find(b);case 'life.care':return this.n.timeline.care(b);case 'life.care.pending':return {question:this.n.timeline.routineCare.pending(b.member_id)};case 'life.care.answer':return this.n.timeline.routineCare.answer(b.member_id,b.response,{question:b.question_id});case 'life.evidence':return this.n.timeline.evidence(b);case 'life.detail':return this.n.timeline.detail(b);case 'audio.review':return this.n.reviewAudio(b);case 'life.screen.suggest':return this.n.timeline.screenSuggestion(b.camera);case 'events.lifecycle':return b.observation_key?videoObservationEvents(this.s,b.observation_key):readVideoEvent(this.s,b);case 'events.activities.close_open':{if(b.confirm!==true)throw Error('请确认结束所有未关闭的生活事件');return closeOpenHouseholdEvents(this.s)}case 'events.activities':return this.s.eventDb.activities(this.entityFilters(b));case 'events.query':return this.queryEvents(b);case 'events.read':return this.eventRows(b);
 case 'member.appearance.supplement':return this.n.personAppearance.assets(b);
 case 'records.categories':return this.n.knowledge.categories();
 case 'records.life':{
  const offset=Math.max(0,Math.trunc(Number(b.offset)||0)),limit=Math.min(100,Math.max(1,Math.trunc(Number(b.limit)||30)));
  const importance=String(b.importance||'');
  const rating="CASE WHEN json_extract(json,'$.value.importance') IN ('low','normal','high') THEN json_extract(json,'$.value.importance') ELSE 'unrated' END";
  const filter=importance?' AND ('+rating+')=?':'';
  const rows=this.s.statement("SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>='life-events/' AND k<'life-events0'"+filter+" ORDER BY clock DESC,k DESC LIMIT ? OFFSET ?")
   .all(...(importance?[importance]:[]),limit+1,offset);
  const records=rows.slice(0,limit).map(row=>JSON.parse(row.json).value);
  return {records,has_more:rows.length>limit,next_offset:offset+records.length};
 }

 case 'records.publish':{if(!b.title||!b.summary||!b.sources?.length||b.sources.some(k=>!this.s.op(k)))throw Error('生活事件需要可核对的来源');const id=b.id||randomUUID(),record={...b,id,at:b.at||now()};this.s.put('life-events/'+id,record);return{saved:true,id}}
 case 'household.recent':return this.recent(b);case 'household.data':return this.localRecent(b);case 'household.video.frames':return this.n.inputs.source(b.camera)&&this.n.inputs.feeds.has(b.camera)?this.n.inputs.media(b.camera).frames(b):this.n.media.frames(b);case 'household.video':{const data=await this.cameraFrames(b);return{source_device_id:b.device||this.n.id,frames:data.frames,observation:await this.n.models.describe(data.frames,b.question||'描述画面变化'),sampling_only:true}}
 case 'camera.preview':case 'camera.snapshot':return this.preview(b);case 'monitor.records':{
  const limit=Math.min(100,Math.max(1,b.limit||20)),records=[];
  let before=b.before||'',has_more=false;
  for(let batch=0;batch<8;batch++){
   const rows=this.s.monitorQuery({camera:b.camera,before,from:b.from,to:b.to,query:b.query,limit:limit+1});
   has_more=rows.length===limit+1;
   for(const row of rows){
    before=row.clock;
    if(row.value.kind==='video_observation'&&isUnchangedObservation(row.value.analysis))continue;
    records.push({...row.value,event_key:row.key,owner_node_id:row.node,clock:row.clock});
    if(records.length===limit)return {records,before,has_more:has_more||row!==rows.at(-1)};
   }
   if(!has_more)break;
  }
  return {records,before,has_more};
 }

 case 'monitor.frame':{const event=this.s.value(b.event_key);if(!event)throw Error('分析记录不存在');const owner=b.owner_node_id||this.s.op(b.event_key).node;if(owner!==this.n.id)return this.mesh.resource(owner,'monitor.frame',b);return this.n.media.observationFrame(event,b.index||0)}
 case 'assist.list':return this.n.assist.list();
 case 'assist.finish':return this.n.assist.finish(b);
 case 'assist.gesture.answer':return this.n.assist.answer(b);
 case 'assist.gesture.disable':return this.n.assist.disableGesture(b);
 case 'monitor.tasks':return{rules:monitorRules(this.s),attention:this.s.prefix('config/attention/'),video:this.s.value('config/video',{}),sources:this.terminals(),now:Date.now()};case 'schedule.history':return{records:this.s.scheduleIndex.history(b.id)};case 'schedule.list':return this.n.scheduled.list(b);case 'schedule.save':return this.n.scheduled.save(b);case 'schedule.finish':return this.n.scheduled.finish(b);case 'schedule.cancel':return this.n.scheduled.cancel(b);case 'schedule.deliver':return this.n.scheduled.deliver(b);case 'rules.list':return{rules:monitorRules(this.s)};
 case 'rules.save':{const rule=b.rule||b,id=rule.id||randomUUID();validId(id);if(rule.stillness!=null)rule.stillness=stillnessPolicy(rule.stillness);if(rule.action?.type==='play_audio'){if(typeof rule.action.intro!=='string'||!rule.action.intro.trim())throw Error('规则播放原声需要介绍');this.n.timeline.evidence({event_key:rule.action.event_key});}const key=rulePath(id,!!rule.stillness),other=rulePath(id,!rule.stillness);if(this.s.value(other))this.s.put(other,null,{deleted:true});this.s.put(key,{...rule,id});return{saved:true,id}}case 'rules.delete':validId(b.id);for(const still of [false,true]){const key=rulePath(b.id,still);if(this.s.value(key))this.s.put(key,null,{deleted:true})}return{deleted:true};
 case 'attention':{const id=b.attentionId||b.id||randomUUID();validId(id);const minutes=Number(b.durationMinutes??10),sensitivity=Number(b.sensitivityMultiplier??1/Number(b.thresholdScale??.5)),camera=b.camera||this.n.id;if(minutes<1||minutes>120||!Number.isFinite(sensitivity)||sensitivity<1||sensitivity>10||!b.text||b.text.length>2000)throw Error('关注任务最多120分钟，画面敏感度倍率须为 1–10');if(!this.terminals().some(t=>t.id===camera))throw Error('机位不存在');const targets=new Set(Object.values(this.s.prefix('config/attention/')).filter(a=>a.enabled!==false&&a.expiresAt>Date.now()).map(a=>a.camera));targets.add(camera);if(targets.size>2)throw Error('同时最多关注2个机位');const configuration={camera,text:b.text,object_name:typeof b.object_name==='string'?b.object_name.trim().slice(0,100):'',triggerMode:"threshold_only",sensitivityMultiplier:sensitivity,thresholdScale:1/sensitivity,expiresAt:Date.now()+minutes*60000,enabled:true};this.s.put('config/attention/'+id,configuration);return{id,configuration}}case 'attention.stop':{const id=b.attentionId||b.id;validId(id);const key='config/attention/'+id,old=this.s.value(key);if(old)this.s.put(key,{...old,enabled:false,expiresAt:Date.now()});return{stopped:true}}

 case 'incident.ack':{if(typeof b.id!=='string'||!b.id.startsWith('incidents/')||b.id.length>300)throw Error('异常记录ID无效');const old=this.s.value(b.id);if(!old)throw Error('异常记录不存在');this.s.put(b.id,{...old,active:false,closed_at:Date.now(),response:b.response});this.n.emit({type:'alert',persistent:true,source:'incident:'+b.id,text:''});return{acknowledged:true}}

 case 'microphone.start':return this.route('terminal.capture',{device:this.n.id,audio:true});case 'microphone.stop':return this.route('terminal.capture',{device:this.n.id,audio:false});case 'voice.test':this.n.media.voiceTestUntil=b.enabled?Date.now()+Math.min(300,b.seconds||300)*1000:0;if(b.enabled)await this.n.capture.temporary({audio:true,seconds:Math.min(300,b.seconds||300)});else{this.n.capture.override=null;await this.n.capture.reconcile();}return{until:this.n.media.voiceTestUntil};
 case 'recordings.list':case 'recordings.open':case 'recordings.protect':{
  let target=b.owner_node_id||b.device||this.n.id;
  if(op==='recordings.list'&&!b.local_only&&!b.camera){
   const source=b.device||this.n.id,preferred=this.n.inputs.source(source)?this.n.inputs.ownerId(source):source;
   const targets=[...new Set([this.n.transfers.target(source),preferred,this.n.id,...this.mesh.live().map(p=>p.id)].filter(Boolean))],segments=new Map(),sources=[];
   await Promise.all(targets.map(async owner=>{try{
    const request={...b,device:owner,camera:source,local_only:true};
    const reply=owner===this.n.id?this.n.media.route(op,request):await this.mesh.command(owner,op,request);
    for(const row of reply.segments||[])if(row.device===source)segments.set((row.owner_node_id||owner)+':'+row.file,{...row,owner_node_id:row.owner_node_id||owner});
    sources.push({node:owner,ok:true});
   }catch(e){sources.push({node:owner,error:e.message})}}));
   const rows=[...segments.values()].sort((a,b)=>b.started_ms-a.started_ms).slice(0,Math.min(50000,Math.max(1,b.limit||200)));
   return{source_device_id:source,segments:rows,federated:true,sources,bytes:rows.reduce((n,r)=>n+r.bytes,0),storage_gb:this.s.value('config/video',{}).storageGB??10,retention_days:this.s.value('config/video',{}).retentionDays??7};
  }
  if(!b.owner_node_id&&this.n.inputs.source(target))target=this.n.transfers.target(target)||this.n.inputs.ownerId(target);
  if(target!==this.n.id){if(op==='recordings.open'){this.mesh.peer(target);if(!/^[A-Za-z0-9_.-]+\.(mp4|webm|mov)$/.test(b.file))throw Error('录像文件名无效');return{url:'/ui/remote-recording?'+new URLSearchParams({device:target,file:b.file})}}return this.mesh.command(target,op,{...b,device:target})}
  return this.n.media.route(op,b)
 }

 case 'models.local.list':return this.n.localModels.list();case 'models.local.install':return this.n.localModels.request(b,true);case 'models.local.activate':return this.n.localModels.request(b,false);case 'models.local.release':return this.n.localModels.release(b.id);
 case 'models.list':case 'models.activate':case 'models.remove':case 'speech.load':case 'speech.unload':return this.n.models.route(op,b);
 case 'speak':return this.n.speech(b);case 'speech.status':return this.n.speechStatus(b);case 'speech.cancel':this.n.emit({type:'stop_audio'});return{cancelled:true};case 'speech.cue':this.n.emit({type:'cue'});return{played:this.n.soundEnabled()};
 case 'agent':{
  let speaker=b.speaker;
  if(b.member_id){
   validId(b.member_id);
   const person=this.s.value('people/'+b.member_id+'/profile');
   if(!person||person.kind==='pet'||['observed','merged','removed'].includes(person.status))throw Error('所选成员已不存在或不能作为发言身份');
   speaker={name:person.name,member_id:b.member_id,identity_basis:'text_selection'};
  }
  return this.n.agent.run({...b,speaker,text_input:true});
 }case 'archive':return this.n.agent.archive({maxBatches:b.maxBatches});case 'search':return this.n.search(b);case 'web.read':return this.n.webRead(b);
 case 'update.status':return{state:'current',installed_version:this.n.publisher.active?.version||0,ready:false,desktop:true};case 'update.check':return this.n.publisher.checkPeers(true);case 'update.install':throw Error('电脑节点请从发布中心更新；此操作只适用于安卓终端');
 case 'xiaomi.share':return this.n.xiaomi.enableSharing();case 'xiaomi.login':return this.n.xiaomi.openLogin(b.region);case 'xiaomi.logout':return this.n.xiaomi.logout();case 'xiaomi.status':return this.n.xiaomi.status();case 'xiaomi.refresh':{if(this.n.xiaomi.configured())return this.n.xiaomi.refresh();const peer=this.n.xiaomi.sharedProvider();if(!peer)throw Error('家庭中没有在线米家账号授权');await this.mesh.command(peer.id,'xiaomi.refresh',{},60000);this.inventoryAt=0;await this.devices(true);this.n.emit({type:'device_state_changed'});return this.n.xiaomi.status()};case 'xiaomi.check':case 'xiaomi.connect':return this.n.xiaomi.connect();case 'miio.add':return this.n.xiaomi.addLan(b);
 case 'xiaomi.cameras':{
  const configured=new Map(this.n.inputs.sources().filter(s=>s.xiaomiDid).map(s=>[s.xiaomiDid,s]));
  return {can_ingest:this.n.inputs.xiaomiCamera.available(),cameras:this.n.xiaomi.list().filter(d=>/\.(camera|cateye)\./.test(d.model||'')).map(d=>{
   const source=configured.get(String(d.did));
   return {id:String(d.did),name:d.name,room:this.room(d.did,d.room),enabled:!!source&&source.enabled!==false};
  })};
 }
 case 'xiaomi.camera.set':{
  const did=String(b.device||'');
  if(!/^[A-Za-z0-9_-]{1,66}$/.test(did)||typeof b.enabled!=='boolean')throw Error('无效的摄像头设置');
  const camera=this.n.xiaomi.list().find(d=>String(d.did)===did&&/\.(camera|cateye)\./.test(d.model||''));
  if(!camera)throw Error('当前米家账号没有此摄像头');
  const current=this.s.value('config/inputs',{}),sources=[...(current.sources||[])];
  const index=sources.findIndex(s=>s.xiaomiDid===did);
  if(index>=0)sources[index]={...sources[index],enabled:b.enabled};
  else if(b.enabled)sources.push({id:'xiaomi-camera-'+did,xiaomiDid:did,name:camera.name,room:this.room(did,camera.room),enabled:true,analyse:true,transcribe:false});
  this.s.configure('inputs',{...current,sources},{});
  this.n.emit({type:'changed',key:'config/inputs'});
  return {enabled:b.enabled};
 }
 case 'inputs.list':return{sources:this.n.inputs.status()};case 'system.stop':return this.n.stop();case 'system.start':return this.n.start({join:this.n.autoJoin??true});
 default:throw Error('暂未实现的节点接口：'+op)
 }}
}
