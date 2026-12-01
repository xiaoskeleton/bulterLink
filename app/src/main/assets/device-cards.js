function householdDeviceGroup(d){if(d.source==='mesh-terminal'||d.terminal)return 2;const id=String(d.entity_id||d.id||''),text=[d.name,d.model,d.device_class].filter(Boolean).join(' ');if(/^camera[.]/i.test(id)||/摄像|相机|camera|ipc|体脂秤|体重秤|检测仪|空气检测|睡眠监测/i.test(text))return 1;if(/^(sensor|binary_sensor)[.]/i.test(id)||/传感器|sensor|温湿度|温度计|湿度计|烟雾|水浸|门窗|人体感应|燃气报警|contact|occupancy|motion/i.test(text))return 3;return 0}
function sortHouseholdDevices(devices){return devices.map((d,i)=>({d,i})).sort((a,b)=>householdDeviceGroup(a.d)-householdDeviceGroup(b.d)||Number(a.d.connectivity==='offline')-Number(b.d.connectivity==='offline')||a.i-b.i).map(x=>x.d)}
function deviceValue(field){
 if(field.format==='bool')return field.value?'开启':'关闭';const named=(field.value_list||[]).find(v=>v.value===field.value),words={Auto:'自动',Automatic:'自动',Sleep:'睡眠',Silent:'静音',Favorite:'手动',Manual:'手动',Idle:'待机',Standby:'待机',Off:'关闭',On:'开启'};
 if(named)return named.description&&named.description!=='None'?(words[named.description]||named.description):(field.key==='mode'?'模式 '+field.value:String(field.value));const unit={percentage:'%',celsius:'℃','μg/m3':'μg/m³',none:''}[field.unit]??field.unit??'';return String(field.value)+(unit?' '+unit:'');
}
function protectDeviceCardTap(tile){
 let gesture;
 tile.addEventListener('pointerdown',event=>{
  gesture=event.pointerType==='touch'||event.pointerType==='pen'?
   {id:event.pointerId,x:event.clientX,y:event.clientY,swipe:false}:null;
 },true);
 const track=event=>{
  if(gesture?.id!==event.pointerId)return;
  const dx=Math.abs(event.clientX-gesture.x),dy=Math.abs(event.clientY-gesture.y);
  if(event.type==='pointercancel'||dy>=8&&dy>=dx)gesture.swipe=true;
 };
 for(const name of ['pointermove','pointerup','pointercancel'])tile.addEventListener(name,track,true);
 tile.addEventListener('click',event=>{
  if(event.detail===0||!gesture?.swipe)return;
  event.preventDefault();
  event.stopImmediatePropagation();
 },true);
}
const deviceCardStateLabels={on:'已开启',off:'已关闭',unavailable:'暂不可用',unknown:'状态未知',idle:'待机',playing:'播放中',paused:'已暂停',standby:'待机',open:'已打开',closed:'已关闭',opening:'正在打开',closing:'正在关闭',cleaning:'清扫中',returning:'回充中',docked:'充电中',heat:'制热',cool:'制冷',auto:'自动',fan_only:'送风',dry:'除湿',online:'在线',processing:'处理中',printing:'打印中',initializing:'初始化中',sleep:'休眠中',ready:'就绪',busy:'忙碌',stopped:'已停止',error:'异常',completed:'已完成',warming_up:'预热中',charging:'充电中',running:'运行中',sleeping:'休眠中'};
function deviceCardState(value,kind){
 const raw=String(value??'').trim(),key=raw.toLowerCase().replace(/[- ]+/g,'_');
 if(kind==='printer'&&key==='processing')return '忙碌';
 if(raw.startsWith('在线 ·'))return '在线';
 return Object.hasOwn(deviceCardStateLabels,key)?deviceCardStateLabels[key]:/\p{Script=Han}/u.test(raw)?raw:'';
}
function homeDeviceCard(device){
 const offline=device.connectivity==='offline'||device.state==='unavailable';
 const terminal=device.source==='mesh-terminal'?{id:device.id,online:!offline,...device.terminal,self:device.id===state.id}:null;
 const presentation=terminal?null:devicePresentation(device);
 const power=presentation?.quick.find(devicePowerControl);
 const powered=typeof power?.value==='boolean'?power.value:['on','已开启','playing','cool','heat'].includes(device.power_state||device.state);
 const kind=terminal?'terminal':presentation.kind;
 const status=offline?'离线':deviceCardState(device.state,kind)||deviceCardState(device.power_state,kind)||'状态未知';
 const camera=terminal?null:deviceCameraSource(device,state);
 const tile=el('section',undefined,'card home-device');tile.dataset.kind=deviceLegacyKinds[kind]||kind;tile.dataset.deviceGroup=String(householdDeviceGroup(device));tile.dataset.online=String(!offline);tile.dataset.powered=String(powered);tile.title=device.name||device.id;
 protectDeviceCardTap(tile);
 const heading=el('div',undefined,'device-heading'),title=el('h3');
 title.append(el('span',device.name||device.id,'device-card-title'));heading.append(title);
 const statusLine=el('p',terminal?meshTerminalStatus(terminal):status,'device-state');
 async function perform(control,action){if(tile.dataset.busy==='true')return;tile.dataset.busy='true';tile.setAttribute('aria-busy','true');control.disabled=true;const previous=statusLine.textContent;statusLine.textContent='正在执行…';try{await action();statusLine.textContent='正在确认状态…';scheduleRefresh()}catch(e){statusLine.textContent=previous;notify(e.message);throw e}finally{control.disabled=false;delete tile.dataset.busy;tile.removeAttribute('aria-busy')}}
 if(!camera&&!deviceIsOffline(device)&&power)heading.append(devicePowerButton(device,power,perform));
 else{const dot=el('span',undefined,'device-state-dot');dot.title=offline?'设备离线':'已接入';heading.append(dot)}
 tile.append(heading);
 const body=el('div',undefined,'device-body'),art=el('div',undefined,'device-art'),detail=el('div',undefined,'device-detail');
 art.innerHTML=terminal?terminalConsoleArt():deviceProductArt(device,kind,presentation.adapted);
 body.append(art);detail.append(statusLine);
 const metric=presentation?.quick.find(c=>c.kind==='reading')||
  presentation?.detail.find(c=>c.kind==='reading'&&c.key!=='status'&&c.value!=null);
 if(!offline&&metric){
  const text=deviceControlReading(metric);
  const reading=metric.key==='status'||metric.key==='printer-state'?
   deviceCardState(metric.value,kind)||deviceCardState((metric.options||[]).find(o=>o.value===metric.value)?.description,kind)||deviceCardState(text,kind)||'状态未知':text;
  const line=el('div',undefined,'device-metric');line.append(el('small',metric.label),el('strong',reading));detail.append(line);tile.dataset.hasMetric='true';
 }else detail.append(el('small',terminal?'家庭智能终端':DevicePresentation.types[kind][0],'device-category'));
 body.append(detail);tile.append(body);const controls=el('div',undefined,'device-controls');
 if(presentation&&!deviceIsOffline(device)){
  if(!camera)for(const control of presentation.quick)if(control!==power&&control.kind!=='reading')addDeviceControl(controls,device,control,{compact:true,perform});
  if(presentation.needsAdaptation&&(!deviceIsMiot(device)||device.spec_type))
   adaptDevicePresentation(presentation).then(changed=>{if(changed)scheduleRefresh()}).catch(()=>{});
 }
 if(terminal){
  tile.dataset.self=String(terminal.self===true);
  const signals=el('div',undefined,'device-signals terminal-capture-controls');
  for(const key of terminal.external?['audio','video']:['audio','video','sound'])signals.append(terminalCaptureIcon(state,terminal,key));
  controls.append(signals);
 }
 const previewSource=terminal||camera;
 if(previewSource){
  bindTerminalAttention(tile,state,previewSource);
  tile.dataset.videoCard='true';
  const view=el('div',undefined,'device-live-card');
  tile.prepend(view);
  bindTerminalVideo(view,state,previewSource,(target,snapshot,source,ready)=>{
   tile.dataset.liveCamera=String(ready);
   if(ready)target.append(dashboardPreviewImage(snapshot,source,false,true));
  });
 }
 tile.tabIndex=0;tile.setAttribute('aria-label',(device.name||'设备')+'详情');tile.onclick=e=>{if(e.target.closest('button,input,select,label'))return;deviceDetails(device).catch(e=>notify(e.message))};tile.onkeydown=e=>{if(e.target===tile&&['Enter',' '].includes(e.key)){e.preventDefault();deviceDetails(device).catch(e=>notify(e.message))}};if(controls.childNodes.length)tile.append(controls);return tile;
}
