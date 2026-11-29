function modal(title,options={}){if(!options.stack)document.querySelectorAll('.modal-layer').forEach(n=>n.remove());const layer=el('div',undefined,'modal-layer'),d=el('section',undefined,'center-dialog drawer');d.setAttribute('role','dialog');d.setAttribute('aria-modal','true');d.setAttribute('aria-label',title);const previous=document.activeElement,close=()=>{layer.remove();previous?.focus?.()};d.remove=close;const heading=el('div',undefined,'dialog-heading'),x=btn('×',close,'drawer-close');x.setAttribute('aria-label','关闭弹框');heading.append(el('h2',title),x);d.append(heading);layer.append(d);layer.onclick=e=>{if(e.target===layer)close()};layer.onkeydown=e=>{if(e.key==='Escape')close();if(e.key==='Tab'){const items=[...d.querySelectorAll('button,input,select,textarea,[tabindex]')].filter(x=>!x.disabled&&!x.hidden&&x.tabIndex>=0&&x.offsetParent!==null);const first=items[0],last=items.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}}};document.body.append(layer);x.focus();return d}
function pageHeading(parent,title,detail,action){const h=el('div',undefined,'page-heading'),t=el('div');t.append(el('h2',title));if(detail)t.append(el('p',detail,'muted'));h.append(t);if(action)h.append(action);parent.append(h)}
function detailTabs(d,{label='详情',prefix='detail',className='terminal-detail-tabs',tabHost=d}={}){
 const tabs=el('div',undefined,className);
 tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label',label);
 tabHost.append(tabs);
 const sections=[];
 let selected=-1;
 function addTab(key,label,paint,className=''){
  const panel=el('section',undefined,'terminal-detail-tab-panel '+className);
  const tab=el('button',label);
  const index=sections.length;
  tab.type='button';tab.id=prefix+'-tab-'+key;
  tab.setAttribute('role','tab');tab.setAttribute('aria-controls',prefix+'-panel-'+key);
  tab.setAttribute('aria-selected','false');tab.tabIndex=-1;
  panel.id=prefix+'-panel-'+key;
  panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',tab.id);panel.tabIndex=0;panel.hidden=true;
  tab.onclick=()=>activate(index);
  sections.push({tab,panel,paint,loaded:false});
  tabs.append(tab);d.append(panel);
  return panel;
 }
 function activate(index){
  if(index===selected)return;
  const previous=sections[selected];
  if(previous){
   previous.panel.querySelectorAll('video').forEach(video=>video.pause());
   previous.panel.hidden=true;previous.tab.setAttribute('aria-selected','false');previous.tab.tabIndex=-1;
  }
  selected=index;
  const section=sections[index];
  section.panel.hidden=false;section.tab.setAttribute('aria-selected','true');section.tab.tabIndex=0;
  if(section.loaded)return;
  section.loaded=true;
  Promise.resolve().then(()=>section.paint(section.panel)).catch(error=>{
   if(!d.isConnected)return;
   section.loaded=false;
   section.panel.replaceChildren(el('p',error.message,'muted'));
  });
 }
 tabs.onkeydown=event=>{
  const index=sections.findIndex(section=>section.tab===event.target);
  if(index<0)return;
  const next={ArrowLeft:(index+sections.length-1)%sections.length,ArrowRight:(index+1)%sections.length,Home:0,End:sections.length-1}[event.key];
  if(next===undefined)return;
  event.preventDefault();activate(next);sections[next].tab.focus();
 };
 return {addTab,activate};
}
function entityDetailShell(d,kind,id,name,label='基本信息',compactHeader=false){
 const tabHost=compactHeader?d.querySelector('.dialog-heading'):d;
 const {addTab,activate}=detailTabs(d,{tabHost}),overview=addTab('overview',label,()=>{});
 addEntityTabs(addTab,kind,id,name);
 activate(0);
 return overview;
}
function addEntityTabs(addTab,kind,id,name){
 addTab('profile','详细档案',panel=>showEntityRecords(panel,kind,id,name,'profile'));
 addTab('relations','关联关系',panel=>entityRelationPanel(panel,{kind,id,name}));
 addTab('events','相关事件',panel=>showEntityRecords(panel,kind,id,name,'events'));
}
function terminalDeviceDetails(device){
 const t=device.terminal||{},r=t.resources||{};
 const hasVideo=!t.external||r.camera||r.video_input||r.preview||r.recording||t.camera;
 const d=modal(device.name||'智能终端');
 d.classList.add('terminal-detail-dialog');
 const {addTab,activate}=detailTabs(d,{label:'终端详情',tabHost:d.querySelector('.dialog-heading')});
 addTab('info','基本信息',panel=>{
  const overview=el('div',undefined,'terminal-detail-overview'),facts=el('div',undefined,'terminal-detail-facts');
  panel.append(overview);overview.append(facts);
  if(hasVideo){
   overview.prepend(terminalLiveSection(state,{...t,id:device.id},(target,_,terminal)=>{
    target.append(el('p',terminal.online?'开启视频后可查看当前监控画面。':'终端离线，暂时无法查看当前画面。','muted'));
   }));
  }
  for(const [label,value] of [
   ['所在房间',device.room||'未分配'],['连接',t.online?'在线':'离线'],
   ['收音',r.microphone_active?'持续转写':'已暂停'],['录像',r.recording?'持续录像 · 含声音':'未在录像'],
   ['文字模型',r.agent_model||'未配置'],['视觉分析',r.vision_status||'未配置']
    ]){
   const item=metricLine(label,value);
   if(['收音','录像'].includes(label))bindTerminalCaptureView(item,device.id,snapshot=>{
    item.querySelector('strong').textContent=terminalCaptureMetric(label,snapshot,terminalForCapture(snapshot,{...t,id:device.id}));
   });
   facts.append(item);
  }
  const lens=terminalCameraSelector(state,{...t,id:device.id});
  if(lens)facts.append(lens);
  const actions=toolbar(btn('房间归属',()=>{d.remove();return roomAssignments(device.room_id||'')}));
  if(!t.external)actions.append(btn('终端名称',()=>terminalNameEditor({...t,id:device.id})));
  if(hasVideo)actions.append(btn('查看该机位的监控',()=>openMonitorWorkspace(device.id)));
  panel.append(actions);
  if(t.external)return;
  const danger=el('div',undefined,'terminal-detail-danger');
  const remove=btn('移除终端',()=>{d.remove();return terminalRemoveDialog({...t,id:device.id,name:device.name})},'terminal-remove-button');
  remove.disabled=state.resources?.sync_protocol!==2;
  remove.title=remove.disabled?'更新本终端后可管理组网成员':'将此终端从家庭组网中移除';
  danger.append(remove);panel.append(danger);
 });
 if(!t.external||terminalCanTranscribe(t))addTab('transcript','文字转录',panel=>renderTerminalTranscriptHistory(panel,device.id));
 if(hasVideo||nightSettingsAvailable({...t,id:device.id},state)){
  addTab('advanced','高级设置',panel=>terminalAdvancedSettings(panel,state,{...t,id:device.id,name:device.name},hasVideo));
 }
 if(hasVideo){
  addTab('baseline','场景基准',panel=>appendCameraBaseline(panel,state,device.id));
  if(t.online)addTab('recordings','录像',panel=>renderTerminalRecordings(panel,device.id));
 }
 addEntityTabs(addTab,t.external?'device':'terminal',device.id,device.name);
 activate(0);
}

