let terminalRoom='全屋';
function terminalConsoleArt(){return '<svg viewBox="0 0 140 140" class="product-vector" aria-hidden="true"><defs><linearGradient id="console-edge" x2="1" y2="1"><stop stop-color="#9eb8c5"/><stop offset="1" stop-color="#293d49"/></linearGradient></defs><rect x="8" y="29" width="124" height="76" rx="10" fill="url(#console-edge)"/><rect x="12" y="33" width="116" height="68" rx="7" fill="#0e2431"/><circle cx="16" cy="67" r="1.5" fill="#799aaa"/><rect x="49" y="53" width="8" height="21" rx="4" fill="#9fcdbd"/><rect x="82" y="53" width="8" height="21" rx="4" fill="#9fcdbd"/><path d="M57 112h27" stroke="#88a1ab" stroke-width="5" stroke-linecap="round"/></svg>'}
function terminalCaptureState(s,t){
 const r=t.resources||{};
 if(t.external)return {audio:r.enabled!==false&&!!r.audio_input,video:r.enabled!==false&&!!(r.preview||r.camera)};
 return {audio:r.microphone_active===true||(t.self&&s.microphone===true),video:!!r.capture?.running||!!r.capture?.camera||!!r.recording,...s.data?.['config/terminal_capture']?.nodes?.[t.id],...r.capture_desired,sound:r.capture_desired?.sound??r.sound_enabled??s.data?.['config/terminal_capture']?.nodes?.[t.id]?.sound??true};
}
function terminalGo(page){if(page==='组网')return openHouseholdTerminals();current=page;lastSnapshotSignature='';lastTouch=Date.now();document.querySelector('.drawer')?.remove();document.querySelector('main').scrollTop=0;return render({snapshot:state||undefined,...(page==='事件'?{timeline:prefetchLifeTimeline()}:{})}).finally(()=>{if(page!=='事件')scheduleRefresh()})}
function terminalIcon(kind){const paths={person:'M5 23v-3a8 8 0 0 1 16 0v3 M13 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10',pet:'M8 17c-2 2-2 5 1 6l4-1 4 1c3-1 3-4 1-6l-5-5z M4 7a2 3 0 1 0 0 6 2 3 0 0 0 0-6 M9 2a2 3 0 1 0 0 6 2 3 0 0 0 0-6 M17 2a2 3 0 1 0 0 6 2 3 0 0 0 0-6 M22 7a2 3 0 1 0 0 6 2 3 0 0 0 0-6',terminal:'M3 4h20v14H3z M9 23h8 M13 18v5',cloud:'M5 17h14a4 4 0 0 0 0-8 7 7 0 0 0-13-2 5 5 0 0 0-1 10Z',power:'M12 3v9 M6 5a9 9 0 1 0 12 0',home:'M3 11l9-8 9 8v10H3z M9 21v-8h6v8',room:'M3 13V9h4v4h10V9h4v12H3z M6 9V5h12v4 M3 17h18',book:'M12 5v16 M12 5C8 2 4 3 2 4v15c4-2 7-1 10 2 3-3 6-4 10-2V4c-4-2-7-1-10 1',bed:'M2 19V9h20v10 M5 9V5h14v4 M2 14h20',pin:'M12 22S4 13 4 8a8 8 0 1 1 16 0c0 5-8 14-8 14 M12 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6',camera:'M3 6h5l2-3h4l2 3h5v15H3z M12 9a4 4 0 1 0 0 8 4 4 0 0 0 0-8',temperature:'M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0 M12 8v10',humidity:'M12 2S4 11 4 15a8 8 0 0 0 16 0c0-4-8-13-8-13',mic:'M8 4a4 4 0 0 1 8 0v8a4 4 0 0 1-8 0V4 M5 10v2a7 7 0 0 0 14 0v-2 M12 19v4 M8 23h8',wifi:'M2 8a16 16 0 0 1 20 0 M5 12a11 11 0 0 1 14 0 M8 16a6 6 0 0 1 8 0 M12 21v-1',levels:'M3 18v-4 M8 21V6 M13 23V2 M18 19V8 M23 16v-4',expand:'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',play:'M9 5l12 8-12 8z',pause:'M9 5v16m8-16v16',connect:'M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6zm6 9v6m0 0h6',settings:'M4 8h16 M8 4v8 M4 17h16 M16 13v8',
 system:'M10 3h6l1 4 3-1 3 5-3 2 1 4-4 3-3-2-3 3-4-2v-4l-4-1V9l4-1z M16 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
 arrange:'M3 4h5v5H3z M3 11h5v5H3z M3 18h5v5H3z M11 6.5h5 M11 13.5h5 M11 20.5h5 M20 20V6l-2.5 2.5 M20 6l2.5 2.5',
 floorplan:'M3 3h20v20H3z M13 3v8 M3 13h8 M16 13h7 M13 17v6',
 identity:'M3 5h20v16H3z M11 12a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z M6 17c1.5-2 4.5-2 6 0 M15 12h5 M15 16h4',
 speaker:'M3 10h5l6-5v16l-6-5H3z M18 9a6 6 0 0 1 0 8 M21 6a10 10 0 0 1 0 14',
 audio:'M3 11v4 M7 8v10 M11 4v18 M15 6v14 M19 9v8 M23 11v4',
 palette:'M23 12a10 10 0 1 0-10 10h2a2 2 0 0 0 2-3l-1-1a2 2 0 0 1 2-3h2a3 3 0 0 0 3-3Z M7 12h.1 M9 7h.1 M14 6h.1 M18 9h.1',
 moon:'M22 16a10 10 0 1 1-12-12 8 8 0 0 0 12 12Z',
 download:'M13 3v13m-4-4 4 4 4-4 M4 16v5h18v-5',
 steps:'M4 5h7v5H4z M15 16h7v5h-7z M7.5 10v8.5H15 M11 7.5h7.5v8.5',
 merge:'M4 6h5c4 0 5 4 6 7s2 6 6 6h2 M4 19h5c1.5 0 3-1 4-3 M19 15l4 4-4 4 M16 9c1-2 3-3 5-3h2 M19 2l4 4-4 4'};return '<svg viewBox="0 0 26 26" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+(paths[kind]||paths.settings)+'"/></svg>'}
async function terminalRoomPicker(){
 const terminalId=state.id,original=state.room_id||'';
 let selected=original;
 const dialog=modal('设置本机所在房间');
 dialog.classList.add('room-picker-dialog','terminal-room-picker');
 const manage=btn('管理房间',()=>{dialog.remove();terminalGo('房间')},'room-picker-manage');
 manage.prepend(document.createRange().createContextualFragment(terminalIcon('floorplan')));
 const close=dialog.querySelector('.drawer-close');
 const headingActions=el('div',undefined,'room-picker-heading-actions');close.before(headingActions);headingActions.append(manage,close);
 const body=el('div',undefined,'room-picker-body'),grid=el('div',undefined,'room-choice-grid');
 body.append(grid);
 const confirm=btn('确认切换',async()=>{
  try{
   await api('rooms.assign',{target:terminalId,room_id:selected,source:'terminal_room_picker'});
   dialog.remove();lastSnapshotSignature='';await render();
  }catch(error){notify(error.message,false,'global','error')}
 },'primary');
 confirm.disabled=true;
 const actions=toolbar(btn('取消',()=>dialog.remove()),confirm);actions.classList.add('dashboard-add-actions');
 dialog.append(body,actions);
 try{
  const result=await api('rooms.list');
  if(!dialog.isConnected)return;
  const choices=new Map();
  function paint(){
   for(const [id,button]of choices){button.classList.toggle('selected',id===selected);button.setAttribute('aria-pressed',String(id===selected));}
   confirm.disabled=!selected||selected===original;
  }
  for(const room of result.rooms||[]){
   const choice=btn('',()=>{selected=room.id;paint()});
   choice.dataset.roomId=room.id;
   const symbol=el('i');symbol.innerHTML=terminalIcon('room');
   choice.append(symbol,el('span',room.name));
   if(room.id===original)choice.append(el('small','本机所在','room-own-label'));
   choices.set(room.id,choice);grid.append(choice);
  }
  paint();
  if(!choices.size)body.append(el('p','还没有房间，请先创建或从米家导入。','muted'));
 }catch(error){body.append(el('p',error.message,'muted'))}
}
function terminalKind(name){return /打印|printer/i.test(name)?'printer':/秤|scale/i.test(name)?'scale':/摄像|camera/i.test(name)?'camera':/投影/.test(name)?'projector':/电视|tv/i.test(name)?'tv':/净化|空气/.test(name)?'air':/台灯/.test(name)?'desk':/灯|照明/.test(name)?'lamp':/空调|暖/.test(name)?'climate':/窗帘/.test(name)?'curtain':/洗衣/.test(name)?'washer':'device'}
function terminalArtByKind(kind){if(kind==='printer'||kind==='scale'){const shape=kind==='printer'?'<path d="M29 62V17h82v45" fill="#d9dfdf" stroke="#8e9a9e"/><path d="M16 49h108q5 0 5 6v52H11V55q0-6 5-6Z" fill="url(#product-metal)" stroke="#7e8e93"/><path d="M31 85h78v43H31z" fill="#ecf0ec" stroke="#bbc5c5"/><path d="M43 100h54m-54 8h54" stroke="#bec7c6"/><circle cx="113" cy="62" r="3" fill="#b9d98a"/>':'<rect x="19" y="20" width="102" height="106" rx="19" fill="url(#product-metal)" stroke="#a8b5b7"/><rect x="49" y="35" width="42" height="21" rx="3" fill="#485a61"/><path d="M31 72h20v32H31zM89 72h20v32H89z" fill="#adb9bb" opacity=".7"/>';return '<svg viewBox="0 0 140 140" class="product-vector" aria-hidden="true"><defs><linearGradient id="product-metal" x2="1" y2="1"><stop stop-color="#f1f4ee"/><stop offset=".5" stop-color="#d8dfde"/><stop offset="1" stop-color="#8d9d9e"/></linearGradient></defs>'+shape+'</svg>'}return '<span class="product-render product-'+kind+'" role="img" aria-label="设备类型示意"></span>'}
function isHandheldTerminal(s){return !s.desktop&&['android','ios'].includes(s.resources?.platform)}
const terminalEnvironmentFields=[
 ['temperature','温度','°C','temperature'],
 ['relative-humidity','湿度','%','humidity'],
 ['pm2.5-density','PM2.5','μg/m³','levels']
];
function terminalEnvironment(devices,rooms,s){
 const own=d=>s.room_id?householdRoomId(d,rooms)===s.room_id:!!s.room&&d.room===s.room;
 const available=devices.filter(d=>d.connectivity!=='offline'&&d.state!=='unavailable');
 const inRoom=available.filter(own);
 const candidates=inRoom.concat(available.filter(d=>!own(d))).map(source=>({
  source,readings:source.source==='ha'?DevicePresentation.haControls(source).filter(f=>f.kind==='reading'):source.common_fields||[]
 }));
 return terminalEnvironmentFields.map(([key,label,unit,icon])=>{
  for(const {source,readings} of candidates){
   const field=readings.find(f=>f.key===key&&(source.source==='ha'||f.code===0));
   if(!field||(typeof field.value!=='number'&&(typeof field.value!=='string'||!field.value.trim())))continue;
   let value=Number(field.value);
   if(!Number.isFinite(value))continue;
   if(key==='temperature'&&/^(?:°\s*)?F$/i.test(field.unit||''))value=Math.round((value-32)*50/9)/10;
   const sourceRoom=rooms.find(room=>room.id===householdRoomId(source,rooms))?.name||source.room;
   return {key,label,unit,icon,source,sourceRoom,local:own(source),value};
  }
  return {key,label,unit,icon,value:null};
 });
}
let dashboardInventoryCache;
function cachedDeviceInventory(s){
 return dashboardInventoryCache?.id===s.id&&Date.now()-dashboardInventoryCache.at<30000?dashboardInventoryCache.data:null;
}
async function readDashboardInventory(s,known){
 let result=known?.rooms?known:null;
 if(!result&&known&&cachedDeviceInventory(s))result={...known,rooms:cachedDeviceInventory(s).rooms};
 if(!result&&s.desktop){
  try{result=await api('dashboard.snapshot')}catch(error){if(!/未实现|未知|unsupported/i.test(error.message))throw error}
 }
 if(!result){
  const [inventory,catalog]=await Promise.all([known||api('devices'),api('rooms.list')]);
  result={...inventory,rooms:catalog.rooms||[]};
 }
 dashboardInventoryCache={id:s.id,at:Date.now(),data:result};
 return result;
}

async function terminalHome(main,s,knownDevices){
 main.classList.add('terminal-page');
 const r=await readDashboardInventory(s,knownDevices);
 const devices=homeDashboardInventory(r,s);
 main.dataset.devicesSignature=homeDashboardDevicesSignature(r);
 const rooms=r.rooms||[],view=rooms.find(r=>r.id===s.room_id)||{id:s.room_id||'',name:s.room&&s.room!=='未知位置'?s.room:''},room=view.name;
 const inRoom=device=>view.id&&householdRoomId(device,rooms)===view.id;
 const arrangement=(r.dashboard_layout||s.dashboard_layout)?.rooms?.[view.id]||{};
 const extras=new Set(arrangement.extras||[]);
 const shown=devices.filter(device=>inRoom(device)||extras.has(homeDashboardDeviceId(device)));
 
 const top=el('div',undefined,'terminal-statusbar'),place=btn('',terminalRoomPicker,'terminal-location');place.innerHTML=terminalIcon('pin');place.append(el('span',room||'选择房间','terminal-room-name'));const chevron=el('i',undefined,'room-chevron');chevron.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';place.append(chevron);place.setAttribute('aria-haspopup','dialog');place.setAttribute('aria-label','设置本机所在房间：'+(room||'选择房间'));place.title='设置本机所在房间';top.append(place);
 const metrics=el('div',undefined,'terminal-top-metrics');
 for(const {key,label,unit,icon,source,value} of terminalEnvironment(devices,rooms,s)){
  const item=el('span',undefined,'terminal-top-metric');
  item.dataset.metric=key;item.dataset.sourceRoom=source?.room||'';item.dataset.sourceDevice=source?.id||'';
  item.innerHTML=terminalIcon(icon);
  const reading=value===null?'—':(key==='pm2.5-density'?'PM2.5 ':'')+value+unit;
  item.append(el('span',reading));
  if(source&&source.room!==room)item.append(el('small',source.room||'其他房间','metric-source-room'));
  item.title=source?[(source.room||'未分配'),source.name,label].join(' · '):label+' · 暂无读数';
  item.setAttribute('aria-label',label+' '+(source?reading+' · '+source.room:'暂无读数'));
  metrics.append(item);
 }
 const local=(s.terminals||[]).find(t=>t.id===s.id)||{id:s.id,self:true,online:s.running!==false,resources:s.resources||{}};const captureIcons=el('div',undefined,'home-capture-icons');for(const key of ['audio','video','sound'])captureIcons.append(terminalCaptureIcon(s,local,key));top.append(metrics,captureIcons,el('span',new Date().toLocaleTimeString(window.interfaceLanguage.language(),{hour:'2-digit',minute:'2-digit',hour12:false}),'terminal-clock'));
 main.append(top);
 const layout=el('div',undefined,'control-layout'),primary=el('section',undefined,'control-primary'),grid=el('div',undefined,'control-devices');
 const mobile=isHandheldTerminal(s);
 if(mobile){layout.classList.add('home-mobile-layout');grid.classList.add('home-device-lane');}
 layout.dataset.scrollKey='home-layout:'+view.id;grid.dataset.scrollKey='home-devices:'+view.id;
 const {ordered,hidden}=homeDashboardArrangement(shown,arrangement,s.id,view.id);
 const candidates=devices.filter(device=>!inRoom(device)&&householdRoomId(device,rooms));
 const arrange=view.id&&(shown.length||candidates.length)?homeDashboardLayoutButton(view,ordered,hidden,extras,candidates,rooms,inRoom):null;
 const visible=ordered.filter(device=>!hidden.has(homeDashboardDeviceId(device)));
 if(arrange)homeDashboardDrag(grid,view,ordered,hidden,extras,inRoom,visible);
 else for(const device of visible)grid.append(homeDeviceCard(device));
 if(shown.length&&!visible.length){
  const empty=el('div',undefined,'dashboard-layout-empty');
  empty.append(el('p','当前房间的设备均已隐藏','muted'));
  grid.append(empty);
 }
 if(!shown.length){const empty=el('section',undefined,'control-empty');empty.append(el('h3',room?'这个房间还没有设备':'先设置这台终端所在的房间'),el('p',room?'在设备和房间设置中，将家电关联到'+room+'。':'设置位置后，这里会展示同一房间的家电。'),btn(room?'管理设备':'设置房间',()=>room?terminalGo('设备'):terminalRoomPicker()));grid.append(empty)}
 primary.append(grid);layout.append(primary);main.append(layout);
 const bottom=el('div',undefined,'home-dashboard-bottom'+(mobile?' home-mobile-bottom':''));
 if(mobile&&visible.length)bottom.append(homeDashboardThumbnails(grid,visible,view.id));
 if(arrange){grid.classList.add('has-dashboard-arrange');bottom.append(arrange);}
 if(bottom.children.length)main.append(bottom);
}
function homeDashboardThumbnails(grid,devices,roomId){
 const strip=el('div',undefined,'home-device-thumbnails');
 strip.setAttribute('role','navigation');strip.setAttribute('aria-label','设备预览导航');
 strip.dataset.scrollKey='home-thumbnails:'+roomId;
 const tiles=[...grid.querySelectorAll('.home-device')];
 const buttons=devices.map((device,index)=>{
  const name=device.name||homeDashboardDeviceId(device);
  const jump=btn('',()=>{
   const offset=tiles[index].getBoundingClientRect().left-grid.getBoundingClientRect().left+grid.scrollLeft;
   grid.scrollTo({left:offset,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  },'home-device-thumbnail');
  jump.type='button';jump.title=name;jump.setAttribute('aria-label','定位到 '+name);
  const tileArt=tiles[index].querySelector('.device-art');
  jump.innerHTML=tileArt?.innerHTML||terminalIcon('terminal');
  strip.append(jump);return jump;
 });
 let frame=0,firstVisible=-1,lastVisible=-1;
 function update(){
  frame=0;
  if(!strip.isConnected||!strip.clientWidth||!tiles.length)return;
  const view=grid.getBoundingClientRect(),start=tiles[0].getBoundingClientRect();
  const stride=(tiles[1]?.getBoundingClientRect().left??start.right)-start.left;
  if(stride<=0)return;
  const threshold=Math.min(24,start.width/2);
  const first=Math.max(0,Math.ceil((view.left+threshold-start.right)/stride));
  const last=Math.min(tiles.length-1,Math.floor((view.right-threshold-start.left)/stride));
  if(first===firstVisible&&last===lastVisible)return;
  firstVisible=first;lastVisible=last;
  buttons.forEach((button,i)=>{
   button.dataset.inView=String(first>=0&&i>=first&&i<=last);
   if(i===first)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');
  });
  if(first>=0){
   const bounds=strip.getBoundingClientRect(),thumb=buttons[first].getBoundingClientRect();
   if(thumb.left<bounds.left)strip.scrollLeft+=thumb.left-bounds.left;
   else if(thumb.right>bounds.right)strip.scrollLeft+=thumb.right-bounds.right;
  }
 }
 const queue=()=>{if(!frame)frame=requestAnimationFrame(update)};
 grid.addEventListener('scroll',queue,{passive:true});
 const resize=new ResizeObserver(()=>{if(grid.isConnected)queue();else resize.disconnect()});
 resize.observe(grid);
 queue();return strip;
}
function homeDashboardInventory(inventory,s){
 const devices=householdDeviceInventory(inventory,s), ids=new Set(devices.map(homeDashboardDeviceId));
 for(const terminal of s.internet_terminals||[]){
  if(ids.has(terminal.id))continue;
  devices.push({id:terminal.id,name:terminal.name,room:terminal.room,room_id:terminal.room_id,
   source:'mesh-terminal',state:terminal.online?'在线':'unavailable',connectivity:terminal.online?'online':'offline',
   terminal:{...terminal,resources:terminal.resources||{capture_supported:false}}});
 }
 return devices;
}
function householdDeviceInventory(inventory,s){
 const external=(s.terminals||[]).filter(t=>t.external);
 const ids=new Set(external.map(t=>t.id));
 const devices=(inventory.devices||[]).filter(d=>!d.terminal?.external&&!(d.source==='mesh-terminal'&&ids.has(d.id)));
 const xiaomi=new Map(devices.filter(deviceIsMiot).map(d=>['xiaomi-camera-'+String(d.did||d.id),d]));
 const inputs=new Map((s.data?.['config/inputs']?.sources||[]).map(source=>[source.id,source]));
 for(const t of external){
  const linked=xiaomi.get(t.id)||xiaomi.get('xiaomi-camera-'+inputs.get(t.id)?.xiaomiDid);
  if(linked)continue;
  const camera=t.resources?.camera||t.resources?.preview;
  devices.push({id:t.id,name:t.name,room:t.room,room_id:t.room_id,source:'external-input',
   device_type:camera?'camera':undefined,cameraSource:camera?t.id:undefined,
   state:t.online?'在线':'unavailable',connectivity:t.online?'online':'offline'});
 }
 return devices;
}
function homeDashboardDeviceId(device){return device.did||device.id}
function homeDashboardTerminalState(t){
 const r=t.resources||{};
 return [t.id,t.name,t.room,t.room_id,t.self,t.online,t.external,t.connection_transport,r.api_version,r.audio_input,r.enabled];
}
function homeDashboardSnapshotSignature(s){
 return JSON.stringify([s.id,s.name,s.running,s.room,s.room_id,s.dashboard_layout,
  (s.terminals||[]).map(homeDashboardTerminalState),(s.internet_terminals||[]).map(homeDashboardTerminalState),
  ...['device_cards','appearance','voice','household'].map(key=>s.data?.['config/'+key])]);
}
function homeDashboardDevicesSignature(result){
 return JSON.stringify((result.devices||[]).map(d=>[d.id,d.did,d.name,d.model,d.room,d.room_id,d.source,d.state,d.connectivity,
  d.power_state,d.state_status,d.spec_type,d.device_type,d.device_class,
  d.terminal?homeDashboardTerminalState(d.terminal):d.source==='ha'?DevicePresentation.haControls(d):[
   (d.common_fields||[]).map(f=>[f.siid,f.piid,f.key,f.label,f.format,f.code,f.value,f.unit,f.range,f.access,f.value_list]),d.spec_actions
  ]]));
}
function homeDashboardArrangement(devices,settings,terminalId,roomId){
 const key=terminalId&&roomId?'home-dashboard-device-order:'+terminalId+':'+roomId:'';
 let remembered=[];
 if(key)try{const value=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(value))remembered=value}catch{}
 const ranks=new Map([...new Set([...(settings.order||[]),...remembered])].map((id,index)=>[id,index]));
 const initial=sortHouseholdDevices(devices).sort((a,b)=>
  Number(householdDeviceGroup(a)===2)-Number(householdDeviceGroup(b)===2));
 const rank=device=>ranks.get(homeDashboardDeviceId(device))??Infinity;
 const ordered=initial.sort((a,b)=>rank(a)-rank(b));
 if(key){
  const next=JSON.stringify(ordered.map(homeDashboardDeviceId));
  if(next!==JSON.stringify(remembered))try{localStorage.setItem(key,next)}catch{}
 }
 return {ordered,hidden:new Set(settings.hidden||[])};
}
async function saveHomeDashboardLayout(view,order,hidden,extras){
 const result=await api('dashboard.layout.save',{room_id:view.id,order:order.map(homeDashboardDeviceId),hidden:[...hidden],extras:[...extras]});
 state.dashboard_layout=result.value;
}
let homeDashboardDragBusy=false;
function homeDashboardDrag(grid,view,ordered,hidden,extras,inRoom,visible){
 const cards=new Map();
 const trash=el('div',undefined,'dashboard-drag-trash'),trashLabel=el('span');
 trash.append(trashLabel);
 trash.prepend(document.createRange().createContextualFragment(icon('M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7')));
 const ghost=el('div',undefined,'dashboard-drag-ghost');
 let drag=null,ignoreClick=false,scrollFrame=0;
 for(const device of visible){
  const tile=homeDeviceCard(device);
  cards.set(tile,device);grid.append(tile);
 }
 grid.addEventListener('pointerdown',event=>{
  ignoreClick=false;
  if(!event.isPrimary||event.button!==0||homeDashboardDragBusy)return;
  const tile=event.target.closest('.home-device');
  if(!cards.has(tile)||event.pointerType!=='mouse'||event.target.closest('button,input,select,label,a'))return;
  event.target.setPointerCapture(event.pointerId);
  drag={tile,pointerId:event.pointerId,x:event.clientX,y:event.clientY,active:false,target:null};
  homeDashboardDragBusy=true;
 });
 function updateDrop(event){
  const hit=document.elementFromPoint(event.clientX,event.clientY);
  const overTrash=trash.contains(hit),target=hit?.closest('.home-device');
  drag.target?.classList.remove('dashboard-drop-target');
  drag.target=cards.has(target)&&target!==drag.tile?target:null;
  drag.target?.classList.add('dashboard-drop-target');
  trash.classList.toggle('is-target',overTrash);
  ghost.style.transform='translate('+event.clientX+'px,'+event.clientY+'px)';
  return overTrash;
 }
 function scrollDuringDrag(){
  const point=drag?.point;
  if(!point||!grid.isConnected)return;
  const horizontal=grid.classList.contains('home-device-lane')&&matchMedia('(orientation:landscape)').matches;
  const bounds=grid.getBoundingClientRect(),edge=Math.min(42,(horizontal?bounds.width:bounds.height)/4);
  if(point.clientX>=bounds.left&&point.clientX<=bounds.right&&point.clientY>=bounds.top&&point.clientY<=bounds.bottom&&!trash.classList.contains('is-target')){
   const position=horizontal?point.clientX:point.clientY,start=horizontal?bounds.left:bounds.top,end=horizontal?bounds.right:bounds.bottom;
   const direction=position<start+edge?-1:position>end-edge?1:0;
   if(direction){
    if(horizontal)grid.scrollLeft+=direction*9;else grid.scrollTop+=direction*9;
    updateDrop(point);
   }
  }
  scrollFrame=requestAnimationFrame(scrollDuringDrag);
 }
 grid.addEventListener('pointermove',event=>{
  if(drag?.pointerId!==event.pointerId)return;
  if(!drag.active){
   if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<8)return;
   drag.active=true;
   drag.tile.classList.add('dashboard-drag-source');
   grid.classList.add('dashboard-dragging');
   ghost.textContent=cards.get(drag.tile).name||homeDashboardDeviceId(cards.get(drag.tile));
   trashLabel.textContent=inRoom(cards.get(drag.tile))?'拖到这里隐藏':'拖到这里移出总控';
   document.body.append(trash,ghost);
   scrollFrame=requestAnimationFrame(scrollDuringDrag);
  }
  drag.point={clientX:event.clientX,clientY:event.clientY};
  updateDrop(event);
 });
 async function finish(event){
  if(drag?.pointerId!==event.pointerId)return;
  const dropping=drag.active&&event.type==='pointerup',hide=dropping&&updateDrop(event);
  const {tile,target,active}=drag;
  drag=null;ignoreClick=active;
  cancelAnimationFrame(scrollFrame);
  tile.classList.remove('dashboard-drag-source');target?.classList.remove('dashboard-drop-target');
  grid.classList.remove('dashboard-dragging');trash.remove();ghost.remove();
  try{
   if(!dropping||(!hide&&!target))return;
   const device=cards.get(tile),id=homeDashboardDeviceId(device),order=[...ordered],visibility=new Set(hidden),pinned=new Set(extras);
   if(hide){
    if(inRoom(device))visibility.add(id);
    else{pinned.delete(id);visibility.delete(id);order.splice(order.indexOf(device),1);}
   }
   else{
    const destination=order.indexOf(cards.get(target));
    order.splice(order.indexOf(device),1);
    order.splice(destination,0,device);
   }
   await saveHomeDashboardLayout(view,order,visibility,pinned);
   homeDashboardDragBusy=false;
   if(current==='总览'&&grid.isConnected)await render({snapshot:state,preserve:true});
  }catch(error){notify(error.message,false,'global','error')}
  finally{homeDashboardDragBusy=false;scheduleRefresh()}
 }
 for(const type of ['pointerup','pointercancel','lostpointercapture'])grid.addEventListener(type,finish);
 grid.addEventListener('click',event=>{
  if(!ignoreClick||event.detail===0)return;
  ignoreClick=false;event.preventDefault();event.stopImmediatePropagation();
 },true);
}
function homeDashboardLayoutButton(view,devices,hidden,extras,candidates,rooms,inRoom){
 const button=btn('',()=>{
  const dialog=modal('排布 · '+view.name);dialog.classList.add('dashboard-layout-dialog');
  const order=[...devices],visibility=new Set(hidden),pinned=new Set(extras),list=el('ol',undefined,'dashboard-layout-list');
  const add=btn('添加其他房间设备',()=>homeDashboardAddDevices(candidates.filter(device=>!pinned.has(homeDashboardDeviceId(device))),rooms,selected=>{
   for(const device of selected){
    const id=homeDashboardDeviceId(device);
    visibility.delete(id);pinned.add(id);order.push(device);
   }
   paint();
  }),'dashboard-layout-add');
  const action=(title,path,run)=>{
   const control=el('button',undefined,'dashboard-layout-step');control.type='button';control.title=title;control.setAttribute('aria-label',title);control.innerHTML=icon(path);control.onclick=run;return control;
  };
  function paint(focusIndex,actionIndex){
   list.replaceChildren();
   order.forEach((device,index)=>{
    const id=homeDashboardDeviceId(device),added=!inRoom(device),off=visibility.has(id),row=el('li',undefined,'dashboard-layout-row');
    row.dataset.hidden=String(off);
    const number=el('span',String(index+1).padStart(2,'0'),'dashboard-layout-number');
    const kind=el('span',undefined,'dashboard-layout-icon');kind.innerHTML=terminalIcon(householdDeviceGroup(device)===2?'terminal':householdDeviceGroup(device)===1?'camera':householdDeviceGroup(device)===3?'levels':'power');
    const name=el('div',undefined,'dashboard-layout-name');name.append(el('strong',device.name||id));
    if(added)name.append(el('small',rooms.find(room=>room.id===householdRoomId(device,rooms))?.name||device.room||'其他房间'));
    const status=el('span',off?'已隐藏':'显示中','dashboard-layout-state'),controls=el('div',undefined,'dashboard-layout-actions');
    function move(delta){
     const next=index+delta;[order[index],order[next]]=[order[next],order[index]];
     paint(next,delta<0?0:1);
    }
    const up=action('上移 '+device.name,'m6 15 6-6 6 6',()=>move(-1)),down=action('下移 '+device.name,'m6 9 6 6 6-6',()=>move(1));
    up.disabled=index===0;down.disabled=index===order.length-1;
    const toggle=action((added?'移出总控 ':off?'显示 ':'隐藏 ')+device.name,added?'M5 12h14':off?'M3 3l18 18 M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z':'M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',()=>{
     if(added){pinned.delete(id);visibility.delete(id);order.splice(index,1);paint(Math.min(index,order.length-1),2);return}
     if(off)visibility.delete(id);else visibility.add(id);paint(index,2);
    });
    if(!added)toggle.setAttribute('aria-pressed',String(off));controls.append(up,down,toggle);row.append(number,kind,name,status,controls);list.append(row);
   });
   if(focusIndex!==undefined){
    const buttons=list.children[focusIndex]?.querySelectorAll('button');
    (buttons?.[actionIndex]?.disabled?buttons[1-actionIndex]:buttons?.[actionIndex])?.focus();
   }
  }
  paint();dialog.append(add,list,toolbar(btn('取消',()=>dialog.remove()),btn('保存排布',async()=>{
   await saveHomeDashboardLayout(view,order,visibility,pinned);
   dialog.remove();await render({snapshot:state});
  },'primary')));
 },'dashboard-arrange');
 button.innerHTML=terminalIcon('arrange');button.title='调整总控设备排布';button.append(el('span','排布'));button.setAttribute('aria-label','排布');return button;
}

function homeDashboardAddDevices(candidates,rooms,onAdd){
 const dialog=modal('添加其他房间设备',{stack:true});
 dialog.classList.add('dashboard-add-dialog');
 const list=el('div',undefined,'dashboard-add-list'),selected=new Set();
 const confirm=btn('添加设备',()=>{onAdd([...selected]);dialog.remove()},'primary');
 confirm.disabled=true;
 for(const room of householdRoomGroups(candidates,rooms)){
  const group=el('section',undefined,'dashboard-add-room'),grid=el('div',undefined,'dashboard-add-grid');
  group.append(el('h3',room.name),grid);
  for(const device of sortHouseholdDevices(room.items)){
   const toggle=btn('',()=>{
    const active=!selected.has(device);
    if(active)selected.add(device);else selected.delete(device);
    toggle.setAttribute('aria-pressed',String(active));
    confirm.disabled=!selected.size;
    confirm.textContent=selected.size?'添加 '+selected.size+' 台设备':'添加设备';
   },'dashboard-add-device');
   toggle.type='button';
   toggle.setAttribute('aria-pressed','false');
   const art=el('i',undefined,'dashboard-add-art'),mark=el('i',undefined,'dashboard-add-mark');
   art.setAttribute('aria-hidden','true');mark.setAttribute('aria-hidden','true');
   const terminal=device.source==='mesh-terminal'||device.terminal;
   const presentation=terminal?null:devicePresentation(device);
   art.innerHTML=terminal?terminalConsoleArt():deviceProductArt(device,presentation.kind,presentation.adapted);
   mark.innerHTML=icon('m5 12 4 4L19 6');
   const name=el('strong',device.name||homeDashboardDeviceId(device));
   toggle.append(art,name,mark);grid.append(toggle);
  }
  list.append(group);
 }
 if(!candidates.length)list.append(el('p','没有可添加的其他房间设备。','muted'));
 const actions=toolbar(btn('取消',()=>dialog.remove()),confirm);actions.classList.add('dashboard-add-actions');
 dialog.append(list,actions);
}

const terminalCaptureBindings=new WeakMap();
function bindTerminalCaptureView(element,id,paint){
 element.dataset.captureView=id;
 terminalCaptureBindings.set(element,paint);
}
function terminalForCapture(snapshot,fallback){
 const known=snapshot?.terminals?.find(item=>item.id===fallback.id);
 return known?{...fallback,...known,resources:{...fallback.resources,...known.resources}}:fallback;
}
function refreshTerminalCaptureViews(snapshot,id){
 for(const element of document.querySelectorAll('[data-capture-view]')){
  if(id&&element.dataset.captureView!==id&&element.dataset.captureView!=='*')continue;
  terminalCaptureBindings.get(element)?.(snapshot);
 }
}
function updateTerminalCapture(id,desired,resources={}){
 if(typeof state==='undefined'||!state||!id)return;
 const target=state.terminals?.find(item=>item.id===id);
 if(target){
  const previous=target.resources||{};
  target.resources={...previous,...resources,
   capture_desired:{...previous.capture_desired,...resources.capture_desired,...desired}};
 }
 if(id===state.id){
  state.resources={...state.resources,...resources,
   capture_desired:{...state.resources?.capture_desired,...resources.capture_desired,...desired}};
 }
 refreshTerminalCaptureViews(state,id);
}

function terminalCaptureIcon(s,t,key){
 const label=key==='sound'?'终端声音':key==='audio'?'语音监听':'视频监控';
 const control=btn('',async()=>{
  control.disabled=true;control.setAttribute('aria-busy','true');
  try{
   const desired={[key]:control.getAttribute('aria-checked')!=='true'};
   const result=await api('terminal.capture',{device:t.id,...desired});
   updateTerminalCapture(t.id,result.desired||desired,result.resources);
  }finally{control.removeAttribute('aria-busy');paint(state||s)}
 });
 control.className='capture-icon';
 control.dataset.kind=key;
 control.setAttribute('role','switch');
 const icon=terminalIcon(key==='sound'?'speaker':key==='audio'?'mic':'camera');
 control.innerHTML=icon;
 const slash=el('i',undefined,'capture-off-slash');
 control.append(slash);
 function paint(snapshot){
  const terminal=terminalForCapture(snapshot,t),r=terminal.resources||{};
  const active=!!terminalCaptureState(snapshot,terminal)[key];
  control.dataset.active=String(active);
  control.setAttribute('aria-checked',String(active));
  const title=label+' · '+(active?'已开启，点击关闭':'已关闭，点击开启')+' · '+terminalDisplayName(snapshot,terminal);
  control.setAttribute('aria-label',title);
  control.title=title;
  slash.hidden=active;
  control.disabled=control.hasAttribute('aria-busy')||(key==='sound'?r.sound_control!==true||!terminal.online:!terminal.self&&(!terminal.online||!(r.api_version>=3||r.gateway_capture===true)));
  if(control.disabled&&!control.hasAttribute('aria-busy'))control.title=terminal.online?(r.capture_supported?'请在该终端操作':'更新该终端后可控制'):'终端离线';
 }
 paint(s);
 bindTerminalCaptureView(control,t.id,paint);
 return control;
}
