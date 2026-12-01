function terminalDisplayName(s,t){return s.data?.['terminal-labels/'+t.id]?.name||t.name||t.resources?.name||('终端 '+String(t.id).slice(0,8))}
function terminalSourceLabel(s,id){const t=(s.terminals||[]).find(t=>t.id===id)||{id,name:s.data?.['terminal-labels/'+id]?.name||(id===s.id?s.name:'')};const room=t.room||(id===s.id?s.room:'');return[room,terminalDisplayName(s,t)].filter(Boolean).join(' · ')}
function terminalNameEditor(t={id:state.id,name:state.name}){const d=modal('终端名称'),input=field(d,'设备名称',terminalDisplayName(state,t));input.maxLength=40;d.append(el('p','用于区分同一房间中的设备，名称会同步到其他终端。','muted'),btn('保存',async()=>{await api('terminal.rename',{device:t.id,name:input.value.trim()});d.remove();await render()},'primary'));input.focus()}
function meshTerminalStatus(t){if(t.external)return t.resources?.enabled===false?'已暂停':t.online?'持续接入':'来源未连接';return t.self?(t.online?'本机在线':'本机已停止'):t.online?'在线':t.paired||t.trusted?'离线':'等待家庭认证'}
function householdTerminals(s){
 const listed=(s.terminals||[{id:s.id,self:true,online:s.running!==false,trusted:true,room:s.room,resources:s.resources},...(s.peers||[])]).filter(t=>!t.external&&(t.self||t.trusted||t.paired));
 return [...listed,...(s.internet_terminals||[]).filter(t=>!t.external&&!listed.some(item=>item.id===t.id))
  .map(t=>({...t,paired:true,self:t.id===s.id,resources:t.resources||{}}))];
}
async function householdInvitation(){
 const q=await api('invitation'),d=drawer('家庭邀请');
 d.append(el('p','仅分享给家人，加入后可访问家庭资料及媒体。'),el('pre',q.familyKey));
}
async function terminalRemoveDialog(t){const confirmation=await api('terminal.remove.preview',{device:t.id}),d=modal('确认移除终端');d.classList.add('terminal-remove-dialog');const icon=el('div','!','remove-warning-icon'),title=el('h2','将「'+confirmation.name+'」从家庭移除？'),detail=el('p',(confirmation.room?confirmation.room+' · ':'')+(confirmation.self?'这是当前终端。':'')+'移除后将停止家庭组网、语音和视频服务，且不会因自动发现再次加入。重新加入需要家庭内终端提供新的邀请。','muted'),check=el('input'),label=el('label',undefined,'remove-confirm-check');check.type='checkbox';check.setAttribute('aria-label','我确认移除这个终端');label.append(check,el('span','我确认将此终端从家庭组网中移除'));const action=btn('确认移除终端',async()=>{await api('terminal.remove',{device:t.id,token:confirmation.token,confirmed:true});d.remove();scheduleRefresh();notify('终端已从家庭组网中移除')},'danger');action.disabled=true;check.onchange=()=>action.disabled=!check.checked;d.append(icon,title,detail,el('p','家庭中已有的历史记录和资料将继续保留。','remove-history-note'),label,toolbar(btn('取消',()=>d.remove()),action));return d}
function removedHouseholdPage(main,s){document.body.classList.add('household-removed');document.querySelectorAll('.modal-layer').forEach(n=>n.remove());const dialog=el('section',undefined,'removed-family-dialog');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');dialog.setAttribute('aria-label','已从家庭组网中移出');const mark=el('i');mark.innerHTML=terminalIcon('terminal');dialog.append(mark,el('h1','已从家庭组网中移出'),el('p','此终端已停止家庭服务。原家庭资料会隔离备份，不会带入新的家庭。','muted'));for(const [mode,label]of [['create','初始化新的家庭'],['join','重新加入组网']])dialog.append(btn(label,async()=>{await api('household.reset',{mode});current='总览';await render({snapshot:await api('state'),force:true})},mode==='join'?'primary':''));main.append(dialog)}

function terminalPreviewSource(s,t){
 const own=t.id===s.id;
 const params=new URLSearchParams({device:t.id});
 const facing=terminalCaptureState(s,t).facing;
 if(facing)params.set('facing',facing);
 if(s.desktop){params.set('format','length');return '/ui/terminal-preview?'+params}
 if(own)params.set('self','1');
 else if(s.connection_transport)params.set('gateway','1');
 if(window.InternetClientHost)return '/camera-stream?'+params;
 if(window.webkit?.messageHandlers?.butler)return 'native-camera?'+params;
 return '';
}
const previewReaders=new WeakMap(), previewStreams=new Map(), nativePreviewReceivers=new Map();
let previewCleanup;
let previewSession=0;
window.nativeCameraFrame=(id,packet)=>nativePreviewReceivers.get(id)?.(packet);
function clearTerminalPreview(image){
 const active=previewReaders.get(image);
 if(active){
  previewReaders.delete(image);
  active.images.delete(image);
  if(!active.images.size){
   previewStreams.delete(active.source);
   active.controller.abort();
   if(active.url)URL.revokeObjectURL(active.url);
   if(!previewStreams.size){previewCleanup?.disconnect();previewCleanup=null}
  }
 }
 image.removeAttribute('src');
 image.removeAttribute('data-preview-ready');
 if(typeof reportMonitorViewing==='function')reportMonitorViewing();
}
function attachTerminalPreview(image,source){
 if(source&&previewReaders.get(image)?.source===source)return;
 clearTerminalPreview(image);
 if(!source)return;
 let active=previewStreams.get(source);
 if(!active){
  active={source,controller:new AbortController(),url:'',images:new Set()};
  previewStreams.set(source,active);
  startTerminalPreview(active);
 }
 active.images.add(image);
 previewReaders.set(image,active);
 if(active.url)image.src=active.url;
 if(!previewCleanup){
  previewCleanup=new MutationObserver(()=>{
   for(const stream of previewStreams.values())
    for(const viewer of stream.images)if(!viewer.isConnected)clearTerminalPreview(viewer);
  });
  previewCleanup.observe(document.body,{childList:true,subtree:true});
 }
}
function startTerminalPreview(active){
 const {source}=active;
 const keep=()=>previewStreams.get(source)===active&&active.images.size>0&&!active.controller.signal.aborted;
 function setStatus(text){
  for(const image of active.images){
   const stamp=image.parentElement?.querySelector('.frame-stamp');
   if(stamp&&stamp.textContent!==text)stamp.textContent=text;
   image.dispatchEvent(new CustomEvent('previewstatus',{detail:text}));
  }
 }
 function show(jpeg){
  const previous=active.url;
  active.url=URL.createObjectURL(new Blob([jpeg],{type:'image/jpeg'}));
  for(const image of active.images)image.src=active.url;
  if(previous)URL.revokeObjectURL(previous);
  setStatus('实时画面');
 }
 async function native(){
  const params=new URLSearchParams(source.slice(source.indexOf('?')+1));
  const session='preview-'+Date.now()+'-'+(++previewSession);
  const device=params.get('device'),self=params.has('self'),gateway=params.has('gateway');
  let complete;
  const done=new Promise(resolve=>{complete=resolve});
  function stop(){
   nativePreviewReceivers.delete(session);
   void localHouseholdApi('preview.close',{session}).catch(()=>{});
   complete();
  }
  active.controller.signal.addEventListener('abort',stop,{once:true});
  let watchdog=setTimeout(stop,8500);
  try{
   nativePreviewReceivers.set(session,packet=>{
    if(!keep()||packet.error||packet.ended){if(packet.error)setStatus(packet.error);complete();return}
    if(packet.jpeg){
     clearTimeout(watchdog);
     watchdog=setTimeout(stop,8500);
     show(Uint8Array.from(atob(packet.jpeg),v=>v.charCodeAt(0)));
    }
   });
   await localHouseholdApi('preview.open',{session,device,self,gateway});
   await done;
  }finally{
   clearTimeout(watchdog);
   nativePreviewReceivers.delete(session);
   active.controller.signal.removeEventListener('abort',stop);
  }
 }
 async function binary(){
  const attempt=new AbortController();
  const stop=()=>attempt.abort();
  active.controller.signal.addEventListener('abort',stop,{once:true});
  let timeout=setTimeout(stop,8500);
  try{
   const response=await fetch(source,{cache:'no-store',signal:attempt.signal});
   if(!response.ok||!response.body){
    const result=await response.json().catch(()=>({}));
    throw Error(result.error||'机位视频流暂未就绪');
   }
   const type=response.headers.get('content-type')||'';
   const multipart=type.startsWith('multipart/x-mixed-replace');
   if(!multipart&&!type.startsWith('application/octet-stream'))throw Error('机位返回了无法识别的视频流');
   const decoder=multipart?new TextDecoder():null;
   const receiver=response.body.getReader();
   let bytes=new Uint8Array();
   try{
    while(keep()){
     const {done,value}=await receiver.read();
     if(done){if(!active.url)throw Error('未收到摄像头画面，请检查视频监控是否开启');break;}
     clearTimeout(timeout);
     timeout=setTimeout(stop,8500);
     const joined=new Uint8Array(bytes.length+value.length);
     joined.set(bytes);joined.set(value,bytes.length);
     let offset=0,jpeg;
     while(joined.length-offset>=4){
      let header=4,size;
      if(multipart){
       if(joined[offset]===13&&joined[offset+1]===10)offset+=2;
       let end=offset;
       for(;end+3<joined.length&&end-offset<2048;end++){
        if(joined[end]===13&&joined[end+1]===10&&joined[end+2]===13&&joined[end+3]===10)break;
       }
       if(end-offset>=2048)throw Error('机位返回了无法识别的视频流');
       if(end+3>=joined.length)break;
       const text=decoder.decode(joined.subarray(offset,end));
       size=Number(text.match(/(?:^|\r\n)content-length:\s*(\d+)/i)?.[1]);
       header=end+4-offset;
      }else size=new DataView(joined.buffer,offset,4).getUint32(0);
      if(!Number.isSafeInteger(size)||!size||size>400000)throw Error('画面块无效');
      if(joined.length-offset<header+size)break;
      jpeg=joined.subarray(offset+header,offset+header+size);
      offset+=header+size;
     }
     bytes=joined.slice(offset);
     if(jpeg)show(jpeg);
    }
   }finally{await receiver.cancel().catch(()=>{})}
  }finally{
   clearTimeout(timeout);
   active.controller.signal.removeEventListener('abort',stop);
  }
 }
 requestAnimationFrame(async()=>{
  if(!keep())return;
  while(keep()){
   try{await (source.startsWith('native-camera?')?native():binary())}
   catch(error){if(keep())setStatus(error.name==='AbortError'?'等待摄像头画面超时':error.message||'正在重新连接')}
   if(keep())await sleep(1000);
  }
 });
}
function dashboardPreviewImage(s,t,large=false,lazy=false){
 const image=el('img');
 image.dataset.terminal=t.id;
 image.alt=terminalDisplayName(s,t)+'实时监控画面';
 if(large)image.dataset.large='true';
 const source=terminalPreviewSource(s,t);
 if(source){
  image.dataset.previewStream=source;
  if(lazy&&window.IntersectionObserver){
   terminalCardPreviewObserver.observe(image);
  }else attachTerminalPreview(image,source);
 }
 image.onload=()=>{image.dataset.previewReady='true';image.dataset.previewAt=Date.now();const stamp=image.parentElement?.querySelector('.frame-stamp');if(stamp&&stamp.textContent!=='实时画面')stamp.textContent='实时画面'};
 return image;
}

const terminalCardPreviewObserver=window.IntersectionObserver&&new IntersectionObserver(entries=>{
 for(const {target,isIntersecting} of entries){
  if(!target.isConnected){terminalCardPreviewObserver.unobserve(target);continue}
  if(!isIntersecting)continue;
  terminalCardPreviewObserver.unobserve(target);
  attachTerminalPreview(target,target.dataset.previewStream);
 }
},{rootMargin:'48px'});
function preserveTerminalPreview(current,next){
 const key=image=>JSON.stringify([image.dataset.terminal,image.dataset.previewStream,image.dataset.large||'']);
 const live=new Map([...current.querySelectorAll('img[data-preview-stream]')].map(image=>[key(image),image]));
 for(const placeholder of next.querySelectorAll('img[data-preview-stream]')){
  const id=key(placeholder),image=live.get(id);
  if(!image)continue;
  live.delete(id);
  terminalCardPreviewObserver?.unobserve(placeholder);
  clearTerminalPreview(placeholder);
  image.alt=placeholder.alt;
  image.onclick=placeholder.onclick;
  const stamp=placeholder.parentElement?.querySelector('.frame-stamp');
  if(stamp&&image.naturalWidth)stamp.textContent='实时画面';
  placeholder.replaceWith(image);
 }
}
function terminalPreviewAvailable(s,t){
 const r=t.resources||{};
 return !!(t.online&&terminalCaptureState(s,t).video&&
  (r.preview||r.camera||r.video_input||r.capture_supported||r.capture?.camera));
}
function terminalCaptureMetric(label,snapshot,terminal){
 const r=terminal.resources||{};
 if(label==='收音')return terminal.online?(r.microphone_active?'持续转写':'已暂停'):'离线';
 if(label==='录像')return r.capture?.state==='异常'?'异常：'+(r.capture.error||'采集异常'):
  r.recording?((r.capture.audio_track===false||terminal.external&&!r.audio_input)?'持续录像 · 仅画面':'持续录像'):'未在录像';
 return r.video_enabled&&terminalCaptureState(snapshot,terminal).video?'变化触发 · 4秒窗口':'已关闭';
}
function bindTerminalVideo(element,initial,fallback,render){
 let signature;
 function paint(snapshot){
  const terminal=terminalForCapture(snapshot,fallback),active=terminalPreviewAvailable(snapshot,terminal);
  const source=active?terminalPreviewSource(snapshot,terminal):'';
  const next=JSON.stringify([active,source,terminal.online,terminal.owner_node_id,terminal.resources?.enabled,
   active?terminalCaptureState(snapshot,terminal).facing:terminal.resources?.capture?.error]);
  if(signature===next)return;
  signature=next;
  const content=element.querySelector(':scope > [data-terminal-video-content]')||el('div');
  content.dataset.terminalVideoContent='true';
  if(!content.isConnected)element.append(content);
  content.replaceChildren();
  render(content,snapshot,terminal,active);
 }
 paint(initial);
 bindTerminalCaptureView(element,fallback.id,paint);
}
function terminalLiveSection(snapshot,terminal,unavailable){
 const section=el('section',undefined,'terminal-detail-live');
 section.setAttribute('aria-label','当前监控画面');
 bindTerminalVideo(section,snapshot,terminal,(target,current,source,ready)=>{
  if(ready)target.append(terminalLivePicture(current,source,true));
  else unavailable(target,current,source);
 });
 return section;
}
function terminalCameraSelector(s,t,onChange,compact=false){
 const cameraFacings=t.resources?.camera_facings;
 if(!Array.isArray(cameraFacings)||!cameraFacings.includes('front')||!cameraFacings.includes('back'))return null;
 const field=el('label',undefined,'terminal-camera-lens'+(compact?' compact':''));
 const label=el('span','摄像头方向'),select=el('select');
 select.setAttribute('aria-label','摄像头方向');
 for(const [value,name] of [['front','前置摄像头'],['back','后置摄像头']]){
  const option=el('option',name);option.value=value;select.append(option);
 }
 let busy=false;
 const paint=snapshot=>{
  const terminal=terminalForCapture(snapshot,t);
  select.value=terminalCaptureState(snapshot,terminal).facing||cameraFacings[0];
  select.disabled=busy||!terminal.online;
 };
 select.onchange=async()=>{
  busy=true;select.disabled=true;
  try{
   const facing=select.value,result=await api('terminal.capture',{device:t.id,facing});
   updateTerminalCapture(t.id,{facing,...result.desired},result.resources);
   onChange?.();
  }catch(error){notify(error.message,false,'global','error')}
  finally{busy=false;paint(state||s)}
 };
 if(!compact)field.append(label);
 field.append(select);paint(s);
 bindTerminalCaptureView(field,t.id,paint);
 return field;
}
function terminalLivePicture(s,t,large=false){
 const frame=el('div',undefined,'dashboard-preview-expanded');
 const feed=el('div',undefined,'terminal-live-feed');
 const image=dashboardPreviewImage(s,t,large);
 frame.append(image,el('span','正在连接画面','frame-stamp'));
 bindTerminalAttention(frame,s,t,true);
 const lens=terminalCameraSelector(s,t,()=>{
  if(!image.isConnected)return;
  const source=terminalPreviewSource(state,terminalForCapture(state,t));
  image.dataset.previewStream=source;
  attachTerminalPreview(image,source);
 },true);
 if(lens)frame.append(lens);
 feed.append(frame);
 return feed;
}

const terminalAttentionBindings=new WeakMap();
let terminalAttentionSnapshot,terminalAttentionBusy=false;
function terminalAttentionTasks(snapshot,terminal,cameraOnly=false){
 return Object.entries(snapshot?.data||{}).filter(([key])=>key.startsWith('config/attention/')).map(([,task])=>task).filter(task=>task&&typeof task==='object'&&
  task.enabled!==false&&typeof task.text==='string'&&
  (task.camera===terminal.id||!cameraOnly&&task.camera_terminal===terminal.id)&&
  (task.paused?task.remaining_ms>0:task.expiresAt>Date.now()));
}
function terminalAttentionTitle(task){
 const text=String(task.title||task.text||'').trim().split(/[。！？\n]/)[0];
 const chars=[...text];return chars.length>24?chars.slice(0,24).join('')+'…':text;
}
function bindTerminalAttention(element,snapshot,terminal,cameraOnly=false){
 element.dataset.attentionTerminal=terminal.id;
 let signature='';
 function paint(current){
  const tasks=terminalAttentionTasks(current,terminal,cameraOnly),active=tasks.filter(task=>!task.paused);
  const next=JSON.stringify([tasks.length,active.map(task=>[terminalAttentionTitle(task),task.text])]);
  if(next===signature)return;signature=next;
  element.querySelector(':scope > .terminal-attention-badge,:scope > .terminal-attention-titles')?.remove();
  if(cameraOnly){
   if(!active.length)return;
   const overlay=el('div',undefined,'terminal-attention-titles');
   overlay.setAttribute('aria-label','正在进行的关注任务');
   overlay.append(el('small','正在关注'));
   for(const task of active){const title=el('span',terminalAttentionTitle(task));title.title=task.text;overlay.append(title)}
   element.append(overlay);
  }else{
   element.classList.toggle('terminal-attention-active',active.length>0);
   element.classList.toggle('terminal-attention-paused',tasks.length>0&&!active.length);
   if(!tasks.length)return;
   const badge=el('span',active.length?'关注中 · '+active.length+' 项':'关注已暂停','terminal-attention-badge');
   badge.setAttribute('role','status');element.append(badge);
  }
 }
 terminalAttentionBindings.set(element,paint);paint(snapshot);
}
function refreshTerminalAttentionViews(snapshot){
 if(!snapshot)return;
 terminalAttentionSnapshot=snapshot;
 for(const element of document.querySelectorAll('[data-attention-terminal]'))terminalAttentionBindings.get(element)?.(snapshot);
}

async function refreshTerminalAttentionStatus(){
 if(terminalAttentionBusy||document.hidden||!document.querySelector('[data-attention-terminal]'))return;
 terminalAttentionBusy=true;
 try{const result=await api('monitor.tasks');refreshTerminalAttentionViews({data:result.attention||{}})}catch{}
 finally{terminalAttentionBusy=false}
}