async function renderTerminalRecordings(panel,id){
 const data=await api('recordings.list',{device:id});
 if(!panel.isConnected)return;
 const preview=el('div'),list=el('div');
 panel.replaceChildren(preview,el('p',(data.bytes/1e9).toFixed(2)+' GB · 最多 '+data.retention_days+' 天','muted'),list);
 let playback=0,watch;
 for(const row of data.segments||[]){
  const entry=el('div',undefined,'recording-entry');
  entry.append(btn(new Date(row.started_ms).toLocaleString(window.interfaceLanguage.language(),{timeZone:'Asia/Shanghai'})+
   ' · '+((row.ended_ms-row.started_ms)/1000).toFixed(0)+' 秒',async()=>{
   const request=++playback;
   const result=await api('recordings.open',{device:row.owner_node_id||id,file:row.file});
   if(result.native_playback||!panel.isConnected||request!==playback)return;
   preview.querySelector('video')?.pause();
   const player=el('video');player.controls=true;player.autoplay=!panel.hidden;player.playsInline=true;
   player.src=result.url;preview.replaceChildren(recordingCaptionPlayer(player,row.device||id,row.started_ms));
   if(!watch){
    watch=new MutationObserver(()=>{
     if(panel.isConnected)return;
     preview.querySelector('video')?.pause();watch.disconnect();
    });
    watch.observe(document.body,{childList:true});
   }
   if(!panel.hidden)panel.scrollTop=0;
  }));
  list.append(entry);
 }
 if(!list.childElementCount)list.append(el('p','暂无保留中的录像','muted'));
}
function roomSelect(rooms,selected,includeUnknown=true){const select=el('select');if(includeUnknown){const o=el('option','未分配');o.value='';select.append(o)}for(const room of rooms){const o=el('option',room.name+(room.home_name?' · '+room.home_name:''));o.value=room.id;select.append(o)}select.value=selected||'';return select}
async function roomEdit(room,onSaved){const d=modal(room?'编辑房间':'新建房间'),name=field(d,'房间名称',room?.name||'');d.append(el('p',room?.origin==='xiaomi'?'修改在家庭组网内生效，保留与米家房间的关联。':'独立管理的本地房间会同步到家庭其他终端。','muted'),btn('保存房间',async()=>{await api('rooms.save',{...(room?{id:room.id}:{}),name:name.value});d.remove();if(onSaved)await onSaved({name:name.value});else await render()},'primary'));name.focus()}
async function roomAssignments(roomId){const [catalog,inventory]=await Promise.all([api('rooms.list'),api('devices')]),room=catalog.rooms.find(r=>r.id===roomId),dialog=modal(room?.name||'设备房间归属'),d=room?entityDetailShell(dialog,'room',room.id,room.name,'设备与终端'):dialog;const rows=el('div',undefined,'assignment-list');d.append(el('p','设备与终端的位置使用稳定 ID 保存，并自动同步。','muted'),rows);const items=[...(catalog.terminals||[]).map(t=>({id:t.id,name:(t.self?'本机 · ':'终端 · ')+(t.name||t.room||'家庭终端'),room_id:catalog.assignments['room-assignments/'+t.id]?.room_id||''})),...(inventory.devices||[]).filter(t=>t.source!=='mesh-terminal').map(t=>({...t,id:t.did||t.id}))];for(const t of items.filter(item=>!room||item.room_id===room.id)){const row=el('label',undefined,'assignment-row'),select=roomSelect(catalog.rooms,t.room_id);row.append(el('span',t.name||t.id),select);select.setAttribute('aria-label',(t.name||t.id)+'所在房间');select.onchange=async()=>{select.disabled=true;try{await api('rooms.assign',{target:t.id,room_id:select.value});t.room_id=select.value;notify('房间归属已同步');scheduleRefresh()}catch(e){select.value=t.room_id;notify(e.message)}finally{select.disabled=false}};rows.append(row)}if(!rows.childNodes.length)rows.append(el('p','该房间暂无设备或终端','muted'))}
async function roomsPage(main,s){const catalog=await api('rooms.list');pageHeading(main,'房间','米家房间与本地空间统一管理',toolbar(btn('同步米家房间',async()=>{const r=await api('rooms.sync');notify('已同步 '+r.imported+' 个米家房间');await render()}),btn('新建房间',()=>roomEdit(),'primary')));const grid=el('div',undefined,'room-grid');for(const room of catalog.rooms){const c=el('section',undefined,'room-card'),symbol=el('div',undefined,'room-symbol');symbol.innerHTML=terminalIcon(/书/.test(room.name)?'book':/卧/.test(room.name)?'bed':'room');c.append(symbol,el('h3',room.name),el('small',room.origin==='xiaomi'?'米家 · '+(room.home_name||'我的家庭'):'本地空间'));const actions=toolbar(btn('查看详情',()=>roomAssignments(room.id)),btn('改名',()=>roomEdit(room)),btn('删除',()=>{const d=modal('删除 '+room.name),select=roomSelect(catalog.rooms.filter(r=>r.id!==room.id),'');d.append(el('p','选择该房间已分配设备和终端的新位置；未分配的设备不会出现在总控页。'),select,btn('确认删除',async()=>{await api('rooms.delete',{id:room.id,move_to:select.value});d.remove();await render()},'danger'))}));c.append(actions);if(room.id===catalog.current_room_id)c.append(el('span','本机所在','pill'));grid.append(c)}const unassigned=btn('查看及分配所有设备',()=>roomAssignments(''),'room-manage-all');main.append(grid,unassigned);if(!catalog.rooms.length)main.append(card('先建立家里的房间','可以从米家同步，也可以独立新建。'))}
let devicePageScroll=0;
function deviceAccessPanel(){
 const d=modal('设备接入');
 d.classList.add('device-access-dialog');
 const list=el('div',undefined,'device-access-options'),options={stack:true};
 function option(title,icon,open){
  const button=btn('',open,'device-access-option'),symbol=el('span',undefined,'device-access-symbol');
  symbol.innerHTML=terminalIcon(icon);
  const label=el('span'),status=el('small','','muted');label.append(el('strong',title),status);
  button.append(symbol,label,el('span','›','settings-chevron'));list.append(button);return status;
 }
 const xiaomi=option('米家','cloud',()=>xiaomiPanel(options));
 const ha=option('Home Assistant','home',()=>homeAssistantPanel(options));
 option('家庭邀请','terminal',householdInvitation);
 option('互联网接入','connect',window.desktopRequest?internetAccessSettings:internetAccessDialog);
 const available=state?.resources?.home||state?.terminals?.some(t=>t.online&&t.resources?.home);
 ha.textContent=available?'已有家庭授权':'服务地址与访问令牌';
 xiaomi.textContent='账号登录与设备同步';
 api('xiaomi.status').then(data=>{
  if(d.isConnected&&data.logged_in)xiaomi.textContent='已连接 · '+(data.devices||0)+' 台设备';
 }).catch(error=>{if(d.isConnected&&/米家.*\bHTTP 401\b/.test(error.message))xiaomi.textContent='授权已失效'});
 d.append(list);
}
function householdRoomId(item,rooms){
 if(item.room_id)return item.room_id;
 const matches=item.room?rooms.filter(room=>room.name===item.room):[];
 return matches.length===1?matches[0].id:'';
}
function householdRoomGroups(items,rooms,{includeEmpty=false}={}){
 const groups=new Map(rooms.map(room=>[room.id,{id:room.id,name:room.name,items:[]}]));
 const unassigned={id:'',name:'未分配',items:[]};
 for(const item of items)(groups.get(householdRoomId(item,rooms))||unassigned).items.push(item);
 const result=[...groups.values()].filter(room=>includeEmpty||room.items.length);
 if(unassigned.items.length)result.push(unassigned);
 return result;
}
function householdRoomSection(room){
 const section=el('section',undefined,'device-room-section');
 section.dataset.roomId=room.id;
 section.setAttribute('aria-label',room.name);
 const title=el('div',undefined,'room-section-heading');
 title.append(el('span',room.name,'room-frame-label'));
 section.append(title);
 return {section,title};
}
const householdRoomActive=new Map();
function householdRoomNavigation(quick,list,groups,key){
 quick.setAttribute('role','navigation');
 quick.setAttribute('aria-label','房间快捷导航');
 let target=householdRoomActive.get(key);
 const activate=id=>{
  householdRoomActive.set(key,id);
  for(const jump of quick.children){
   const selected=String(jump.dataset.roomId===id);
   if(jump.getAttribute('aria-current')!==selected)jump.setAttribute('aria-current',selected);
  }
 };
 const top=section=>section.getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop;
 for(const {room,section} of groups){
  const jump=btn('',()=>{
   target=room.id;activate(room.id);
   list.scrollTo({top:Math.max(0,top(section)-12),behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  },'room-jump');
  jump.dataset.roomId=room.id;jump.title=room.name;
  const glyph=el('i');glyph.innerHTML=terminalIcon(/书/.test(room.name)?'book':/卧/.test(room.name)?'bed':'room');
  jump.append(glyph,el('span',room.name));quick.append(jump);
 }
 if(!groups.some(({room})=>room.id===target))target=undefined;
 if(groups.length)activate(target??groups[0].room.id);
 function update(){
  if(target!==undefined)return;
  const atEnd=list.scrollTop>0&&list.scrollHeight-list.clientHeight-list.scrollTop<=2;
  const group=(atEnd?groups.at(-1):groups.filter(({section})=>top(section)<=list.scrollTop+15).at(-1))||groups[0];
  if(group){
   activate(group.room.id);
   const selected=quick.querySelector('[aria-current="true"]');
   if(selected&&quick.scrollWidth>quick.clientWidth){
    const chip=selected.getBoundingClientRect(),strip=quick.getBoundingClientRect();
    if(chip.left<strip.left)quick.scrollLeft+=chip.left-strip.left;
    else if(chip.right>strip.right)quick.scrollLeft+=chip.right-strip.right;
   }
  }
 }
 for(const type of ['pointerdown','wheel','keydown'])list.addEventListener(type,()=>{target=undefined},{passive:true});
 list.addEventListener('scroll',update,{passive:true});
}
const devicePageTypes=[['appliance','智能家电'],['terminal','家庭终端'],['camera','摄像头']];
let visibleDeviceTypes=new Set(devicePageTypes.map(([key])=>key));
function openHouseholdTerminals(){
 visibleDeviceTypes=new Set(['terminal']);
 return terminalGo('设备');
}
async function devicesPage(main,s,known){
 const inventory=(!known&&cachedDeviceInventory(s))||await readDashboardInventory(s,known);
 const devices=householdDeviceInventory(inventory,s).filter(d=>d.source!=='mesh-terminal'&&!d.terminal);
 const terminals=householdTerminals(s);
 const entries=[
  ...sortHouseholdDevices(devices).map(device=>({device,room:device.room,room_id:device.room_id,type:deviceCameraSource(device,s)?'camera':'appliance'})),
  ...terminals.map(terminal=>({
   device:{id:terminal.id,name:terminalDisplayName(s,terminal),room:terminal.room,room_id:terminal.room_id,
    source:'mesh-terminal',state:terminal.online?'在线':'unavailable',connectivity:terminal.online?'online':'offline',terminal},
   room:terminal.room,room_id:terminal.room_id,type:'terminal'
  }))
 ];
 main.dataset.devicesSignature=homeDashboardDevicesSignature({devices:(inventory.devices||[]).filter(device=>device.source!=='mesh-terminal')});
 const quick=el('div',undefined,'room-quick-nav');
 quick.dataset.scrollKey='devices-room-navigation';
 quick.addEventListener('wheel',event=>{
  if(Math.abs(event.deltaX)>=Math.abs(event.deltaY)||quick.scrollWidth<=quick.clientWidth)return;
  const before=quick.scrollLeft;
  quick.scrollLeft+=event.deltaY;
  if(quick.scrollLeft!==before)event.preventDefault();
 },{passive:false});
 const roomsBar=el('div',undefined,'devices-toolbar device-room-toolbar');
 roomsBar.append(quick);
 const list=el('div',undefined,'device-room-list');
 list.dataset.scrollKey='devices-rooms';
 const filters=el('div',undefined,'device-type-filters');
 filters.setAttribute('role','group');
 filters.setAttribute('aria-label','显示设备类型');
 const typesBar=el('div',undefined,'devices-toolbar device-type-toolbar');
 const account=btn('',deviceAccessPanel,'device-account-button');
 account.innerHTML=terminalIcon('connect');account.append(el('span','设备接入'));account.setAttribute('aria-label','设备接入');
 typesBar.append(filters,account);
 const requests=el('section',undefined,'mesh-join-requests');list.append(requests);paintJoinRequests(s,requests);
 const catalog=new Map((inventory.rooms||[]).map(room=>[room.id,room]));
 for(const terminal of terminals){
  if(terminal.room_id&&terminal.room&&!catalog.has(terminal.room_id))catalog.set(terminal.room_id,{id:terminal.room_id,name:terminal.room});
 }
 const sections=householdRoomGroups(entries,[...catalog.values()],{includeEmpty:true}).map(room=>{
  const {section,title}=householdRoomSection(room);
  title.append(btn('管理房间',()=>terminalGo('房间')));
  const grid=el('div',undefined,'room-device-grid');
  for(const item of room.items){
   const tile=homeDeviceCard(item.device);
   tile.dataset.deviceFilterType=item.type;
   grid.append(tile);
  }
  const empty=el('p','这个房间暂无设备','room-empty');
  grid.append(empty);
  section.append(grid);list.append(section);
  return {room,section,grid,empty};
 });
 function filterCards(){
  for(const control of filters.children){
   control.setAttribute('aria-pressed',String(visibleDeviceTypes.has(control.dataset.deviceType)));
  }
  for(const {grid,empty} of sections){
   let shown=0;
   for(const tile of grid.querySelectorAll('[data-device-filter-type]')){
    tile.hidden=!visibleDeviceTypes.has(tile.dataset.deviceFilterType);
    if(!tile.hidden)shown++;
   }
   empty.hidden=shown>0;
   empty.textContent=grid.childElementCount===1?'这个房间暂无设备':'这个房间没有所选类型的设备';
  }
 }
 for(const [type,label] of devicePageTypes){
  const button=btn('',()=>{
   if(visibleDeviceTypes.has(type))visibleDeviceTypes.delete(type);else visibleDeviceTypes.add(type);
   filterCards();
  });
  const visibility=el('span',undefined,'device-filter-visibility');
  visibility.setAttribute('aria-hidden','true');
  visibility.innerHTML=icon('M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6')+
   icon('M3 3l18 18 M10 6.2c.6-.1 1.3-.2 2-.2 6.4 0 10 6 10 6a14 14 0 0 1-3 3.4 M6 7.8A17 17 0 0 0 2 12s3.6 6 10 6c1.3 0 2.5-.3 3.5-.7');
  button.append(visibility,el('span',label));
  button.dataset.deviceType=type;
  if(type==='terminal'){
   button.dataset.enrollmentBadge='true';
   const badge=el('span','','error-unread-badge mesh-request-badge');badge.hidden=true;button.append(badge);
  }
  filters.append(button);
 }
 filterCards();
 const workspace=el('section',undefined,'devices-workspace');workspace.append(roomsBar,typesBar,list);main.append(workspace);
 requestAnimationFrame(()=>{if(list.isConnected)list.scrollTop=devicePageScroll});
 householdRoomNavigation(quick,list,sections,s.id+':devices');
 list.addEventListener('scroll',()=>{devicePageScroll=list.scrollTop},{passive:true});
 if(!entries.length)list.append(card('连接家中的设备','登录米家或连接 Home Assistant 后，可以在房间中分配设备。'));
 if(inventory.ha_status&&inventory.ha_status!=='ok'&&available('home'))list.append(el('p','Home Assistant：'+inventory.ha_status,'muted'));
}
async function deviceDetails(device){return device.source==='mesh-terminal'?terminalDeviceDetails(device):standardDevicePanel(device)}
function metricLine(label,value){const row=el('div',undefined,'metric-line');row.append(el('span',label),el('strong',String(value)));return row}
function appendSwitch(parent,label,value,change){const row=el('div',undefined,'typed-control'),b=el('button',undefined,'toggle-switch');b.type='button';b.setAttribute('role','switch');b.setAttribute('aria-label',label);b.setAttribute('aria-checked',String(value));b.append(el('i'));b.onclick=async()=>{b.disabled=true;const before=b.getAttribute('aria-checked')==='true';try{await change(!before);b.setAttribute('aria-checked',String(!before))}catch(e){notify(e.message)}finally{b.disabled=false}};row.append(el('span',label),b);parent.append(row);return b}
function appendRange(parent,label,value,range,change,unit=''){const row=el('label',undefined,'typed-control range-control'),text=el('span',label),i=el('input'),reading=el('output',value+unit);i.type='range';i.min=range[0];i.max=range[1];i.step=range[2]||1;i.value=value;i.setAttribute('aria-label',label);let saved=+value;i.oninput=()=>reading.textContent=i.value+unit;i.onchange=async()=>{i.disabled=true;try{await change(+i.value);saved=+i.value}catch(e){i.value=saved;reading.textContent=saved+unit;notify(e.message)}finally{i.disabled=false}};row.append(text,i,reading);parent.append(row);return i}
async function familyPage(main,s){pageHeading(main,'家人和伙伴','身份、偏好与近期生活资料',toolbar(btn('家庭档案',()=>showEntityRecords(modal('家庭档案'),'household','','家庭','all')),btn('新增成员',()=>memberAddWizard(),'primary')));const grid=el('div',undefined,'family-grid'),observed=el('div',undefined,'family-grid');for(const[k,p]of Object.entries(s.data).sort(([,a],[,b])=>(a?.observed_number||0)-(b?.observed_number||0)))if(/^people\/[^/]+\/profile$/.test(k)&&!['merged','removed'].includes(p.status)){ const c=el('button',undefined,'family-card');c.onclick=()=>memberAssetsPanel(p.id);const portrait=el('div',undefined,'family-portrait'),appearance=s.data['people/'+p.id+'/appearance'];if(appearance){const photo=el('img');photo.alt=p.name;memberPortrait(photo,p.id,appearance);portrait.append(photo)}else portrait.append(el('span',(p.name||'家').slice(0,1)));const copy=el('div');copy.append(el('small',p.status==='observed'?(p.kind==='pet'?'陌生宠物':'陌生人'):p.kind==='pet'?'宠物伙伴':'家庭成员'),el('h3',p.name),el('p',p.status==='observed'?(p.first_seen_ms?'首次看到 · '+monitorDate(new Date(p.first_seen_ms).toISOString()):'未登记档案'):compactIntro(p.details)||'添加介绍、偏好和近期情况'));const counts=el('div',undefined,'member-counts');counts.dataset.member=p.id;paintMemberCounts(counts,memberSummaryCache[p.id]);c.append(portrait,copy,counts);(p.status==='observed'?observed:grid).append(c)}main.append(grid);refreshMemberCounts(grid);if(observed.children.length){const section=el('section',undefined,'observed-members-section');section.append(el('h2','陌生档案'),observed);main.append(section);refreshMemberCounts(observed)}if(!grid.childNodes.length)main.append(card('欢迎家人加入','建立每个人和宠物的独立资料，再录入声纹与形象。'))}
let operationFilterValues={};
async function operationsPage(main){const shell=el('section',undefined,'records-workspace records-operations');main.append(shell);const wrap=el('div',undefined,'operation-table-wrap'),table=el('table',undefined,'operation-table'),head=el('thead'),titles=el('tr'),filters=el('tr'),body=el('tbody'),cols=[['actor','操作人'],['input','输入设备'],['device','操作设备'],['event','事件'],['content','操作内容'],['result','操作结果']],selected=operationFilterValues,choices=new Map(),selects={};let offset=0,seq=0,busy=false,lastPoll=0,signature='';for(const[key,label]of cols){titles.append(el('th',label));const th=el('th'),select=el('select');select.setAttribute('aria-label','筛选'+label);choices.set(key,new Set(selected[key]?[selected[key]]:[]));selects[key]=select;select.onchange=()=>{selected[key]=select.value;load(true).catch(fail)};th.append(select);filters.append(th)}function options(rows){for(const[key,label]of cols){for(const row of rows)if(row[key])choices.get(key).add(row[key]);const select=selects[key];const values=[...choices.get(key)].sort((a,b)=>a.localeCompare(b,'zh-CN'));const optionSignature=JSON.stringify(values);if(select.dataset.choices!==optionSignature){select.replaceChildren();const all=el('option','全部'+label);all.value='';select.append(all);for(const value of values){const option=el('option',value);option.value=value;select.append(option)}select.value=selected[key]||'';select.dataset.choices=optionSignature}}}options([]);head.append(titles,filters);table.append(head,body);wrap.append(table);const status=el('p','','muted'),more=scrollMore(()=>load(false));function fail(e){status.textContent='读取失败：'+e.message;more.hidden=true}async function load(reset,quiet=false){if(busy&&quiet)return;const token=++seq;busy=true;table.setAttribute('aria-busy','true');try{const requestOffset=reset?0:offset,r=await api('records.operations',{offset:requestOffset,limit:40,filters:{...selected}});if(token!==seq)return;if(current!=='操作记录')return;options(r.records||[]);const previousSignature=signature,nextSignature=JSON.stringify(r.records||[]);if(!reset||nextSignature!==signature){const fragment=document.createDocumentFragment();for(const row of r.records||[]){const tr=el('tr');for(const[key]of cols){const td=el('td');td.append(el('span',row[key]||'—'));if(key==='event')td.append(el('small',new Date(row.at).toLocaleString(window.interfaceLanguage.language(),{hour12:false,timeZone:'Asia/Shanghai'})));if(key==='result'){const badge=td.firstElementChild;badge.className='record-receipt '+(/失败|拒绝|未执行/.test(row.result)?'result-failed':/成功|完成|已执行/.test(row.result)?'result-ok':'muted');}tr.append(td)}if(row.request)tr.title='原始请求：'+row.request;fragment.append(tr)}if(reset)body.replaceChildren(fragment);else body.append(fragment);if(reset)signature=nextSignature}if(!quiet||nextSignature!==previousSignature){offset=r.next_offset;more.hidden=!r.has_more;}status.textContent=r.history_index?.error?'历史索引整理异常：'+r.history_index.error:r.history_index?.ready===false?'正在后台整理历史记录，已处理 '+r.history_index.indexed+' 条。':body.childNodes.length?'':'暂无符合条件的设备操作记录'}finally{if(token===seq){busy=false;table.setAttribute('aria-busy','false');lastPoll=Date.now()}}}window.refreshOperationTable=()=>{if(table.isConnected&&Date.now()-lastPoll>1500&&!busy)load(true,true).catch(fail)};const footer=el('div',undefined,'record-footer');footer.append(status,more);shell.append(wrap,footer);await load(true)}
const lifecyclePhases={start:'开始',update:'更新',end:'结束',instant:'即时完成'};
function eventImportanceBadge(importance){
 const label={low:'低',normal:'中',high:'高',unrated:'未评级'}[importance];
 if(!label)return null;
 const badge=el('span','重要度 · '+label,'event-importance');badge.dataset.importance=importance;return badge;
}
function appendEventLifecycleLink(parent,row,{showImportance=true,compact=false}={}){
 const id=row.activity_id||row.id;
 const activity=row.activity_group||(/^[a-f0-9]{32}$/.test(id||'')&&(row.kind==='life_activity'||row.importance));
 if(!activity&&row.kind!=='object_interaction')return;
 const open=()=>showVideoEventLifecycle({...row,activity_id:activity?id:''});
 if(compact){parent.append(lifeEventAction('查看事件详情','levels',open));return}
 const actions=el('div',undefined,'event-lifecycle-actions');
 const badge=showImportance&&eventImportanceBadge(row.importance||'unrated');if(badge)actions.append(badge);
 actions.append(btn('查看事件详情',open));parent.append(actions);
}
function inlineEventRecording(item){
 const details=el('details',undefined,'event-node-media'),label=el('summary','展开录像与截图'),body=el('div',undefined,'event-node-media-body');
 details.append(label,body);
 let revision=0;
 details.ontoggle=async()=>{
  const request=++revision;
  label.textContent=details.open?'收起录像与截图':'展开录像与截图';
  body.replaceChildren();
  if(!details.open)return;
  const status=el('p','正在读取录像信息…','muted');
  status.setAttribute('role','status');body.append(status);
  try{
   const e=await api('life.evidence',{event_key:item.evidence.event_key});
   if(!details.isConnected||!details.open||request!==revision)return;
   body.replaceChildren();
   appendObservationMedia(body,{...item,event_key:e.event_key,camera:e.source_device_id,
    owner_node_id:e.owner_node_id,frames:e.frames,started_ms:e.from_ms,ended_ms:e.to_ms},{videoAvailable:e.video});
   if(!e.video)body.append(el('p','此节点没有对应录像。','muted'));
  }catch(error){
   if(request===revision&&details.open)status.textContent='读取录像信息失败 · '+error.message;
  }
 };
 return details;
}
function eventPersonText(row,field){return MeshRules.renderVideoPersonText(row,field,state?.data)}
async function showVideoEventLifecycle(row){
 const dialog=modal(eventPersonText(row,'activity_label')||row.object_name||(row.kind==='life_journey'?'跨房间观察':'家庭事件'),{stack:true});
 if(row.activity_group)dialog.append(lifeEventMetadata(row));
 const list=el('ol',undefined,'event-lifecycle-track'),status=el('p','','muted');status.setAttribute('role','status');
 let before=null,latestPhase='';
 const more=scrollMore(()=>load());more.hidden=true;dialog.append(status,list,more);
 async function load(){
  status.textContent='正在读取事件节点…';
  try{
   let result;
   if(row.activity_group&&['life_activity','life_journey'].includes(row.kind)){
    result=await api('events.activities',{kind:row.kind,group:row.activity_group,started_ms:row.started_ms,observed_at:row.at,before,limit:20});
   }else if(row.activity_id&&!row.activity_group){
    result=await api('events.lifecycle',{id:row.activity_id,source_key:row.source_key,before:before||'',limit:20});
   }else result={nodes:[]};
   if(!dialog.isConnected)return;
   const nodes=result.nodes?.length?result.nodes:!before?[{...row,camera:row.input_device,phase:row.phase||'observed',activity_context:row.activity_context||row.text}]:[];
   if(!before)latestPhase=nodes[0]?.phase;
   const fragment=document.createDocumentFragment();
   for(const item of nodes){
    const node=el('li',undefined,'event-lifecycle-node'),meta=el('div',undefined,'life-meta');
    meta.append(el('time',recordTimestamp(item.at)),el('span',item.closure_reason==='manual'?'手动结束':lifecyclePhases[item.phase]||(item.phase==='context'?'情境变化':'记录')));
    const badge=eventImportanceBadge(item.importance||'unrated');if(badge)meta.append(badge);
    if(item.room&&item.room!=='未设置房间')meta.append(el('span',item.room));
    node.append(meta);
    if(item.camera)node.append(el('h3',monitorCameraName(state,item.camera)));
    if(item.activity_context||item.text)node.append(el('p',item.activity_context?MeshRules.videoPublicText(eventPersonText(item,'activity_context')):eventPersonText(item,'text')));
    if(item.evidence?.event_key)node.append(inlineEventRecording(item));
    fragment.append(node);
   }
   list.append(fragment);
   before=result.before||null;more.textContent=SCROLL_MORE_LABEL;more.hidden=!before;
   if(!list.childElementCount)status.textContent='暂无事件节点';
   else status.textContent=before?'已加载 '+list.childElementCount+' 个节点，按时间从近到远排列。':(['end','instant'].includes(latestPhase)?'已结束 · ':'')+list.childElementCount+' 个节点';
  }catch(error){status.textContent='读取事件节点失败：'+error.message;more.textContent=SCROLL_MORE_LABEL;more.hidden=false}
 }
 await load();
}
function lifeEventTitle(text,importance){
 const title=el('h3',undefined,'record-event-title');
 title.append(eventImportanceBadge(importance)||eventImportanceBadge('unrated'),el('span',text));return title;
}
function lifeEventAction(label,glyph,run){
 const button=btn('',run,'record-event-action');button.type='button';button.innerHTML=terminalIcon(glyph);
 button.append(el('span',label));return button;
}
function lifeDuration(ms){
 const seconds=Math.max(0,Math.floor(ms/1000));
 return [[Math.floor(seconds/86400),'天'],[Math.floor(seconds/3600)%24,'小时'],
  [Math.floor(seconds/60)%60,'分钟'],[seconds%60,'秒']].filter(([n])=>n).map(([n,label])=>n+label).join('')||'0秒';
}
function eventImportanceSelect(){
 const select=el('select',undefined,'event-filter-select');
 select.setAttribute('aria-label','按重要程度筛选');
 for(const [value,label] of [['','全部重要度'],['high','高重要度'],['normal','中重要度'],['low','低重要度'],['unrated','未评级']]){
  const option=el('option',label);option.value=value;select.append(option);
 }
 return select;
}
function eventRoomSelect(){
 const select=el('select',undefined,'event-filter-select event-room-filter');
 select.setAttribute('aria-label','按房间筛选');
 lifeRoomFilter(select,[]);
 return select;
}
function lifeRoomFilter(select,rooms){
 const selected=select.value;
 const all=el('option','全部房间');all.value='';select.replaceChildren(all);
 for(const name of [...new Set(rooms)].sort((a,b)=>a.localeCompare(b,'zh-CN'))){
  const option=el('option',name);option.value=name;select.append(option);
 }
 select.value=rooms.includes(selected)?selected:'';
 select.title=select.selectedOptions[0].textContent;
}
function lifeEventMetadata(row){
 const meta=el('dl',undefined,'life-event-metadata');
 function entry(label,value){
  const pair=el('div'),content=el('dd');
  if(Array.isArray(value))for(const name of value)content.append(el('span',name,'life-room-chip'));
  else content.textContent=value;
  pair.append(el('dt',label),content);meta.append(pair);
 }
 const end=row.ended_ms;
 entry('开始',recordTimestamp(row.started_ms));
 entry('结束',end?recordTimestamp(end):'进行中');
 entry(end?'持续时间':'已观察',lifeDuration((end||Date.parse(row.at))-row.started_ms));
 entry('房间',row.rooms?.length?row.rooms:'未识别');
 return meta;
}
function lifeActivityCard(row){
 const card=el('article',undefined,'life-event life-activity-card');
 const label=eventPersonText(row,'activity_label')||'活动';
 const person=MeshRules.renderVideoPersonText({...row,person_text:undefined,_person:row.person},'_person',state?.data);
 const title=row.kind==='life_activity'?(person&&!label.startsWith(person)?person+' · '+label:label):row.text||row.title||row.kind;
 card.append(lifeEventTitle(title,row.importance),lifeEventMetadata(row));
 if(row.co_participants?.length){
  const names=row.co_participants.map(p=>{
   const name=state?.data?.['people/'+p.member_id+'/profile']?.name||p.name;
   return name&&(p.role?name+'（'+p.role+'）':name);
  }).filter(Boolean);
  if(names.length)card.append(el('p','共同参与 · '+names.join('、')));
 }
 if(row.activity_context)card.append(el('p',MeshRules.videoPublicText(eventPersonText(row,'activity_context'))));
 if(['life_activity','life_journey','object_interaction'].includes(row.kind)||row.evidence?.event_key){
  const actions=el('div',undefined,'record-event-actions');
  appendEventLifecycleLink(actions,row,{compact:true});card.append(actions);
 }
 return card;
}
function lifeTimelineFrom(){
 const now=new Date();now.setSeconds(0,0);return new Date(+now-7*86400000).toISOString();
}
function prefetchLifeTimeline(){
 const from=lifeTimelineFrom(),promise=Promise.resolve().then(()=>api('events.activities',{kind:'life_activity',from,limit:20}))
  .then(data=>({data}),error=>({error}));
 return {from,promise};
}
async function lifeEventsPage(main,initialTimeline){
 const shell=el('section',undefined,'records-workspace records-life');main.append(shell);
 const list=el('div',undefined,'life-timeline'),more=scrollMore(()=>loadSummary()),status=el('p','','muted');
 const summaryImportance=eventImportanceSelect();
 let offset=0,summaryRevision=0;
 more.hidden=true;
 summaryImportance.onchange=()=>{summaryRevision++;offset=0;list.replaceChildren();more.hidden=true;loadSummary()};
 async function loadSummary(){
  const request=summaryRevision;
  status.textContent='正在读取生活摘要…';
  try{
   const data=await api('records.life',{offset,limit:30,importance:summaryImportance.value});
   if(request!==summaryRevision)return;
   for(const row of data.records){
    const card=el('article',undefined,'life-event'),meta=el('div',undefined,'life-meta');
    meta.append(el('time',recordTimestamp(row.at)));
    if(row.room)meta.append(el('span',row.room));
    card.append(meta,lifeEventTitle(row.title,row.importance),el('p',row.summary));
    if(row.people?.length)card.append(el('small',row.people.join(' · ')));
    list.append(card);
   }
   offset=data.next_offset;more.hidden=!data.has_more;more.textContent=SCROLL_MORE_LABEL;
   status.textContent=list.childElementCount?'':'暂无符合条件的生活摘要。';
  }catch(error){
   if(request===summaryRevision){status.textContent=error.message;more.hidden=false;more.textContent=SCROLL_MORE_LABEL}
  }
 }
 const timeline=el('section',undefined,'record-life-panel'),chooser=el('select',undefined,'event-filter-select'),records=el('div'),timelineStatus=el('p','','muted'),lookup=el('div',undefined,'record-life-search'),search=el('input'),result=el('p','','muted');search.placeholder='查找成员、宠物或物品';search.setAttribute('aria-label','查找最后所见');lookup.append(search,btn('查找',async()=>{const r=await api('life.find',{query:search.value.trim()});const x=r.latest;result.textContent=x?`最后在 ${x.room||'未知房间'}${x.position?' · '+x.position:''} 看见 · ${new Date(x.at).toLocaleString(window.interfaceLanguage.language(),{hour12:false})}`:'目前没有可靠的观察记录'}));
 const from=initialTimeline?.from||lifeTimelineFrom();
 for(const [key,label] of [['life_activity','活动事件'],['life_journey','跨房间观察']]){
  const option=el('option',label);option.value=key;chooser.append(option);
 }
 chooser.setAttribute('aria-label','时间线类别');
 const room=eventRoomSelect(),importance=eventImportanceSelect();
 let before=null,revision=0,paged=false,inFlight=null;
 const cards=new Map();
 const next=scrollMore(()=>loadTimeline());next.hidden=true;
 async function loadTimeline({fresh=false}={}){
  const rev=revision;
  if(inFlight===rev)return;
  inFlight=rev;
  const cursor=fresh?null:before;
  next.disabled=true;timeline.setAttribute('aria-busy','true');
  if(!fresh&&!cursor)timelineStatus.textContent='正在读取生活事件…';
  try{
   const first=initialTimeline;initialTimeline=null;
   let data;
   if(first){const result=await first.promise;if(result.error)throw result.error;data=result.data;}
   else data=await api('events.activities',{kind:chooser.value,room:room.value,importance:importance.value,from,limit:20,before:cursor});
   if(rev!==revision)return;
   lifeRoomFilter(room,data.rooms||[]);next.textContent=SCROLL_MORE_LABEL;
   const seen=new Set(),page=document.createDocumentFragment();
   let firstNode=records.firstElementChild;
   for(const row of data.records||[]){
    const key=row.activity_group||row.source_key,signature=JSON.stringify(row);
    seen.add(key);
    let item=cards.get(key);
    if(item?.signature!==signature){
     const node=lifeActivityCard(row);
     if(item?.node===firstNode)firstNode=node;
     item?.node.replaceWith(node);
     item={node,signature};cards.set(key,item);
    }
    if(fresh){
     if(item.node!==firstNode)records.insertBefore(item.node,firstNode);
     firstNode=item.node.nextElementSibling;
    }else if(!item.node.parentElement)page.append(item.node);
   }
   if(fresh&&!paged)for(const [key,item] of cards)if(!seen.has(key)){
    item.node.remove();cards.delete(key);
   }
   records.append(page);
   if(cursor)paged=true;
   if(!fresh||!paged){before=data.before||null;next.hidden=!data.has_more;}
   timelineStatus.textContent=records.childNodes.length?'':data.index_ready===false?'生活事件索引正在更新。':'近七天暂无符合条件的记录。';
  }catch(e){
   if(rev===revision&&!fresh){timelineStatus.textContent=e.message;next.textContent=SCROLL_MORE_LABEL;next.hidden=false;}
  }finally{if(rev===revision){inFlight=null;next.disabled=false;timeline.removeAttribute('aria-busy')}}
 }
 function resetTimeline(){
  revision++;before=null;paged=false;next.hidden=true;next.textContent=SCROLL_MORE_LABEL;cards.clear();records.replaceChildren();loadTimeline();
 }
 chooser.onchange=()=>{lifeRoomFilter(room,[]);resetTimeline()};room.onchange=importance.onchange=resetTimeline;
 const filter=el('div',undefined,'record-life-tools');filter.append(chooser,room,importance,lookup);
 timeline.append(filter,result,records,timelineStatus,next);
 const summary=el('section',undefined,'record-life-panel');const summaryFilters=el('div',undefined,'related-event-filters');summaryFilters.append(summaryImportance);
 summary.append(summaryFilters,list,status,more);
 const tabHost=el('div',undefined,'record-life-tabs');shell.append(tabHost);
 const {addTab,activate}=detailTabs(tabHost,{label:'生活事件',prefix:'life-record',className:'terminal-detail-tabs record-life-nav'});
 addTab('timeline','家庭时间线',panel=>{panel.append(timeline);return loadTimeline()});
 addTab('summary','生活摘要',panel=>{panel.append(summary);return loadSummary()});activate(0);
 window.refreshLifeTimeline=()=>{if(shell.isConnected&&!document.hidden&&!timeline.parentElement?.hidden)void loadTimeline({fresh:true})};
}
function settingsPage(main,s){
 const list=el('div',undefined,'settings-overview');
 const items=[
  ['终端名称',terminalDisplayName(s,{id:s.id,name:s.name}),'identity',()=>terminalNameEditor()],
  ['所在房间',s.room||'未设置','pin',terminalRoomPicker],
  ['助手名称',assistantName(),'cloud',assistantNameSettings],
  ['界面语言',window.interfaceLanguage.language()==='en'?'English':'简体中文','settings',interfaceLanguageSettings],
  ['所在地区',cfg('household').weather_location?.name||'未设置','pin',weatherLocationSettings],
  ['音色与语速','播报声音','audio',()=>nodeSettings('tts')],
  ['主题配色','控制界面','palette',()=>appearancePanel(modal('主题配色'))],
  ['待机与唤醒','待机画面、闲置时间','moon',standbySettings],
  ['互联网接入','家庭远程访问','network',window.desktopRequest?internetAccessSettings:internetAccessDialog],
  ...(s.resources?.night_screen?[['高级设置','夜间模式与音视频定时','settings',nightAdvancedSettings]]:[]),
  ['应用更新','检查版本','download',applicationUpdateDialog]
 ];
 for(const [label,detail,kind,open]of items){
  const button=btn('',open,'settings-row'),icon=el('span',undefined,'settings-row-icon');
  icon.innerHTML=terminalIcon(kind);
  button.append(icon,el('strong',label),el('small',detail),el('span','›','settings-chevron'));
  list.append(button);
 }
 const stop=btn('',()=>{
  const confirm=modal('停止本机管家？');
  confirm.append(el('p','停止后，本机将暂停语音、录像和组网服务。可在页面上重新启动。','form-help'),
   toolbar(btn('取消',()=>confirm.remove()),btn('确认停止',async()=>{
    await api('system.stop');confirm.remove();await render();
   },'danger')));
 },'settings-stop');
 stop.innerHTML=terminalIcon('power');stop.append(el('span','停止管家'));
 main.append(list,stop);
}
async function internetAccessSettings(){
 const d=modal('互联网接入');
 const body=el('section',undefined,'setup-form');
 d.append(body);
 function paint(status){
  body.replaceChildren();
  let enabled=status.enabled;
  appendSwitch(body,'允许互联网接入',enabled,value=>{enabled=value});
  const description=el('p',status.error||(status.running?'本机正在提供互联网接入。':
   status.selected?'接入终端 · '+status.selected:status.enabled?'等待家庭服务可用。':'公网连接已关闭。'),'muted');
  const form=el('div',undefined,'setup-form');
  const peers=field(form,'共享节点',(status.peers||[]).join(' '));
  peers.placeholder='tcp://主机名:端口';
  const network=field(form,'虚拟网络名称',status.networkName);
  const secret=internetKeyField(form,{saved:status.hasSecret,read:()=>api('internet.access.secret')});
  form.append(el('p','外网终端使用相同的网络名称和密钥加入 EasyTier，家庭访问仍需终端审批。','muted'));
  const address=field(form,'本机虚拟 IPv4',status.virtualIP);
  const port=field(form,'服务端口',status.port,'number');
  port.min=1024;port.max=65535;port.step=1;
  body.append(description,form);
  if(status.running&&status.address){
   const link=field(body,'接入地址',status.address);
   link.readOnly=true;
   link.onclick=()=>link.select();
  }
  body.append(toolbar(btn('保存配置',async()=>{
   const configured=[peers,network,secret,address].some(input=>input.value.trim());
   if(enabled||configured){
    const missing=[peers,network,...(status.hasSecret?[]:[secret]),address,port].find(input=>!input.value.trim());
    if(missing){missing.focus();throw Error('请填写完整的 EasyTier 配置')}
   }
   const data={enabled,peers:peers.value.trim(),networkName:network.value.trim(),
    networkSecret:secret.value,virtualIP:address.value.trim(),port:Number(port.value)};
   paint(await api('internet.access.configure',data));
   notify('互联网接入配置已保存');
  },'primary')));
 }
 paint(await api('internet.access.status'));
}
let internetKeySequence=0;
function internetKeyField(parent,{saved=false,read}={}){
 const fieldRow=el('div',undefined,'internet-key-field');
 const label=el('label','虚拟网络密钥','form-label');
 const control=el('div',undefined,'internet-key-control');
 const key=el('input');
 key.id='internet-key-'+(++internetKeySequence);
 key.type='password';
 key.autocomplete='new-password';
 label.htmlFor=key.id;
 if(saved)key.placeholder='已保存';
 const toggle=btn('',async()=>{
  const show=key.type==='password';
  if(show&&!key.value&&saved){
   const result=await read();
   if(!key.value)key.value=result.networkSecret||'';
  }
  key.type=show?'text':'password';
  paint(show);
 },'internet-key-toggle');
 toggle.type='button';
 function paint(show){
  const title=show?'隐藏密钥':'查看密钥';
  toggle.title=title;
  toggle.setAttribute('aria-label',title);
  toggle.setAttribute('aria-pressed',String(show));
  toggle.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.6"/>'+(show?'<path d="m4 4 16 16"/>':'')+'</svg>';
 }
 paint(false);
 control.append(key,toggle);
 fieldRow.append(label,control);
 parent.append(fieldRow);
 return key;
}
function privateSettings(title,fields){const d=modal(title),inputs={};d.append(el('p','留空保留现有配置；凭据仅加密保存在本机。','muted'));for(const[k,label,value]of fields)inputs[k]=field(d,label,value,/Key|Token/.test(k)?'password':'text');d.append(btn('保存连接',async()=>{const values=Object.fromEntries(Object.entries(inputs).filter(([,v])=>v.value.trim()).map(([k,v])=>[k,v.value.trim()]));if(!Object.keys(values).length)throw Error('请填写要更新的配置');await api('private',values);d.remove();notify('连接配置已保存')},'primary'))}
function modelConnectionSettings(){const d=modal('模型与连接'),entries=[['文字模型',[['modelUrl','API 地址 /v1',''],['modelKey','API Key',''],['model','模型名称','']]],['视觉模型',[['visionUrl','视觉 API 地址 /v1',''],['visionKey','API Key',''],['visionModel','模型名称','']]],['公开搜索',[['searchUrl','HTTPS JSON 搜索接口','']]],['家庭认证',[['familyKey','已有家庭密钥（至少32字符）','']]]];for(const[name,fields]of entries)d.append(btn(name,()=>privateSettings(name,fields),'settings-row'));d.append(btn('登记米家 LAN 设备',()=>{const p=modal('米家局域网连接'),inputs={};for(const[k,label]of[['did','稳定设备 ID'],['name','名称'],['ip','局域网 IP'],['token','32位设备 Token'],['urn','MIoT 规格 URN'],['room','房间']])inputs[k]=field(p,label,'',k==='token'?'password':'text');p.append(btn('保存私有授权',async()=>{await api('miio.add',Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value])));p.remove();notify('设备已保存')},'primary'))}))}
let regionLookupAfter=0;
function initializeHouseholdRegion(snapshot){
 if(Date.now()<regionLookupAfter||snapshot.running===false||snapshot.onboarding?.required||
    snapshot.onboarding?.step==='room'||snapshot.network_environment||
    snapshot.data?.['config/household']?.weather_location?.name||
    !snapshot.connection_transport&&snapshot.cluster?.leader&&snapshot.cluster.leader!==snapshot.id)return;
 regionLookupAfter=Date.now()+15*60*1000;
 api('household.region.initialize').then(result=>{
  if(result.location&&typeof current!=='undefined'&&current==='设置')render({preserve:true});
 }).catch(()=>{});
}
function weatherLocationSettings(){
 const config=cfg('household').weather_location||{},d=modal('所在地区');
 const name=field(d,'地区',config.name||''),latitude=field(d,'纬度',config.latitude??'','number'),longitude=field(d,'经度',config.longitude??'','number');
 name.maxLength=80;latitude.step=longitude.step='any';
 d.append(btn('保存',async()=>{
  const label=name.value.trim(),lat=latitude.valueAsNumber,lon=longitude.valueAsNumber;
  if(!label||!Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lon)||Math.abs(lon)>180)throw Error('请输入地区名称和有效的经纬度');
  await api('configure',{key:'household',patch:true,value:{weather_location:{name:label,latitude:lat,longitude:lon}}});
  d.remove();scheduleRefresh();
 },'primary'));
}
function standbySettings(){
 const d=modal('待机与唤醒'),select=el('select'),config=standbyLocalSettings(),stored=standbyPlaylistSettings();
 const modes={black:'纯黑',eyes:'简约动态表情',thermometer:'温度计',camera:'摄像头画面',scenery:'风景照片',none:'不待机'};
 if(window.StandbyMediaHost)Object.assign(modes,{'local-photos':'本机照片','local-videos':'本机视频'});
 if(standbyMediaModeAvailable('scenic-videos'))modes['scenic-videos']='风景视频';
 for(const [value,label]of Object.entries(modes)){const option=el('option',label);option.value=value;select.append(option)}
 select.value=standbyEffectiveMode();
 d.append(el('label','待机显示'),select);
 const list=el('div',undefined,'standby-playlist-config');
 d.append(list);
 const selection={seconds:stored.seconds||8,scenerySeconds:stored.scenerySeconds||12,scenes:Array.isArray(stored.scenes)?stored.scenes:[...standbyScenes.map(row=>row.id)]};
 const paint=()=>{if(d.isConnected)standbyPlaylistEditor(list,select,selection,paint)};
 window.standbyMediaChanged=paint;
 select.onchange=paint;paint();
 const delay=field(d,'闲置多少秒待机（0关闭）',config.seconds??120,'number');
 let wake=!!config.wakeOnAttention;
 appendSwitch(d,'有人面对终端时唤醒',wake,v=>{wake=v});
 const save=async()=>{
  const mode=select.value,local=standbyMediaModeAvailable(mode);
  if(local&&!standbyPlaylistItems(mode,selection.scenes).length)throw Error('请先为待机选择至少一项媒体');
  saveStandbyLocalSettings({mode,seconds:Math.max(0,+delay.value),wakeOnAttention:wake});
  localStorage.setItem('standby-playlist',JSON.stringify(selection));
 };
 d.append(toolbar(btn('立即待机',async()=>{await save();d.remove();standby()}),btn('保存',async()=>{await save();d.remove()},'primary')));
}

