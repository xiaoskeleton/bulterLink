async function xiaomiPanel(options){
 const d=modal('米家账号与设备',options);
 d.classList.add('xiaomi-account-dialog');
 const banner=el('div',undefined,'xiaomi-account-status'),stateLabel=el('strong','正在查询'),status=el('small','','muted'),region=el('select');
 const cameras=el('div',undefined,'input-source-list');
 banner.append(stateLabel,status);
 const regions={cn:'中国大陆',sg:'新加坡',de:'欧洲',us:'美国',ru:'俄罗斯',i2:'印度',tw:'中国台湾'};
 for(const [value,label]of Object.entries(regions)){const o=el('option',label);o.value=value;region.append(o)}
 const regionField=el('label',undefined,'typed-control');regionField.append(el('span','账号地区'),region);
 let connection;
 const login=btn('登录米家',()=>api('xiaomi.login',{region:region.value}),'primary');
 const sync=btn('同步设备',async()=>{await api('xiaomi.refresh');await update();scheduleRefresh();notify('米家设备已同步')});
 const manage=btn('账号管理',()=>{
  const account=modal('米家账号管理',{stack:true});
  account.append(
   btn('同步家庭授权',async()=>{await api('xiaomi.share');await update();account.remove();scheduleRefresh()},'settings-row'),
   btn('重新授权',()=>api('xiaomi.login',{region:region.value}),'settings-row')
  );
  if(connection?.local_logged_in??connection?.logged_in)account.append(btn('退出本机连接',()=>{
   const confirm=modal('退出米家连接',{stack:true});
   confirm.append(el('p','将断开本机的米家连接。米家中的设备会保留。'),toolbar(btn('取消',()=>confirm.remove()),btn('确认退出',async()=>{
    await api('xiaomi.logout');confirm.remove();account.remove();await update();scheduleRefresh();
   },'danger')));
  },'settings-row'));
 });
 async function updateCameras(){
  const info=await api('xiaomi.cameras').catch(()=>null);
  cameras.replaceChildren();
  if(!info?.cameras?.length)return;
  cameras.append(el('h3','摄像头接入'));
  for(const camera of info.cameras){
   const row=el('div',undefined,'input-source-row');
   const action=btn(camera.enabled?'暂停接入':'接入画面',async()=>{
    action.disabled=true;
    try{await api('xiaomi.camera.set',{device:camera.id,enabled:!camera.enabled});await updateCameras();scheduleRefresh()}
    catch(error){notify(error.message,false,'global','error');action.disabled=false;}
   });
   action.disabled=!info.can_ingest;
   row.append(el('strong',camera.name),el('small',camera.room||'未设置房间'),action);
   cameras.append(row);
  }
 }
 async function update(){
  let r;
  try{r=await api('xiaomi.status')}catch(e){
   if(!/米家.*\bHTTP 401\b/.test(e.message))throw e;
   const resources=state?.resources||{};
   r={logged_in:true,region:resources.xiaomi_region||cfg('xiaomi').region||'cn',devices:resources.xiaomi_devices,error:e.message};
  }
  connection=r;region.value=r.region||'cn';
  const expired=/\bHTTP 401\b/.test(r.error||'');
  const connected=r.logged_in&&!expired;
  banner.dataset.state=expired?'expired':connected?'ready':'unlinked';
  stateLabel.textContent=expired?'授权已失效':connected?'已连接':'尚未连接';
  status.textContent=expired?'重新授权后即可恢复米家云访问，设备缓存仍保留。':connected?
   [regions[r.region],(r.devices||0)+' 台设备',r.via_household?'家庭授权 · '+(r.authorization_name||'在线终端'):r.replicated?'家庭授权已同步':'本机授权',r.error].filter(Boolean).join(' · '):'授权后即可同步米家设备和房间。';
  login.textContent=expired?'重新授权':'登录米家';
  login.hidden=connected;regionField.hidden=connected||expired;sync.hidden=!connected;manage.hidden=!r.logged_in;
 }
 regionField.hidden=true;login.hidden=true;sync.hidden=true;manage.hidden=true;
 d.append(banner,regionField,toolbar(login,sync,manage),cameras);
 await update();await updateCameras();const timer=setInterval(()=>{if(!d.isConnected){clearInterval(timer);return}update().catch(()=>{})},3000);
}
