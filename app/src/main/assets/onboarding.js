
function showInternetAccess(container,back){
 container.replaceChildren();
 if(back) container.append(btn('‹ 返回',back,'setup-back'));
 setupHeading(container,'互联网接入','输入家庭的接入地址。新终端可申请加入家庭。');
 if(window.InternetClientHost || window.webkit?.messageHandlers?.butler){
  const mobileCall=(operation,data={})=>{
   if(!window.InternetClientHost)return api('internet.client.'+operation,data);
   const result=JSON.parse(window.InternetClientHost.request(operation,JSON.stringify(data)));
   if(result.error)throw Error(result.error);
   return result;
  };
  Promise.resolve().then(()=>mobileCall('status')).then(saved=>{
   if(!container.isConnected)return;
   const form=el('div',undefined,'setup-form setup-internet-form');
   const address=field(form,'家庭接入地址',saved.address,'url');
   const peers=field(form,'共享节点',(saved.peers||[]).join(' '));
   peers.placeholder='tcp://主机名:端口';
   const name=field(form,'虚拟网络名称',saved.networkName);
   const key=internetKeyField(form,{saved:saved.hasSecret,read:()=>mobileCall('secret')});
   const client=field(form,'本机虚拟 IPv4',saved.virtualIP);
   form.append(btn('连接家庭',async()=>{
    const profile={address:address.value.trim(),peers:peers.value.trim().split(/[\s,，]+/).filter(Boolean),
     networkName:name.value.trim(),networkSecret:key.value,virtualIP:client.value.trim()};
    if(!profile.networkSecret&&saved.hasSecret)profile.networkSecret=(await mobileCall('secret')).networkSecret;
    const configuration=MeshRules.mobileInternetConfiguration(profile);
    await mobileCall('open',{profile,configuration});
   },'primary setup-submit'));
   container.append(form);
  }).catch(error=>notify(error.message));
  return;
 }
 const form=el('div',undefined,'setup-form');
 const address=field(form,'接入地址','','url');
 address.autocomplete='off';
 try{address.value=localStorage.getItem('internet-access-origin')||''}catch{}
 form.append(btn('连接家庭',()=>{
  let url;
  try{url=new URL(address.value.trim())}catch{throw Error('请输入有效的接入链接')}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||
    url.pathname!=='/'||url.search||url.hash)throw Error('接入地址格式无效');
  try{localStorage.setItem('internet-access-origin',url.origin)}catch{}
  if(window.desktopRequest)return window.open(url.href,'_blank','noopener,noreferrer');
  throw Error('此版本暂未提供 App 内互联网接入');
 },'primary'));
 container.append(form);
}

function internetAccessDialog(){
 const d=drawer('互联网接入');
 d.classList.add('internet-setup-dialog');
 const content=el('div');
 d.append(content);
 showInternetAccess(content);
}

function paintJoinBadges(s){
 const count=s?.pairing_requests?.length||0;
 for(const tab of document.querySelectorAll('[data-enrollment-badge]')){
  const badge=tab.querySelector('.mesh-request-badge');
  badge.hidden=count===0;badge.textContent=count?String(count):'';
  badge.setAttribute('aria-label',count+' 条待处理入网申请');
  if(tab.dataset.group==='设备')tab.setAttribute('aria-label','设备'+(count?'，'+count+' 条待处理入网申请':''));
 }
}
function paintJoinRequests(s,container=document.querySelector('main .mesh-join-requests')){
 if(!container)return;
 const requests=s?.pairing_requests||[],signature=JSON.stringify(requests);
 if(container.dataset.requests===signature)return;
 container.dataset.requests=signature;container.hidden=!requests.length;
 container.replaceChildren();
 if(!requests.length)return;
 container.append(el('h2','待处理的入网申请'));
 for(const item of requests){
  const card=el('article',undefined,'mesh-join-card'),symbol=el('span',undefined,'terminal-symbol');
  symbol.innerHTML=terminalIcon('terminal');
  const details=el('div',undefined,'mesh-join-details');
  details.append(el('strong',item.name),el('small',(item.access==='internet'?'互联网接入 · ':'')+'核对码 '+item.code));
  const actions=el('div',undefined,'mesh-join-actions');
  const decide=async decision=>{
   for(const button of actions.children)button.disabled=true;
   try{
    await api('enrollment.decide',{id:item.id,decision});
    const snapshot=await api('state',{view:'组网'});state=snapshot;
    paintJoinBadges(snapshot);paintJoinRequests(snapshot,container);
    notify(decision==='approve'?'已同意终端入网':'已拒绝入网申请');
   }finally{for(const button of actions.children)button.disabled=false}
  };
  actions.append(btn('拒绝',()=>decide('reject')),btn('同意',()=>decide('approve'),'primary'));
  card.append(symbol,details,actions);container.append(card);
 }
}
function setupIcon(kind){
 const icon=el('span',undefined,'setup-icon');
 icon.setAttribute('aria-hidden','true');
 icon.innerHTML=terminalIcon(kind);
 return icon;
}