function assistantName(){return cfg('voice').assistantName||'小云'}
function assistantNameSettings(){const d=modal('助手名称'),old=assistantName(),voice=cfg('voice'),name=field(d,'助手名称',old);name.maxLength=12;name.placeholder='例如：小云';d.append(el('p','用于助手称呼、回复字幕和身份。仅支持1–12个文字或数字。','form-help'));let follow=!voice.wakeKeyword||voice.wakeKeyword===old;appendSwitch(d,'唤醒词同步使用新名称',follow,v=>follow=v);const note=el('p','当前唤醒词：'+(voice.wakeKeyword||old),'form-help');d.append(note,btn('保存并同步',async()=>{const value=name.value.trim();if(!/^[\p{L}\p{N}]{1,12}$/u.test(value))throw Error('请输入1–12个文字或数字');const patch={assistantName:value};if(follow)patch.wakeKeyword=value;await api('configure',{key:'voice',value:patch,patch:true});state.data['config/voice']={...voice,...patch};paintAssistantBrand(state);d.remove();notify('助手名称已保存');scheduleRefresh()},'primary'))}
const memberSummaryCache={};
function paintMemberCounts(node,counts,open,canVoice=true){
 node.replaceChildren();
 const items=[...(canVoice?[['声纹','voices','mic']]:[]),['照片','photos','camera']];
 if(counts?.videos)items.push(['视频','videos','camera']);
 for(const [label,key,glyph] of items){
  const chip=open?btn('',()=>open(key),'member-count'):el('span',undefined,'member-count');
  chip.innerHTML=terminalIcon(glyph);
  chip.append(el('span',(counts?counts[key]??0:'—')+' '+label));
  if(open){chip.type='button';chip.setAttribute('aria-label','查看'+label+'（'+(counts?.[key]??'…')+'）')}
  node.append(chip);
 }
}
async function refreshMemberCounts(grid){try{const r=await api('member.assets.summary');Object.assign(memberSummaryCache,r.members||{});for(const n of grid.querySelectorAll('.member-counts'))paintMemberCounts(n,r.members?.[n.dataset.member])}catch{}}

