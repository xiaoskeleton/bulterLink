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
function devicePresentationArt(kind){
 const image=el('span',undefined,'device-type-icon');
 image.dataset.deviceType=kind;
 image.setAttribute('aria-hidden','true');
 image.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="'+(Object.hasOwn(deviceGlyphs,kind)?deviceGlyphs[kind]:deviceGlyphs.device)+'"/></svg>';
 return image;
}
function deviceOperationId(){return globalThis.crypto?.randomUUID?.()||Date.now()+'-'+Math.random()}
function deviceControlUnit(unit){return ({percentage:'%',celsius:'℃',seconds:'秒',minutes:'分钟',kelvin:'K',none:''})[unit]??unit??''}
function deviceIsMiot(device){return ['miio-lan','miio-cloud'].includes(device.source)}
function deviceIsOffline(device){return device.connectivity==='offline'||['unavailable','unknown'].includes(device.state)}
function miotDeviceControls(device,fields,actions,kind){
 return [...fields.map(f=>{
  const valid=f.code===0&&f.value!==null&&f.value!==undefined,write=f.access?.includes('write');
  const range=f.range?.length>=2&&f.range.slice(0,2).every(Number.isFinite)&&f.range[1]>f.range[0];
  const widget=write&&(f.format==='bool'?'switch':f.value_list?.length?'enum':range?'range':'')||'reading';
  const available=valid&&widget!=='reading'&&(widget!=='range'||Number.isFinite(f.value));
  return {id:'miot:p:'+f.siid+':'+f.piid,key:f.key,label:f.label,kind:widget,available,value:valid?f.value:undefined,
   range:f.range,options:f.value_list,unit:deviceControlUnit(f.unit),field:f,detailOnly:DevicePresentation.dangerous(kind,f.key)};
 }),...actions.map(a=>({id:'miot:a:'+a.siid+':'+a.aiid,key:a.key,label:a.label,kind:'action',available:true,action:a,
  detailOnly:DevicePresentation.dangerous(kind,a.key)}))];
}
function devicePresentation(device,{fields=device.common_fields||[],actions=device.spec_actions||[],type=device.spec_type}={}){
 const category=DevicePresentation.category({...device,spec_type:type});
 const controls=deviceIsMiot(device)?miotDeviceControls(device,fields,actions,category.kind):
  device.source==='ha'?DevicePresentation.haControls(device).map(c=>({...c,available:c.kind!=='reading'})):[];
 const ordered=controls.slice().sort((a,b)=>DevicePresentation.priority(category.kind,a.key)-DevicePresentation.priority(category.kind,b.key));
 const profileInput=ordered.map(({id,key,label,kind,detailOnly})=>({id,key,label,kind,detailOnly}));
 let input,key;
 if(profileInput.length){
  input=DevicePresentation.presentationInput({type:type||device.device_type||(device.source==='ha'?String(device.id).split('.')[0]:''),model:device.model||'',controls:profileInput.slice(0,48)});
  // A reusable profile belongs to a capability shape, independent of readings and device IDs.
  const signature=JSON.stringify([deviceIsMiot(device)?'miot':device.source,input.model,input.type,input.controls.map(c=>[c.id,c.key,c.label,c.kind,c.detailOnly]).sort()]);
  let hash=2166136261;for(let i=0;i<signature.length;i++)hash=Math.imul(hash^signature.charCodeAt(i),16777619);
  key='v1-'+(hash>>>0).toString(16);
 }
 let profile;
 const saved=key&&cfg('device_cards').profiles?.[key];
 if(saved)try{profile=DevicePresentation.validateProfile(saved,input)}catch{}
 const byId=new Map(ordered.map(c=>[c.id,c]));
 const available=ordered.filter(c=>c.available&&!c.detailOnly);
 const power=available.find(c=>c.key==='on'&&c.kind==='switch');
 const categoryKeys=DevicePresentation.types[category.kind][1].split(' ');
 const candidate=available.filter(c=>c!==power&&categoryKeys.includes(c.key));
 const quick=profile?profile.quick.map(id=>byId.get(id)).filter(c=>c.kind==='reading'||c.available):
  [power,...candidate.slice(0,power?1:2)].filter(Boolean);
 const detail=profile?profile.detail.map(id=>byId.get(id)):ordered.slice(0,20);
 const compatible=category.kind==='device'&&category.matched||
  ordered.some(c=>categoryKeys.includes(c.key)&&(c.kind!=='reading'||!['on','status'].includes(c.key)))||
  ['sensor','contact','camera','alarm','meter','scale','printer','button','washer','kitchen','fridge'].includes(category.kind);
 return {kind:profile?.icon||category.kind,key,input,quick,detail,needsAdaptation:!profile&&(!category.matched||!compatible)};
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
 return deviceValue({key:control.key,value,value_list:control.options||[]});
}
function deviceControlReading(control){
 if(control.value===undefined||control.value===null)return '暂无读数';
 const text=deviceControlOption(control,control.value);
 if(control.field?.format==='bool')return control.value?'开启':'关闭';
 return text+(control.unit?' '+control.unit:'');
}
async function runDeviceControl(device,control,value){
 const operationId=deviceOperationId(),did=device.did||device.id;
 if(control.ha){
  const c=control.ha,body={entity_id:device.entity_id||device.id};
  if(c.argument)body[c.argument]=c.scale!==1&&typeof value==='number'?value*c.scale:value;
  await api('ha',{path:'services/'+c.domain+'/'+(c.service||(value?c.on:c.off)),body,operationId});
 }else if(control.action){
  await api('miio',{did,method:'action',operationId,params:{did,siid:control.action.siid,aiid:control.action.aiid,in:[]}});
 }else{
  const {siid,piid}=control.field;
  const receipt=await api('miio',{did,method:'set_properties',operationId,params:[{did,siid,piid,value}]});
  if((receipt.result||[]).some(r=>r.code!==0))throw Error('设备未接受这项设置');
 }
 scheduleRefresh();
}
function addDeviceControl(parent,device,control,{compact=false,perform,allowWrites=true}={}){
 const label=control.label||control.key;
 if(control.kind==='reading'||!allowWrites||!control.available){
  if(control.kind!=='action')parent.append(metricLine(label,deviceControlReading(control)));
  return;
 }
 const run=value=>runDeviceControl(device,control,value);
 const change=(target,value)=>perform?perform(target,()=>run(value)):run(value);
 if(control.kind==='switch'){
  const toggle=appendSwitch(parent,label,control.value===true,v=>change(toggle,v));
  return;
 }
 if(control.kind==='range'){
  const slider=appendRange(parent,label,control.value,control.range,v=>change(slider,v),control.unit);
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
 const button=btn(label,async()=>{
  if(control.detailOnly&&!compact){
   const dialog=modal(label+' · '+device.name,{stack:true});
   dialog.append(el('p','确认对「'+device.name+'」执行'+label+'？'),toolbar(btn('取消',()=>dialog.remove()),btn('确认',async()=>{await run();dialog.remove()},'primary')));
   return;
  }
  await change(button);
 },compact?'device-mode':'device-action');
 parent.append(button);
}

async function standardDevicePanel(device){
 const dialog=modal(device.name||'设备');
 dialog.classList.add('standard-device-dialog');
 const panel=entityDetailShell(dialog,'device',device.did||device.id,device.name,'设备控制');
 const hero=el('div',undefined,'device-dialog-hero');
 const header=el('div'),name=el('strong'),room=el('small',device.room||'未分配房间','muted');
 header.append(name,room);hero.append(devicePresentationArt('device'),header);panel.append(hero);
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
  hero.firstElementChild.replaceWith(devicePresentationArt(presentation.kind));
  name.textContent=DevicePresentation.types[presentation.kind][0];
  controls.replaceChildren();
  for(const control of presentation.detail)addDeviceControl(controls,device,control,{allowWrites:!deviceIsOffline(device)});
  if(!controls.children.length)controls.append(el('p','此设备暂无可显示的参数或控制。','muted'));
 }
}
