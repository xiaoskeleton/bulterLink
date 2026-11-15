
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
  details.append(el('strong',item.name),el('small','核对码 '+item.code));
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
function householdWelcome(main,s){
 const shell=el('section',undefined,'household-welcome');
 const title=el('div',undefined,'welcome-intro');title.innerHTML=terminalIcon('cloud');
 title.append(el('h1','欢迎回家'),el('p','先连接家庭，再设置这台终端。','muted'));shell.append(title);
 const choices=el('div',undefined,'welcome-choices'),form=el('div',undefined,'welcome-form');
 form.hidden=true;shell.append(choices,form);main.append(shell);
 let revision=0;
 async function finish(data){
  await api('onboarding.finish',data);
  await advance();
 }
 async function advance(){
  current='总览';await render({snapshot:await api('state'),force:true});
 }
 async function joinForm(ticket){
  const name=field(form,'这台终端的名称',s.resources?.name||s.name||'家庭终端');name.maxLength=40;
  const nearby=el('section',undefined,'welcome-nearby'),families=el('div',undefined,'welcome-families');
  const status=el('p','','muted');status.setAttribute('role','status');
  const scan=btn('重新探测',()=>discover(1));
  nearby.append(el('h3','附近的家庭'),status,families,scan);
  const alternate=el('details',undefined,'welcome-code'),summary=el('summary','使用家庭码');
  alternate.append(summary,el('p','在已有终端的家庭终端页查看家庭邀请。','muted'));
  const invitation=field(alternate,'家庭码','','password');invitation.autocomplete='off';
  alternate.append(btn('使用家庭码加入',()=>finish({mode:'join',name:name.value,invitation:invitation.value}),'primary'));
  form.append(nearby,alternate);
  const active=()=>ticket===revision&&shell.isConnected;
  async function poll(){
   if(!active())return;
   try{
    const value=await api('onboarding.lan.poll');
    if(!active())return;
    if(value.status==='joined'){await advance();return}
    if(value.status==='pending'){status.textContent='等待家人在「设备 → 家庭终端」核对并同意。';setTimeout(poll,1800);return}
    status.textContent=value.status==='rejected'?'入网申请已被拒绝。':'申请已过期，可重新探测。';
    families.replaceChildren();scan.hidden=false;
   }catch(error){if(active()){status.textContent='正在重试连接家庭终端。'+error.message;setTimeout(poll,2600)}}
  }
  function wait(value){
   scan.hidden=true;families.replaceChildren(el('strong','核对码 '+value.code,'welcome-pair-code'));
   status.textContent='等待家人在「设备 → 家庭终端」核对并同意。';
   setTimeout(poll,1000);
  }
  async function discover(retries){
   if(!active())return;
   status.textContent='正在探测同一局域网里的家庭…';
   scan.disabled=true;
   try{
    const result=await api('onboarding.lan.discover');
    if(!active())return;
    const rows=result.families||[];
    if(!rows.length&&retries>0){setTimeout(()=>discover(retries-1),1300);return}
    families.replaceChildren();
    status.textContent=rows.length?'请选择要加入的家庭。':'暂未探测到家庭。请确认已有终端在线，并连接到同一个局域网。';
    for(const row of rows){
     const option=btn('',async()=>{
      const result=await api('onboarding.lan.request',{url:row.url,family_id:row.family_id,name:name.value});
      if(active())wait(result);
     },'welcome-family-choice');
     const icon=el('i');icon.innerHTML=terminalIcon('home');
     option.append(icon,el('span',row.name||'我的家'),el('small',row.terminal||'家庭终端'));families.append(option);
    }
   }catch(error){if(active())status.textContent=error.message}
   finally{scan.disabled=false}
  }
  const previous=await api('onboarding.lan.status').catch(()=>null);
  if(active()){if(previous?.status==='pending')wait(previous);else await discover(3)}
 }
 for(const [id,label,detail,kind] of [['create','新建家庭','为家里建立独立空间。','home'],['join','加入已有家庭','探测附近家庭或使用家庭码。','terminal']]){
  const button=btn('',async()=>{
   const ticket=++revision;
   choices.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
   form.replaceChildren();form.hidden=false;
   if(id==='join'){await joinForm(ticket);return}
   const name=field(form,'这台终端的名称',s.resources?.name||s.name||'家庭终端');name.maxLength=40;
   const family=field(form,'家庭名称','我的家');
   form.append(btn('创建家庭',()=>finish({mode:'create',name:name.value,familyName:family.value}),'primary'));
  },'welcome-choice');
  button.setAttribute('aria-pressed','false');const symbol=el('i');symbol.innerHTML=terminalIcon(kind);
  button.append(symbol,el('strong',label),el('small',detail));choices.append(button);
  if(id==='join'&&s.onboarding?.preferredMode==='join')requestAnimationFrame(()=>{if(button.isConnected)button.click()});
 }
 // Restore a waiting request after a reload even when no onboarding mode was preselected.
 if(s.onboarding?.preferredMode!=='join')requestAnimationFrame(async()=>{
  if(!shell.isConnected||revision)return;
  const previous=await api('onboarding.lan.status').catch(()=>null);
  if(shell.isConnected&&!revision&&previous?.status==='pending')choices.lastElementChild.click();
 });
}

async function householdSetupGuide(main,s){
 const section=el('section',undefined,'card welcome-room-step');section.append(el('h3','为这台终端设置房间'),el('p','加入家庭后会自动同步资料。音视频暂时保持关闭，设置完成后可单独开启。','muted'));
 const rooms=await api('rooms.list');if(!rooms.rooms?.length){section.dataset.waiting='true';section.append(el('p','正在获取家庭房间；也可以新建一个本地房间。','muted'),btn('重新读取',()=>render({force:true})),btn('新建房间',()=>roomEdit()));main.append(section);return}
 const select=roomSelect(rooms.rooms,s.room_id,false);select.value=rooms.rooms.some(r=>r.id===s.room_id)?s.room_id:rooms.rooms[0].id;select.setAttribute('aria-label','终端所在房间');section.append(select);
 const audio=el('input');audio.type='checkbox';audio.checked=true;const video=el('input');video.type='checkbox';const a=el('label',undefined,'welcome-check'),v=el('label',undefined,'welcome-check');a.append(audio,el('span','开启语音助手'));v.append(video,el('span','开启摄像头监控'));section.append(a,v,btn('完成设置',async()=>{await api('rooms.assign',{target:s.id,room_id:select.value});await api('onboarding.complete');await api('terminal.capture',{device:s.id,audio:audio.checked,video:video.checked});if(audio.checked)window.DevicePermissions?.request('microphone');if(video.checked)window.DevicePermissions?.request('camera');current='总览';await render({snapshot:await api('state'),force:true})},'primary'));main.append(section)
}
