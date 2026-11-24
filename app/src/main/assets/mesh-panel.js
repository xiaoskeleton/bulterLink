function terminalDisplayName(s,t){return s.data?.['terminal-labels/'+t.id]?.name||t.name||t.resources?.name||('终端 '+String(t.id).slice(0,8))}
function terminalSourceLabel(s,id){const t=(s.terminals||[]).find(t=>t.id===id)||{id,name:s.data?.['terminal-labels/'+id]?.name||(id===s.id?s.name:'')};const room=t.room||(id===s.id?s.room:'');return[room,terminalDisplayName(s,t)].filter(Boolean).join(' · ')}
function terminalNameEditor(t={id:state.id,name:state.name}){const d=modal('终端名称'),input=field(d,'设备名称',terminalDisplayName(state,t));input.maxLength=40;d.append(el('p','用于区分同一房间中的设备，名称会同步到其他终端。','muted'),btn('保存',async()=>{await api('terminal.rename',{device:t.id,name:input.value.trim()});d.remove();await render()},'primary'));input.focus()}
const meshFrames=new Map();let meshFrameBusy=0;
function meshTerminalStatus(t,s=state){if(!t.external&&t.online&&s.cluster?.leader===t.id)return '在线·主设备';if(t.external)return t.resources?.enabled===false?'已暂停':t.online?'持续接入':'来源未连接';return t.self?(t.online?'本机在线':'本机已停止'):t.online?'在线':t.paired||t.trusted?'离线':'等待家庭认证'}
async function renderMeshPanel(main,s){
 const catalog=await api('rooms.list');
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
 const rooms=householdRoomGroups(items,catalog.rooms||[]);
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
function meshTerminalCard(s,t){const r=t.resources||{},desired=terminalCaptureState(s,t),section=el('section',undefined,'terminal-card');const head=el('div',undefined,'terminal-card-heading'),symbol=el('span',undefined,'terminal-symbol');symbol.innerHTML=terminalIcon('terminal');const title=el('div');const name=el('h3',terminalDisplayName(s,t));if(!t.external){name.classList.add('terminal-editable-name');name.title='点击修改终端名称';name.setAttribute('role','button');name.tabIndex=0;name.onclick=()=>terminalNameEditor(t);name.onkeydown=e=>{if(['Enter',' '].includes(e.key))terminalNameEditor(t)}}title.append(name,el('small',(t.room||'未设置房间')+(t.self?' · 当前终端':'')));head.append(symbol,title,el('span',meshTerminalStatus(t,s),'terminal-status '+(t.online?'online':'offline')));if(t.connection_transport==='internet')title.append(el('span','互联网','terminal-internet-tag'));section.dataset.online=String(t.online===true);section.dataset.leader=String(s.cluster?.leader===t.id);section.dataset.self=String(t.id===s.id);section.title=s.cluster?.leader===t.id?'当前协商选出的主终端':'';section.setAttribute('aria-label',(t.name||t.room||'家庭终端')+(s.cluster?.leader===t.id?'，当前主终端':''));section.append(head);const media=el('div',undefined,'terminal-media');if(t.online&&r.camera&&r.preview&&desired.video!==false&&(t.external||r.capture?.running||r.capture?.camera||!r.capture)){const image=dashboardPreviewImage(s,t);const stamp=el('span',image.tagName==='VIDEO'?'正在连接画面':meshFrames.get(t.id)?.stamp||'正在连接画面','frame-stamp');image.onclick=()=>{const d=drawer(terminalSourceLabel(s,t.id)||'终端画面');d.classList.add('terminal-video-dialog');d.append(dashboardPreviewImage(s,t,true))};media.append(image,stamp)}else media.append(el('p',t.external?(r.enabled===false?'视频来源已暂停':!t.online?'视频来源未连接':!r.camera?'来源未提供视频':'等待来源画面'):!t.online?'终端离线，无法获取当前画面':desired.video===false?'视频监控已关闭':!r.camera?'未提供摄像头或尚未授权':r.capture?.error||'等待摄像头连接','muted'));const feed=el('div',undefined,'terminal-feed');feed.append(media);section.append(feed);const info=el('div',undefined,'terminal-info');for(const [label,value]of [['收音',!t.online?'离线':r.voice_presence?.speaking?'正在播报':r.voice_presence?.processing?'正在处理':r.voice_presence?.listening?'等待接话':r.microphone_active===true?'持续转写':r.microphone_active===false?'已暂停':'未知'],['录像',r.capture?.state==='异常'?'异常：'+r.capture.error:r.recording?(t.external&&!r.audio_input?'持续录像 · 仅画面':'持续录像 · 含音轨'):'未在录像'],['分析',r.video_enabled&&desired.video!==false?'变化触发 · 4秒窗口':'已关闭'],['文字模型',r.agent_model||'未配置'],['视觉',r.vision_status||'未配置']]){const line=el('div');line.append(el('small',label),el('span',value));info.append(line)}section.append(info);if(!t.external){const controls=el('div',undefined,'terminal-capture-controls');for(const key of ['audio','video'])controls.append(terminalCaptureIcon(s,t,key));section.append(controls)}const identity=el('small',t.id,'terminal-id');identity.title=t.id;section.append(identity);if(r.camera||r.recording||r.capture)section.append(btn('录像记录',async()=>{const q=await api('recordings.list',{device:t.id});const d=drawer(t.self?'本机录像':'来源终端录像');d.append(el('p',(q.bytes/1e9).toFixed(2)+(q.federated?' GB · 多存储节点':' / '+q.storage_gb+' GB')+' · 最多'+q.retention_days+'天'));for(const row of q.segments||[]){const entry=el('div',undefined,'recording-entry');entry.append(btn(new Date(row.started_ms).toLocaleString('zh-CN')+' · '+((row.ended_ms-row.started_ms)/1000).toFixed(0)+'秒 · '+(row.bytes/1e6).toFixed(1)+'MB',async()=>{const result=await api('recordings.open',{device:row.owner_node_id||t.id,file:row.file});if(result.native_playback)return;const player=el('video');player.controls=true;player.autoplay=true;player.src=result.url;player.style.width='100%';d.prepend(recordingCaptionPlayer(player,row.device||t.id,row.started_ms))}),(()=>{const markButton=btn(row.protected?'★ 重要片段':'☆ 标记重要',async()=>{const mark=!row.protected;await api('recordings.protect',{device:row.owner_node_id||t.id,file:row.file,protected:mark});row.protected=mark;markButton.textContent=mark?'★ 重要片段':'☆ 标记重要'});return markButton})());d.append(entry)}d.append(el('small','重要片段优先保留，但仍受天数和空间上限限制，请及时导出。','muted'))}));section.classList.add('terminal-detail-trigger');section.tabIndex=0;section.setAttribute('role','group');const openDetails=()=>terminalDeviceDetails({id:t.id,name:terminalDisplayName(s,t),room:t.room,room_id:t.room_id,terminal:t});section.onclick=e=>{if(e.target.closest('button,a,input,select,video,img,.terminal-editable-name'))return;openDetails()};section.onkeydown=e=>{if(e.target===section&&['Enter',' '].includes(e.key)){e.preventDefault();openDetails()}};return section}
setInterval(()=>{if(document.hidden||typeof current==='undefined'||(!['组网','总览'].includes(current)&&!document.querySelector('.center-dialog img[data-terminal]'))||!$('#standby').hidden)return;for(const image of document.querySelectorAll('img[data-terminal]')){if(image.dataset.background||image.dataset.previewStream||image.closest('[hidden]'))continue;if(meshFrameBusy>=2)break;const id=image.dataset.terminal;const cached=meshFrames.get(id);if(cached?.busy||Date.now()-(cached?.at||0)<(state?.connection_transport==='internet'?1100:55))continue;const entry=cached||{};entry.busy=true;entry.at=Date.now();meshFrames.set(id,entry);meshFrameBusy++;api('camera.preview',{device:id}).then(r=>{entry.src='data:image/jpeg;base64,'+r.jpeg;entry.stamp=new Date(r.captured_at).toLocaleTimeString('zh-CN');for(const img of document.querySelectorAll('img[data-terminal]'))if(img.dataset.terminal===id&&!img.dataset.background&&!img.dataset.previewStream){img.src=entry.src;const label=img.parentElement?.querySelector('.frame-stamp');if(label)label.textContent=entry.stamp}}).catch(e=>{const label=image.parentElement?.querySelector('.frame-stamp');if(label)label.textContent='画面中断 · '+e.message}).finally(()=>{entry.busy=false;meshFrameBusy--})}},16);

async function terminalRemoveDialog(t){const confirmation=await api('terminal.remove.preview',{device:t.id}),d=modal('确认移除终端');d.classList.add('terminal-remove-dialog');const icon=el('div','!','remove-warning-icon'),title=el('h2','将「'+confirmation.name+'」从家庭移除？'),detail=el('p',(confirmation.room?confirmation.room+' · ':'')+(confirmation.self?'这是当前终端。':'')+'移除后将停止家庭组网、语音和视频服务，且不会因自动发现再次加入。重新加入需要家庭内终端提供新的邀请。','muted'),check=el('input'),label=el('label',undefined,'remove-confirm-check');check.type='checkbox';check.setAttribute('aria-label','我确认移除这个终端');label.append(check,el('span','我确认将此终端从家庭组网中移除'));const action=btn('确认移除终端',async()=>{await api('terminal.remove',{device:t.id,token:confirmation.token,confirmed:true});d.remove();scheduleRefresh();notify('终端已从家庭组网中移除')},'danger');action.disabled=true;check.onchange=()=>action.disabled=!check.checked;d.append(icon,title,detail,el('p','家庭中已有的历史记录和资料将继续保留。','remove-history-note'),label,toolbar(btn('取消',()=>d.remove()),action));return d}
function removedHouseholdPage(main,s){document.body.classList.add('household-removed');document.querySelectorAll('.modal-layer').forEach(n=>n.remove());const dialog=el('section',undefined,'removed-family-dialog');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');dialog.setAttribute('aria-label','已从家庭组网中移出');const mark=el('i');mark.innerHTML=terminalIcon('terminal');dialog.append(mark,el('h1','已从家庭组网中移出'),el('p','此终端已停止家庭服务。原家庭资料会隔离备份，不会带入新的家庭。','muted'));for(const [mode,label]of [['create','初始化新的家庭'],['join','重新加入组网']])dialog.append(btn(label,async()=>{await api('household.reset',{mode});current='总览';await render({snapshot:await api('state'),force:true})},mode==='join'?'primary':''));main.append(dialog)}

function terminalPreviewSource(s,t){
 if(t.self&&s.resources?.platform==='android'&&window.InternetClientHost)return '/local-camera-stream';
 if(s.desktop&&t.resources?.gateway_preview)return '/ui/terminal-preview?device='+encodeURIComponent(t.id);
 if(s.desktop&&t.self&&t.resources?.capture?.background)return '/ui/live-video';
 return '';
}
const previewReaders=new WeakMap();
function clearTerminalPreview(image){
 const active=previewReaders.get(image);
 if(active){
  active.controller.abort();
  if(active.url)URL.revokeObjectURL(active.url);
  previewReaders.delete(image);
 }
 image.removeAttribute('src');
}
function attachTerminalPreview(image,source){
 clearTerminalPreview(image);
 if(source!=='/local-camera-stream'){
  requestAnimationFrame(()=>{if(image.isConnected)image.src=source});
  return;
 }
 const active={controller:new AbortController(),url:''};
 previewReaders.set(image,active);
 let connected=false;
 async function read(){
  const keep=()=>image.isConnected&&previewReaders.get(image)===active;
  for(let attempt=0;keep()&&attempt<6;attempt++){
   try{
    const response=await fetch(source,{cache:'no-store',signal:active.controller.signal});
    if(!response.ok||!response.body)throw Error('本机摄像头正在启动');
    const receiver=response.body.getReader();
    let bytes=new Uint8Array();
    try{
     while(keep()){
      const {done,value}=await receiver.read();
      if(done)break;
      const joined=new Uint8Array(bytes.length+value.length);
      joined.set(bytes);joined.set(value,bytes.length);
      let offset=0,jpeg;
      while(joined.length-offset>=4){
       const size=new DataView(joined.buffer,offset,4).getUint32(0);
       if(!size||size>400000)throw Error('本机画面块无效');
       if(joined.length-offset<4+size)break;
       jpeg=joined.subarray(offset+4,offset+4+size);
       offset+=4+size;
      }
      bytes=joined.slice(offset);
      if(jpeg){
       const previous=active.url;
       active.url=URL.createObjectURL(new Blob([jpeg],{type:'image/jpeg'}));
       image.src=active.url;
       if(previous)URL.revokeObjectURL(previous);
       connected=true;
      }
     }
    }finally{await receiver.cancel().catch(()=>{})}
   }catch{if(active.controller.signal.aborted)return}
   if(connected)break;
   await sleep(350);
  }
 }
 requestAnimationFrame(()=>{if(image.isConnected)void read().finally(()=>{
  if(!image.isConnected&&previewReaders.get(image)===active)clearTerminalPreview(image);
 })});
}
function dashboardPreviewImage(s,t,large=false,allowStream=true){
 const alt=terminalDisplayName(s,t)+'实时监控画面';
 if(allowStream&&s.desktop&&t.external&&t.resources?.live_video&&window.desktopExternalPreview)
  return window.desktopExternalPreview(t.id,alt,()=>dashboardPreviewImage(s,t,large,false));
 const image=el('img');
 image.dataset.terminal=t.id;
 image.alt=alt;
 if(large)image.dataset.large='true';
 const source=allowStream&&terminalPreviewSource(s,t);
 if(source){
  image.dataset.previewStream=source;
  attachTerminalPreview(image,source);
  let retries=0;
  image.onerror=()=>{if(source!=='/local-camera-stream'&&retries++<4)setTimeout(()=>{if(image.isConnected)image.src=source+(source.includes('?')?'&':'?')+'retry='+retries},650)};
  image.onload=()=>{const stamp=image.parentElement?.querySelector('.frame-stamp');if(stamp)stamp.textContent='实时画面'};
 }else if(s.desktop&&t.self&&t.resources?.capture?.background){
  image.dataset.background='true';
  if(window.desktopLastFrame)image.src=window.desktopLastFrame;
 }else{
  const cached=meshFrames.get(t.id);
  if(cached?.src)image.src=cached.src;
 }
 return image;
}

function preserveTerminalPreview(current,next){
 const key=image=>JSON.stringify([image.dataset.terminal,image.dataset.previewStream,image.dataset.large||'']);
 const live=new Map([...current.querySelectorAll('img[data-preview-stream]')].map(image=>[key(image),image]));
 for(const placeholder of next.querySelectorAll('img[data-preview-stream]')){
  const id=key(placeholder),image=live.get(id);
  if(!image)continue;
  live.delete(id);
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
 return !!(t.online&&r.preview!==false&&terminalCaptureState(s,t).video&&(r.preview||r.camera||r.capture?.camera));
}
function terminalLivePicture(s,t,large=false){
 const frame=el('div',undefined,'dashboard-preview-expanded');
 const feed=el('div',undefined,'terminal-live-feed');
 const image=dashboardPreviewImage(s,t,large);
 frame.append(image,el('span',image.tagName==='VIDEO'?'正在连接画面':meshFrames.get(t.id)?.stamp||'等待画面','frame-stamp'));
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