function setupScreen(main,bodyClass,step){
 const shell=el('section',undefined,'household-setup '+bodyClass);
 const rail=el('div',undefined,'setup-rail');
 const brand=el('div',undefined,'setup-brand');
 brand.append(setupIcon('cloud'),el('strong','小云'));
 rail.append(brand);
 const progress=el('ol',undefined,'setup-progress');
 for(const [i,label] of ['连接家庭','设置终端'].entries()){
  const item=el('li',label);
  if(i===step)item.setAttribute('aria-current','step');
  if(i<step)item.dataset.complete='true';
  progress.append(item);
 }
 rail.append(progress);
 const content=el('div',undefined,'setup-content');
 shell.append(rail,content);main.append(shell);
 return {shell,content};
}

function setupHeading(content,title,description){
 const heading=el('div',undefined,'setup-heading');
 heading.append(el('h1',title));
 if(description)heading.append(el('p',description));
 content.append(heading);
}

function householdWelcome(main,s){
 const {shell,content}=setupScreen(main,'household-welcome',0);
 let revision=0,deviceName=s.resources?.name||s.name||'家庭终端',familyName='我的家';
 const active=ticket=>revision===ticket&&shell.isConnected;
 async function advance(){
  current='总览';
  await render({snapshot:await api('state'),force:true});
 }
 async function finish(data){
  await api('onboarding.finish',data);
  await advance();
 }
 function formScreen(title,description){
  content.replaceChildren(btn('‹ 返回',choose,'setup-back'));
  setupHeading(content,title,description);
  const form=el('div',undefined,'setup-form');
  content.append(form);
  return form;
 }
 function nameInput(form){
  const name=field(form,'终端名称',deviceName);
  name.maxLength=40;
  name.addEventListener('input',()=>deviceName=name.value);
  return name;
 }
 async function join(waiting){
  const ticket=++revision;
  const form=formScreen('加入家庭','让这台终端与家中已有的设备连接。');
  form.classList.add('setup-join-form');
  const name=nameInput(form);
  const nearby=el('section',undefined,'setup-panel');
  const families=el('div',undefined,'setup-nearby-list');
  const status=el('p','正在查找附近的家庭…','setup-status');
  status.setAttribute('role','status');
  const scan=btn('重新查找',()=>discover(1),'setup-secondary');
  nearby.append(el('h2','附近的家庭'),status,families,scan);
  const alternate=el('details',undefined,'setup-alternate');
  alternate.append(el('summary','使用家庭码'),el('p','在已有终端的「家庭终端」页面查看家庭邀请。','setup-status'));
  const invitation=field(alternate,'家庭码','','password');
  invitation.autocomplete='off';
  const address=s.resources?.platform==='ios'?field(alternate,'已有终端地址（选填）','','url'):null;
  if(address){address.placeholder='192.168.1.10:18890';address.inputMode='url'}
  alternate.append(btn('使用家庭码加入',async()=>{
   if(address?.value.trim())await api('onboarding.apple.peer',{address:address.value});
   await finish({mode:'join',name:name.value,invitation:invitation.value});
  },'primary'));
  form.append(nearby,alternate);

  async function poll(){
   if(!active(ticket))return;
   try{
    const result=await api('onboarding.lan.poll');
    if(!active(ticket))return;
    if(result.status==='joined'){await advance();return}
    const note=content.querySelector('.setup-status');
    if(result.status==='pending'){
     setTimeout(poll,1800);
    }else if(note){
     note.textContent=result.status==='rejected'?'申请已被拒绝。返回后可以重新申请。':'申请已过期。返回后可以重新申请。';
    }
   }catch(error){
    if(!active(ticket))return;
    const note=content.querySelector('.setup-status');
    if(note)note.textContent='连接中断，正在重试。'+error.message;
    setTimeout(poll,2600);
   }
  }
  function approval(request){
   const panel=formScreen('等待家人同意','请在已有终端打开「设备 → 家庭终端」，核对下面的码并同意。');
   const code=el('div',undefined,'setup-code');
   code.append(el('span','核对码'),el('strong',request.code));
   const note=el('p','等待审批中…','setup-status');
   note.setAttribute('role','status');
   panel.append(code,note);
   setTimeout(poll,1000);
  }
  async function discover(retries){
   if(!active(ticket))return;
   scan.disabled=true;
   status.textContent='正在查找附近的家庭…';
   try{
    const result=await api('onboarding.lan.discover');
    if(!active(ticket))return;
    const rows=result.families||[];
    if(!rows.length&&retries>0){setTimeout(()=>discover(retries-1),1300);return}
    families.replaceChildren();
    status.textContent=rows.length?'选择要加入的家庭。':'暂未找到家庭。请确认已有终端在线，并连接同一局域网。';
    for(const row of rows){
     const option=btn('',async()=>{
      const result=await api('onboarding.lan.request',{url:row.url,family_id:row.family_id,name:name.value});
      if(active(ticket))approval(result);
     },'setup-option');
     const label=el('span',undefined,'setup-option-label');
     label.append(el('strong',row.name||'我的家'),el('small',row.terminal||'家庭终端'));
     option.append(setupIcon('home'),label,el('span','›','setup-arrow'));
     families.append(option);
    }
   }catch(error){if(active(ticket))status.textContent=error.message}
   finally{if(active(ticket))scan.disabled=false}
  }

  const previous=waiting||await api('onboarding.lan.status').catch(()=>null);
  if(active(ticket)){if(previous?.status==='pending')approval(previous);else await discover(3)}
 }
 function create(){
  ++revision;
  const form=formScreen('新建家庭','给家庭和这台终端起个名字。');
  form.classList.add('setup-create-form');
  const family=field(form,'家庭名称',familyName);
  family.addEventListener('input',()=>familyName=family.value);
  const name=nameInput(form);
  form.append(btn('创建家庭',()=>finish({mode:'create',name:name.value,familyName:family.value}),'primary setup-submit'));
 }
 function choose(){
  ++revision;
  content.replaceChildren();
  setupHeading(content,'欢迎回家','设置这台终端，开始使用小云。');
  const choices=el('div',undefined,'setup-choices');
  for(const [title,description,kind,action] of [
   ['加入已有家庭','在局域网查找家庭，或使用家庭码。','terminal',()=>join()],
   ['互联网接入','连接已开启互联网接入的家庭。','cloud',()=>{++revision;showInternetAccess(content,choose)}],
   ['新建家庭','创建一个家庭，再连接其他设备。','home',create]
  ]){
   const option=btn('',action,'setup-option');
   const label=el('span',undefined,'setup-option-label');
   label.append(el('strong',title),el('small',description));
   option.append(setupIcon(kind),label,el('span','›','setup-arrow'));
   choices.append(option);
  }
  content.append(choices);
 }
 choose();
 const initial=revision;
 requestAnimationFrame(async()=>{
  const previous=await api('onboarding.lan.status').catch(()=>null);
  if(active(initial)&&(previous?.status==='pending'||s.onboarding?.preferredMode==='join'))await join(previous);
 });
}