async function homeAssistantPanel(options){
 const d=modal('连接 Home Assistant',options);
 const banner=el('div',undefined,'xiaomi-account-status'),title=el('strong','正在查询'),status=el('small','','muted');
 banner.append(title,status);
 const actions=el('div',undefined,'toolbar'),form=el('div');
 const url=field(form,'服务地址','','url');url.placeholder='http://192.168.1.10:8123';
 const token=field(form,'长期访问令牌','','password');token.autocomplete='off';token.placeholder='留空保留已有授权';
 form.append(el('small','令牌可在 Home Assistant 的「用户资料 → 安全 → 长期访问令牌」创建。','form-help'));
 const edit=btn('编辑连接',()=>{form.hidden=!form.hidden;edit.textContent=form.hidden?'编辑连接':'收起编辑'});
 const check=btn('检测连接',()=>verify(false));
 form.append(toolbar(btn('保存并检测',()=>verify(true),'primary')));
 actions.append(check,edit);actions.hidden=true;form.hidden=true;
 d.classList.add('device-access-dialog');d.append(banner,actions,form);
 function show(connected,detail){
  banner.dataset.state=connected?'ready':'unlinked';
  title.textContent=connected?'已连接':'尚未连接';status.textContent=detail;
  actions.hidden=!connected;form.hidden=connected;edit.textContent='编辑连接';
 }
 async function verify(save){
  if(save){
   const values={};
   if(url.value.trim())values.haUrl=url.value.trim().replace(/\/$/,'');
   if(token.value.trim())values.haToken=token.value.trim();
   if(Object.keys(values).length)await api('private',values);
   token.value='';
  }
  status.textContent='正在检测连接…';
  try{
   const result=await api('ha',{path:'states'});
   show(true,(result.items||[]).length+' 个设备实体可读取');
   scheduleRefresh();
  }catch(e){
   show(false,e.message);
   throw e;
  }
 }
 try{
  const s=await api('state',{view:'设置'}),local=s.resources?.home;
  const peer=s.terminals?.find(t=>!t.self&&t.online&&t.resources?.home);
  show(!!(local||peer),local?'本机已有授权':peer?'家庭授权 · '+terminalSourceLabel(s,peer.id):'输入服务器地址和访问令牌。');
 }catch(e){show(false,e.message)}
}

