function terminalDisplayName(s,t){return s.data?.['terminal-labels/'+t.id]?.name||t.name||t.resources?.name||('终端 '+String(t.id).slice(0,8))}
function terminalSourceLabel(s,id){const t=(s.terminals||[]).find(t=>t.id===id)||{id,name:s.data?.['terminal-labels/'+id]?.name||(id===s.id?s.name:'')};const room=t.room||(id===s.id?s.room:'');return[room,terminalDisplayName(s,t)].filter(Boolean).join(' · ')}
function terminalNameEditor(t={id:state.id,name:state.name}){const d=modal('终端名称'),input=field(d,'设备名称',terminalDisplayName(state,t));input.maxLength=40;d.append(el('p','用于区分同一房间中的设备，名称会同步到其他终端。','muted'),btn('保存',async()=>{await api('terminal.rename',{device:t.id,name:input.value.trim()});d.remove();await render()},'primary'));input.focus()}
function meshTerminalStatus(t,s=state){if(!t.external&&t.online&&s.cluster?.leader===t.id)return '在线·主设备';if(t.external)return t.resources?.enabled===false?'已暂停':t.online?'持续接入':'来源未连接';return t.self?(t.online?'本机在线':'本机已停止'):t.online?'在线':t.paired||t.trusted?'离线':'等待家庭认证'}
function renderMeshPanel(main,s){
 const listed=(s.terminals||[{id:s.id,self:true,online:s.running!==false,trusted:true,room:s.room,resources:s.resources},...(s.peers||[])]).filter(t=>t.self||t.external||t.trusted||t.paired);
 const items=[...listed,...(s.internet_terminals||[]).filter(t=>!listed.some(item=>item.id===t.id))
  .map(t=>({...t,paired:true,self:t.id===s.id,resources:t.resources||{}}))];
 const bar=main.querySelector(':scope > .section-tabs')||el('div',undefined,'section-tabs');
 if(!bar.parentNode)main.append(bar);
 bar.classList.add('mesh-toolbar');
 const status=el('span',undefined,'terminal-roster-status');status.append(el('i'),el('span',items.filter(t=>t.online).length+' / '+items.length+' 在线'));
 bar.append(status,btn('家庭邀请',async()=>{
  const q=await api('invitation'),d=drawer('家庭邀请');
  d.append(el('p','仅分享给家人，加入后可访问家庭资料及媒体。'),el('pre',q.familyKey));
 },'mesh-invitation'),btn('互联网接入',window.desktopRequest?internetAccessSettings:internetAccessDialog,'mesh-invitation'));
 const quick=el('div',undefined,'room-quick-nav'),tools=el('div',undefined,'devices-toolbar terminal-room-toolbar');
 tools.append(quick);
 const list=el('div',undefined,'device-room-list terminal-room-list');list.dataset.scrollKey='mesh-rooms';
 const requests=el('section',undefined,'mesh-join-requests');list.append(requests);paintJoinRequests(s,requests);
 // The terminal snapshot already resolves each room to its canonical ID.
 const catalog=[...new Map(items.filter(t=>t.room_id).map(t=>[t.room_id,{id:t.room_id,name:t.room}])).values()];
 const rooms=householdRoomGroups(items,catalog);
 const sections=rooms.map(room=>{
  const {section}=householdRoomSection(room),grid=el('div',undefined,'terminal-grid');
  for(const t of room.items)grid.append(meshTerminalCard(s,t));
  section.append(grid);list.append(section);
  return {room,section};
 });
 if(sections.length){main.append(tools);householdRoomNavigation(quick,list,sections,s.id+':terminals')}
 else list.append(el('p','暂无家庭终端','muted'));
 main.append(list);
}
function meshTerminalCard(s,t){const r=t.resources||{},desired=terminalCaptureState(s,t),section=el('section',undefined,'terminal-card');const head=el('div',undefined,'terminal-card-heading'),symbol=el('span',undefined,'terminal-symbol');symbol.innerHTML=terminalIcon('terminal');const title=el('div');const name=el('h3',terminalDisplayName(s,t));if(!t.external){name.classList.add('terminal-editable-name');name.title='点击修改终端名称';name.setAttribute('role','button');name.tabIndex=0;name.onclick=()=>terminalNameEditor(t);name.onkeydown=e=>{if(['Enter',' '].includes(e.key))terminalNameEditor(t)}}title.append(name,el('small',(t.room||'未设置房间')+(t.self?' · 当前终端':'')));head.append(symbol,title,el('span',meshTerminalStatus(t,s),'terminal-status '+(t.online?'online':'offline')));if(t.connection_transport==='internet')title.append(el('span','互联网','terminal-internet-tag'));section.dataset.online=String(t.online===true);section.dataset.leader=String(s.cluster?.leader===t.id);section.dataset.self=String(t.id===s.id);section.title=s.cluster?.leader===t.id?'当前协商选出的主终端':'';section.setAttribute('aria-label',(t.name||t.room||'家庭终端')+(s.cluster?.leader===t.id?'，当前主终端':''));section.append(head);const media=el('div',undefined,'terminal-media');
 bindTerminalVideo(media,s,t,(host,snapshot,terminal,available)=>{
  const r=terminal.resources||{};
  const desired=terminalCaptureState(snapshot,terminal);
  if(available){
   const image=dashboardPreviewImage(snapshot,terminal,false,true);
   image.onclick=()=>{
    const d=drawer(terminalSourceLabel(snapshot,terminal.id)||'终端画面');
    d.classList.add('terminal-video-dialog');
    bindTerminalVideo(d,snapshot,terminal,(target,value,current,ready)=>{
     if(ready)target.append(terminalLivePicture(value,current,true));
     else target.append(el('p','视频监控已关闭','muted'));
    });
   };
   host.append(image,el('span','正在连接画面','frame-stamp'));
   const lens=terminalCameraSelector(snapshot,terminal,null,true);
   if(lens)host.append(lens);
  }else{
   const message=!terminal.online?'终端离线，无法获取当前画面':
    desired.video===false?'视频监控已关闭':r.capture?.error||'等待摄像头连接';
   host.append(el('p',message,'muted'));
  }
 });const feed=el('div',undefined,'terminal-feed');feed.append(media);section.append(feed);const info=el('div',undefined,'terminal-info');for(const [label,value]of [['收音',!t.online?'离线':r.voice_presence?.speaking?'正在播报':r.voice_presence?.processing?'正在处理':r.voice_presence?.listening?'等待接话':r.microphone_active===true?'持续转写':r.microphone_active===false?'已暂停':'未知'],['录像',r.capture?.state==='异常'?'异常：'+r.capture.error:r.recording?(t.external&&!r.audio_input?'持续录像 · 仅画面':'持续录像 · 含音轨'):'未在录像'],['分析',r.video_enabled&&desired.video!==false?'变化触发 · 4秒窗口':'已关闭'],['文字模型',r.agent_model||'未配置'],['视觉',r.vision_status||'未配置']]){const line=el('div');const output=el('span',value);line.append(el('small',label),output);info.append(line);if(['收音','录像','分析'].includes(label))bindTerminalCaptureView(output,t.id,snapshot=>{output.textContent=terminalCaptureMetric(label,snapshot,terminalForCapture(snapshot,t))})}section.append(info);if(!t.external){const controls=el('div',undefined,'terminal-capture-controls');for(const key of ['audio','video','sound'])controls.append(terminalCaptureIcon(s,t,key));section.append(controls)}const identity=el('small',t.id,'terminal-id');identity.title=t.id;section.append(identity);if(r.camera||r.recording||r.capture)section.append(btn('录像记录',async()=>{const q=await api('recordings.list',{device:t.id});const d=drawer(t.self?'本机录像':'来源终端录像');d.append(el('p',(q.bytes/1e9).toFixed(2)+(q.federated?' GB · 多存储节点':' / '+q.storage_gb+' GB')+' · 最多'+q.retention_days+'天'));for(const row of q.segments||[]){const entry=el('div',undefined,'recording-entry');entry.append(btn(new Date(row.started_ms).toLocaleString(window.interfaceLanguage.language())+' · '+((row.ended_ms-row.started_ms)/1000).toFixed(0)+'秒 · '+(row.bytes/1e6).toFixed(1)+'MB',async()=>{const result=await api('recordings.open',{device:row.owner_node_id||t.id,file:row.file});if(result.native_playback)return;const player=el('video');player.controls=true;player.autoplay=true;player.src=result.url;player.style.width='100%';d.prepend(recordingCaptionPlayer(player,row.device||t.id,row.started_ms))}),(()=>{const markButton=btn(row.protected?'★ 重要片段':'☆ 标记重要',async()=>{const mark=!row.protected;await api('recordings.protect',{device:row.owner_node_id||t.id,file:row.file,protected:mark});row.protected=mark;markButton.textContent=mark?'★ 重要片段':'☆ 标记重要'});return markButton})());d.append(entry)}d.append(el('small','重要片段优先保留，但仍受天数和空间上限限制，请及时导出。','muted'))}));section.classList.add('terminal-detail-trigger');section.tabIndex=0;section.setAttribute('role','group');const openDetails=()=>terminalDeviceDetails({id:t.id,name:terminalDisplayName(s,t),room:t.room,room_id:t.room_id,terminal:t});section.onclick=e=>{if(e.target.closest('button,a,input,select,video,img,.terminal-editable-name'))return;openDetails()};section.onkeydown=e=>{if(e.target===section&&['Enter',' '].includes(e.key)){e.preventDefault();openDetails()}};return section}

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
const previewReaders=new WeakMap(), nativePreviewReceivers=new Map();
let previewSession=0;
window.nativeCameraFrame=(id,packet)=>nativePreviewReceivers.get(id)?.(packet);
function clearTerminalPreview(image){
 const active=previewReaders.get(image);
 if(active){
  active.controller.abort();
  active.observer?.disconnect();
  if(active.url)URL.revokeObjectURL(active.url);
  previewReaders.delete(image);
 }
 image.removeAttribute('src');
}
function attachTerminalPreview(image,source){
 clearTerminalPreview(image);
 if(!source)return;
 const active={controller:new AbortController(),url:''};
 previewReaders.set(image,active);
 const keep=()=>image.isConnected&&previewReaders.get(image)===active&&!active.controller.signal.aborted;
 const setStatus=text=>{
  const stamp=image.parentElement?.querySelector('.frame-stamp');
  if(stamp)stamp.textContent=text;
  image.dispatchEvent(new CustomEvent('previewstatus',{detail:text}));
 };
 function show(jpeg){
  const previous=active.url;
  active.url=URL.createObjectURL(new Blob([jpeg],{type:'image/jpeg'}));
  image.src=active.url;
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
  active.observer=new MutationObserver(()=>{if(!image.isConnected)clearTerminalPreview(image)});
  active.observer.observe(document.body,{childList:true,subtree:true});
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
 image.onload=()=>{const stamp=image.parentElement?.querySelector('.frame-stamp');if(stamp)stamp.textContent='实时画面'};
 return image;
}

const terminalCardPreviewObserver=window.IntersectionObserver&&new IntersectionObserver(entries=>{
 for(const {target,isIntersecting} of entries){
  if(isIntersecting&&target.isConnected){
   if(!previewReaders.has(target))attachTerminalPreview(target,target.dataset.previewStream);
  }else if(previewReaders.has(target)){
   clearTerminalPreview(target);
  }
  if(!target.isConnected)terminalCardPreviewObserver.unobserve(target);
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
  const next=JSON.stringify([active,source,terminal.online,active?terminalCaptureState(snapshot,terminal).facing:terminal.resources?.capture?.error]);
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
function homeRoomPreview(s,cameras){
 const button=btn('',()=>{
  const dialog=modal('房间实时画面');dialog.classList.add('dashboard-preview-dialog');
  const feed=el('div');
  const show=id=>{const terminal=cameras.find(t=>t.id===id);if(terminal)feed.replaceChildren(terminalLivePicture(s,terminal,true))};
  if(cameras.length>1){
   const select=monitorSelect(dialog,'机位',cameras.map(t=>[t.id,terminalSourceLabel(s,t.id)]),cameras[0].id);
   select.onchange=()=>show(select.value);
  }
  dialog.append(feed);show(cameras[0].id);
 },'home-room-preview');
 button.innerHTML=terminalIcon('camera');button.title='查看房间实时画面';button.setAttribute('aria-label',button.title);
 return button;
}

