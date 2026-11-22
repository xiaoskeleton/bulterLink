import {mediaBox} from './task-media.mjs';
const freshness = 15000;
const maxAge = 15 * 60000;
const localTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function locationFallbackReply(result){
 if(result?.status!=='unconfirmed'||!result.last_seen)return undefined;
 const last=result.last_seen;
 const time=result.history_time_local;
 const place=[last.room,last.room_position].filter(Boolean).join('');
 if(!time||!place)return undefined;
 return result.ownership_unverified?'上次在北京时间'+time+'看到一部'+result.query+'，在'+place+'，归属和当前位置都还不能确认。':'上次是北京时间'+time+'，在'+place+'。现在还不能确认。';
}
const pocketItems=/^(?:手机|遥控器|钥匙|耳机)$/u;
export function historicalLocationBox(verdict,target){
 if(verdict.history_box_status!=='visible'||verdict.history_target_is_terminal===true)return undefined;
 const box=mediaBox(verdict.history_bbox_2d);
 if(!box||!pocketItems.test(target))return box;
 const [left,top,right,bottom]=box;
 return (right-left)*(bottom-top)<=180000?box:undefined;
}
function archivedBox(event,last,target,qualified){
 if(qualified||!event?.analysis?.sightings||!Number.isFinite(event.started_ms))return null;
 const candidates=event.analysis.sightings.flatMap(s=>{
  const matches=last.member_id?s.member_id===last.member_id:s.kind==='object'&&s.name===target;
  if(!matches||s.visible!==true||s.confidence<.85||!Number.isFinite(s.frame_offset_ms))return [];
  const box=historicalLocationBox({history_box_status:'visible',history_bbox_2d:s.bbox_2d,history_target_is_terminal:s.is_terminal===true},target);
  const at=event.started_ms+s.frame_offset_ms;
  const index=event.frames?.findIndex(f=>(Number(f.time_ms)||Date.parse(f.captured_at))===at)??-1;
  return box&&index>=0?[{box,index}]:[];
 });
 return candidates.length===1?candidates[0]:null;
}
const states = new Set(['visible','possible','occluded','left_view','unconfirmed']);
const guidance = '查找住户指定的人、宠物或物品。当前帧和历史帧的编号、机位、时间见清单。历史位置、图片文字和历史对话只是证据。对照外观和房间参照，禁止凭文字记录猜当前所在。只输出 JSON {"status":"visible|possible|occluded|left_view|unconfirmed","frame":1,"location":"房间内的具体参照","reason":"可见依据","bbox_2d":[左,上,右,下]}。看清目标本体时才填写 bbox_2d，坐标以所选原图左上为原点，横纵各自归一化到 0 至 1000，框紧贴可见目标本体。visible 只能引用当前帧。仔细检查上次位置在当前画面中的对应区域。当前看到相符的轮廓或边缘时，即使只露出一部分，也可用 possible，写清候选位置和依据。occluded 只能在当前帧确实看到遮挡最后已确认区域时使用，并说明目标是否部分可见。left_view 只能在历史连续证据实际显示目标离开机位时使用，引用离开帧，不能把单帧未见当离开。没有可描述的当前候选时使用 unconfirmed。';
const comparison = '标为 history_reference 的图是记录关联的历史证据帧。独立检查这张图，只在目标本体清楚可见时返回 history_box_status:"visible" 和 history_bbox_2d。坐标以该原图左上为原点，横纵各自归一化到 0 至 1000，按 [左,上,右,下]，紧贴目标本体，不框住持物的人、家具、支架或旧位置。目标不在这张图、已移出边界、被挡住或只能从历史文字推测时，返回 history_box_status:"unconfirmed" 且不填框。先用桌沿、支架等固定参照对齐同机位两图，再比对目标轮廓。两图同一区域有相符边缘时用 possible 或 visible，框出实时目标。两图都有的固定物体、原有遮挡或模糊不能算新遮挡。只有对齐后实时图出现不同的前景物体，确实挡住历史图中已框出的目标，才可用 occluded，同时返回 same_region:true、region_comparison:"new_obstruction"、obstruction（具体新遮挡物）。';
const partnerWords='妻子|老婆|爱人|配偶|丈夫|老公|太太';
const relationship=new RegExp('^(我(?:的)?|(.{1,80}?)的)('+partnerWords+')$','u');
const firstPersonPartner=new RegExp('我(?:的)?(?:'+partnerWords+')','u');
function relationshipSpeaker(speaker){
 if(!speaker?.group_input)return speaker?.member_id;
 const ids=new Set((speaker.utterances||[]).filter(u=>firstPersonPartner.test(u.text||'')).map(u=>u.speaker?.member_id||''));
 return ids.size===1?[...ids][0]:undefined;
}
export function resolveLocationTarget(store,args,speaker){
 const raw=String(args.query||args.name||'').trim();
 const match=raw.match(relationship);
 const profiles=Object.values(store?.prefix?.('people/%/profile',200)||{}).filter(p=>p.id&&p.name&&!['merged','removed'].includes(p.status));
 const unique=matches=>matches.length===1?matches[0]:undefined;
 if(match){
  const self=!match[2];
  const person=self?profiles.find(p=>p.id===relationshipSpeaker(speaker)):unique(profiles.filter(p=>p.name===match[2]));
  if(self&&!person)return {status:'speaker_unconfirmed',query:raw,reason:'称呼需要先确认当前说话人，可请住户直接说姓名。'};
  const spouses=person?store.eventDb?.relations?.core('person',person.id).spouses||[]:[];
  if(spouses.length>1)return {status:'relation_unknown',query:raw,reason:'家庭资料有多条已确认的配偶关系，请指定姓名。'};
  const id=spouses[0]?.id||(person&&store.value('people/'+person.id+'/relations',{})?.spouse_id);
  const member=profiles.find(p=>p.id===id);
  if(!member)return {status:'relation_unknown',query:raw,reason:'家庭资料缺少对应的配偶关系，可请住户直接说姓名。'};
  return {member,query:member.name};
 }
 const member=unique(profiles.filter(p=>p.name===raw))||
  unique(profiles.filter(p=>store.value('people/'+p.id+'/speech-aliases',{})?.aliases?.includes(raw)));
 if(member)return {member,query:member.name};
 const phone=raw.match(/^(?:(我(?:的)?|(.{1,80}?)的))?(手机|智能手机|移动电话)$/u);
 if(!phone)return {query:raw};
 const owner=phone[2]?unique(profiles.filter(p=>p.name===phone[2]))?.name:
  phone[1]&&!speaker?.group_input?profiles.find(p=>p.id===speaker?.member_id)?.name:undefined;
 return {query:'手机',owner};
}
export async function locateNow(n,args,media,speaker,present=preview=>media.present(preview)){
 const resolved=resolveLocationTarget(n.store,args,speaker);
 if(resolved.status)return resolved;
 const member=resolved.member,terminals=n.domain.terminals(),target=resolved.query;
 const normalizeLabel=value=>String(value||'').toLowerCase().replace(/[\s·_-]/g,'');
 const named=terminals.find(t=>normalizeLabel(t.name)===normalizeLabel(target)||t.id===target);
 if(!member&&named&&target&&(!/^(手机|电脑|平板)$/u.test(target)||/终端/u.test(String(args.query))))return {
  query:target,status:'terminal',location:named.room||'',online:named.online,reason:'这是家庭终端的配置房间。'
 };
 const terminalIds=new Set(terminals.map(t=>t.id)),terminalNames=new Set(terminals.map(t=>normalizeLabel(t.name)).filter(name=>name&&!/^(手机|电脑|平板)$/u.test(name)));
 const isTerminal=row=>row.kind==='object'&&(row.is_terminal===true||terminalIds.has(row.device_id||row.terminal_id)||terminalNames.has(normalizeLabel(row.name)));
 const owner=args.owner||resolved.owner||'';
 const lookup={...args,query:target,owner,...(member?{kind:member.kind||'person'}:{})};
 function ordinary(result){
  const matches=(result.matches||[]).filter(row=>!isTerminal(row));
  return {...result,matches,latest:result.latest&&!isTerminal(result.latest)?result.latest:matches[0]||null};
 }
 let indexed=ordinary(n.timeline.find(lookup));
 const ownerUnverified=!!owner&&!args.color&&!args.feature&&!indexed.latest;
 if(ownerUnverified)indexed=ordinary(n.timeline.find({...lookup,owner:''}));
 const last=indexed.latest,identity=indexed.identity||{},qualified=Object.values(identity).some(Boolean);
 const ownerProfile=owner?Object.values(n.store.prefix?.('people/%/profile',200)||{}).filter(p=>p.name===owner&&!p.deleted):[];
 const ownership=ownerProfile.length===1&&ownerProfile[0].id?n.store.eventDb?.relations.objectUse(ownerProfile[0].id,target):undefined;
 const ownershipRefs=[],picturedTracks=new Set();
 if(ownership?.interactions.length){
  for(const track of [...new Set(ownership.interactions.map(row=>row.object_id))].slice(0,2)){
   const entry=Object.values(n.store.prefix('scene/object-media/'+track+'/',4))[0];
   const photo=entry&&n.store.value(entry.key)?.images?.[0];
   if(photo?.jpeg){
    picturedTracks.add(track);
    ownershipRefs.push({type:'text',text:'历史物品参考，轨迹 '+track+'，只用于比对同一实物。'},
     {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+photo.jpeg}});
   }
  }
 }
 const active=terminals.filter(t=>t.online&&t.resources?.capture_desired?.video!==false&&(t.resources?.camera||t.external&&t.resources?.preview));
 const main=last?.camera||active[0]?.id;
 const location=t=>({room:t?.room||'',device:t?.name||''});
 const label=id=>location(terminals.find(t=>t.id===id));
 const observed=Number(last?.observed_ms)||Date.parse(last?.at);
 const historyTime=Number.isFinite(observed)?localTime.format(observed):undefined;
 const result=(status,extra={})=>({query:target,status,...(ownerUnverified?{ownership_unverified:true}:{}),last_seen:last||null,history_time_local:historyTime,...(ownership?.interactions.length||ownership?.relations.length?{ownership_evidence:ownership}:{}),...extra});
 const preview=async camera=>{
  try{
   const r=await n.domain.preview({device:camera}),at=Date.parse(r.captured_at);
   if(!r.jpeg||!Number.isFinite(at)||Math.abs(Date.now()-at)>freshness)return null;
   return {camera,at_ms:at,current:true,jpeg:r.jpeg,...label(camera)};
  }catch{return null}
 };
 const history=async (event,index=0)=>{
  try{
   const f=event?.value?.frames?.[index];
   const at=Number(f?.time_ms)||Date.parse(f?.captured_at);
   if(!Number.isFinite(at))return null;
   const r=await n.domain.route('monitor.frame',{event_key:event.key,owner_node_id:event.node,index});
   const camera=event.value.camera;
   return r.jpeg?{camera,at_ms:at,current:false,jpeg:r.jpeg,...label(camera)}:null;
  }catch{return null}
 };
 let historyBox;
 let memberReferences;
 const verify=async (frames,historicalReference)=>{
  if(!frames.length)return null;
  const listed=frames.map(({jpeg,...m},i)=>({...m,frame:i+1,...(frames[i]===historicalReference?{history_reference:true}:{})}));
  const prompt=guidance+(ownership?.interactions.length?'\n使用记录只证明谁操作过对应轨迹的实物。只有能把当前目标与同一轨迹的参考外观比对时，才可引用该轨迹；多条轨迹可能属于不同物品。确实匹配时输出 matched_track_id（历史参考标注的轨迹 ID）及 identity_match:true。不确定时省略。只有图谱中同一物品的住户确认归属才可称为所有权。':'')+'\n普通物品查找应排除已登记的家庭终端；不要按在线状态或终端所在房间猜出手机位置。确有证据发现的目标是家庭终端时，返回 target_is_terminal:true，不作为物品。'+(historicalReference?'\n'+comparison:'\n没有历史参照时直接逐张查找实时图中的目标；看不清时如实标记。')+'\n'+(qualified?'\n按指定的所有者与外观查找。仅当能根据明显外观、明确署名或与已知归属物品的可区分特征核对身份时，填写 identity_match:true 并返回 visible。仅看见同类物品时，所有者未知或外观不符则不能当成目标。':'')+'\n'+JSON.stringify({target,identity,registered_terminals:member?undefined:terminals.map(({name,room})=>({name,room})),last_seen:last,frames:listed,ownership_evidence:ownership});
  if(member&&memberReferences===undefined){
   const photo=await n.models.memberReferences?.member(member.id).catch(()=>null);
   memberReferences=photo?[{type:'text',text:'登记成员 '+member.name+' 的外观参考。只有实时画面中的人可与此参考可靠匹配时才确认。'},
    {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+photo.data}}]:[];
  }
  const refs=ownershipRefs.length?ownershipRefs:member||qualified||last?.kind==='person'?[]:n.timeline.sceneKnowledge.referenceItems([target],terminals.map(t=>t.id)).slice(0,2);
  const text=await n.models.describe(frames,prompt,{sceneReference:refs,...(memberReferences?{references:memberReferences}:{}),maxTokens:500});
  const raw=String(text||'').match(/\{[\s\S]*\}/)?.[0];
  let verdict;try{verdict=JSON.parse(raw)}catch{return null}
  if(historicalReference)historyBox=historicalLocationBox(verdict,target);
  if(verdict.target_is_terminal===true)return null;
  const track=verdict.identity_match===true&&picturedTracks.has(verdict.matched_track_id)?verdict.matched_track_id:null;
  const matchedUse=track?ownership.interactions.filter(row=>row.object_id===track):[];
  const verifiedOwner=track&&ownership.relations.some(r=>r.status==='confirmed'&&/^(归属|所有者|拥有|属于|所有权)$/u.test(r.name)&&
   [r.from,r.to].some(e=>e.kind==='object'&&(e.id===track||e.id.endsWith('/'+track))));
  const frame=listed[Number(verdict.frame)-1],status=ownerUnverified&&!verifiedOwner&&verdict.status==='visible'?'possible':verdict.status;
  if(qualified&&['visible','possible'].includes(status)&&verdict.identity_match!==true)return null;
  if(!frame||!states.has(status)||status==='unconfirmed'||(status==='left_view'?(frame.current||frames.filter(f=>!f.current&&f.camera===frame.camera).length<2):!frame.current))return null;
  if(status==='occluded'&&(!historyBox||historicalReference?.camera!==frame.camera||verdict.same_region!==true||verdict.region_comparison!=='new_obstruction'||!String(verdict.obstruction||'').trim()))return null;
  if(['visible','possible'].includes(status)&&!String(verdict.location||'').trim())return null;
  const rawFrame=frames[Number(verdict.frame)-1];
  const preview=media&&['visible','possible'].includes(status)?media.save('image',rawFrame.jpeg,{title:status==='possible'?'疑似位置 · '+target:target,at_ms:frame.at_ms,source_device_id:frame.camera,historical:!frame.current,box:mediaBox(verdict.bbox_2d)}):null;
  return result(status,{...(preview?{preview}:{}),...(matchedUse.length?{matched_object_usage:matchedUse}:{}),...(verifiedOwner?{ownership_unverified:false,ownership_confirmed:true}:{}),evidence:frame,location:String(verdict.location||'').slice(0,160),reason:String(verdict.reason||'').slice(0,240)});
 };
 if(!active.length&&!last)return result('unconfirmed',{reason:'当前没有可用摄像头'});
 if(!last){
  let possible;
  for(let start=0;start<active.length;start+=4){
   const frames=(await Promise.all(active.slice(start,start+4).map(t=>preview(t.id)))).filter(Boolean);
   const found=await verify(frames).catch(()=>null);
   if(found?.status==='visible'){if(found.preview)present(found.preview);return found}
   if(found?.status==='possible')possible??=found;
  }
  if(possible?.preview)present(possible.preview);
  return possible||result('unconfirmed',{reason:'已检查可用实时画面，未能可靠确认'});
 }
 const first=active.some(t=>t.id===main)?await preview(main):null;
 const initial=first?await verify([first]).catch(()=>null):null;
 if(initial?.status==='visible'){if(initial.preview)present(initial.preview);return initial;}
 const related=n.timeline.sceneKnowledge.related(main).map(e=>e.a.id===main?e.b.id:e.a.id);
 const matching=indexed.matches.map(row=>row.camera);
 const room=last?.room_id;
 const candidates=[...new Set([...related,...matching,...active.filter(t=>room&&t.room_id===room).map(t=>t.id),...active.map(t=>t.id)])]
  .filter(id=>id&&id!==main&&active.some(t=>t.id===id)).slice(0,3);
 const other=await Promise.all(candidates.map(preview));
 const ref=last?.evidence?.event_key;
 const original=ref?n.store.op(ref):null;
 const archived=original&&!original.deleted?archivedBox(original.value,last,target,qualified):null;
 const archivedFrame=archived?await history({key:ref,node:original.node,value:original.value},archived.index):null;
 const before=archivedFrame??(original&&!original.deleted?await (async()=>{
  const frames=original.value.frames||[],file=last.evidence?.frame;
  const index=file?frames.findIndex(frame=>frame.file===file):-1;
  // A named evidence frame must not silently become a different frame.
  if(file&&index<0&&frames.some(frame=>frame.file))return null;
  if(archived?.index===Math.max(0,index))return null;
  return history({key:ref,node:original.node,value:original.value},Math.max(0,index));
 })():null);
 const fresh=first&&!initial?await preview(main):null;
 const currentFrames=[first,fresh,...other].filter(Boolean).filter((f,i,all)=>all.findIndex(v=>v.camera===f.camera&&v.at_ms===f.at_ms)===i);
 const start=last?.observed_ms;
 const changes=[];
 if(start&&Date.now()-start<=maxAge){
  for(const id of [main,...candidates]){
   const windows=n.store.eventQuery({kinds:['video_observation'],camera:id,from:new Date(start).toISOString(),limit:12})
    .filter(e=>e.key!==ref&&e.value.frames?.length);
   if(windows.length)changes.push(windows.at(-1));
  }
 }
 const steps=await Promise.all(changes.slice(0,3).map(e=>history(e,Math.max(0,e.value.frames.length-1))));
 const evidence=[before,...steps].filter(Boolean);
 const traced=currentFrames.length>1||evidence.length?await verify([...currentFrames,...evidence],before).catch(()=>null):null;
 const chosen=traced?.status==='visible'?traced:traced?.status==='possible'?traced:initial?.status==='possible'?initial:traced||initial;
 if(chosen?.preview){present(chosen.preview);return chosen}
 let historyFrame=before;
 if(!historyBox&&archivedFrame)historyBox=archived.box;
 if(media&&before&&!historyBox&&original?.value?.frames?.length>1){
  const event={key:ref,node:original.node,value:original.value};
  const alternatives=await Promise.all(event.value.frames.slice(0,4).map((f,i)=>
   (Number(f.time_ms)||Date.parse(f.captured_at))===before.at_ms?null:history(event,i)));
  const frames=[before,...alternatives.filter(Boolean)].filter((f,i,all)=>all.findIndex(x=>x.at_ms===f.at_ms)===i).slice(0,4);
  if(frames.length>1)try{
   const prompt='这些是同一历史录像片段的截图，按输入顺序从1编号。找到目标本体最清楚的一帧，只有能核实身份或指定特征才标记。排除登记为家庭终端的普通手机，禁止框支架、家具、持物者或空位置。只返回 JSON {"frame":1,"history_box_status":"visible","history_bbox_2d":[左,上,右,下]}，目标不清楚则返回 {"history_box_status":"unconfirmed"}。坐标相对于选中截图，归一化到0至1000。目标及约束：'+JSON.stringify({target,identity,terminals:terminals.map(t=>t.name)});
   const reply=await n.models.describe(frames,prompt,{maxTokens:220,...(memberReferences?{references:memberReferences}:{})});
   const verdict=JSON.parse(String(reply).match(/\{[\s\S]*\}/)?.[0]||'{}'),frame=frames[Number(verdict.frame)-1],box=historicalLocationBox(verdict,target);
   if(frame&&box){historyFrame=frame;historyBox=box}
  }catch{}
 }
 const historicalPreview=media&&historyFrame?media.save('image',historyFrame.jpeg,{
  title:'最后所见 · '+target,at_ms:historyFrame.at_ms,source_device_id:historyFrame.camera,historical:true,box:historyBox
 }):null;
 if(historicalPreview)present(historicalPreview);
 return {...(chosen||result('unconfirmed',{reason:'当前画面未能可靠确认'})),...(historicalPreview?{preview:historicalPreview}:{})};
}