function profileRecordCategory(kind,row,catalog){
 const groups=catalog[kind]||catalog.household;
 const legacy={habit:'usage',routine:'storage',preference:'usage'};
 if(kind==='object'&&!row.type&&row.origin==='archive')return 'summary';
 return Object.hasOwn(groups,row.type)?row.type:Object.hasOwn(groups,legacy[row.type])?legacy[row.type]:'summary';
}
async function profileCategories(){
 profileCategories.data??=api('records.categories').catch(error=>{delete profileCategories.data;throw error});
 return profileCategories.data;
}
async function showEntityRecords(parent,kind,id,name,view='all',aliases=[],includeWiki=true){
 if(includeWiki&&view!=='events'&&['household','person','object'].includes(kind)){
  return wikiProfileTabs(parent,{kind,...(id?{id}:{})},panel=>showEntityRecords(panel,kind,id,name,view,aliases,false));
 }
 const panel=el('section',undefined,'entity-records');parent.append(panel);
 panel.append(el('p','正在读取…','muted'));
 try{
  if(view==='events'){
   const from=new Date(Date.now()-30*86400000).toISOString();
   const room=eventRoomSelect(),importance=eventImportanceSelect(),list=el('div'),status=el('p','','muted');
   const filters=el('div',undefined,'related-event-filters');filters.append(room,importance);
   const next=scrollMore(()=>loadRelated());next.hidden=true;
   status.setAttribute('role','status');
   panel.replaceChildren(filters,list,status,next);
   const source={from,limit:20,kind:'related',entities:id?[{kind,id}]:[],person_aliases:kind==='person'?aliases:[],
    ...(kind==='person'?{person:name}:kind==='room'?{room_alias:name}:kind==='device'?{device:id}:{})};
   let revision=0,before=null;
   room.onchange=importance.onchange=()=>{revision++;before=null;list.replaceChildren();next.hidden=true;loadRelated()};
   async function loadRelated(){
    const request=revision;
    if(!before)status.textContent='正在读取关联事件…';
    try{
     const [data,operations]=await Promise.all([
      api('events.activities',{...source,room:room.value,importance:importance.value,before}),
      kind==='device'&&!before&&!room.value&&['','unrated'].includes(importance.value)
       ?api('records.operations',{filters:{device_id:id},limit:20}):{records:[]}
     ]);
     if(!panel.isConnected||request!==revision)return;
     lifeRoomFilter(room,data.rooms||[]);
     const indexed=data.records||[];
     const seen=new Set(indexed.map(row=>row.source_key));
     const rows=[...indexed,...(operations.records||[]).filter(row=>!seen.has(row.id))].sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')));
     for(const row of rows){
      if(row.activity_group){list.append(lifeActivityCard(row));continue}
      const detail=[eventPersonText(row,'content'),eventPersonText(row,'result')].filter(Boolean).join(' · ');
      const item=el('article',undefined,'entity-event');
      item.append(lifeEventTitle(detail||eventPersonText(row,'text')||eventPersonText(row,'title')||row.kind,row.importance),
       el('small',[row.at?recordTimestamp(row.at):'',row.room,row.actor||eventPersonText(row,'person')].filter(Boolean).join(' · '),'muted'));
      list.append(item);
     }
     before=data.before;next.hidden=!data.has_more;next.textContent=SCROLL_MORE_LABEL;
     status.textContent=list.childElementCount?'':'暂无符合条件的关联事件';
    }catch(error){
     if(request===revision){status.textContent=error.message;next.hidden=false;next.textContent=SCROLL_MORE_LABEL}
    }
   }
   await loadRelated();return;
  }
  const profile=kind==='object'?await api('life.object.profile',{id}):await api('records.profile',{kind:kind==='terminal'?'device':kind,id,name,...(view==='profile'?{origin:'archive',limit:48}:{})});
  panel.replaceChildren();
  if(view==='all')panel.append(el('h3','家庭资料'));
  const records=(profile.records||[]).filter(row=>kind!=='object'||row.origin!=='resident');
  const catalog=await profileCategories();
  if(!panel.isConnected)return;
  const groupOrder=catalog[kind]||catalog.household;
  const groups=new Map();
  for(const [key,label] of Object.entries(groupOrder)){
   const selected=records.filter(row=>profileRecordCategory(kind,row,catalog)===key);
   if(!selected.length)continue;
   const group=el('section',undefined,'entity-profile-category');
   group.append(el('h3',label));panel.append(group);
   for(const row of selected)groups.set(row,group);
  }
  for(const row of records){
   const section=el('details'),heading=el('summary',row.title),body=el('div',undefined,'entity-record-body');
   const content=String(row.body||'').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g,'$2');
   body.append(el('p',content));section.append(heading,body);groups.get(row)?.append(section);
   if(row.evidence?.length){
    const evidence=el('div');
    const button=btn('查看依据',async()=>{
     const data=await api('records.evidence',{keys:row.evidence,...(kind==='person'?{member:id}:{})});
     evidence.replaceChildren(...(data.records||[]).map(event=>{
      const line=el('div'),stamp=event.at?monitorDate(event.at):'';
      line.append(el('p',[stamp,event.text||event.title||event.kind].filter(Boolean).join(' · '),'muted'));
      if(event.image?.jpeg){
       const photo=el('div',undefined,'analysis-frames'),cell=el('div',undefined,'analysis-frame'),image=el('img');
       image.alt='现场衣着截图';image.loading='lazy';image.src='data:image/jpeg;base64,'+event.image.jpeg;
       cell.append(image,el('small',event.image.at_ms?monitorDate(new Date(event.image.at_ms).toISOString()):stamp));photo.append(cell);line.append(photo);
      }
      return line;
     }));
     button.hidden=true;
    });
    body.append(button,evidence);
   }
  }
  if(!records.length)panel.append(el('p','暂无归档模型整理的补充资料','muted'));

 }catch(e){panel.replaceChildren(el('p',e.message,'muted'))}
}

