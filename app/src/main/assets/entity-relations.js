const relationKinds={person:'人物',object:'物品',device:'设备',room:'房间',terminal:'终端'};
const relationEndpoint=e=>e?.name||e?.id||'';
const relationStatus=r=>r.status==='confirmed'?'住户确认':'资料推断';
function entityRelationField(parent,title,initial){
 const section=el('fieldset',undefined,'relation-endpoint');
 section.append(el('legend',title));
 const kind=el('select'),input=el('input'),choices=el('select');
 for(const [id,label] of Object.entries(relationKinds))kind.add(new Option(label,id));
 input.placeholder='输入名称';input.type='search';kind.setAttribute('aria-label',title+'类型');
 choices.setAttribute('aria-label',title);choices.add(new Option(initial?relationEndpoint(initial):'请先查找实体',initial?.id||''));
 const entities=new Map(initial?[[initial.id,initial]]:[]);
 kind.value=initial?.kind||'person';
 async function search(){
  const selectedKind=kind.value,query=input.value.trim();
  const result=await api('relations.entities',{kind:selectedKind,query});
  if(kind.value!==selectedKind||input.value.trim()!==query)return;
  entities.clear();choices.replaceChildren(new Option('请选择实体',''));
  for(const row of result.entities||[]){
   if(!row.id||!row.name)continue;
   entities.set(row.id,{kind:selectedKind,id:row.id,name:row.name});
   choices.add(new Option([row.name,row.room||row.category].filter(Boolean).join(' · '),row.id));
  }
  if(entities.size===1)choices.selectedIndex=1;
 }
 kind.onchange=()=>{entities.clear();choices.replaceChildren(new Option('请先查找实体',''))};
 input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();void search().catch(e=>notify(e.message))}};
 section.append(kind,input,btn('查找',search),choices);parent.append(section);
 return ()=>entities.get(choices.value);
}
async function showRelationEvidence(mount,keys){
 const rows=await Promise.allSettled(keys.slice(0,8).map(event_id=>api('events.query',{event_id,from:'1970-01-01T00:00:00.000Z',local_only:true,limit:1})));
 mount.replaceChildren();
 for(let i=0;i<rows.length;i++){
  const row=rows[i].value?.records?.[0];
  mount.append(el('p',row?[monitorDate(row.at),row.text].filter(Boolean).join(' · '):'证据暂未同步或已清理','muted'));
 }
}
async function editEntityRelation(relation,anchor,refresh){
 const d=modal(relation?'编辑关系':'添加关系',{stack:true});
 const from=entityRelationField(d,'起点',relation?.from||anchor),to=entityRelationField(d,'终点',relation?.to);
 const name=field(d,'关系名称',relation?.name||'');
 const description=el('textarea');description.value=relation?.description||'';description.rows=3;description.placeholder='说明这条关系及判断依据';
 const descriptionLabel=el('label','详细说明');descriptionLabel.append(description);d.append(descriptionLabel);
 const status=el('select');status.add(new Option('住户确认','confirmed'));status.add(new Option('资料推断','inferred'));status.value=relation?.status||'confirmed';
 const statusLabel=el('label','关系状态');statusLabel.append(status);d.append(statusLabel);
 const core=el('fieldset',undefined,'relation-core-options');core.append(el('legend','纳入核心资料'));
 let coreTouched=!!relation;
 const defaults=relation?.core_targets||(relation?.status==='confirmed'&&/^(夫妻|配偶|妻子|丈夫|婚姻关系)$/.test(relation.name)?['from','to']:
  relation?.status==='confirmed'&&/^(持有|持有者|归属|所有者|拥有|属于|所有权)$/.test(relation.name)?
  ['from','to'].filter(side=>relation[side].kind==='object'):[]);
 const coreChoices=['from','to'].map((side,i)=>{
  const box=el('input'),label=el('label');box.type='checkbox';box.checked=defaults.includes(side);
  box.onchange=()=>{coreTouched=true};
  label.append(box,el('span',i?'终点实体':'起点实体'));core.append(label);return {side,box};
 });
 d.append(core);
 const selected=new Set(relation?.evidence||[]),evidence=el('div',undefined,'relation-evidence');
 d.append(btn('从关联事件选择证据',async()=>{
  if(!from()||!to())throw Error('请先选好两个实体');
  const result=await api('events.query',{entities:[from(),to()],from:new Date(Date.now()-30*86400000).toISOString(),limit:12,local_only:true});
  evidence.replaceChildren();
  for(const row of result.records||[]){
   const label=el('label'),box=el('input');box.type='checkbox';box.checked=selected.has(row.source_key);
   box.onchange=()=>{if(box.checked&&selected.size>=8){box.checked=false;notify('最多选择8条证据');return}
    if(box.checked)selected.add(row.source_key);else selected.delete(row.source_key)};
   label.append(box,el('span',[monitorDate(row.at),row.text].join(' · ')));evidence.append(label);
  }
  if(!result.records?.length)evidence.append(el('p','最近30天没有匹配两个实体的事件','muted'));
 }),evidence);
 d.append(toolbar(btn('保存关系',async()=>{
  if(!from()||!to())throw Error('请先选好两个实体');
  await api('relations.save',{id:relation?.id,from:from(),to:to(),name:name.value,description:description.value,status:status.value,evidence:[...selected],
   ...(coreTouched?{core_targets:coreChoices.filter(({box})=>box.checked).map(({side})=>side)}:{})});
  d.remove();await refresh();
 },'primary')));
}
async function openEntityRelation(id,anchor,refresh){
 const row=await api('relations.get',{id}),d=modal(row.name,{stack:true});
 d.append(el('p',relationEndpoint(row.from)+' → '+relationEndpoint(row.to),'relation-detail-path'),
  el('p',relationStatus(row),'muted'),el('h3','判定说明'),el('p',row.description));
 const evidence=el('div',undefined,'relation-evidence relation-evidence-detail');
 evidence.setAttribute('aria-live','polite');
 evidence.append(el('p',row.evidence?.length?'正在读取证据…':'暂无关联事件证据','muted'));
 d.append(el('h3','判定证据'),evidence);
 if(row.evidence?.length)void showRelationEvidence(evidence,row.evidence);
 d.append(toolbar(btn('编辑',()=>{d.remove();return editEntityRelation(row,anchor,refresh)}),btn('删除关系',()=>{
  const confirm=modal('删除这条关系？',{stack:true});
  confirm.append(el('p',relationEndpoint(row.from)+' · '+row.name+' · '+relationEndpoint(row.to)));
  confirm.append(toolbar(btn('取消',()=>confirm.remove()),btn('确认删除',async()=>{
   await api('relations.delete',{id});confirm.remove();d.remove();await refresh();
  },'danger')));
 })));
}
const relationNodeId=e=>e.kind+':'+e.id;
const relationGlyph={person:'person',object:'book',room:'room',device:'power',terminal:'terminal'};
let relationGraphSerial=0;
function drawRelationGraph(rows,entities,root,select,toggle,open,collapsed,expanded,selected,loadImage,view){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 const make=(tag,attrs={},label)=>{const node=document.createElementNS(svg.namespaceURI,tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v);if(label)node.textContent=label;return node};
 const points=new Map(),center=entities.find(e=>relationNodeId(e)===root),others=entities.filter(e=>relationNodeId(e)!==root);
 const columns=others.length>10?4:3,height=Math.max(260,Math.ceil(others.length/columns)*108+50);
 svg.setAttribute('viewBox','0 0 760 '+height);svg.setAttribute('aria-label','家庭实体关系图');
 if(center)points.set(root,{x:126,y:height/2,e:center});
 others.forEach((e,i)=>{const col=i%columns;points.set(relationNodeId(e),{x:310+col*(370/(columns-1)),y:78+Math.floor(i/columns)*108,e})});
 for(const [id,point] of points)Object.assign(point,view.positions.get(id));
 const world=make('g',{class:'relation-graph-world'});
 svg.append(world);
 const pan=()=>world.setAttribute('transform','translate('+view.x+' '+view.y+')');
 pan();
 let occupied;
 const nodeBounds=()=>[...points.values()].flatMap(({x,y,e})=>[
  {x:x-30,y:y-30,w:60,h:60},
  {x:x-Math.min(76,Array.from(relationEndpoint(e)).length*7+5),y:y+33,w:Math.min(152,Array.from(relationEndpoint(e)).length*14+10),h:22}
 ]);
 const placeLabel=(x,y,w)=>{
  const intersects=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;
  for(const dy of [0,-24,24,-48,48,-72,72,-96,96]){
   for(const dx of [0,-48,48,-96,96]){
    const candidate={x:x+dx-w/2-3,y:y+dy-13,w:w+6,h:26};
    if(occupied.some(box=>intersects(candidate,box)))continue;
    occupied.push(candidate);return [x+dx,y+dy];
   }
  }
  return null;
 };
 const pairs=new Map(),edges=[];
 for(const row of rows){
  const a=points.get(relationNodeId(row.from)),b=points.get(relationNodeId(row.to));if(!a||!b)continue;
  const pair=[relationNodeId(row.from),relationNodeId(row.to)].sort().join('|'),lane=pairs.get(pair)||0;pairs.set(pair,lane+1);
  const link=make('g',{class:'relation-graph-edge',role:'button',tabindex:0,'aria-label':'查看'+row.name+'的判定证据'});
  const width=Math.min(112,Math.max(42,Array.from(row.name).length*12+16));
  const hit=make('path',{class:'relation-edge-hit'}),line=make('path',{class:'relation-edge-line'});
  const leader=make('line',{class:'relation-label-leader'}),rect=make('rect',{width,height:22,rx:7});
  const text=make('text',{'text-anchor':'middle'},Array.from(row.name).slice(0,8).join(''));
  link.append(hit,line,leader,rect,text,make('title',{},row.name));
  edges.push({a,b,lane,width,hit,line,leader,rect,text});
  link.onclick=()=>void open(row.id);
  link.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();void open(row.id)}};
  world.append(link);
 }
 const attrs=(element,values)=>{for(const [key,value] of Object.entries(values))element.setAttribute(key,value)};
 function layoutEdges(){
  occupied=nodeBounds();
  for(const {a,b,lane,width,hit,line,leader,rect,text} of edges){
   const mid=(a.x+b.x)/2+(Math.abs(a.x-b.x)<1?52:0),y=(a.y+b.y)/2-(lane%2?1:-1)*Math.ceil(lane/2)*25;
   const path='M'+a.x+' '+a.y+' Q'+(2*mid-(a.x+b.x)/2)+' '+(2*y-(a.y+b.y)/2)+' '+b.x+' '+b.y;
   hit.setAttribute('d',path);line.setAttribute('d',path);
   const label=placeLabel(mid,y,width);
   rect.style.display=text.style.display=label?'':'none';
   leader.style.display='none';
   if(!label)continue;
   const [lx,ly]=label;
   attrs(rect,{x:lx-width/2,y:ly-11});attrs(text,{x:lx,y:ly+4});
   if(lx!==mid||ly!==y){attrs(leader,{x1:mid,y1:y,x2:lx,y2:ly});leader.style.display=''}
  }
 }
 layoutEdges();
 const defs=make('defs'),clipId='relation-photo-'+(++relationGraphSerial);
 const clip=make('clipPath',{id:clipId,clipPathUnits:'objectBoundingBox'});
 clip.append(make('circle',{cx:.5,cy:.5,r:.5}));defs.append(clip);svg.append(defs);
 const photos=[];
 for(const [id,p] of points){
  const name=relationEndpoint(p.e),characters=Array.from(name);
  const group=make('g',{class:'relation-graph-node','data-kind':p.e.kind,'data-entity':id,role:'button',tabindex:0,'aria-label':name,'aria-pressed':String(id===selected)});
  group.setAttribute('transform','translate('+p.x+' '+p.y+')');
  p.group=group;
  const label=make('text',{x:0,y:47,'text-anchor':'middle'},characters.slice(0,10).join('')+(characters.length>10?'…':''));
  const glyph=make('g',{transform:'translate(-12 -12) scale(.92)'});glyph.innerHTML=terminalIcon(relationGlyph[p.e.kind]).replace(/^<svg[^>]*>/,'').replace(/<\/svg>$/,'');
  group.append(make('circle',{cx:0,cy:0,r:28}),glyph,label);
  if(p.e.kind==='person'||p.e.kind==='object')photos.push({group,glyph,entity:p.e});
  if(expanded.has(id)||id===root&&!collapsed.has(id))group.classList.add('expanded');
  if(collapsed.has(id))group.classList.add('collapsed');
  group.append(make('title',{},name+' · 单击查看资料，双击切换一跳关系'));
  group.onclick=()=>select(p.e);group.ondblclick=event=>{event.preventDefault();toggle(p.e)};
  group.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();if(e.key==='Enter')toggle(p.e);else select(p.e)}};world.append(group);
 }
 let drag=null,suppressClickUntil=0;
 function cursorPosition(event){
  return new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());
 }
 svg.addEventListener('pointerdown',event=>{
  if(drag||event.button!==0||event.target.closest('.relation-graph-edge'))return;
  const id=event.target.closest('[data-entity]')?.dataset.entity;
  const point=points.get(id),origin=cursorPosition(event);
  drag={pointer:event.pointerId,origin,screenX:event.clientX,screenY:event.clientY,id,point,x:point?.x??view.x,y:point?.y??view.y,moved:false};
  suppressClickUntil=0;
 });
 svg.addEventListener('pointermove',event=>{
  if(drag?.pointer!==event.pointerId)return;
  if(!drag.moved){
   if(Math.hypot(event.clientX-drag.screenX,event.clientY-drag.screenY)<5)return;
   drag.moved=true;svg.setPointerCapture(event.pointerId);svg.classList.add('dragging');
  }
  const position=cursorPosition(event),x=drag.x+position.x-drag.origin.x,y=drag.y+position.y-drag.origin.y;
  if(drag.point){
   Object.assign(drag.point,{x,y});view.positions.set(drag.id,{x,y});
   drag.point.group.setAttribute('transform','translate('+x+' '+y+')');layoutEdges();
  }else{Object.assign(view,{x,y});pan()}
 });
 function finishDrag(event){
  if(drag?.pointer!==event.pointerId)return;
  if(drag.moved)suppressClickUntil=performance.now()+400;
  drag=null;svg.classList.remove('dragging');
 }
 for(const type of ['pointerup','pointercancel','lostpointercapture','pointerleave'])svg.addEventListener(type,event=>{
  if(type!=='pointerleave'||!drag?.moved)finishDrag(event);
 });
 for(const type of ['click','dblclick'])svg.addEventListener(type,event=>{
  if(event.detail&&performance.now()<suppressClickUntil){event.preventDefault();event.stopImmediatePropagation()}
 },true);
 async function paintPhotos(){
  for(let i=0;i<photos.length&&svg.isConnected;i+=4){
   await Promise.allSettled(photos.slice(i,i+4).map(async ({group,glyph,entity})=>{
    const src=await loadImage(entity);
    if(!src||!group.isConnected)return;
    const image=make('image',{x:-25,y:-25,width:50,height:50,'clip-path':'url(#'+clipId+')',
     preserveAspectRatio:'xMidYMid slice','pointer-events':'none','aria-hidden':'true'});
    image.onload=()=>glyph.setAttribute('visibility','hidden');
    image.onerror=()=>image.remove();
    group.insertBefore(image,glyph);
    image.setAttribute('href',src);
   }));
  }
 }
 queueMicrotask(()=>void paintPhotos());
 return svg;
}
async function paintCoreRelations(mount,kind,id){
 try{
  const core=await api('relations.core',{kind,id});
  const values=kind==='person'?core.spouses:core.holders;
  if(!mount.isConnected)return;
  if(values?.length)mount.append(metricLine(kind==='person'?'配偶':'持有者',values.map(p=>p.name).join('、')));
  for(const edge of core.key_relationships||[])mount.append(metricLine(edge.relation,
   (edge.direction==='incoming'?'← ':'→ ')+(edge.name||edge.id)+(edge.status==='inferred'?' · 推断':'')));
 }catch{}
}
async function entityRelationPanel(parent,anchor){
 const panel=el('section',undefined,'entity-relations'),results=el('div',undefined,'relation-results'),stage=el('div',undefined,'relation-graph-stage'),canvas=el('div',undefined,'relation-canvas'),profile=el('section',undefined,'relation-entity-profile');
 profile.setAttribute('aria-label','实体资料');profile.setAttribute('aria-live','polite');
 const search=el('input');search.type='search';search.placeholder='按关系名或说明筛选';search.setAttribute('aria-label','关系筛选');
 const kind=el('select');kind.setAttribute('aria-label','实体类型');kind.add(new Option('全部类型',''));
 for(const [id,label] of Object.entries(relationKinds))kind.add(new Option(label,id));
 const branches=new Map(),collapsed=new Map();
 const view={x:0,y:0,positions:new Map()};
 let selected=anchor,offset=0,generation=0,selection=0;
 const relationPages=new Map();
 const tools=el('div',undefined,'relation-graph-tools');
 function icon(button,label,path){
  button.title=label;button.setAttribute('aria-label',label);
  button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
  return button;
 }
 const toggleBranch=btn('',()=>{if(selected)changeBranch(selected)},'relation-graph-tool');
 const collapse=icon(btn('',()=>{branches.clear();collapsed.clear();return refresh()},'relation-graph-tool'),'重置展开','M4 8h6V2m0 6L4 2m16 14h-6v6m0-6 6 6');
 collapse.hidden=true;
 let changeBranch=()=>{},branchOpen=()=>false;
 function updateBranchTool(){
  toggleBranch.disabled=!selected;
  const open=selected&&branchOpen(selected);
  icon(toggleBranch,open?'收起选中实体的关系':'展开选中实体的关系',open?'M5 12h14':'M5 12h14m-7-7v14');
 }
 const open=id=>openEntityRelation(id,anchor,refresh).catch(e=>notify(e.message));
 const idOf=relationNodeId;
 const objectSummaries=new Map();
 function objectSummary(id){
  const cached=objectSummaries.get(id);
  if(cached?.expires>Date.now())return cached.request;
  if(objectSummaries.size>=16)objectSummaries.delete(objectSummaries.keys().next().value);
  const request=api('life.object.detail',{id,summary:true}).catch(error=>{
   if(objectSummaries.get(id)?.request===request)objectSummaries.delete(id);
   throw error;
  });
  objectSummaries.set(id,{request,expires:Date.now()+30000});
  return request;
 }
 const objectImage=data=>data.image?'data:image/jpeg;base64,'+data.image:'';
 async function loadImage(entity){
  if(entity.kind==='object')return objectImage(await objectSummary(entity.id));
  const appearance=state.data?.['people/'+entity.id+'/appearance'];
  return appearance?memberPortraitSource(entity.id,appearance,true):'';
 }
 async function load(entity,offset=0){
  const filters=entity?[entity]:[];
  if(kind.value)filters.push({kind:kind.value});
  return api('relations.list',{entities:filters,name:search.value.trim(),offset,limit:10});
 }
 async function select(entity){
  if(!entity){selected=null;++selection;updateBranchTool();profile.replaceChildren(el('p','选择图中的实体查看资料','muted'));return}
  const id=idOf(entity);
  for(const node of canvas.querySelectorAll('[data-entity]'))node.setAttribute('aria-pressed',String(node.dataset.entity===id));
  if(selected&&idOf(selected)===id&&profile.childElementCount)return;
  selected=entity;updateBranchTool();const ticket=++selection;
  const visual=el('div',undefined,'relation-profile-image');visual.innerHTML=terminalIcon(relationGlyph[entity.kind]);
  const info=el('div',undefined,'relation-profile-info'),heading=el('div',undefined,'relation-profile-title'),name=el('h3',relationEndpoint(entity));
  heading.append(el('small',relationKinds[entity.kind]),name);
  const facts=el('div',undefined,'relation-profile-facts'),description=el('p','','muted');
  info.append(heading,facts,description);profile.replaceChildren(visual,info);
  function details(data,pairs){
   name.textContent=data.name||relationEndpoint(entity);
   for(const [label,value] of pairs){
    if(!value)continue;
    if(label==='房间')heading.prepend(el('span',value,'relation-room-badge'));
    else facts.append(el('span',label+' · '+value));
   }
   if(entity.kind==='room')heading.prepend(el('span',name.textContent,'relation-room-badge'));
   description.textContent=data.summary||data.description||'';
  }
  const gallery=el('div',undefined,'relation-photo-gallery');
  info.append(gallery);
  async function viewPhoto(title,loadOriginal,preview){
   const d=modal(name.textContent+' · '+title,{stack:true});
   const stage=el('figure',undefined,'relation-photo-stage'),picture=el('img',undefined,'relation-photo-full');
   const status=el('p','','muted');status.hidden=true;
   picture.alt=title;watchMediaLoading(stage,picture);stage.append(picture);d.append(stage,status);
   try{
    const {src,box,at_ms}=await loadOriginal();
    if(!d.isConnected)return;
    picture.src=src;
    await picture.decode();
    if(Array.isArray(box)&&box.length===4&&box.every(v=>Number.isFinite(v)&&v>=0&&v<=1000)&&box[2]>box[0]&&box[3]>box[1]){
     const mark=el('span',undefined,'relation-object-box'),[l,t,r,b]=box;
     Object.assign(mark.style,{left:l/10+'%',top:t/10+'%',width:(r-l)/10+'%',height:(b-t)/10+'%'});
     stage.append(mark);
    }
    if(at_ms){status.hidden=false;status.textContent=recordTimestamp(at_ms)+(stage.childElementCount===1?' · 无定位框':'');}
    else status.remove();
   }catch{
    status.hidden=false;
    if(preview){stage.setAttribute('data-media-loading','');picture.src=preview;status.textContent='本机暂无原图，显示缩略图';}
    else{stage.removeAttribute('data-media-loading');picture.setAttribute('data-media-failed','');status.textContent='原图暂不可用';}
   }
  }
  function addPhoto(title,loadPreview,loadOriginal){
   const photo=el('img');photo.alt=title;photo.loading='lazy';
   const tile=btn('',()=>viewPhoto(title,loadOriginal,photo.src),'relation-photo-tile');
   tile.setAttribute('aria-label',title);
   watchMediaLoading(tile,photo);
   tile.append(photo);gallery.append(tile);
   photo.onerror=()=>tile.remove();
   return async()=>{try{if(tile.isConnected)photo.src=await loadPreview()}catch{tile.remove()}};
  }
  function cover(src,loadOriginal){
   const photo=el('img');photo.alt=name.textContent;
   const button=btn('',()=>viewPhoto('原图',loadOriginal,src),'relation-cover-button');
   button.setAttribute('aria-label','放大'+name.textContent+'的图片');
   button.append(photo);visual.append(button);
   photo.onerror=()=>button.remove();
   photo.src=src;
  }
  const memberPhoto=async(id,operation)=>{
   const asset=await api(operation,{memberId:entity.id,id,kind:'media',localOnly:true});
   return 'data:'+asset.type+';base64,'+asset.data;
  };
  async function objectOriginal(photo){
   if(photo.photo_id){
    const data=await api('life.object.photo.original',{id:entity.id,photo_id:photo.photo_id});
    return {...data,src:'data:image/jpeg;base64,'+data.jpeg};
   }
   if(!photo.original)throw Error('原图暂不可用');
   const {event_key,index,box,at_ms}=photo.original;
   const frame=await api('life.object.event.photo',{event_key,index});
   return {src:'data:image/jpeg;base64,'+frame.jpeg,box,at_ms};
  }
  try{
   const s=state;
   if(entity.kind==='person'){
    const person=s.data?.['people/'+entity.id+'/profile']||{},appearance=s.data?.['people/'+entity.id+'/appearance'];
    details(person,[['称呼',person.nickname],['房间',person.room]]);
    const {media=[]}=await api('member.assets.list',{memberId:entity.id});
    if(ticket!==selection)return;
    const primary=appearance?.media_id||appearance?.id||media.find(item=>item.primary)?.id;
    let portrait='';
    if(appearance||primary){
     portrait=await (appearance?memberPortraitSource(entity.id,appearance,true):memberPhoto(primary,'member.assets.thumbnail')).catch(()=>'');
     if(ticket!==selection)return;
     if(portrait)cover(portrait,async()=>({src:primary?await memberPhoto(primary,'member.assets.get'):portrait}));
    }
    const previews=media.filter(item=>item.type!=='video/mp4'&&(!portrait||item.id!==primary)).map(item=>
     addPhoto(item.captured_at?new Date(item.captured_at).toLocaleString(window.interfaceLanguage.language()):'形象照片',
      ()=>memberPhoto(item.id,'member.assets.thumbnail'),async()=>({src:await memberPhoto(item.id,'member.assets.get')}))); 
    for(let i=0;i<previews.length&&ticket===selection;i+=3)await Promise.all(previews.slice(i,i+3).map(load=>load()));
   }else if(entity.kind==='object'){
    const data=await objectSummary(entity.id);
    if(ticket!==selection)return;
    details(data,[['房间',data.room],['位置',data.position],['颜色',data.color],['特征',data.feature],['最后记录',data.last_seen_ms?recordTimestamp(data.last_seen_ms):'']]);
    if(data.image){
     cover(objectImage(data),()=>objectOriginal({photo_id:data.image_id,original:data.image_original}));
     if(data.image_source==='event_frame')facts.append(el('span','事件截图'));
    }
    else facts.append(el('span','暂无可用图片'));
    const detail=await api('life.object.detail',{id:entity.id,summary:true,gallery:true});
    if(ticket!==selection)return;
    for(const photo of detail.images||[]){
     if(photo.jpeg===data.image||(data.image_id&&photo.photo_id===data.image_id))continue;
     const title=[photo.source==='event_frame'?'事件截图':'物品照片',photo.at_ms?recordTimestamp(photo.at_ms):''].filter(Boolean).join(' · ');
     void addPhoto(title,()=> 'data:image/jpeg;base64,'+photo.jpeg,()=>objectOriginal(photo))();
    }
   }else if(entity.kind==='terminal'){
    const terminal=(s.terminals||[]).find(t=>t.id===entity.id)||{};
    details(terminal,[['房间',terminal.room],['连接',terminal.id?(terminal.online?'在线':'离线'):'']]);
   }else{
    const response=entity.kind==='room'?await api('rooms.list'):await api('devices');
    if(ticket!==selection)return;
    const data=(response.rooms||response.devices||[]).find(x=>x.id===entity.id||x.did===entity.id)||{};
    details(data,[['房间',data.room],['型号',data.model],['来源',data.source==='ha'?'Home Assistant':/^miio/.test(data.source||'')?'米家':'']]);
   }
  }catch{if(ticket===selection)description.textContent='详细资料暂不可用'}
 }
 async function refresh(){
  const request=++generation;
  const data=await load(anchor,offset);
  if(request!==generation)return;
  const branchData=await Promise.allSettled([...branches.values()].map(async entity=>[idOf(entity),await load(entity)]));
  if(request!==generation)return;
  relationPages.set(offset,data.relations||[]);
  const visible=row=>!collapsed.has(idOf(row.from))&&!collapsed.has(idOf(row.to));
  const candidates=new Map([...relationPages.values()].flat().filter(visible).map(r=>[r.id,r]));
  const reached=new Set([...(anchor?[idOf(anchor)]:[]),...[...candidates.values()].flatMap(row=>[idOf(row.from),idOf(row.to)])]);
  const unresolved=new Map(branchData.flatMap(result=>result.status==='fulfilled'?[result.value]:[]));
  let progressed=true;
  while(progressed){
   progressed=false;
   for(const [id,branch] of unresolved)if(reached.has(id)){
    unresolved.delete(id);progressed=true;
    for(const row of (branch.relations||[]).filter(visible)){candidates.set(row.id,row);reached.add(idOf(row.from));reached.add(idOf(row.to));}
   }
  }
  const rows=[...candidates.values()];
  const nodes=new Map();if(anchor)nodes.set(idOf(anchor),anchor);
  for(const row of rows)for(const entity of [row.from,row.to])nodes.set(idOf(entity),entity);
  for(const [id,entity] of collapsed)nodes.set(id,entity);
  const root=anchor?idOf(anchor):nodes.keys().next().value;
  const visibleNeighbors=new Map();
  for(const row of rows)for(const [a,b] of [[row.from,row.to],[row.to,row.from]]){const id=idOf(a);if(!visibleNeighbors.has(id))visibleNeighbors.set(id,new Set());visibleNeighbors.get(id).add(idOf(b))}
  function toggle(entity){
   const id=idOf(entity);void select(entity);
   if(collapsed.delete(id))branches.set(id,entity);
   else if(branches.has(id)||id===root||(visibleNeighbors.get(id)?.size||0)>1) {branches.delete(id);collapsed.set(id,entity)}
   else branches.set(id,entity);
   void refresh().catch(e=>notify(e.message));
  }
  branchOpen=entity=>{const id=idOf(entity);return !collapsed.has(id)&&(branches.has(id)||id===root||(visibleNeighbors.get(id)?.size||0)>1)};
  changeBranch=toggle;
  collapse.hidden=!branches.size&&!collapsed.size;
  if(!selected||!nodes.has(idOf(selected)))void select(nodes.get(root));
  updateBranchTool();
  canvas.replaceChildren();
  if(nodes.size)canvas.append(drawRelationGraph(rows,[...nodes.values()],root,select,toggle,open,collapsed,branches,selected&&idOf(selected),loadImage,view));
  else canvas.append(el('p','暂无符合条件的关系','relation-empty'));
  next.hidden=!data.has_more||!(data.next_offset>offset);
  next.dataset.offset=data.next_offset||0;
 }
 const header=el('div',undefined,'relation-header'),actions=el('div',undefined,'relation-header-actions');
 const next=scrollMore(async()=>{const previous=offset;offset=Number(next.dataset.offset);try{await refresh()}catch(error){if(offset!==0)offset=previous;throw error}},'relation-pagination');
 function page(){offset=0;next.hidden=true;relationPages.clear();branches.clear();collapsed.clear();return refresh()}
 const resetView=icon(btn('',()=>{view.x=view.y=0;view.positions.clear();return refresh()},'relation-graph-tool'),'复位视图','M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6m5-3h8m-4-4v8');
 const fullscreen=btn('',toggleFullscreen,'relation-graph-tool');
 const updateFullscreenIcon=()=>icon(fullscreen,layer?'退出全屏':'全屏',layer?'M9 3v6H3m18 0h-6V3m0 18v-6h6M3 15h6v6':'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6');
 const placeholder=document.createComment('relation graph location');
 let layer=null;
 updateFullscreenIcon();
 function toggleFullscreen(){
  if(layer){exitFullscreen();return}
  panel.before(placeholder);
  layer=el('div',undefined,'modal-layer relation-fullscreen');
  layer.setAttribute('role','dialog');layer.setAttribute('aria-modal','true');layer.setAttribute('aria-label','全屏关系图谱');
  layer.append(panel);document.body.append(layer);
  updateFullscreenIcon();fullscreen.focus();
  layer.addEventListener('keydown',escapeFullscreen);
 }
 function escapeFullscreen(event){
  if(event.key==='Escape'){event.preventDefault();exitFullscreen();return}
  if(event.key!=='Tab')return;
  const controls=[...panel.querySelectorAll('button,input,select,[tabindex]')].filter(el=>!el.disabled&&el.tabIndex>=0&&el.getClientRects().length);
  const first=controls[0],last=controls.at(-1);
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
  if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
 }
 function exitFullscreen(){
  if(placeholder.isConnected)placeholder.replaceWith(panel);
  layer.remove();layer=null;
  updateFullscreenIcon();
  if(fullscreen.isConnected)fullscreen.focus();
 }
 actions.append(btn('添加关系',()=>editEntityRelation(null,selected||anchor,refresh),'primary'));
 header.append(el('h2',anchor?'关联关系':'关系图谱'),actions);
 const filters=el('form',undefined,'relation-filter-row'),submit=el('button','筛选');
 submit.type='submit';filters.onsubmit=event=>{event.preventDefault();void page(0).catch(e=>notify(e.message))};
 kind.onchange=()=>void page(0).catch(e=>notify(e.message));filters.append(search,kind,submit);
 const guide=el('div',undefined,'relation-canvas-footer');
 guide.append(el('small','拖动空白移动画布 · 拖动节点调整位置 · 双击节点展开或收起关系','muted'));
 tools.append(toggleBranch,collapse,resetView,fullscreen);
 stage.append(canvas,tools);results.append(stage,guide);panel.append(header,filters,results,profile,next);parent.append(panel);
 if(anchor)void select(anchor);else void select(null);
 try{await refresh()}catch(error){canvas.replaceChildren(el('p',error.message,'relation-empty'))}
}
