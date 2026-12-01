function monitorLegacyText(text){return typeof text==='string'&&!/^\s*(?:[\[{]|```)/.test(text)?MeshRules.videoPublicText(text):''}
function monitorCameras(s){const map=new Map();for(const t of s.terminals||[])if(t.resources?.camera||t.resources?.video_input||t.camera)map.set(t.id,{id:t.id,name:terminalSourceLabel(s,t.id)});if(s.resources?.camera&&!map.has(s.id))map.set(s.id,{id:s.id,name:terminalSourceLabel(s,s.id)});for(const t of s.resources?.external_inputs||[])if(t.camera)map.set(t.id,{id:t.id,name:t.room?t.room+' · '+t.name:t.name||t.id});return [...map.values()]}
function monitorCameraName(s,id){return id?terminalSourceLabel(s,id):'所有摄像头'}
function monitorSelect(parent,label,items,value){const box=el('label',label),select=el('select');for(const[v,text]of items){const option=el('option',text);option.value=v;select.append(option)}if(value!==''&&!items.some(([v])=>String(v)===String(value))){const old=el('option','已保存：'+value);old.value=value;select.append(old)}select.value=value;box.append(select);parent.append(box);return select}
function monitorDate(value){const d=new Date(value);return Number.isFinite(+d)?d.toLocaleString(window.interfaceLanguage.language(),{hour12:false}):'时间未知'}
function monitorObservationSummary(row){
 const a=row.analysis;
 if(!a)return row.error||monitorLegacyText(row.observation)||row.evidence||'查看记录';
 const sections=monitorObservationSections(a);
 return MeshRules.videoPublicText(MeshRules.renderVideoPersonText(a,'caption',state?.data)||MeshRules.renderVideoPersonText(a,'summary',state?.data))||sections.find(([,items])=>items.length)?.[1].slice(0,3).join('。')||
  (a.no_change?'无值得记录的新变化':'本次没有可展示的观察内容');
}
function monitorObservationSections(a){
 const display=(row,field)=>MeshRules.renderVideoPersonText(row,field,state?.data);
 const items=(value,format)=>Array.isArray(value)?[...new Set(value.map(item=>typeof item==='string'?item.trim():item&&format(item)).filter(Boolean))]:[];
 const join=(...parts)=>parts.filter(part=>typeof part==='string'&&part.trim()).join(' · ');
 const sighting=item=>item.visible===false||!item.name?'':join(item.name,item.room_position||item.position||item.location||item.frame_position);
 return [
  ['事件变化',items(a.event_operations,item=>MeshRules.videoPublicText(MeshRules.renderVideoPersonText(item,'detail',state?.data)||MeshRules.renderVideoPersonText(item,'title',state?.data)))],
  ['相对上次的变化',items(a.changes,item=>join(display(item,'subject'),display(item,'change')||display(item,'description'),display(item,'location')))],
  ['人物与宠物',items(a.sightings,item=>['person','pet'].includes(item.kind)?sighting(item):'')],
  ['活动',items(a.activities,item=>join(display(item,'subject'),display(item,'action_label')||display(item,'context')||display(item,'target')))],
  ['物品与位置',[...new Set([...items(a.sightings,item=>item.kind==='object'?sighting(item):''),...items(a.visible_objects,sighting)])]],
  ['需要关注',items(monitorObservationRisks(a),item=>item.evidence||item.kind)],
  ['场景基准变化',items(a.baseline_updates,item=>join(item.region,item.description))],
  ['规则判断',items(a.rule_matches,item=>item.matches===false?'':item.evidence||item.rule_id||item.id)],
  ['画面状态',[a.lens_obstruction?.kind==='object'?'镜头画面有遮挡':'',a.occupancy==='empty'?'画面内无人':a.occupancy==='present'?'画面内有人':''].filter(Boolean)]
 ];
}
function monitorHighestImportance(operations){
 if(!Array.isArray(operations))return null;
 return ['high','normal','low'].find(level=>operations.some(op=>op?.importance===level))||null;
}
function monitorObservationRisks(a){return a.risks?.length?a.risks:a.possible_incident?[a.possible_incident]:[]}
function monitorText(value){if(value==null)return '';if(typeof value==='string')return value;if(Array.isArray(value))return value.map(monitorText).filter(Boolean).join('；');if(typeof value==='object')return Object.entries(value).map(([k,v])=>({name:'名称',position:'位置',location:'位置',description:'描述',duration:'持续时间',evidence:'依据',status:'状态'}[k]||k)+'：'+monitorText(v)).join(' · ');return String(value)}
function monitorMemberText(s,row,text){
 if(typeof text!=='string')return text;
 const references=row.media?.member_reference_ids;
 if(!Array.isArray(references)||!references.length)return text;
 const analysis=row.analysis||{};
 const people=[...(Array.isArray(analysis.sightings)?analysis.sightings.filter(item=>item?.kind==='person'):[]),
  ...(Array.isArray(analysis.activities)?analysis.activities:[]),
  ...(Array.isArray(analysis.changes)?analysis.changes:[])];
 const identified=new Set(people.map(item=>item?.member_id).filter(Boolean));
 return text.replace(/(成年男子|成年女子|一名男子|一名女子|一位男子|一位女子|男子|女子|男性|女性|人物|人员|成员)?\s*[（(]\s*P([1-4])\s*[）)]/gi,(match,label,index,offset)=>{
  const id=references[Number(index)-1],name=s.data?.['people/'+id+'/profile']?.name;
  if(!name||!identified.has(id))return match;
  if(text.slice(0,offset).trimEnd().endsWith(name))return '';
  return label?name:match;
 });
}
function monitorObservationTitle(state,row,text){
 if(row.kind!=='video_observation'||typeof text!=='string')return monitorMemberText(state,row,text);
 const profiles=new Map(Object.entries(state.data||{}).flatMap(([key,profile])=>{
  const id=key.match(/^people\/([^/]+)\/profile$/)?.[1];
  return id&&profile?.name&&!['removed','merged','observed'].includes(profile.status)?[[id,profile.name]]:[];
 }));
 const names=new Set(profiles.values()),a=row.analysis||{};
 const identified=new Set([...(Array.isArray(a.sightings)?a.sightings:[]),...(Array.isArray(a.activities)?a.activities:[]),...(Array.isArray(a.changes)?a.changes:[])].map(item=>item?.member_id).filter(Boolean));
 const labeled=/(?:一[名位只条])?(?:(?:戴(?:着|有)?(?:[黑白金银](?:色)?(?:细)?框|金属(?:细)?框|无框|圆框|方框)?眼镜(?:的)?|[长短]发(?:的)?|成年|年轻|中年|棕色|褐色|米色|黑色|白色|灰色|黄色|卷毛|[长短]毛)){0,4}(?:男子|女子|男孩|女孩|男性|女性|人物|住户|宠物猫|猫咪|小猫|小狗|狗狗|犬只|猫|狗|犬)\s*[（(]\s*([^（）()]{1,40}?)\s*[）)]/gu;
 return monitorMemberText(state,row,text.replace(labeled,(match,label)=>{
  if(names.has(label))return label;
  const reference=label.match(/^P([1-4])$/i);
  const id=reference&&row.media?.member_reference_ids?.[Number(reference[1])-1];
  return id&&identified.has(id)?profiles.get(id)||match:match;
 }));
}
async function monitorRecordsPage(main,s,camera,filterHost){
 const period=el('select'),search=el('input'),filters=el('form',undefined,'monitor-filters camera-record-filters');
 for(const [value,label] of [['day','最近24小时'],['week','最近7天'],['all','所有保留记录']]){
  const option=el('option',label);option.value=value;period.append(option);
 }
 period.setAttribute('aria-label','时间范围');search.placeholder='搜索人物、物品或事件';search.setAttribute('aria-label','搜索记录');
 const submit=el('button','查询');
 if(filterHost){
  filterHost.classList.add('monitor-record-tools');submit.type='button';submit.onclick=()=>load(false);
  search.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();load(false)}};
  filterHost.append(period,search,submit);
 }else{submit.type='submit';filters.append(period,search,submit);main.append(filters)}
 const records=new Map(),list=el('div',undefined,'observation-list'),status=el('p','','muted');
 const more=scrollMore(()=>load(true),'monitor-more');
 more.hidden=true;main.append(status,list,more);
 let before='',range='',query='',revision=0,busy=false;
 async function load(older,live=false){
  if(live&&busy)return;
  const request=++revision;
  busy=true;
  if(!older&&!live){
   range=period.value==='all'?'':new Date(Date.now()-(period.value==='week'?7:1)*86400000).toISOString();
   query=search.value.trim();before='';records.clear();list.replaceChildren();more.hidden=true;
  }
  if(!live)status.textContent='正在读取…';
  try{
   const result=await api('monitor.records',{camera,query,from:range,before:older?before:'',limit:20});
   if(!list.isConnected||request!==revision)return;
   const added=[],empty=records.size===0;
   for(const row of result.records||[])if(['video_observation','rule_execution'].includes(row.kind)&&!records.has(row.event_key)){records.set(row.event_key,row);added.push(row)}
   if(!live||empty){before=result.before;more.hidden=!result.has_more||!before}
   const fragment=document.createDocumentFragment();
   for(const row of added.sort((a,b)=>(b.at||b.timestamp||'').localeCompare(a.at||a.timestamp||''))){const item=el('article',undefined,'observation-card'),meta=el('div',undefined,'observation-meta'),kind={video_observation:'画面理解',video_error:'分析异常',video_structured_error:'结果格式异常',rule_execution:'规则已执行',rule_error:'规则执行异常'}[row.kind]||'监控事件';meta.append(el('span',monitorCameraName(s,row.camera)),el('time',monitorDate(row.at||row.timestamp)),el('span',kind,'observation-kind'));const badge=eventImportanceBadge(monitorHighestImportance(row.analysis?.event_operations));if(badge)meta.append(badge);if(row.kind==='video_observation'&&row.audio)meta.append(el('span',row.audio.audio_present?'音画联合':row.audio.clock_basis==='source_pcm_timestamps'&&!row.media?'音轨状态待核验 · 旧记录':'仅画面 · 未附音轨','observation-kind'));item.append(meta);const parsed=row.analysis||{},summary=monitorObservationSummary(row);item.append(el('p',monitorText(monitorObservationTitle(s,row,summary)),'observation-summary'));if(parsed.changes?.length)item.append(el('p',monitorObservationSections(parsed).find(([label])=>label==='相对上次的变化')[1].join('；'),'observation-changes'));if(parsed.visible_objects?.length)item.append(el('small',monitorText(parsed.visible_objects),'observation-objects'));const risks=monitorObservationRisks(parsed);if(risks.length)item.append(el('p','需要关注：'+monitorText(risks.map(r=>r?.evidence||r?.kind).filter(Boolean)),'observation-risk'));const controls=toolbar();if(row.kind==='video_observation')controls.append(btn('查看分析详情',()=>monitorRecordDetail(s,row)));else controls.append(btn('查看详情',()=>{const d=modal(kind,{stack:true});d.append(el('pre',JSON.stringify(row,null,2)))}));item.append(controls);fragment.append(item)}
   if(live&&added.length){
    const anchor=list.firstElementChild,scrollRoot=list.closest('main');
    const position=anchor&&scrollRoot?.scrollTop>0?anchor.getBoundingClientRect().top:null;
    list.prepend(fragment);
    if(position!==null)scrollRoot.scrollTop+=anchor.getBoundingClientRect().top-position;
   }else list.append(fragment);
   status.textContent=records.size?'':camera?'当前机位没有匹配的分析记录。':'没有匹配的分析记录。';
  }catch(error){if(!live&&list.isConnected&&request===revision)status.textContent=error.message}
  finally{if(request===revision)busy=false}
 }
 filters.onsubmit=event=>{event.preventDefault();load(false)};
 await load(false);
 const refresh=setInterval(()=>{
  if(!list.isConnected){clearInterval(refresh);return}
  if(!document.hidden)void load(false,true);
 },15000);
}
async function watchSceneCalibration(container,cameras,status,done,onFrame){
 let updated=false;
 for(let attempt=0;attempt<60&&container.isConnected;attempt++){
  await new Promise(resolve=>setTimeout(resolve,2000));
  if(!container.isConnected)return;
  const states=await Promise.all(cameras.map(camera=>api('scene.baseline',{camera}).catch(()=>null)));
  if(states.every(row=>row?.calibration_state==='ready')){await done();return}
  const mapping=states.some(row=>row?.calibration_state==='mapping');
  if(mapping&&!updated&&onFrame){updated=true;await onFrame()}
  status.textContent=mapping?'参考图已更新，正在生成空间关系…':'等待清晰稳定的画面…';
 }
 if(container.isConnected)status.textContent='场景基准仍在更新，可稍后回来查看。';
}
async function monitorBaseline(s){
 const panel=drawer('全屋摄像头关系');
 panel.classList.add('scene-baseline-panel');
 const map=await api('scene.map');
 if(!panel.isConnected)return;
 const cameras=new Map(monitorCameras(s).map(camera=>[camera.id,camera.name]));
 for(const [id,baseline] of Object.entries(map.cameras||{})){
  if(!cameras.has(id))cameras.set(id,[baseline?.room,baseline?.name].filter(Boolean).join(' · ')||monitorCameraName(s,id));
 }
 const overlaps=(map.overlaps||[]).filter(edge=>edge.a?.id&&edge.b?.id);
 if(map.overview)panel.append(el('p',map.overview));
 if(map.updated_ms)panel.append(el('small','更新于 '+monitorDate(map.updated_ms),'muted'));
 const calibrationStatus=el('small','','muted');
 calibrationStatus.setAttribute('role','status');
 panel.append(toolbar(btn('重新校准',async()=>{
  const result=await api('scene.baseline.recalibrate',{});
  calibrationStatus.textContent='等待 '+result.cameras.length+' 台摄像头提供稳定画面…';
  await watchSceneCalibration(panel,result.cameras,calibrationStatus,async()=>{panel.remove();await monitorBaseline(s)});
 }),calibrationStatus));

 const relations=el('div',undefined,'scene-camera-relations'),related=new Set();
 for(const edge of overlaps){
  const row=el('article',undefined,'scene-camera-relation'),ends=el('div',undefined,'scene-camera-ends');
  for(const side of [edge.a,edge.b]){
   related.add(side.id);
   const camera=el('div');
   camera.append(el('strong',cameras.get(side.id)||monitorCameraName(s,side.id)));
   if(side.region)camera.append(el('small',side.region,'muted'));
   if(ends.childElementCount)ends.append(el('span','↔','scene-camera-link'));
   ends.append(camera);
  }
  row.append(ends,el('small',(edge.status==='confirmed'?'已确认重叠':'待确认的重叠')+
   (edge.anchors?.length?' · 共同参照 '+edge.anchors.join('、'):''),'muted'));
  relations.append(row);
 }
 if(relations.childElementCount)panel.append(relations);
 else panel.append(el('p',cameras.size?'暂未记录摄像头之间的重叠关系。':'暂时没有可用机位。','muted'));

 const unlinked=[...cameras].filter(([id])=>!related.has(id));
 if(unlinked.length){
  const list=el('ul');
  for(const [,name] of unlinked)list.append(el('li',name));
  panel.append(el('h3','暂无重叠记录的机位'),list);
 }
}

function appendCameraBaseline(parent,s,camera){
 const details=el('section',undefined,'scene-baseline-panel terminal-baseline');
 const body=el('div',undefined,'terminal-baseline-body'),calibrationStatus=el('small','','muted');
 calibrationStatus.setAttribute('role','status');
 let watching=false;
 async function watch(){
  if(watching)return;
  watching=true;
  try{
   await watchSceneCalibration(details,[camera],calibrationStatus,async()=>{
    await load();
    calibrationStatus.textContent='场景基准已更新';
   },load);
  }finally{watching=false}
 }
 const recalibrate=btn('更新场景基准',async()=>{
  await api('scene.baseline.recalibrate',{camera});
  calibrationStatus.textContent='等待清晰稳定的画面…';
  await watch();
 });
 details.append(toolbar(recalibrate,calibrationStatus),body);
 parent.append(details);
 async function load(){
  body.replaceChildren();
  try{
   const [data,map]=await Promise.all([api('scene.baseline',{camera}),api('scene.map').catch(()=>({}))]);
   if(!details.isConnected)return;
   const anchors=map.cameras?.[camera]?.anchors||[];
   if(anchors.length)body.append(el('p','空间参照 · '+anchors.join('、'),'muted'));
   if(data.calibration_state==='waiting_frame')calibrationStatus.textContent='等待清晰稳定的画面…';
   else if(data.calibration_state==='mapping')calibrationStatus.textContent='参考图已更新，正在生成空间关系…';
   else if(data.pending)body.append(el('p','检测到摄像头移动，将在合适的时候重新校准画面'));
   for(const area of data.coverage||[]){
    const visibility={visible:'可见',occluded:'被遮挡',unknown:'待确认'}[area.visibility];
    body.append(el('p',[area.name,visibility,area.description].filter(Boolean).join(' · ')));
    const old=area.historical_reveal;
    if(old)body.append(el('p','历史露出 · '+monitorDate(old.captured_at)+' · '+old.description,'muted'));
   }
   for(const area of data.regions||[]){
    const visibility={visible:'可见',occluded:'被遮挡',unknown:'待确认'}[area.visibility]||'待确认';
    body.append(el('p',[area.name,visibility,area.last_seen?.description,area.layout?.description].filter(Boolean).join(' · ')));
   }
   for(const edge of data.related||[]){
    const other=edge.a.id===camera?edge.b:edge.a;
    body.append(el('p',['重叠机位',monitorCameraName(s,other.id),other.region].filter(Boolean).join(' · '),'muted'));
   }
   const frame=await api('scene.baseline.frame',{camera}).catch(()=>null);
   if(!details.isConnected)return;
   if(frame?.jpeg){
    const figure=el('figure',undefined,'scene-baseline-reference'),image=el('img');
    image.loading='lazy';
    image.alt='已保存的机位参考图';
    image.src='data:image/jpeg;base64,'+frame.jpeg;
    figure.append(image,el('figcaption',(data.pending?'旧参考图 · ':'参考图 · ')+monitorDate(frame.captured_at)+' · '+(frame.lighting==='dark'?'低光':'明亮'),'muted'));
    body.prepend(figure);
   }
   if(!body.childElementCount)body.append(el('p','等待清晰画面建立机位参考','muted'));
   if(!watching&&['waiting_frame','mapping'].includes(data.calibration_state))watch();
  }catch(error){
   if(details.isConnected)body.append(el('p',error.message,'muted'),btn('重试',load));
  }
 }
 return load();
}

async function householdObjectsPage(main,s){
 pageHeading(main,'物品','家庭画面中已记录的物品');
 const form=el('form',undefined,'object-gallery-filter'),query=el('input'),types=el('select'),rooms=el('select'),submit=el('button','搜索');
 query.type='search';query.placeholder='搜索名称、颜色或外观';query.maxLength=100;query.setAttribute('aria-label','搜索物品');
 types.setAttribute('aria-label','物品类别');rooms.setAttribute('aria-label','物品房间');
 submit.type='submit';form.append(query,types,rooms,submit);
 const results=el('div',undefined,'object-gallery'),status=el('p','','muted'),sentinel=scrollMore(()=>load(false),'object-gallery-sentinel');
 status.setAttribute('role','status');
 main.append(form,results,status,sentinel);
 let selecting='';
 const selectedObjects=new Map();
 const merge=btn('确认合并',commitMerge,'primary'),toggle=btn('合并重复物品',toggleMerge,'primary');
 const remove=btn('删除物品',toggleDelete,'danger');
 const mergeBar=el('div',undefined,'object-merge-dock'),selection=el('span','','muted');
 selection.setAttribute('aria-live','polite');mergeBar.append(selection,toggle,merge,remove);document.body.append(mergeBar);
 refreshSelection();
 let offset=0,revision=0,loading=false,hasMore=false,catalogRevision='';
 let pendingCatalogRefresh=false,refreshTimer;
 const scrollRoot=document.querySelector('main');
 const cleanup=new MutationObserver(()=>{if(!sentinel.isConnected&&(!main.contains(sentinel)||current!=='物品')){mergeBar.remove();cleanup.disconnect();clearTimeout(refreshTimer);window.removeEventListener('object-catalog-changed',catalogChanged)}});
 cleanup.observe(scrollRoot,{childList:true});
 const loaded=new Set();
 const sections=new Map();
 function options(counts,total,selected){
  const choices=[['',Number.isInteger(total)?'全部类别（'+total+'）':'全部类别'],...categoryNames.filter(name=>counts?.[name]>0).map(name=>[name,name+'（'+counts[name]+'）'])];
  types.replaceChildren(...choices.map(([value,label])=>{const option=el('option',label);option.value=value;return option}));
  types.value=selected;
 }
 function roomOptions(available=[],unassigned=false,selected=''){
  const choices=[['','全部房间'],...available.map(room=>[room.id,room.name])];
  if(unassigned)choices.push(['__unassigned__','未分配']);
  rooms.replaceChildren(...choices.map(([value,label])=>{const option=el('option',label);option.value=value;return option}));
  rooms.value=selected;
 }
 const categoryNames=objectCategoryRules.map(rule=>rule.name);
 options(null,null,'');roomOptions();
 function catalogChanged(){
  pendingCatalogRefresh=true;clearTimeout(refreshTimer);
  refreshTimer=setTimeout(()=>{if(!selecting&&pendingCatalogRefresh&&sentinel.isConnected)void load(true,true)},350);
 }
 window.addEventListener('object-catalog-changed',catalogChanged);
 async function load(reset,preserve=false){
  if(!reset&&(loading||!hasMore||!sentinel.isConnected))return;
  const token=++revision,selected=types.value,room=rooms.value,scroll=scrollRoot.scrollTop;loading=true;
  if(reset){pendingCatalogRefresh=false;sentinel.hidden=true}
  status.textContent='正在读取物品…';
  let rearm=false;
  try{
   const args={query:query.value.trim(),category:selected,room_id:room};
   const r=await api('life.object.list',{...args,offset:reset?0:offset});
   if(reset&&preserve){
    const opened=offset;
    while(token===revision&&r.has_more&&r.next_offset<opened){
     const next=await api('life.object.list',{...args,offset:r.next_offset});
     if(next.catalog_revision!==r.catalog_revision||next.next_offset<=r.next_offset)break;
     r.items.push(...next.items);r.next_offset=next.next_offset;r.has_more=next.has_more;
    }
   }
   if(token!==revision||!sentinel.isConnected&&!main.contains(sentinel))return;
   if(!reset&&catalogRevision&&r.catalog_revision!==catalogRevision)return load(true,true);
   catalogRevision=r.catalog_revision||'';
   roomOptions(r.rooms,r.has_unassigned,room);
   if(room&&rooms.value!==room){rooms.value='';return load(true)}
   options(r.category_counts,r.total,selected);
   if(selected&&types.value!==selected){types.value='';return load(true)}
   if(reset){sections.clear();loaded.clear();results.replaceChildren();if(!preserve)scrollRoot.scrollTop=0}
   for(const item of r.items||[]){
    if(item.id&&loaded.has(item.id))continue;
    const category=categoryNames.includes(item.category)?item.category:categoryNames[householdObjectCategory(item.name)];
    if(selected&&category!==selected)continue;
    if(!sections.has(category)){
     const section=el('section'),grid=el('div',undefined,'object-gallery-grid');
     section.append(el('h2',category),grid);sections.set(category,grid);results.append(section);
    }
    const card=el('button',undefined,'object-gallery-card'),img=el('img');
    card.type='button';img.alt=item.name;img.loading='lazy';img.src='data:image/jpeg;base64,'+item.jpeg;
    const desc=[item.color,item.feature].filter(Boolean).join(' · ');
    const title=el('div',undefined,'object-card-heading');
    title.append(el('strong',item.name),el('span',item.room||'未分配','object-room-badge'+(item.room?'':' is-unassigned')));
    card.append(img,title);
    if(item.organization_pending)card.append(el('small','待整理','object-pending'));
    if(desc)card.append(el('small',desc));
    if(item.id){card.dataset.objectId=item.id;loaded.add(item.id)}
    card.onclick=()=>{
     if(!selecting)return showObjectDetails(s,item,desc,()=>load(true));
     if(!item.id)return;
     if(selectedObjects.has(item.id))selectedObjects.delete(item.id);
     else if(selecting==='delete'){selectedObjects.clear();selectedObjects.set(item.id,item.name)}
     else if(selectedObjects.size<20)selectedObjects.set(item.id,item.name);
     else notify('一次最多合并 20 个物品');
     refreshSelection();
    };
    sections.get(category).append(card);
   }
   if(reset&&preserve)scrollRoot.scrollTop=scroll;
   refreshSelection();
   const start=reset?0:offset;offset=r.next_offset;hasMore=!!r.has_more&&offset>start;rearm=hasMore;
   status.textContent=results.childNodes.length?'':'暂无符合条件的物品截图';
  }catch(error){if(token===revision&&(sentinel.isConnected||main.contains(sentinel))){status.textContent=error.message+' ';status.append(btn('重试',()=>load(reset)))}}
  finally{if(token===revision){loading=false;sentinel.hidden=!rearm}}
 }
 function refreshSelection(){
  toggle.textContent=selecting==='merge'?'取消合并':selecting==='delete'?'取消删除':'合并重复物品';
  merge.hidden=selecting!=='merge';merge.disabled=selectedObjects.size<2;
  remove.hidden=selecting==='merge';remove.disabled=selecting==='delete'&&!selectedObjects.size;
  remove.textContent=selecting==='delete'?'确认删除':'删除物品';
  toggle.classList.toggle('primary',!selecting);selection.hidden=!selecting;
  selection.textContent=selecting?(selectedObjects.size?'已选 '+selectedObjects.size+' 件':(selecting==='delete'?'请选择要删除的物品':'请选择重复物品')):'';
  for(const card of results.querySelectorAll('[data-object-id]')){
   const active=selectedObjects.has(card.dataset.objectId);
   card.classList.toggle('selected',active);
   if(selecting)card.setAttribute('aria-pressed',String(active));else card.removeAttribute('aria-pressed');
  }
 }
 function toggleMerge(){selecting=selecting?'':'merge';selectedObjects.clear();refreshSelection();if(!selecting&&pendingCatalogRefresh)catalogChanged()}
 function toggleDelete(){
  if(selecting!=='delete'){selecting='delete';refreshSelection();return}
  const [id,name]=selectedObjects.entries().next().value||[];
  if(!id)return;
  const confirmation=modal('删除「'+name+'」？',{stack:true});
  confirmation.append(el('p','确认删除这件物品？合并到这件物品的档案也会一起移除。'),
   toolbar(btn('取消',()=>confirmation.remove()),btn('确认删除',async()=>{
    await api('life.object.delete',{id});
    confirmation.remove();toggleMerge();await load(true);notify('已删除物品');
   },'danger')));
 }
 async function commitMerge(){
  if(selectedObjects.size<2)return;
  const ids=[...selectedObjects.keys()];merge.disabled=true;
  try{await api('life.object.merge',{ids});toggleMerge();await load(true)}
  catch(error){status.textContent=error.message;refreshSelection()}
 }
 form.onsubmit=event=>{event.preventDefault();load(true)};
 types.onchange=rooms.onchange=()=>load(true);
 await load(true);
}
async function showObjectDetails(s,item,description,refresh){
 const dialog=modal(item.name),{addTab,activate}=detailTabs(dialog);
 dialog.classList.add('object-editor-dialog');
 const overview=addTab('overview','基本信息',()=>{});
 addTab('profile','详细档案',tabs=>wikiProfileTabs(tabs,{kind:'object',id:item.id},panel=>{
  const section=el('section',undefined,'object-edit-section'),archive=el('section');
  const editor=el('textarea');editor.rows=5;editor.maxLength=6000;
  editor.placeholder='写下用途、归属或需要记住的信息';editor.disabled=true;
  const label=el('label','物品档案');label.append(editor);
  const save=btn('保存档案',async()=>{
   const data=await api('life.object.edit',{id:item.id,body:editor.value});
   editor.value=data.body||'';notify('物品档案已保存');
  },'primary');
  section.append(label,toolbar(save));save.disabled=true;panel.append(section,archive);
  return Promise.all([
   api('life.object.profile',{id:item.id}).then(data=>{
    editor.value=data.body||'';editor.disabled=false;save.disabled=false;
    const origin=el('section',undefined,'object-edit-section');
    origin.append(el('h3','物品来源'));
    if(data.observed_origin){
     const evidence=data.observed_origin;
     origin.append(el('p',[evidence.member_name?evidence.member_name+'带入家中':'拍到物品被带入家中',monitorDate(evidence.at_ms),evidence.room].filter(Boolean).join(' · ')));
     appendEventLifecycleLink(origin,{kind:'object_interaction',object_name:item.name,input_device:evidence.camera,
      at:new Date(evidence.at_ms).toISOString(),text:'带入家中',evidence:{event_key:evidence.event_key}});
    }else origin.append(el('p','暂无入场证据','muted'));
    const provenance=field(origin,'住户补充的来源',data.provenance||'');
    provenance.maxLength=400;
    origin.append(btn('保存来源',async()=>{const result=await api('life.object.edit',{id:item.id,provenance:provenance.value});provenance.value=result.provenance||'';notify('来源已保存')},'primary'));
    section.after(origin);
   }),
   showEntityRecords(archive,'object',item.id,item.name,'profile',[],false)
  ]);
 }));
 addTab('relations','关联关系',panel=>entityRelationPanel(panel,{kind:'object',id:item.id,name:item.name}));
 const detail=item.id?api('life.object.detail',{id:item.id}):Promise.resolve({images:[],events:[]});
 addTab('events','相关事件',async panel=>{
  const data=await detail;
  await showEntityRecords(panel,'object',item.id,item.name,'events',data.profile_ids||[]);
  if(!data.events?.length)return;
  panel.append(el('h3','移动与使用记录'));
  const verbs={pickup:'拿起',carry_out:'带出房间',carry_in:'带入房间',put_down:'放下',drink:'用它喝水',use:'使用',move:'移动'};
  for(const record of data.events){
   const line=el('article',undefined,'entity-event');
   const action=record.previous_room&&record.action==='carry_in'?'从'+record.previous_room+'带到'+record.room:verbs[record.action]||record.action;
   line.append(el('p',[(record.member_name||'身份未确认'),action].join(' · ')),
    el('small',[monitorDate(record.at_ms),record.room,record.position].filter(Boolean).join(' · '),'muted'));
   if(record.event_key)appendEventLifecycleLink(line,{kind:'object_interaction',object_name:item.name,input_device:record.camera,
    at:new Date(record.at_ms).toISOString(),text:action,evidence:{event_key:record.event_key}});
   panel.append(line);
  }
 },'object-detail-events');
 activate(0);
 const photos=el('div',undefined,'object-detail-photos'),pending=el('p',item.organization_pending?'待整理 · 归档模型将整理合并后的照片和资料':'','object-pending');
 pending.hidden=!item.organization_pending;
 overview.append(pending);
 if(item.id){
  const section=el('section',undefined,'object-edit-section object-name-editor');
  const name=field(section,'物品名称',item.name);name.maxLength=80;
  const save=btn('保存名称',async()=>{
   const data=await api('life.object.edit',{id:item.id,name:name.value});
   item.name=data.name;name.value=data.name;
   dialog.setAttribute('aria-label',item.name);dialog.querySelector('.dialog-heading h2').textContent=item.name;
   await refresh?.();notify('物品名称已保存');
  },'primary');
  name.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();save.click()}};
  section.append(save);overview.append(section);
 }
 const angles={front:'正面',side:'侧面',top:'俯视',rear:'背面',unknown:'示意图'};
 function displayPhotos(rows){
  photos.replaceChildren();
  for(const row of rows){
   const figure=el('figure'),photo=el('img',undefined,'object-gallery-preview');
   photo.src='data:image/jpeg;base64,'+row.jpeg;photo.alt=item.name+' · '+(angles[row.angle]||'示意图');
   figure.append(photo,el('figcaption',[angles[row.angle],monitorCameraName(s,row.camera)].filter(Boolean).join(' · '),'muted'));
   photos.append(figure);
  }
 }
 displayPhotos([item]);
 if(description)overview.append(el('p',description,'muted'));
 if(item.room||item.position)overview.append(metricLine('最近记录位置',[item.room,item.position].filter(Boolean).join(' · ')));
 if(item.id)void paintCoreRelations(overview,'object',item.id);
 overview.append(photos);
 try{
  const data=await detail;
  if(!dialog.isConnected)return;
  if(data.images?.length)displayPhotos(data.images);
  pending.hidden=!data.organization_pending;
  if(data.organization_pending)pending.textContent='待整理 · 归档模型将整理合并后的照片和资料';
  const last=data.last_seen;
  if(last){
   const block=el("section",undefined,"object-last-seen");
   block.append(el("h3","最后一次确认看见"),el("p",[last.position,monitorCameraName(s,last.camera),new Date(last.at_ms).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false})].filter(Boolean).join(" · "),"muted"));
   if(last.jpeg){
    const stage=el("div",undefined,"object-last-frame"),original=el("img");original.alt="最后所见原图";original.src="data:image/jpeg;base64,"+last.jpeg;stage.append(original);
    if(last.box?.length===4){const [left,top,right,bottom]=last.box,outline=el("span",undefined,"object-last-box");Object.assign(outline.style,{left:left/10+"%",top:top/10+"%",width:(right-left)/10+"%",height:(bottom-top)/10+"%"});stage.append(outline)}
    block.append(stage);
   }
   photos.before(block);
  }
 }catch(error){if(dialog.isConnected)overview.append(el('p',error.message,'muted'))}
}

function monitorRecordDetail(s,row,{showEvents=true}={}){const d=modal('画面分析 · '+monitorCameraName(s,row.camera),{stack:true});d.classList.add('monitor-detail');d.append(btn('查看原始画面细节',()=>monitorDetailCrop(row)));d.append(el('p',monitorDate(row.at||row.timestamp),'muted'));if(row.audio)d.append(el('p',row.audio.audio_present?'已分析同机位同步声音 · '+((row.audio.duration_ms||4000)/1000)+'秒':(row.audio.clock_basis==='source_pcm_timestamps'&&!row.media?'旧记录按PCM缓冲标记，未核验视频内音轨；不能据此认定只发送了画面。':'未附同步声音：')+({disabled:'已关闭音画联合分析',audio_gap:'音频时间段不完整',no_matching_audio:'此时段没有同机位音轨'}[row.audio.reason]||'未提供'),'muted'));const a={...row.analysis};const sections=monitorObservationSections(a);
 const operations=Array.isArray(a.event_operations)?a.event_operations:[];
 const caption=MeshRules.videoPublicText(MeshRules.renderVideoPersonText(a,'caption',s?.data)||MeshRules.renderVideoPersonText(a,'summary',s?.data))||(a.no_change?'无值得记录的新变化':'');
 if(caption)d.append(el('h3','观察'),el('p',monitorMemberText(s,row,caption)));
 for(const [label,values] of sections){
  if(!values.length)continue;
  const list=el('ul',undefined,'analysis-facts');
  if(label==='事件变化'){
   for(const op of operations){
    const detail=typeof op==='string'?op:op&&(MeshRules.renderVideoPersonText(op,'detail',s?.data)||MeshRules.renderVideoPersonText(op,'title',s?.data));
    if(!detail)continue;
    const entry=el('li',undefined,'analysis-event-fact'),badge=eventImportanceBadge(op?.importance);
    if(badge)entry.append(badge);
    entry.append(el('span',monitorMemberText(s,row,MeshRules.videoPublicText(detail))));list.append(entry);
   }
  }else for(const value of values)list.append(el('li',monitorMemberText(s,row,value)));
  d.append(el('h3',label),list);
 }
 if(!row.analysis)d.append(el('p',row.error||monitorLegacyText(row.observation)||'无文本结果'));if(row.gap_seconds!=null)d.append(el('small','距上次分析 '+row.gap_seconds+' 秒；未采样时段不等于持续确认。'));
 if(showEvents&&a.event_operations?.length&&row.event_key){
  const section=el('section',undefined,'event-lifecycle-preview');
  const status=el('p','正在读取关联事件…','muted');section.append(el('h3','本片段记录的事件'),status);d.append(section);
  api('events.lifecycle',{observation_key:row.event_key}).then(({nodes=[]})=>{
   if(!section.isConnected)return;
   status.textContent=nodes.length?'':'事件节点尚未同步到本机';
   for(const item of nodes){
    const card=el('article',undefined,'life-event');
    card.append(el('h4',[MeshRules.renderVideoPersonText(item,'activity_label',s?.data),lifecyclePhases[item.phase]].filter(Boolean).join(' · ')),el('p',MeshRules.videoPublicText(MeshRules.renderVideoPersonText(item,'activity_context',s?.data))));
    appendEventLifecycleLink(card,item);section.append(card);
   }
  }).catch(error=>{if(section.isConnected)status.textContent=error.message});
 }
 appendObservationMedia(d,row,{fallbackFrames:1});
 const raw=el('details'),original=el('pre');raw.append(el('summary','原始模型输出'),original);
 raw.addEventListener('toggle',()=>{if(raw.open)original.textContent=row.observation||JSON.stringify(row.analysis||{},null,2)});
 d.append(raw)

}
function appendObservationMedia(host,row,{fallbackFrames=0,videoAvailable=true}={}){
 const frames=el('div',undefined,'analysis-frames'),count=Math.min(4,row.frames?.length||fallbackFrames);host.append(frames);
 for(let i=0;i<count;i++){const cell=el('div',undefined,'analysis-frame');cell.setAttribute('data-media-loading','');frames.append(cell);api('monitor.frame',{owner_node_id:row.owner_node_id,event_key:row.event_key,index:i}).then(image=>{if(!cell.isConnected)return;const img=el('img');watchMediaLoading(cell,img);img.src='data:image/jpeg;base64,'+image.jpeg;img.alt='事件采样截图 '+(i+1);cell.replaceChildren(img,el('small',monitorDate(row.frames?.[i]?.captured_at||image.captured_at)))}).catch(e=>{if(cell.isConnected){cell.removeAttribute('data-media-loading');cell.replaceChildren(el('p',e.message,'muted'))}})}
 if(!videoAvailable)return;
 const player=el('div',undefined,'event-video-player'),video=el('video'),status=el('span','点击播放对应时段录像','event-video-status'),play=btn('▶',loadVideo,'event-video-play');play.setAttribute('aria-label','播放对应录像');video.controls=true;video.preload='none';video.playsInline=true;player.append(video,status,play);host.append(player);const watch=new MutationObserver(()=>{if(!player.isConnected)dispose()});
 function dispose(){if(video.hasAttribute('src')){video.pause();video.removeAttribute('src');video.load()}watch.disconnect()}watch.observe(document.body,{childList:true,subtree:true});let loading=false;
 video.onwaiting=()=>{status.textContent='';player.setAttribute('data-media-loading','')};video.onplaying=()=>{status.textContent='';play.hidden=true;player.removeAttribute('data-media-loading')};video.oncanplay=()=>{if(video.src){status.textContent='';player.removeAttribute('data-media-loading')}};video.onerror=()=>{player.removeAttribute('data-media-loading');status.textContent='录像暂不可用';play.hidden=false};
 async function loadVideo(){if(loading)return;if(video.getAttribute('src')){await video.play().catch(()=>{});return}loading=true;play.hidden=true;player.setAttribute('aria-busy','true');player.setAttribute('data-media-loading','');status.textContent='';try{const seekAt=Number(row.started_ms)||+new Date(row.frames?.[0]?.captured_at||row.at||row.timestamp),at=Number(row.ended_ms)||+new Date(row.at||row.timestamp),deadline=Date.now()+90000;let segment;do{const r=await api('recordings.list',{device:row.camera,from_ms:at,to_ms:at,limit:12});segment=(r.segments||[]).filter(x=>at>=x.started_ms&&at<=x.ended_ms&&(x.complete||!x.file?.endsWith('.mp4'))).sort((a,b)=>Number(b.complete)-Number(a.complete))[0];if(segment)break;if(Date.now()-at>90000)throw Error('该时段录像暂不可用，可能已滚动清理或来源终端离线');await sleep(2000)}while(player.isConnected&&Date.now()<deadline);if(!player.isConnected)return;if(!segment)throw Error('录像尚未同步完成，请稍后重试');const r=await api('recordings.open',{device:segment.owner_node_id||row.owner_node_id,file:segment.file,offset_seconds:Math.max(0,(seekAt-segment.started_ms)/1000)});if(!player.isConnected)return;if(r.native_playback){status.textContent='';play.hidden=false;return}appendPlaybackCaptions(host,video,segment.device||row.camera,Number(segment.started_ms),player);video.src=r.url;video.onloadedmetadata=()=>{video.currentTime=Math.max(0,(seekAt-segment.started_ms)/1000)};await video.play().catch(()=>{status.textContent='点击播放';play.hidden=false})}catch(e){if(player.isConnected){status.textContent=e.message;play.hidden=false}}finally{loading=false;player.setAttribute('aria-busy','false');player.removeAttribute('data-media-loading')}}
  video.addEventListener('click',()=>{if(!video.getAttribute('src'))loadVideo()});
}
async function monitorRulesPage(main,s,camera){
 const tabs=el('div',undefined,'camera-monitor-tabs'),list=el('div',undefined,'monitor-rule-grid'),status=el('p','','muted');
 let revision=0;
 tabs.append(btn('新建监控任务',()=>monitorRuleEditor(s,{camera:camera||''},refresh),'primary'));
 main.append(tabs,status,list);
 async function refresh(){
  const request=++revision,selected=camera;
  status.textContent='正在读取…';list.replaceChildren();
  try{
   const data=await api('monitor.tasks');
   if(!main.isConnected||request!==revision)return;
   const rules=Object.values(data.rules||{}).filter(rule=>selected===null||(rule.camera||'')===selected);
   for(const rule of rules){
    const item=el('section',undefined,'monitor-rule-card');
    item.append(el('h3',rule.name||rule.condition),el('p',rule.condition),el('p',monitorActionLabel(rule.action),'muted'),
     el('small',(selected===null?(rule.camera?monitorCameraName(s,rule.camera):'全局')+' · ':'')+(rule.enabled===false?'已暂停':'已启用')+' · 冷却 '+(rule.cooldownSeconds||300)+' 秒'+(rule.oncePerDay?' · 每天一次':'')));
    item.append(toolbar(btn(rule.enabled===false?'启用':'暂停',async()=>{
     await api('rules.save',{...rule,enabled:rule.enabled===false});await refresh();
    }),btn('编辑',()=>monitorRuleEditor(s,rule,refresh)),monitorRemove('删除',async()=>{
     await api('rules.delete',{id:rule.id});await refresh();
    })));
    list.append(item);
   }
   status.textContent=rules.length?'':selected===null?'暂无监控任务。':selected?'当前机位暂无监控任务。':'暂无全局监控任务。';
  }catch(error){if(main.isConnected&&request===revision)status.textContent=error.message}
 }
 await refresh();
}
function monitorGuidancePage(main,s,camera){
 const tabs=el('div',undefined,'camera-monitor-tabs'),content=el('section',undefined,'monitor-rule-card');
 tabs.append(btn('编辑观察要求',()=>monitorGuidance(s,camera,paint),'primary'));
 main.append(tabs,content);
 function paint(){
  const video=cfg('video'),config=camera?video.cameras?.[camera]||{}:video;
  content.replaceChildren(el('p',config.guidance?.trim()||(camera?'沿用全局观察要求。':'尚未设置全局观察要求。')));
 }
 paint();
}
const monitorScopes=new Map();
function openMonitorWorkspace(camera=''){
 monitorScopes.set('视频理解',camera);
 document.querySelectorAll('.modal-layer').forEach(layer=>layer.remove());
 return terminalGo('视频理解');
}
function monitorWorkspace(main,s,page){
 const initial=monitorScopes.get(page)||'';
 const cameras=new Map(monitorCameras(s).map(c=>[c.id,c.name]));
 if(initial&&initial!=='@global'&&!cameras.has(initial))cameras.set(initial,monitorCameraName(s,initial));
 const sections={
  '视频理解':['所有机位',monitorRecordsPage],
  '临时关注':['所有机位',monitorAttentionPage],
  '观察要求':['全局',monitorGuidancePage],
  '监控任务':['所有任务',monitorRulesPage]
 };
 const [defaultScope,paint]=sections[page];
 const rules=page==='监控任务',records=page==='视频理解';
 const workspace=el('section',undefined,'monitor-workspace');main.append(workspace);
 const bar=el('div',undefined,'monitor-workspace-scope'),actions=el('div',undefined,'monitor-workspace-actions');
 const options=[['',defaultScope],...(rules?[['@global','全局任务']]:[]),...cameras];
 const select=monitorSelect(bar,rules||page==='观察要求'?'适用范围':'机位',options,initial);
 if(!records)bar.append(actions);
 const content=el('section',undefined,'monitor-workspace-content');
 workspace.append(bar,content);
 async function show(){
  const scope=select.value;
  monitorScopes.set(page,scope);
  bar.querySelectorAll(':scope > select,:scope > input,:scope > button').forEach(control=>control.remove());
  const section=el('div');content.replaceChildren(section);
  const result=paint(section,s,rules?(scope==='@global'?'':scope||null):scope,records?bar:undefined);
  const toolbar=section.querySelector(':scope > .camera-monitor-tabs, :scope > .toolbar');
  actions.replaceChildren(...(toolbar?[...toolbar.children]:[]));toolbar?.remove();
  await result;
 }
 const load=()=>show().catch(error=>notify(error.message));
 select.onchange=load;
 void load();
}
function appendCameraMonitoringActions(actions,s,camera){
 actions.append(btn('查看该机位的监控',()=>openMonitorWorkspace(camera)),
  btn('高级设置',()=>openCameraAdvanced(s,camera)));
}
function openCameraAdvanced(s,camera){
 const target=s.terminals?.find(t=>t.id===camera)||{id:camera,name:monitorCameraName(s,camera),external:true};
 terminalAdvancedSettings(modal('高级设置 · '+monitorCameraName(s,camera),{stack:true}),s,target,true);
}
function terminalAdvancedSettings(panel,s,target,hasVideo){
 const camera=hasVideo?host=>monitorCameraAdvanced(host,s,target.id):null;
 if(nightSettingsAvailable(target,s))nightAdvancedSettings(target,panel,camera);
 else if(camera)camera(panel);
}
function monitorCameraAdvanced(panel,s,camera){
 const config=cfg('video'),local=config.cameras?.[camera]||{},global=Number(config.changeThreshold??.02)*100;
 const section=el('section',undefined,'camera-sensitivity'),header=el('div',undefined,'camera-sensitivity-heading');
 const title=el('div');title.append(el('h3','画面变化灵敏度'),el('p','变化达到阈值时才进入送审筛选。阈值越低，越容易捕捉细小动作。','muted'));
 const current=el('output',undefined,'camera-sensitivity-value');header.append(title,current);
 const options=el('div',undefined,'camera-sensitivity-modes');options.setAttribute('role','group');options.setAttribute('aria-label','阈值来源');
 let custom=Number.isFinite(local.changeThreshold);
 const inherit=btn('跟随全局',()=>{custom=false;paint()}),individual=btn('单独设置',()=>{custom=true;paint()});options.append(inherit,individual);
 const controls=el('div',undefined,'camera-sensitivity-controls'),range=el('input'),number=el('input');
 range.type='range';range.min='.1';range.max='15';range.step='.1';range.setAttribute('aria-label','变化阈值滑块');
 number.type='number';number.min='.1';number.max='100';number.step='.1';number.value=String(Number(((local.changeThreshold??global/100)*100).toFixed(2)));number.setAttribute('aria-label','变化阈值百分比');
 const numeric=el('div',undefined,'camera-sensitivity-number');numeric.append(number,el('span','%','muted'));controls.append(range,numeric);
 const hint=el('p',undefined,'muted'),status=el('span',undefined,'muted');status.setAttribute('role','status');
 const save=btn('保存设置',async()=>{
  const value=custom?Number(number.value):global;
  if(!Number.isFinite(value)||value<.1||value>100){status.textContent='请输入 0.1 到 100 之间的百分比。';number.focus();return}
  save.disabled=true;
  try{
   await api('configure',{key:'video',value:{cameras:{[camera]:{changeThreshold:custom?value/100:null}}},patch:true});
   status.textContent='已保存';scheduleRefresh();
  }finally{save.disabled=false}
 },'primary');
 const actions=toolbar(save,status);section.append(header,options,controls,hint,actions);panel.append(section);
 function paint(){
  inherit.setAttribute('aria-pressed',String(!custom));individual.setAttribute('aria-pressed',String(custom));
  range.disabled=number.disabled=!custom;
  const value=custom?Number(number.value):global;
  range.value=String(value);current.textContent=value>0?Number(value.toFixed(2))+'%':'—';
  hint.textContent=custom?'滑块覆盖常用范围。更高阈值可直接输入。':'全局阈值 '+Number(global.toFixed(2))+'%，随全局设置更新。';
  status.textContent='';
 }
 range.oninput=()=>{number.value=range.value;paint()};number.oninput=paint;paint();
}
function monitorActionLabel(a={}){return a.type==='speak'?'播报“'+a.text+'”':a.type==='power'?(a.enabled?'打开':'关闭')+'设备 '+(a.device_name||a.did):a.type==='property'?'调整设备属性 '+a.did:a.type==='ha'?a.entity_id+' · '+a.service:'未配置动作'}
function monitorRemove(text,fn){const b=btn(text,async()=>{if(b.dataset.confirm!=='yes'){b.dataset.confirm='yes';b.textContent='再次点击确认删除';setTimeout(()=>{b.dataset.confirm='';b.textContent=text},8000);return}await fn()});return b}
async function monitorRuleEditor(s,rule={},onSaved=()=>{}){
 const d=modal(rule.id?'编辑监控任务':'新建监控任务',{stack:true}),name=field(d,'任务名称',rule.name||''),condition=el('textarea');condition.value=rule.condition||'';condition.placeholder='例如：看到猫跳上餐桌时';d.append(el('label','触发条件'),condition);const camera=monitorSelect(d,'适用机位',[['','所有摄像头'],...monitorCameras(s).map(c=>[c.id,c.name])],rule.camera||''),cooldown=field(d,'冷却时间 / 秒',rule.cooldownSeconds||300,'number'),once=monitorSelect(d,'触发次数',[['false','满足条件且冷却结束时'],['true','每天最多一次']],String(!!rule.oncePerDay)),type=monitorSelect(d,'满足条件时执行',[['speak','播报提醒'],['power','开关米家设备'],['property','设置米家属性'],['ha','执行 Home Assistant 操作']],rule.action?.type||'speak'),body=el('div');d.append(body);
 const stillnessMode=monitorSelect(d,'触发方式',[['direct','满足条件时执行'],['still','目标持续少动后复核']],rule.stillness?'still':'direct');
 const stillnessFields=el('div'),stillnessSeconds=field(stillnessFields,'观察时长 / 秒',rule.stillness?.seconds??120,'number'),stillnessBudget=field(stillnessFields,'累计变化阈值',rule.stillness?.motionBudget??.12,'number');
 stillnessSeconds.min=10;stillnessSeconds.max=1800;stillnessBudget.min=.01;stillnessBudget.max=10;stillnessBudget.step=.01;
 stillnessFields.append(el('small','模型确认目标出现后开始观察。持续少动达标后复核，确认符合条件才执行。'));d.append(stillnessFields);
 stillnessMode.onchange=()=>stillnessFields.hidden=stillnessMode.value!=='still';stillnessMode.onchange();
 let inputs={};let devices=[];
 async function paint(){body.replaceChildren();inputs={};const a=rule.action||{};if(type.value==='speak'){inputs.text=field(body,'播报内容',a.text||'')}else if(type.value==='ha'){inputs.entity=field(body,'实体 ID',a.entity_id||'');inputs.domain=field(body,'服务域',a.domain||'homeassistant');inputs.service=field(body,'服务名称',a.service||'turn_off');inputs.data=el('textarea');inputs.data.value=JSON.stringify(a.data||{});body.append(el('label','附加参数（JSON，可留空）'),inputs.data)}else if(['power','property'].includes(type.value)){if(!devices.length)devices=(await api('devices')).devices||[];const list=devices.filter(x=>x.did).map(x=>[x.did,x.name||x.did]);if(a.did&&!list.some(x=>x[0]===a.did))list.push([a.did,a.did]);inputs.did=monitorSelect(body,'设备',list,a.did||list[0]?.[0]);if(type.value==='power')inputs.enabled=monitorSelect(body,'操作',[['true','打开'],['false','关闭']],String(a.enabled!==false));else{inputs.siid=field(body,'服务 ID（siid）',a.siid||'','number');inputs.piid=field(body,'属性 ID（piid）',a.piid||'','number');inputs.value=field(body,'属性值（数字、true/false 或文字）',a.value==null?'':String(a.value))}}else body.append(el('p','现有动作会随任务保留。','muted'))}
 type.onchange=paint;await paint();d.append(btn('保存监控任务',async()=>{let action={type:type.value};if(!['speak','ha','power','property'].includes(type.value))action={...rule.action};else if(type.value==='speak')action.text=inputs.text.value.trim();else if(type.value==='ha')Object.assign(action,{entity_id:inputs.entity.value.trim(),domain:inputs.domain.value.trim(),service:inputs.service.value.trim(),data:inputs.data.value.trim()?JSON.parse(inputs.data.value):{}});else{action.did=inputs.did.value;action.device_name=devices.find(x=>x.did===action.did)?.name||rule.action?.device_name||action.did;if(type.value==='power')action.enabled=inputs.enabled.value==='true';else{let value=inputs.value.value;try{value=JSON.parse(value)}catch{}Object.assign(action,{siid:+inputs.siid.value,piid:+inputs.piid.value,value})}}await api('rules.save',{...rule,name:name.value.trim(),condition:condition.value.trim(),camera:camera.value,cooldownSeconds:+cooldown.value,oncePerDay:once.value==='true',enabled:rule.enabled!==false,action,stillness:stillnessMode.value==='still'?{seconds:+stillnessSeconds.value,motionBudget:+stillnessBudget.value}:null});d.remove();await onSaved()},'primary'));
}
function monitorGuidance(s,camera,onSaved=()=>{}){const c=cfg('video'),local=camera?c.cameras?.[camera]||{}:c,d=modal(camera?monitorCameraName(s,camera)+' · 观察要求':'全局观察要求',{stack:true}),text=el('textarea');text.value=local.guidance||'';text.placeholder='希望重点观察什么，以及哪些变化值得记录';d.append(el('label','分析要求'),text);const clip=field(d,'片段最长 / 秒',local.clipSeconds??c.clipSeconds??4,'number'),settle=field(d,'画面静止多久结束片段 / 秒',local.settleSeconds??c.settleSeconds??1,'number');clip.min='.333';clip.max='4';clip.step='.1';settle.min='.333';settle.max='4';settle.step='.1';d.append(el('p','本地约每秒检查3帧。亮度差超过25的像素才计入变化面积；达到阈值才起片，普通静止画面不送模型。机位变化阈值可在高级设置中调整。','muted'));if(camera)d.append(btn('高级设置',()=>openCameraAdvanced(s,camera)),btn('设置电视区域',()=>monitorScreenRegion(s,camera)));d.append(btn('保存观察要求',async()=>{const patch={guidance:text.value.trim(),clipSeconds:+clip.value,settleSeconds:+settle.value};if(!(patch.clipSeconds>=.333&&patch.clipSeconds<=4&&patch.settleSeconds>=.333&&patch.settleSeconds<=4))throw Error('片段和静止时长应在0.333–4秒');const result=await api('configure',{key:'video',value:camera?{cameras:{[camera]:patch}}:patch,patch:true});const previous=cfg('video');(state?.data||s.data)['config/video']=result.value||(camera?{...previous,cameras:{...previous.cameras,[camera]:{...previous.cameras?.[camera],...patch}}}:{...previous,...patch});d.remove();notify('观察要求已保存');onSaved();scheduleRefresh()},'primary'))}
async function monitorAttentionPage(main,s,camera){
 const head=toolbar(btn('新增临时关注',()=>monitorAttentionEditor(s,{camera:camera||monitorCameras(s)[0]?.id||''},refresh),'primary'));
 const description=el('p','写下关注要求，管家自动安排检查周期、截图数量和处理流程。最多同时关注两个机位，单次最长 2 小时。','muted');
 const grid=el('div',undefined,'monitor-rule-grid');
 const status=el('p','','muted');
 main.append(head,description,status,grid);
 let revision=0;
 async function refresh(){
  const request=++revision;
  status.textContent='正在读取…';
  try{
   const data=await api('monitor.tasks');
   if(!main.isConnected||request!==revision)return;
   grid.replaceChildren();
   for(const [key,task] of Object.entries(data.attention||{})){
    if(camera&&task.camera!==camera)continue;
    const id=key.split('/').pop(),active=task.enabled!==false&&task.expiresAt>Date.now();
    const item=el('section',undefined,'monitor-rule-card');
    item.append(el('h3',task.text),el('p',active?'进行中 · '+monitorDate(task.expiresAt)+' 结束':'已结束'),
     el('small',(!camera?monitorCameraName(s,task.camera)+' · ':'')+(task.plan?'每 '+task.plan.intervalSeconds+' 秒检查 · '+task.plan.frameCount+' 张截图拼接':'等待生成快速检查计划')));
    const runtime=data.attentionRuntime?.['runtime/attention/'+id];
    if(runtime)item.append(el('p',runtime.error||('最近检查：'+(runtime.label||'等待画面')+(runtime.checked_at?' · '+monitorDate(runtime.checked_at):'')),'muted'));
    if(task.plan){item.append(el('small',task.plan.localReminder?'监控终端：本机同时提醒':'监控终端：不在本机提醒'));const detail=el('details'),summary=el('summary','管家生成的检查与处理流程');detail.append(summary,el('p',task.plan.question));for(const result of task.plan.results||[]){const names={record:'记录',review:'复核',notify:'发送通知',stop:'结束关注'};detail.append(el('p',result.label+'：'+result.criterion+'；'+(result.steps.length?result.steps.map(step=>(names[step.type]||step.type)+'：'+step.text).join(' → '):'继续观察')+'（连续 '+result.confirmations+' 次，间隔至少 '+result.cooldownSeconds+' 秒）'))}item.append(detail)}
    item.append(toolbar(
     btn(active?'调整关注':'再次关注',()=>monitorAttentionEditor(s,{...task,id},refresh)),
     ...(active&&task.plan?[btn('高级设置',()=>monitorAttentionAdvanced(s,{...task,id},refresh))]:[]),
     monitorRemove(active?'停止关注':'移除记录',async()=>{
      await api('attention.stop',{attentionId:id});await refresh();
     })
    ));
    grid.append(item);
   }
   status.textContent=grid.childElementCount?'':camera?'当前机位暂无临时关注。':'暂无临时关注。';
  }catch(error){if(main.isConnected&&request===revision)status.textContent=error.message}
 }
 await refresh();
}
function monitorAttentionEditor(s,task,onSaved){
 const d=modal(task.id?'调整临时关注':'新增临时关注',{stack:true});
 const text=el('textarea');text.value=task.text||'';text.placeholder='希望管家重点注意什么';
 d.append(el('label','关注内容'),text);
 const cameras=new Map(monitorCameras(s).map(c=>[c.id,c.name]));
 if(task.camera&&!cameras.has(task.camera))cameras.set(task.camera,monitorCameraName(s,task.camera));
 const camera=monitorSelect(d,'机位',[...cameras],task.camera||cameras.keys().next().value||'');
 d.append(el('small','只需描述关注要求，包括希望关注多久、什么情况需要处理。检查配置和处理流程由管家生成。','muted'),btn('生成计划并开始关注',async()=>{
  if(!camera.value)throw Error('请选择可用机位');
  await api('attention',{attentionId:task.id||'',text:text.value.trim(),camera:camera.value});
  d.remove();await onSaved();
 },'primary'));
}
function monitorAttentionAdvanced(s,task,onSaved){
 const d=modal('临时关注 · 高级设置',{stack:true}),plan=structuredClone(task.plan);
 d.classList.add('attention-advanced');
 d.append(el('p','以下默认值由管家生成，可按需要调整。修改关注描述后会重新生成计划。','muted'));
 const controls=el('div',undefined,'attention-settings-grid');d.append(controls);
 const interval=field(controls,'送审周期 / 秒',plan.intervalSeconds,'number'),count=field(controls,'每次拼图张数',plan.frameCount,'number'),duration=field(controls,'关注时长 / 分钟',plan.durationMinutes,'number');
 interval.min=1;interval.max=300;count.min=1;count.max=6;duration.min=1;duration.max=120;
 const local=monitorSelect(controls,'监控终端本机提醒',[['false','不在本机提醒'],['true','本机同时提醒']],String(plan.localReminder));
 const people=Object.entries(s.data||{}).filter(([key,p])=>/^people\/[^/]+\/profile$/.test(key)&&p.kind==='person'&&!['observed','removed','merged'].includes(p.status)).map(([key,p])=>[key.split('/')[1],p.name]);
 const creator=monitorSelect(d,'发起人（未识别时可补充）',[['','尚未确认'],...people],task.creator_member_id||'');
 d.append(el('small','优先通知观看此路视频的其他终端；无人观看则找发起人所在房间；找不到则向所有其他终端推送截图。监控终端始终单独服从本机提醒设置。','muted'));
 const question=el('textarea');question.value=plan.question;question.maxLength=600;d.append(el('label','快速判断要求'),question);
 const unknown=field(d,'证据不足时返回的标签',plan.unknownLabel);
 const results=el('div');d.append(results);
 function paint(){
  results.replaceChildren();
  for(const [index,result] of plan.results.entries()){
   const section=el('section',undefined,'attention-result-editor');
   const label=field(section,'结果标签',result.label);label.maxLength=12;label.oninput=()=>result.label=label.value;
   const criterion=field(section,'判定依据',result.criterion);criterion.maxLength=160;criterion.oninput=()=>result.criterion=criterion.value;
   const row=el('div',undefined,'attention-settings-grid');section.append(row);
   const confirms=field(row,'连续确认次数',result.confirmations,'number'),cooldown=field(row,'处理冷却 / 秒',result.cooldownSeconds,'number');confirms.min=1;confirms.max=5;cooldown.min=1;cooldown.max=3600;
   confirms.oninput=()=>result.confirmations=+confirms.value;cooldown.oninput=()=>result.cooldownSeconds=+cooldown.value;
   section.append(el('h4','按顺序执行的处理步骤'));
   for(const [i,step] of result.steps.entries()){
    const wrap=el('div',undefined,'attention-step-editor');
    const type=monitorSelect(wrap,'步骤 '+(i+1),[['record','记录事实'],['review','主任务复核（确认后继续）'],['notify','发送通知'],['stop','结束关注']],step.type);type.onchange=()=>step.type=type.value;
    const text=field(wrap,'处理要求 / 通知内容',step.text);text.maxLength=240;text.oninput=()=>step.text=text.value;
    wrap.append(btn('移除此步骤',()=>{result.steps.splice(i,1);paint()}));section.append(wrap);
   }
   section.append(toolbar(btn('添加步骤',()=>{if(result.steps.length>=4)throw Error('每个结果最多4个步骤');result.steps.push({type:'record',text:'记录本次检查事实'});paint()}),btn('删除此结果',()=>{plan.results.splice(index,1);paint()})));
   results.append(section);
  }
 }
 paint();
 d.append(btn('添加结果标签',()=>{if(plan.results.length>=8)throw Error('最多8种结果');plan.results.push({label:'新状态',criterion:'填写直接可见的判定依据',confirmations:1,cooldownSeconds:30,steps:[]});paint()}),btn('保存高级设置',async()=>{
  Object.assign(plan,{intervalSeconds:+interval.value,frameCount:+count.value,durationMinutes:+duration.value,localReminder:local.value==='true',question:question.value.trim(),unknownLabel:unknown.value.trim()});
  const checked=MeshRules.attentionPlan(plan);
  await api('attention.configure',{attentionId:task.id,expected_revision:task.revision,plan:checked,creator_member_id:creator.value});d.remove();await onSaved();
 },'primary'));
}

function monitorRegionPicker(jpeg,initial,onSelect){
 const surface=el('div',undefined,'monitor-region-picker'),image=el('img'),box=el('span',undefined,'monitor-region-selection');
 image.src='data:image/jpeg;base64,'+jpeg;image.alt='用于框选的机位画面';image.draggable=false;
 surface.append(image,box);
 let start=null,active=null;
 const draw=r=>{box.hidden=!r;if(r)Object.assign(box.style,{left:r[0]*100+'%',top:r[1]*100+'%',width:r[2]*100+'%',height:r[3]*100+'%'})};
 const point=e=>{const b=surface.getBoundingClientRect();return [Math.max(0,Math.min(1,(e.clientX-b.left)/b.width)),Math.max(0,Math.min(1,(e.clientY-b.top)/b.height))]};
 const region=(a,b)=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1])];
 surface.onpointerdown=e=>{if(e.button!==0)return;start=point(e);active=e.pointerId;surface.setPointerCapture(active);draw(null)};
 surface.onpointermove=e=>{if(active===e.pointerId)draw(region(start,point(e)))};
 surface.onpointerup=e=>{if(active!==e.pointerId)return;const r=region(start,point(e));active=null;if(r[2]<.02||r[3]<.02){draw(initial);return}initial=r;draw(r);onSelect(r)};
 surface.onpointercancel=()=>{active=null;draw(initial)};
 draw(initial);
 return surface;
}
async function monitorDetailCrop(row){
 const d=modal('原始录像细节'),status=el('p','正在从原始录像取帧…','muted'),view=el('div'),result=el('div');
 d.append(status,view,result);
 try{
  const data=await api('life.detail',{event_key:row.event_key});
  if(!d.isConnected)return;
  let region=null;
  const apply=btn('查看所选区域',async()=>{if(!region)return;apply.disabled=true;try{const crop=await api('life.detail',{event_key:row.event_key,at_ms:data.at_ms,region});const image=el('img');image.src='data:image/jpeg;base64,'+crop.jpeg;image.alt='从原始录像裁出的选区';image.className='monitor-detail-image';result.replaceChildren(image)}finally{apply.disabled=false}});
  apply.disabled=true;
  view.append(monitorRegionPicker(data.jpeg,null,value=>{region=value;apply.disabled=false}),apply);
  status.textContent=monitorDate(data.at_ms)+' · 可在画面上框选物品附近';
 }catch(e){status.textContent=e.message}
}
async function monitorScreenRegion(s,camera){
 const d=modal(monitorCameraName(s,camera)+' · 电视区域'),status=el('p','正在读取当前画面…','muted'),view=el('div');
 const cameraConfig=cfg('video').cameras?.[camera]||{};
 let region=cameraConfig.screenRegion||null;
 async function save(value){
  await api('configure',{key:'video',value:{cameras:{[camera]:{screenRegion:value,screenRegionSavedAt:Date.now()}}},patch:true});
  d.remove();notify(value?'电视区域已保存':'电视区域已清除');scheduleRefresh();
 }
 const apply=btn('保存电视区域',()=>save(region),'primary');apply.disabled=true;
 d.append(status,view,toolbar(apply,btn('清除区域',()=>save(null))));
 try{
  const [picture,result]=await Promise.all([api('camera.preview',{device:camera}),api('life.screen.suggest',{camera}).catch(()=>({}))]);
  if(!d.isConnected)return;
  const moved=!!region&&(result?.moved_at||0)>(cameraConfig.screenRegionSavedAt||0);
  if(moved)region=null;
  const suggested=!region&&result?.suggestion?.box;
  if(suggested){region=suggested;apply.disabled=false}
  view.append(monitorRegionPicker(picture.jpeg,region,value=>{region=value;apply.disabled=value[2]*value[3]>.35;status.textContent=apply.disabled?'选区不能超过画面面积的35%':'框内变化将不触发送审，框外变化仍按正常阈值处理。'}));
  status.textContent=suggested?'已标出两段画面中一致的疑似屏幕区域，确认后保存。':moved?'机位画面已移动，原电视区域已停用。请重新框选。':'框选电视屏幕内侧，避免盖住周围活动区域。';
 }catch(e){status.textContent=e.message}
}

function showAttentionNotification(event){
 if(document.visibilityState==='hidden')return;
 localHouseholdApi('attention.ack',{delivery_id:event.delivery_id}).catch(()=>{});
 $('#standby').hidden=true;
 const previous=[...document.querySelectorAll('[data-attention-notice]')].find(n=>n.dataset.attentionNotice===event.id);previous?.remove();
 const image=[...document.querySelectorAll('img[data-terminal]')].find(n=>n.dataset.terminal===event.camera&&n.isConnected);
 const host=!document.getElementById('attention-focus')&&(image?.closest('.terminal-preview,.terminal-preview-wrap,.camera-preview')||image?.parentElement);
 const panel=host?el('section',undefined,'attention-notification-overlay'):modal('关注提醒');
 panel.onclick=e=>e.stopPropagation();panel.dataset.attentionNotice=event.id;panel.setAttribute('role','alert');
 panel.append(el('strong',event.label),el('p',event.text));
 if(event.jpeg){const photo=el('img');photo.src='data:image/jpeg;base64,'+event.jpeg;photo.alt='本次关注判断的现场截图';photo.className='attention-notification-image';panel.append(photo)}
 panel.append(btn('知道了',()=>panel.remove(),'primary'));
 if(host){host.style.position='relative';host.append(panel)}
}

const monitorViewerSession=globalThis.crypto?.randomUUID?.()||('viewer-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
async function reportMonitorViewing(){
 const cameras=document.visibilityState==='visible'?[...new Set([...document.querySelectorAll('img[data-terminal][data-preview-ready]')].filter(image=>{
  const box=image.getBoundingClientRect();return image.isConnected&&Date.now()-Number(image.dataset.previewAt||0)<6000&&box.width>0&&box.height>0&&box.bottom>0&&box.right>0&&box.top<innerHeight&&box.left<innerWidth;
 }).map(image=>image.dataset.terminal))].slice(0,16):[];
 try{await localHouseholdApi('monitor.view',{session:monitorViewerSession,cameras})}catch{}
}
setInterval(reportMonitorViewing,4000);
document.addEventListener('visibilitychange',reportMonitorViewing);


let attentionFocusBusy=false,attentionPausePrompt='',attentionFocusSnapshot;
function attentionClock(ms){const seconds=Math.max(0,Math.floor(ms/1000));return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')}
async function attentionFocusAction(action,tasks){for(const task of tasks)await localHouseholdApi('attention.lifecycle',{attentionId:task.id,action});attentionPausePrompt='';await refreshAttentionFocus()}
function attentionFocusChoice(tasks,paused=false){
 const d=modal(paused?'关注已暂停':'是否结束关注？',{stack:true});
 d.append(el('p',paused?'应用进入后台后已停止采样、模型检查和通知处理。请选择恢复关注，或结束本次关注。':'结束后将停止这些任务的快速检查与后续处理。'));
 if(paused)d.append(btn('恢复关注',async()=>{await attentionFocusAction('resume',tasks);d.remove()},'primary'));
 d.append(btn(tasks.length>1?'结束全部关注':'结束关注',async()=>{await attentionFocusAction('stop',tasks);d.remove()},paused?'':'primary'));
 if(!paused)d.append(btn('继续关注',()=>d.remove()));
}
async function refreshAttentionFocus(){
 if(attentionFocusBusy||document.visibilityState==='hidden')return;
 attentionFocusBusy=true;
 try{
  const data=await localHouseholdApi('attention.focus'),tasks=data.tasks||[];attentionFocusSnapshot=data;
  let page=document.getElementById('attention-focus');
  if(!tasks.length){page?.remove();attentionPausePrompt='';return}
  if(!page){page=el('section',undefined,'attention-focus');page.id='attention-focus';page.setAttribute('aria-label','实时关注状态');page.setAttribute('tabindex','0');document.body.append(page);page.onclick=()=>attentionFocusChoice(attentionFocusSnapshot.tasks,attentionFocusSnapshot.tasks.every(t=>t.paused));page.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();page.click()}}}
  const paused=tasks.filter(t=>t.paused),at=data.now||Date.now();
  const header=el('header');header.append(el('small','BUTLERLINK · 实时关注'),el('h1',tasks.every(t=>t.paused)?'关注已暂停':'正在为你留意'));
  const grid=el('div',undefined,'attention-focus-grid');
  for(const task of tasks){
   const runtime=task.runtime||{},usage=runtime.usage||{},elapsed=(task.active_ms||0)+(task.paused?0:Math.max(0,at-(task.active_since||task.createdAt||at)));
   const card=el('article',undefined,'attention-focus-task');
   card.append(el('h2',task.text),el('p',task.paused?'已暂停 · 等待恢复':'每 '+task.plan.intervalSeconds+' 秒检查 · '+task.plan.frameCount+' 张截图','muted'),el('div',attentionClock(elapsed),'attention-focus-clock'));
   card.append(el('small','已关注 · 剩余 '+attentionClock(task.paused?task.remaining_ms:task.expiresAt-at)));
   const verdict=runtime.error||runtime.label||(task.paused?'暂停检查':'等待首轮检查');card.append(el('strong',verdict,'attention-focus-result'));
   card.append(el('p','累计 '+Number(usage.total_tokens||0).toLocaleString()+' tokens','attention-focus-usage'),el('small','输入 '+(usage.input_tokens||0)+' · 输出 '+(usage.output_tokens||0)+' · 已回报用量 '+(usage.reported_calls||0)+' 次'));
   if(runtime.checked_at)card.append(el('small','最近判断 '+new Date(runtime.checked_at).toLocaleTimeString('zh-CN')+(runtime.elapsed_ms?' · '+(runtime.elapsed_ms/1000).toFixed(2)+' 秒':'')));
   grid.append(card);
  }
  page.replaceChildren(header,grid,el('p','轻点屏幕，可选择结束关注','attention-focus-hint'));
  if(paused.length){const signature=paused.map(t=>t.id+':'+t.revision).sort().join('|');if(attentionPausePrompt!==signature){attentionPausePrompt=signature;attentionFocusChoice(paused,true)}}
 }catch{document.getElementById('attention-focus')?.remove()}
 finally{attentionFocusBusy=false}
}
document.addEventListener('visibilitychange',()=>{
 localHouseholdApi('attention.foreground',{foreground:document.visibilityState!=='hidden'}).catch(()=>{});
 if(document.visibilityState!=='hidden')refreshAttentionFocus();
});
setInterval(refreshAttentionFocus,1000);

async function refreshAttentionInbox(){if(document.visibilityState==='hidden')return;try{const data=await localHouseholdApi('attention.inbox');for(const notice of data.notifications||[])showAttentionNotification(notice)}catch{}}
setInterval(refreshAttentionInbox,5000);

if(typeof window!=='undefined')window.addEventListener('pagehide',()=>{localHouseholdApi('attention.foreground',{foreground:false}).catch(()=>{})});