async function householdSetupGuide(main,s){
 const {shell,content}=setupScreen(main,'welcome-room-step',1);
 setupHeading(content,'设置终端','为这台终端选择房间。');
 const reply=await api('rooms.list');
 const rooms=reply.rooms||[],form=el('div',undefined,'setup-form setup-room-form');
 content.append(form);
 if(!rooms.length)shell.dataset.waiting='true';
 const roomLabel=el('label','所在房间','setup-room-label'),select=roomSelect(rooms,s.room_id,true);
 select.options[0].textContent='暂不分配';
 if(!rooms.length)form.append(el('p','家庭房间还在同步，你也可以先跳过。','setup-status'));
 roomLabel.append(select);
 form.append(roomLabel);
 const roomActions=el('div',undefined,'setup-room-actions');
 roomActions.append(btn('新建房间',()=>roomEdit(),'setup-secondary'));
 if(!rooms.length)roomActions.append(btn('重新读取',()=>render({force:true}),'setup-secondary'));
 form.append(roomActions);

 const audio=el('input'),video=el('input'),canCapture=s.resources?.capture_supported!==false;
 if(canCapture){
  form.append(el('h2','音视频','setup-section-title'));
  for(const [input,icon,title,description] of [
   [audio,'mic','语音助手','允许这台终端监听语音指令。'],
   [video,'camera','摄像头监控','允许在家庭终端中查看这台设备的画面。']
  ]){
   input.type='checkbox';
   input.checked=false;
   const row=el('label',undefined,'setup-switch');
   const text=el('span',undefined,'setup-option-label');
   text.append(el('strong',title),el('small',description));
   row.append(setupIcon(icon),text,input);
   form.append(row);
  }
 }
 form.append(btn('完成设置',async()=>{
  await api('rooms.assign',{target:s.id,room_id:select.value});
  if(canCapture)await api('terminal.capture',{device:s.id,audio:audio.checked,video:video.checked});
  await api('onboarding.complete');
  if(!s.desktop){
   if(audio.checked)window.DevicePermissions?.request('microphone');
   if(video.checked)window.DevicePermissions?.request('camera');
  }
  current='总览';
  await render({snapshot:await api('state'),force:true});
 },'primary setup-submit'));
}
