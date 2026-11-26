const deviceGlyphs={
 light:'M9 19h6m-5 3h4M8.5 15.5a6 6 0 1 1 7 0L15 17H9z',
 outlet:'M5 3h14v18H5zM9 9v3m6-3v3m-3 3v2',
 curtain:'M2 4h20M4 5v15h6l2-15m8 0v15h-6L12 5',
 garage:'M3 21V8l9-5 9 5v13M6 21V10h12v11M6 14h12m-12 3h12',
 fan:'M12 12c-5-1-8-7-2-8 4-1 5 4 2 8zm0 0c3-4 10-3 9 2-1 4-6 4-9-2zm0 0c2 5-1 11-5 8-4-2-2-7 5-8z',
 purifier:'M5 6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v15H5zM9 7h6m-8 6h10M7 16h10m-10 3h10',
 climate:'M3 5h18v11H3zM6 13h12m-10 5-1 3m5-3v3m4-3 1 3',
 humidifier:'M12 2s-5 6-5 9a5 5 0 0 0 10 0c0-3-5-9-5-9zM4 18h16m-14 4h12',
 heater:'M5 4h14v16H5zM8 16c-3-4 3-4 0-8m4 8c-3-4 3-4 0-8m4 8c-3-4 3-4 0-8',
 vacuum:'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zm-4 9h8m-5-4h2m-4 7h6',
 washer:'M5 2h14v20H5zM5 7h14m-10-2h.1m4 0h.1M12 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
 kitchen:'M5 3h14v18H5zM5 8h14m-11-2h.1m4 0h.1m4 0h.1M8 12h8v5H8z',
 fridge:'M6 2h12v20H6zM6 10h12m-3-4v2m0 5v3',
 media:'M3 4h18v13H3zM9 21h6m-3-4v4m-2-13 5 3-5 3z',
 projector:'M3 7h18v10H3zM6 17v3m12-3v3m-1-10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6 11h4m-4 3h3',
 camera:'M3 7h13v10H3zM16 10l5-3v10l-5-3',
 lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 5v3',
 alarm:'M12 3 4 6v5c0 5 4 8 8 10 4-2 8-5 8-10V6zM12 8v5m0 3h.1',
 sensor:'M8 5v8a4 4 0 1 0 4 0V5a2 2 0 0 0-4 0zm2 5v6m5-9h4m-4 4h3',
 contact:'M4 4h7v16H4zM15 7h5v10h-5zM7 16h1',
 meter:'M3 12a9 9 0 0 1 18 0v6H3zm9 2 4-5m-8 7h8',
 valve:'M3 10h5l4 4 4-4h5v8h-5l-4-4-4 4H3zm9 4V6m-4 0h8',
 mower:'M3 14h18l-2-5H8l-1 5m8-5 4-5h3M6 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm12 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
 pet:'M12 13c-3 0-6 3-6 5s2 3 6 1c4 2 6 1 6-1s-3-5-6-5zm-7-2h.1m4-4h.1m6 0h.1m4 4h.1',
 printer:'M6 7V3h12v4M6 17H3V7h18v10h-3m-12-2h12v6H6zM6 11h2',
 scale:'M4 4h16v16H4zM8 8h8v4H8zm0 8h8',
 button:'M4 4h16v16H4zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
 charger:'M5 7h14v13H5zM9 4v3m6-3v3m-2 2-3 5h4l-3 4',
 device:'M5 4h14v16H5zM9 16h6m-3-7h.1'
};
const deviceLegacyKinds={light:'lamp',outlet:'device',purifier:'air',media:'tv'};
const deviceProductTypes=new Set(['lamp','desk','tv','air','curtain','climate','camera','washer','projector','printer','scale']);
function deviceProductArt(device,kind,adapted){
 const existing=adapted?'device':terminalKind((device.name||'')+' '+(device.model||''));
 const mapped=deviceLegacyKinds[kind]||kind;
 if(existing!=='device'||deviceProductTypes.has(mapped)||mapped==='device')
  return terminalArtByKind(existing!=='device'?existing:mapped);
 const path=Object.hasOwn(deviceGlyphs,kind)?deviceGlyphs[kind]:deviceGlyphs.device;
 return '<svg viewBox="0 0 140 140" class="product-vector" aria-hidden="true"><rect x="22" y="22" width="96" height="96" rx="22" fill="#71868c"/><rect x="24" y="22" width="92" height="91" rx="20" fill="#d0dcda" stroke="#e9eeeb"/><path d="'+path+'" transform="translate(34 31) scale(3)" fill="none" stroke="#436167" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
function deviceOperationId(){return globalThis.crypto?.randomUUID?.()||Date.now()+'-'+Math.random()}
function deviceControlUnit(unit){return ({percentage:'%',celsius:'℃',seconds:'秒',minutes:'分钟',kelvin:'K',none:''})[unit]??unit??''}
function deviceIsMiot(device){return ['miio-lan','miio-cloud'].includes(device.source)}
function deviceIsOffline(device){return device.connectivity==='offline'||['unavailable','unknown'].includes(device.state)}
function miotDeviceControls(device,fields,actions,kind){
 const properties=fields.map(f=>{
  const valid=f.code===0&&f.value!==null&&f.value!==undefined,write=f.access?.includes('write');
  const range=f.range?.length>=2&&f.range.slice(0,2).every(Number.isFinite)&&f.range[1]>f.range[0];
  const widget=write&&(f.format==='bool'?'switch':f.value_list?.length?'enum':range?'range':'')||'reading';
  const available=valid&&widget!=='reading'&&(widget!=='range'||Number.isFinite(f.value));
  return {id:'miot:p:'+f.siid+':'+f.piid,key:f.key,label:DevicePresentation.labelFor(f.key,f.label),kind:widget,available,value:valid?f.value:undefined,
   range:f.range,options:f.value_list,unit:deviceControlUnit(f.unit),field:f,detailOnly:DevicePresentation.dangerous(kind,f.key)};
 });
 let commands=actions.filter(a=>!/factory|reset|calibrat|firmware|^get-|(?:start|stop)-.*stream/.test(a.key)).map(a=>({
  id:'miot:a:'+a.siid+':'+a.aiid,key:a.key,label:DevicePresentation.labelFor(a.key,a.label),kind:'action',available:true,action:a,
  detailOnly:DevicePresentation.dangerous(kind,a.key)
 }));
 const groups=[];
 const group=(key,label,keys,detailOnly=false,preferred)=>{
  const members=keys.map(key=>commands.find(c=>c.key===key&&(!preferred||c.action.siid===preferred))||commands.find(c=>c.key===key)).filter(Boolean);
  if(members.length<2)return;
  groups.push({id:'miot:g:'+key,key,label,kind:'action',available:true,group:members,detailOnly:detailOnly||members.some(c=>c.detailOnly)});
  commands=commands.filter(c=>!keys.includes(c.key));
 };
 const powerKeys=['turn-on','turn-off','press-power','toggle'];
 if(properties.some(c=>c.key==='on'&&c.kind==='switch'))commands=commands.filter(c=>!powerKeys.includes(c.key));
 else{
  const toggle=commands.find(c=>['press-power','toggle'].includes(c.key));
  const paired=commands.find(c=>c.key==='turn-on'&&commands.some(x=>x.key==='turn-off'&&x.action.siid===c.action.siid));
  group('on','电源',['turn-on','turn-off'],false,paired?.action.siid);
  const power=groups.find(c=>c.key==='on');
  if(power){power.toggle=toggle;commands=commands.filter(c=>!powerKeys.includes(c.key))}
  else if(toggle){groups.push({...toggle,key:'on',label:'电源',toggle});commands=commands.filter(c=>!powerKeys.includes(c.key))}
 }
 if(properties.some(c=>c.key==='volume'&&c.kind==='range'))
  commands=commands.filter(c=>!['press-volume-up','press-volume-down','volume-up','volume-down'].includes(c.key));
 group('media-play-pause','播放控制',['play','pause']);
 group('remote','遥控按键',['press-up','press-left','press-ok','press-right','press-down','press-home','press-back','press-menu','press-settings'],true);
 const seen=new Set();
 return [...properties,...groups,...commands.filter(c=>{if(seen.has(c.key))return false;seen.add(c.key);return true})];
}
function devicePresentation(device,{fields=device.common_fields||[],actions=device.spec_actions||[],type=device.spec_type}={}){
 const category=DevicePresentation.category({...device,spec_type:type});
 const controls=deviceIsMiot(device)?miotDeviceControls(device,fields,actions,category.kind):
  device.source==='ha'?DevicePresentation.haControls(device).map(c=>({...c,available:c.kind!=='reading'})):[];
 const ordered=controls.slice().sort((a,b)=>DevicePresentation.priority(category.kind,a.key)-DevicePresentation.priority(category.kind,b.key));
 const profileInput=ordered.map(({id,key,label,kind,detailOnly,options})=>({id,key,label,kind,detailOnly,
  options:options?.map((option,i)=>({id:String(i),label:DevicePresentation.optionLabel(option.description||option.value)}))}));
 let input,key;
 if(profileInput.length){
  input=DevicePresentation.presentationInput({type:type||device.device_type||(device.source==='ha'?String(device.id).split('.')[0]:''),model:device.model||'',controls:profileInput.slice(0,48)});
  // A reusable profile belongs to a capability shape, independent of readings and device IDs.
  const signature=JSON.stringify(['localized',deviceIsMiot(device)?'miot':device.source,input.model,input.type,input.controls.slice().sort((a,b)=>a.id.localeCompare(b.id))]);
  let hash=2166136261;for(let i=0;i<signature.length;i++)hash=Math.imul(hash^signature.charCodeAt(i),16777619);
  key='v1-'+(hash>>>0).toString(16);
 }
 let profile;
 const saved=key&&cfg('device_cards').profiles?.[key];
 if(saved)try{profile=DevicePresentation.validateProfile(saved,input)}catch{}
 const byId=new Map(ordered.map(c=>[c.id,profile?{...c,label:profile.labels?.[c.id]||c.label,translatedOptions:profile.options}:c]));
 const available=ordered.filter(c=>c.available&&!c.detailOnly);
 const power=available.find(c=>c.key==='on'&&(c.kind==='switch'||c.group||c.toggle));
 const categoryKeys=DevicePresentation.types[category.kind][1].split(' ');
 const candidate=available.filter(c=>c!==power&&categoryKeys.includes(c.key));
 const quick=profile?profile.quick.map(id=>byId.get(id)).filter(c=>c.kind==='reading'||c.available):
  [power,...candidate.slice(0,power?1:2)].filter(Boolean);
 const translated=c=>/[\u3400-\u9fff]/.test(c.label);
 const normal=ordered.filter(translated);
 const detail=profile?profile.detail.map(id=>byId.get(id)):normal.slice(0,20);
 const compatible=category.kind==='device'&&category.matched||
  ordered.some(c=>categoryKeys.includes(c.key)&&(c.kind!=='reading'||!['on','status'].includes(c.key)))||
  ['sensor','contact','camera','alarm','meter','scale','printer','button','washer','kitchen','fridge'].includes(category.kind);
 const missingTranslation=ordered.some(c=>!translated(c)&&c.kind!=='reading');
 return {kind:profile?.icon||category.kind,adapted:!!profile,key,input,quick,detail,needsAdaptation:!profile&&(!category.matched||!compatible||missingTranslation)};
}
const devicePresentationJobs=new Map(),devicePresentationAttempts=new Map();
let devicePresentationQueue=Promise.resolve();
function adaptDevicePresentation(presentation,manual=false){
 const {key,input,needsAdaptation}=presentation;
 if(!key||!needsAdaptation)return Promise.resolve(false);
 if(devicePresentationJobs.has(key))return devicePresentationJobs.get(key);
 const attempt=devicePresentationAttempts.get(key)||0;
 if(!manual&&Date.now()-attempt<600000)return Promise.resolve(false);
 devicePresentationAttempts.set(key,Date.now());
 const job=devicePresentationQueue.catch(()=>{}).then(async()=>{
  const cached=cfg('device_cards').profiles?.[key];
  if(cached){DevicePresentation.validateProfile(cached,input);return false}
  const result=await api('device.presentation.adapt',{key,input});
  const profile=DevicePresentation.validateProfile(result.profile,input);
  const previous=cfg('device_cards');
  state.data['config/device_cards']={...previous,profiles:{...previous.profiles,[key]:profile}};
  return true;
 }).finally(()=>devicePresentationJobs.delete(key));
 devicePresentationQueue=job;
 devicePresentationJobs.set(key,job);return job;
}
function deviceControlOption(control,value){
 const index=(control.options||[]).findIndex(o=>o.value===value);
 if(['status','printer-state'].includes(control.key)){
  const option=control.options?.[index];
  const kind=control.key==='printer-state'||option?.comment==='设备忙碌'?'printer':'';
  return deviceCardState(option?.description||value,kind)||deviceCardState(option?.comment,kind)||'状态未知';
 }
 return control.translatedOptions?.[control.id+'/'+index]||
  DevicePresentation.optionLabel(deviceValue({key:control.key,value,value_list:control.options||[]}));
}
function deviceControlReading(control){
 if(control.value===undefined||control.value===null)return '暂无读数';
 const text=deviceControlOption(control,control.value);
 if(control.field?.format==='bool')return control.value?'已开启':'已关闭';
 if(control.kind==='reading'&&['on','off'].includes(control.value))return control.value==='on'?'已开启':'已关闭';
 return text+(control.unit?' '+control.unit:'');
}
async function runDeviceControl(device,control,value){
 const operationId=deviceOperationId(),did=device.did||device.id;
 if(control.ha){
  const c=control.ha,body={entity_id:device.entity_id||device.id};
  if(c.argument)body[c.argument]=c.scale!==1&&typeof value==='number'?value*c.scale:value;
  await api('ha',{path:'services/'+c.domain+'/'+(c.service||(value?c.on:c.off)),body,operationId});
 }else if(control.action){
  const receipt=await api('miio',{did,method:'action',operationId,params:{did,siid:control.action.siid,aiid:control.action.aiid,in:[]}});
  if(receipt.result?.code!=null&&receipt.result.code!==0)throw Error('设备未接受这项操作');
 }else{
  const {siid,piid}=control.field;
  const receipt=await api('miio',{did,method:'set_properties',operationId,params:[{did,siid,piid,value}]});
  if((receipt.result||[]).some(r=>r.code!==0))throw Error('设备未接受这项设置');
 }
 scheduleRefresh();
}
function devicePowerControl(control){
 return control.key==='on'&&(control.kind==='switch'||control.group||control.toggle);
}
const pendingDevicePower=new Map();
function devicePowerButton(device,power,perform){
 const key=device.source+':'+(device.did||device.id);
 let confirmed=power.kind==='switch'?power.value===true:['on','off'].includes(device.power_state)?device.power_state==='on':null;
 let pending=pendingDevicePower.get(key);
 if(confirmed!==null||pending?.until<=Date.now()){pendingDevicePower.delete(key);pending=undefined}
 const label=(device.name||'设备')+'电源';
 const control=el('span',undefined,'device-power-control'),status=el('small',undefined,'device-power-state');
 const button=btn('',async()=>{
  if(pending&&pending.until<=Date.now()){pendingDevicePower.delete(key);pending=undefined;paint()}
  const apply=(selected,value)=>perform?perform(button,()=>runDeviceControl(device,selected,value)):runDeviceControl(device,selected,value);
  const value=!(confirmed??pending?.value??false);
  if(power.kind==='switch'){await apply(power,value);confirmed=value}
  else{
   await apply(power.group?.find(c=>c.key===(value?'turn-on':'turn-off'))||power.toggle);
   confirmed=null;pending={value,until:Date.now()+120000};pendingDevicePower.set(key,pending);
  }
  paint();
 },'device-power');
 function paint(){
  const current=confirmed??pending?.value??false;
  const assumed=confirmed===null&&!pending;
  status.textContent=pending?(pending.value?'已请求开机':'已请求关机'):current?'已开启':'已关闭';
  button.setAttribute('aria-label',label);
  button.title=assumed?'设备未上报电源状态，暂按关机处理':label+' · '+status.textContent;
  button.setAttribute('role','switch');button.setAttribute('aria-checked',String(current));button.setAttribute('aria-pressed',String(current));
 }
 control.append(button,status);paint();return control;
}
function touchDeviceRange(input){
 const track=el('span',undefined,'device-range-track');
 input.before(track);
 track.append(input);
 let drag;
 function preview(x){
  const bounds=input.getBoundingClientRect();
  const fraction=Math.min(1,Math.max(0,(x-bounds.left)/bounds.width));
  const step=Number(input.step),min=Number(input.min),max=Number(input.max);
  const value=min+Math.round((max-min)*fraction/step)*step;
  input.value=String(Math.min(max,value));
  input.dispatchEvent(new Event('input',{bubbles:true}));
 }
 track.addEventListener('pointerdown',event=>{
  if(event.button!==0||input.disabled||drag)return;
  event.preventDefault();
  drag={id:event.pointerId,x:event.clientX,y:event.clientY,value:input.value,direction:null};
  if(event.pointerType==='mouse')input.focus({preventScroll:true});
  track.setPointerCapture(event.pointerId);
 });
 function direction(event){
  if(drag.direction)return drag.direction;
  const dx=Math.abs(event.clientX-drag.x),dy=Math.abs(event.clientY-drag.y);
  if(Math.max(dx,dy)>=8)drag.direction=dy>=dx?'vertical':'horizontal';
  return drag.direction;
 }
 track.addEventListener('pointermove',event=>{
  if(drag?.id===event.pointerId&&direction(event)==='horizontal')preview(event.clientX);
 });
 track.addEventListener('pointerup',event=>{
  if(drag?.id!==event.pointerId)return;
  const old=drag.value,vertical=direction(event)==='vertical';
  drag=null;
  if(vertical)return;
  preview(event.clientX);
  if(input.value!==old)input.dispatchEvent(new Event('change',{bubbles:true}));
 });
 const cancel=event=>{
  if(drag?.id!==event.pointerId)return;
  input.value=drag.value;
  drag=null;
  input.dispatchEvent(new Event('input',{bubbles:true}));
 };
 track.addEventListener('pointercancel',cancel);
 track.addEventListener('lostpointercapture',cancel);
 track.addEventListener('click',event=>event.preventDefault());
}
function addDeviceControl(parent,device,control,{compact=false,perform,allowWrites=true}={}){
 const label=control.label||control.key;
 if(control.kind==='reading'||!allowWrites||!control.available){
  if(control.kind!=='action')parent.append(metricLine(label,deviceControlReading(control)));
  return;
 }
 const run=value=>runDeviceControl(device,control,value);
 const change=(target,value)=>perform?perform(target,()=>run(value)):run(value);
 if(control.group){
  const row=el('div',undefined,'device-action-row');
  const buttons=el('div',undefined,'device-action-buttons');
  buttons.setAttribute('role','group');buttons.setAttribute('aria-label',label);
  for(const member of control.group)addDeviceControl(buttons,device,member,{compact,perform,allowWrites});
  if(!compact)row.append(el('span',label));
  row.append(buttons);parent.append(row);return;
 }
 if(control.kind==='switch'){
  const toggle=appendSwitch(parent,label,control.value===true,v=>change(toggle,v));
  return;
 }
 if(control.kind==='range'){
  const slider=appendRange(parent,label,control.value,control.range,v=>change(slider,v),control.unit);
  touchDeviceRange(slider);
  return;
 }
 if(control.kind==='enum'){
  const options=control.options||[];
  const row=el('label',undefined,'typed-control device-select-control'),select=el('select');
  select.setAttribute('aria-label',label);
  if(!options.some(o=>o.value===control.value)){const missing=el('option','选择'+label);missing.disabled=true;missing.selected=true;missing.value='';select.append(missing)}
  options.forEach((o,i)=>{const node=el('option',deviceControlOption(control,o.value));node.value=String(i);node.selected=o.value===control.value;select.append(node)});
  let saved=select.value;
  select.onchange=async()=>{select.disabled=true;try{await change(select,options[Number(select.value)].value);saved=select.value}catch(e){select.value=saved;notify(e.message)}finally{select.disabled=false}};
  row.append(el('span',label),select);parent.append(row);return;
 }
 const media={play:'play',pause:'pause','media-play-pause':device.state==='playing'?'pause':'play'};
 const icon=media[control.key];
 const button=btn(icon?'':label,async()=>{
  if(control.detailOnly&&!compact){
   const dialog=modal(label+' · '+device.name,{stack:true});
   dialog.append(el('p','确认对「'+device.name+'」执行'+label+'？'),toolbar(btn('取消',()=>dialog.remove()),btn('确认',async()=>{await run();dialog.remove()},'primary')));
   return;
  }
  await change(button);
 },compact?'device-mode':'device-action');
 if(icon){button.classList.add('device-media-button');button.innerHTML=terminalIcon(icon);button.setAttribute('aria-label',label);button.title=label}
 parent.append(button);
}

function deviceCameraSource(device,snapshot){
 if(device.cameraSource){
  return {id:device.cameraSource,name:device.name,external:true,online:false,resources:{camera:true}};
 }
 const did=String(device.did||device.id),xiaomi=deviceIsMiot(device);
 const inputs=snapshot.data?.['config/inputs']?.sources||[];
 const configured=inputs.find(source=>xiaomi?String(source.xiaomiDid||'')===did:source.id===did);
 const id=configured?.id||(xiaomi?'xiaomi-camera-'+did:did);
 const known=snapshot.terminals?.find(terminal=>terminal.external&&terminal.id===id);
 if(!known&&!configured&&devicePresentation(device).kind!=='camera')return null;
 return {id,name:device.name,external:true,online:false,resources:{camera:true}};
}

function deviceCameraLiveSection(device,snapshot){
 const source=deviceCameraSource(device,snapshot);
 if(!source)return null;
 const did=String(device.did||device.id),xiaomi=deviceIsMiot(device);
 return terminalLiveSection(snapshot,source,(target,current,terminal)=>{
  const registered=current.terminals?.some(item=>item.external&&item.id===source.id);
  const paused=terminal.resources?.enabled===false;
  const message=el('p',paused?'监控画面已暂停。':registered?'正在等待取流终端提供画面。':'监控画面尚未接入。','muted');
  target.append(message);
  if(!xiaomi||registered&&!paused)return;
  const connect=btn('接入画面',async()=>{
   connect.disabled=true;
   try{
    await api('xiaomi.camera.set',{device:did,enabled:true});
    message.textContent='正在等待取流终端提供画面。';
    connect.remove();scheduleRefresh();
   }catch(error){message.textContent=error.message;connect.disabled=false;}
  },'primary');
  target.append(connect);
 });
}

async function standardDevicePanel(device){
 const dialog=modal(device.name||'设备');
 dialog.classList.add('standard-device-dialog','terminal-detail-dialog');
 const panel=entityDetailShell(dialog,'device',device.did||device.id,device.name,'设备控制',true);
 const live=deviceCameraLiveSection(device,state);
 const hero=el('div',undefined,'device-dialog-hero');
 const header=el('div'),name=el('strong'),room=el('small',device.room||'未分配','muted');
 const art=el('span',undefined,'device-detail-art');
 header.append(name,room);hero.append(art,header);panel.append(hero);
 if(live)panel.append(live);
 const controls=el('div',undefined,'device-control-grid'),status=el('p','','device-state-note');
 panel.append(controls,status);
 if(terminalCanTranscribe(device))panel.append(btn('文字转录',()=>terminalTranscriptHistory(device.id,device.name)));
 if(deviceIsMiot(device)){
  const did=device.did||device.id;
  let presentation=devicePresentation(device);
  render(presentation);
  status.textContent='正在读取设备能力…';
  try{
   const spec=await api('miio',{operation:'spec',did});
   if(!panel.isConnected)return;
   const fields=DevicePresentation.miotProperties(spec,24),actions=DevicePresentation.miotActions(spec);
   const cached=new Map((device.common_fields||[]).map(f=>[f.siid+':'+f.piid,f]));
   for(const field of fields){const value=cached.get(field.siid+':'+field.piid);if(value)Object.assign(field,{code:value.code,value:value.value})}
   const paint=()=>{presentation=devicePresentation(device,{fields,actions,type:spec.type});render(presentation)};
   const refresh=async()=>{
    if(!fields.length||deviceIsOffline(device))return;
    const result=await api('miio',{did,method:'get_properties',params:fields.map(({siid,piid})=>({did,siid,piid}))});
    for(const field of fields){const value=(result.result||[]).find(r=>r.siid===field.siid&&r.piid===field.piid);if(value)Object.assign(field,{code:value.code,value:value.value})}
    if(panel.isConnected)paint();
   };
   paint();
   status.textContent='';
   await refresh();
   if(!panel.isConnected)return;
   if(fields.length&&!deviceIsOffline(device))panel.append(btn('刷新状态',refresh));
   if(presentation.needsAdaptation&&!deviceIsOffline(device))adaptDevicePresentation(presentation).then(changed=>{if(changed&&panel.isConnected){paint();scheduleRefresh()}}).catch(()=>{});
  }catch(e){status.textContent=e.message}
 }else{
  const paint=()=>render(devicePresentation(device));
  paint();
  const presentation=devicePresentation(device);
  if(presentation.needsAdaptation&&!deviceIsOffline(device))adaptDevicePresentation(presentation).then(changed=>{if(changed&&panel.isConnected){paint();scheduleRefresh()}}).catch(()=>{});
 }
 function render(presentation){
  art.innerHTML=deviceProductArt(device,presentation.kind,presentation.adapted);
  name.textContent=DevicePresentation.types[presentation.kind][0];
  controls.replaceChildren();
  const allowWrites=!deviceIsOffline(device);
  hero.querySelector('.device-power-control')?.remove();
  const power=[...presentation.detail,...presentation.quick].find(c=>c.available&&devicePowerControl(c));
  if(allowWrites&&power)hero.append(devicePowerButton(device,power));
  const standard=presentation.detail.filter(c=>c!==power&&c.kind!=='reading'&&c.key!=='remote');
  const readings=presentation.detail.filter(c=>c.kind==='reading'&&c.value!=null);
  const remote=presentation.detail.filter(c=>c.key==='remote');
  function section(title,rows,className){
   const group=el('section',undefined,'device-detail-section '+className);
   const body=el('div',undefined,'device-detail-fields');
   for(const control of rows)addDeviceControl(body,device,control,{allowWrites});
   if(body.children.length){group.append(el('h3',title),body);controls.append(group);}
  }
  section('设备控制',standard,'device-primary-controls');
  section('遥控器',remote,'device-remote-controls');
  section('状态与读数',readings,'device-readings');
  if(!controls.children.length)controls.append(el('p','此设备暂无可显示的参数或控制。','muted'));
 }
}