let errorUnreadCount=0,errorReadOnEntry=false,errorUnreadRequest=null,errorReadVisit=0;
function paintErrorUnread(){
 const tab=document.querySelector('main [data-error-log-tab]');
 if(!tab)return;
 const badge=tab.querySelector('.error-unread-badge');
 badge.hidden=errorUnreadCount===0;
 badge.textContent=errorUnreadCount?String(errorUnreadCount):'';
 tab.setAttribute('aria-label',errorUnreadCount?'错误日志，'+errorUnreadCount+' 条未读异常':'错误日志');
}
function mountErrorUnread(entering){
 if(entering){
  errorReadVisit++;errorReadOnEntry=true;errorUnreadCount=0;
 }else if(current!=='错误日志')errorReadOnEntry=false;
 paintErrorUnread();
 void refreshErrorUnread();
}
async function refreshErrorUnread(){
 if(document.hidden||!document.querySelector('main [data-error-log-tab]')||state?.running===false||errorUnreadRequest)return;
 const visit=errorReadVisit,mark=errorReadOnEntry&&current==='错误日志';
 const request=api('records.errors.unread',{mark_read:mark});
 errorUnreadRequest=request;
 try{
  const result=await request;
  if(mark&&visit===errorReadVisit&&result.index_ready!==false)errorReadOnEntry=false;
  if(!errorReadOnEntry||current!=='错误日志')errorUnreadCount=result.unread||0;
  paintErrorUnread();
 }catch{}finally{
  errorUnreadRequest=null;
  if((!mark||visit!==errorReadVisit)&&errorReadOnEntry&&current==='错误日志')void refreshErrorUnread();
 }
}
setInterval(refreshErrorUnread,5000);
async function errorLogPage(main,s){
 const root=el('section',undefined,'records-workspace error-log');
 const filters=el('form',undefined,'record-life-tools'),kind=el('select',undefined,'event-filter-select'),query=el('input'),submit=el('button','查询');
 const labels={video_error:'视频分析',video_structured_error:'视频结果格式',model_call:'模型调用',rule_error:'规则执行',camera_error:'摄像头',microphone_error:'麦克风',asr_error:'语音识别',tts_error:'语音播报',archive_error:'归档'};
 for(const [value,label] of [['','全部异常'],...Object.entries(labels)]){
  const option=el('option',label);option.value=value;kind.append(option);
 }
 kind.setAttribute('aria-label','异常类型');query.setAttribute('aria-label','搜索异常');query.placeholder='搜索错误、模型或机位';
 const search=el('div',undefined,'record-life-search');search.append(query,submit);filters.append(kind,search);
 const list=el('div',undefined,'error-log-list'),status=el('p','','muted');
 const more=scrollMore(()=>load(true));
 more.hidden=true;status.setAttribute('role','status');
 root.append(filters,status,list,more);main.append(root);
 let before='',revision=0;
 async function load(older){
  const request=++revision;
  if(!older){before='';list.replaceChildren();more.hidden=true}
  status.textContent='正在读取…';
  try{
   const result=await api('records.errors',{kind:kind.value,query:query.value.trim(),before,limit:40,grouped:true});
   if(request!==revision)return;
   for(const row of result.records||[]){
    const card=el('article',undefined,'error-log-entry'),meta=el('div',undefined,'observation-meta');
    meta.append(el('strong',labels[row.kind]||row.kind||'系统异常'),el('time',recordTimestamp(row.at)));
    if(row.occurrences>1)meta.append(el('span','×'+row.occurrences,'error-occurrences'));
    if(row.camera||row.node)meta.append(el('span',monitorCameraName(s,row.camera||row.node)));
    if(row.stage||row.model)meta.append(el('span',[row.stage,row.model].filter(Boolean).join(' · ')));
    const open=el('button',undefined,'error-log-open');
    open.type='button';open.setAttribute('aria-label','查看'+(labels[row.kind]||row.kind||'系统异常')+'详情');
    open.append(meta,el('p',row.message));open.onclick=()=>showErrorLogDetail(s,row,labels[row.kind]);
    card.append(open);list.append(card);
   }
   before=result.before;more.hidden=!result.has_more||!before;
   status.textContent=result.index_ready===false?'历史索引正在更新，可稍后查询。':list.childElementCount?'':'暂无符合条件的异常记录。';
  }catch(error){if(request===revision)status.textContent=error.message}
 }
 filters.onsubmit=event=>{event.preventDefault();load(false)};
 kind.onchange=()=>load(false);
 await load(false);
}

