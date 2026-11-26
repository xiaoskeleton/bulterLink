(function(){
 const native=window.InternetClientHost,apple=window.webkit?.messageHandlers?.butler;
 if(!native&&!apple)return;
 let localDeviceId=null, captureStatus=null, startupConnection=null;
 let currentRoute=null, connecting=false, retryAt=0, attempt=0, blockedRevision=null, preference=null;
 let lanUpgrade=null, lanUpgradeAt=0, dashboardLayout=null;
 const gateway=(op,data={})=>native?Promise.resolve(JSON.parse(native.request(op,JSON.stringify(data)))):localHouseholdApi('internet.client.'+op,data);
 const request=async(input,polls=1200)=>{
  if(!native)return localHouseholdApi('internet.client.exchange',input);
  const job=native.submit(JSON.stringify(input));
  for(let i=0;i<polls;i++){
   const result=native.result(job);
   if(result)return JSON.parse(result);
   await sleep(i<25?35:100);
  }
  throw Error('家庭请求超时');
 };
 const transportError=error=>Object.assign(Error(error||'家庭连接暂不可用'),{transport:true});
 async function exchange(address,operation,data={},configuration=''){
  const result=await request({address:address||'',operation,data,configuration});
  if(result.transport_error)throw transportError(result.error);
  if(result.error)throw Error(result.error);
  return result;
 }
 async function savedConfiguration(){
  const saved=await gateway('status');
  if(!saved.address||!saved.hasSecret)return null;
  const {networkSecret}=await gateway('secret');
  return MeshRules.mobileInternetConfiguration({...saved,networkSecret});
 }
 function badge(){
  const mark=document.querySelector('.assistant-mark');
  if(!mark)return;
  const connected=currentRoute?.kind==='internet';
  mark.classList.toggle('via-internet',connected);
  const svg=mark.querySelector('svg'), existing=svg?.querySelector('.assistant-internet-globe');
  if(connected){
   mark.setAttribute('title','通过互联网连接家庭');
   if(svg&&!existing){
    const globe=document.createElementNS('http://www.w3.org/2000/svg','g');
    globe.classList.add('assistant-internet-globe');
    globe.setAttribute('aria-hidden','true');
    const outline=svg.querySelector('path').getBBox();
    globe.setAttribute('transform','translate('+(outline.x+outline.width/2)+' '+(outline.y+outline.height/2)+')');
    globe.innerHTML='<circle r="3.7"/><ellipse rx="1.65" ry="3.7"/><path d="M-3.7 0h7.4"/>';
    svg.append(globe);
   }
  }else{
   mark.removeAttribute('title');
   existing?.remove();
  }
 }
 function closePrompt(){document.querySelector('#household-connecting')?.remove()}
 function prompt(cancel){
  closePrompt();
  const dialog=document.createElement('dialog');
  dialog.id='household-connecting';dialog.className='household-connecting';
  dialog.setAttribute('aria-labelledby','household-connecting-title');
  const title=el('h2','正在连接家庭');
  title.id='household-connecting-title';
  dialog.append(title,el('p','正在检查局域网和互联网连接。'),btn('取消',cancel));
  dialog.addEventListener('cancel',event=>{event.preventDefault();cancel()});
  document.body.append(dialog);dialog.showModal();
 }
 async function readCapture(){
  const result=await request({operation:'device.capture.status'});
  if(result.capture_supported)captureStatus=result;
  return captureStatus;
 }
 async function lanRoute(){
  const {addresses=[]}=await gateway('lan');
  try{
   return await Promise.any(addresses.slice(0,12).map(async address=>{
    const status=await exchange(address,'connect.status',captureStatus?{capture_status:captureStatus}:{});
    if(status.status!=='joined')throw Error();
    return {kind:'lan',address};
   }));
  }catch{return null}
 }
 async function upgradeLan(route,local){
  if(lanUpgrade)return lanUpgrade;
  if(!local.onboarding?.required||local.membership?.removed||!local.id||Date.now()<lanUpgradeAt)return false;
  lanUpgradeAt=Date.now()+30000;
  lanUpgrade=(async()=>{
   const grant=await exchange(route.address,'connect.lan.invitation',{native_id:local.id});
   const desired=(await readCapture().catch(()=>null))?.capture_desired;
   await localHouseholdApi('onboarding.finish',{mode:'join',name:grant.name,invitation:grant.invitation});
   if(grant.room_assigned){
    await localHouseholdApi('onboarding.complete');
    if(desired)await localHouseholdApi('terminal.capture',{device:local.id,...desired}).catch(()=>{});
   }
   setRoute(null);await gateway('stop');return true;
  })().catch(()=>false).finally(()=>{lanUpgrade=null});
  return lanUpgrade;
 }
 function setRoute(route){
  currentRoute=route;
  badge();
  if(route?.kind==='lan')void gateway('stop');
 }
 async function select(configuration,ticket){
  const local=await lanRoute();
  if(ticket!==attempt)return null;
  if(local)return local;
  for(let i=0;i<7&&ticket===attempt;i++){
   try{
    const result=await exchange('','connect.status',{},configuration);
    return {kind:'internet',address:'',configuration,status:result.status,code:result.code};
   }catch(error){if(i===6)throw error;await sleep(500)}
  }
  return null;
 }
 function refreshRoute(){if(typeof render==='function')void render({force:true})}
 function lanNeedsConfirmation(snapshot,route=currentRoute){
  const network=snapshot.network_environment;
  return route?.kind==='lan'&&!!network?.current&&['confirm','repair'].includes(network.phase);
 }
 async function fallback(snapshot,startup=false){
  if(connecting||Date.now()<retryAt)return;
  const revision=snapshot.network_environment?.revision??'onboarding';
  if(blockedRevision===revision)return;
  const {approved}=await gateway('remembered');
  if(!approved||connecting)return;
  const configuration=await savedConfiguration();
  if(!configuration||connecting||blockedRevision===revision)return;
  connecting=true;
  const ticket=++attempt;
  const cancel=()=>{
   ++attempt;blockedRevision=revision;connecting=false;
   closePrompt();void gateway('stop');
   if(!startup)refreshRoute();
  };
  const notice=startup?setTimeout(()=>{if(ticket===attempt)prompt(cancel)},700):(prompt(cancel),null);
  try{
   const next=await select(configuration,ticket);
   if(ticket!==attempt)return;
   if(next?.status&&next.status!=='joined'){
    retryAt=Date.now()+15000;
    void gateway('stop');
    return;
   }
   setRoute(next);await gateway('approved');
   if(next?.kind==='lan')await upgradeLan(next,snapshot);
   if(!startup)refreshRoute();
  }catch{retryAt=Date.now()+15000}
  finally{clearTimeout(notice);if(ticket===attempt){connecting=false;closePrompt()}}
 }
 async function pollLan(){
  if(document.hidden||!currentRoute||connecting)return;
  if(preference)return preference;
  preference=(async()=>{
   try{
    const local=await localHouseholdApi('state',{view:'组网'});
    if(!local.onboarding?.required&&!local.network_environment&&local.running!==false&&
       (local.peers||[]).some(peer=>peer.trusted&&peer.online!==false)){
     setRoute(null);await gateway('stop');refreshRoute();return;
    }
    const route=await lanRoute();
    if(route&&await upgradeLan(route,local)){refreshRoute();return}
    if(route&&route.address!==currentRoute?.address){
     setRoute(route);refreshRoute();
    }
    else if(!route&&currentRoute){
     const active=currentRoute;
     if(active.kind==='internet'){
      try{
       await readCapture().catch(()=>{});
       const status=await exchange('','connect.status',captureStatus?{capture_status:captureStatus}:{},active.configuration);
       if(status.status==='joined'||status.status==='removed')return;
      }catch{}
     }
     if(currentRoute!==active)return;
     setRoute(null);
     await fallback(local);
     refreshRoute();
    }
   }catch{}
  })().finally(()=>{preference=null});
  return preference;
 }
 let captureRoute=null, captureAck=null, previewRequested=false;
 async function pollCapture(){
  const route=currentRoute;
  let interval=750;
  try{
   if(document.hidden||!route||!localDeviceId)return;
   if(captureRoute!==route){
    captureRoute=route;captureAck=null;previewRequested=false;
   }
   const previous=captureAck;
   const report=await readCapture();
   if(!report)return;
   if(previewRequested){
    await request({operation:'device.capture.uplink',address:route.address,configuration:route.configuration,
     data:{enabled:report.capture?.running===true}});
   }
   const result=await exchange(route.address,'device.capture.poll',
    {capture_status:report,ack:previous},route.configuration);
   if(currentRoute!==route)return;
   previewRequested=result.preview===true;
   if(result.action&&result.action.id!==captureAck?.id){
    const {id,change}=result.action;
    const receipt=await request({operation:'device.capture.set',data:change});
    if(receipt.capture_supported)captureStatus=receipt;
    captureAck={id,ok:!receipt.error,error:receipt.error};
    interval=30;
    if(receipt.capture_supported&&typeof updateTerminalCapture==='function')
     updateTerminalCapture(localDeviceId,receipt.capture_desired,receipt);
   }
  }catch{}finally{
   setTimeout(pollCapture,interval);
  }
 }
 setTimeout(pollCapture,750);
 setInterval(pollLan,7000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void pollLan()});
 window.householdConnection={
  gateway,
  retry(){blockedRevision=null;retryAt=0;refreshRoute()},
  async connect(profile,name,onStatus){
   const configuration=MeshRules.mobileInternetConfiguration(profile);
   const saved=await gateway('save',{profile});
   if(saved.error)throw Error(saved.error);
   const ticket=++attempt;
   blockedRevision=null;connecting=true;
   const cancel=()=>{++attempt;connecting=false;closePrompt();void gateway('stop')};
   prompt(cancel);
   try{
    const route=await select(configuration,ticket);
    if(!route||ticket!==attempt)return;
    closePrompt();
    let status=route.status;
    if(status!=='joined'&&status!=='pending'){
     if(!name)throw Error('请填写终端名称');
     const result=await exchange(route.address,'connect.apply',{name},configuration);
     status=result.status;onStatus(status,result.code);
    }else onStatus(status,route.code);
    while(status==='pending'&&ticket===attempt){
     await sleep(2500);
     if(ticket!==attempt)return;
     const result=await exchange(route.address,'connect.status',{},configuration);
     status=result.status;onStatus(status,result.code);
    }
    if(ticket!==attempt||status!=='joined')return;
    setRoute(route);await gateway('approved');refreshRoute();
   }finally{if(ticket===attempt){connecting=false;closePrompt()}}
  },
  async call(operation,data){
   if(operation==='network.environment.confirm'){
    const result=await localHouseholdApi(operation,data);
    if(data.decision==='change'){
     retryAt=Date.now()+12000;
     setRoute(null);
     void gateway('stop');
    }
    return result;
   }
   if(native&&currentRoute&&operation==='update.check'){
    const route=currentRoute;
    const result=await request({address:route.address||'',configuration:route.configuration||'',operation:'device.update.check'},6000);
    if(result.error)throw Error(result.error);
    return result;
   }
   const localOnly=/^(internet\.client\.|presentation\.|update\.|dashboard\.layout\.|night\.|standby\.)/;
   if(currentRoute&&!localOnly.test(operation)){
    const route=currentRoute;
    try{
     if(operation==='state'&&route.kind==='lan'){
      const local=await localHouseholdApi('state',data);
      if(lanNeedsConfirmation(local,route))return local;
     }
     const target=data.device||data.camera;
     const ownDevice=localDeviceId&&(!target||target===localDeviceId);
     if(ownDevice&&operation==='terminal.capture'){
      const change=Object.fromEntries(['video','audio','sound','facing'].filter(key=>key in data).map(key=>[key,data[key]]));
      const result=await request({operation:'device.capture.set',data:change});
      if(result.error)throw Error(result.error);
      captureStatus=result;
      return {requested:true,device:localDeviceId,desired:result.capture_desired,resources:result};
     }
     if(ownDevice&&['camera.preview','camera.snapshot'].includes(operation)){
      const frame=await request({operation:'device.capture.preview'});
      if(frame.error)throw Error(frame.error);
      return {...frame,camera:localDeviceId};
     }
     if(operation==='state')await readCapture().catch(()=>{});
     const out=await exchange(route.address,operation,operation==='state'&&captureStatus?{...data,capture_status:captureStatus}:data,route.configuration);
     if(operation==='state'){
      if(data.view==='总览'||dashboardLayout===null){
       dashboardLayout=(await localHouseholdApi('state',{view:'总览'})).dashboard_layout||{};
      }
      out.dashboard_layout=dashboardLayout;
      localDeviceId=out.id;
      if(captureStatus&&!out.membership?.removed){
       out.resources={...out.resources,...captureStatus};
       out.microphone=captureStatus.microphone_active===true;
      }
      out.terminals=(out.terminals||[]).map(terminal=>terminal.id===out.id?
       {...terminal,self:true,resources:{...terminal.resources,...out.resources}}:{...terminal,self:false});
      out.connection_transport=route.kind;
     }
     if(operation==='devices')out.devices=(out.devices||[]).map(device=>{
      if(!device.terminal)return device;
      const self=device.id===localDeviceId;
      return {...device,terminal:{...device.terminal,self,
       resources:{...device.terminal.resources,...(self?captureStatus:{})}}};
     });
     if(out.remote_recording)return openRemoteRecording(route,out.remote_recording);
     return out;
    }catch(error){
     if(!error.transport||operation!=='state')throw error;
     const next=await lanRoute();
     if(next){
      setRoute(next);
      if(next.address!==route.address)return this.call(operation,data);
     }else setRoute(null);
    }
   }
   const snapshot=await localHouseholdApi(operation,data);
   if(operation==='state'&&snapshot.onboarding?.required&&!snapshot.membership?.removed&&
      (await gateway('remembered')).approved){
    if(!startupConnection)startupConnection=fallback(snapshot,true).finally(()=>{startupConnection=null});
    await startupConnection;
    if(currentRoute)return this.call(operation,data);
    if(!lanUpgrade&&lanUpgradeAt>Date.now()){
     const joined=await localHouseholdApi('state',data);
     if(!joined.onboarding?.required)return joined;
    }
    if(!snapshot.network_environment)return {...snapshot,onboarding:undefined,network_environment:{phase:'saved_connection',revision:'saved_connection'}};
   }
   if(operation==='state'&&(snapshot.network_environment||snapshot.onboarding?.required||
      (snapshot.running!==false&&!snapshot.membership?.removed&&(snapshot.peers||[]).length>0&&
       !(snapshot.peers||[]).some(peer=>peer.trusted&&peer.online!==false))))
    void fallback(snapshot).catch(()=>{});
   return snapshot;
  }
 };
 async function openRemoteRecording(route,recording){
  const chunks=[];
  let offset=0,size;
  do{
   const part=await exchange(route.address,'recordings.read.chunk',{...recording,offset},route.configuration);
   size=part.total;
   if(!Number.isSafeInteger(size)||size<1||size>64*1024*1024||part.offset!==offset)throw Error('录像大小或分块无效');
   const bytes=Uint8Array.from(atob(part.data),char=>char.charCodeAt(0));
   if(!bytes.length||offset+bytes.length>size)throw Error('录像分块无效');
   chunks.push(bytes);offset+=bytes.length;
  }while(offset<size);
  const url=URL.createObjectURL(new Blob(chunks,{type:recording.file.endsWith('.webm')?'video/webm':'video/mp4'}));
  setTimeout(()=>URL.revokeObjectURL(url),300000);
  return {url};
 }
})();