async function showErrorLogDetail(s,row,label){
 const dialog=modal(label||'异常详情',{stack:true});
 const message=el('pre',row.message,'error-detail-message'),meta=el('dl',undefined,'error-detail-meta'),status=el('p','正在读取详情…','muted');
 dialog.append(meta,message,status);
 function paint(record){
  const fields=[['时间',recordTimestamp(record.at)],['发生次数',row.occurrences>1?row.occurrences:''],['来源',record.camera||record.node?monitorCameraName(s,record.camera||record.node):''],
   ['模型',record.model],['节点',record.stage],['状态',record.status],['错误代码',record.error_code||record.code],['HTTP 状态',record.http_status],
   ['原因',record.reason],['耗时',record.elapsed_ms?record.elapsed_ms+' 毫秒':''],['请求编号',record.call_id],['任务编号',record.turn_id],
   ['结束原因',record.finish_reason],['片段开始',record.started_ms?recordTimestamp(Number(record.started_ms)):''],
   ['片段结束',record.ended_ms?recordTimestamp(Number(record.ended_ms)):'' ]];
  meta.replaceChildren();
  for(const [name,value] of fields)if(value)meta.append(el('dt',name),el('dd',value));
 }
 paint(row);
 try{
  const detail=await api('records.errors.detail',{key:row.key});
  if(!dialog.isConnected)return;
  paint(detail);message.textContent=detail.message;status.remove();
 }catch(error){if(dialog.isConnected)status.textContent=error.message}
}
