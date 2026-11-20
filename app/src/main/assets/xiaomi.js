async function xiaomiPanel(){
 const d=drawer('米家账号与设备');
 const status=el('p'),region=el('select');
 for(const [value,label]of Object.entries({cn:'中国大陆',sg:'新加坡',de:'欧洲',us:'美国',ru:'俄罗斯',i2:'印度',tw:'中国台湾'})){const o=el('option',label);o.value=value;region.append(o)}
 let disconnectConfirm=false;
 async function update(){const r=await api('xiaomi.status');region.value=r.region;region.disabled=r.local_logged_in??r.logged_in;status.textContent=(r.logged_in?(r.via_household?'家庭米家已连接 · 授权终端：'+(r.authorization_name||r.authorization_node):r.replicated?'家庭登录已安全同步 · 本机可独立访问米家云端':'本机米家账号已连接')+' · '+r.devices+' 台设备':'尚未连接米家账号')+(r.error?' · '+r.error:'')}
 d.append(el('h2','米家'),status,el('label','米家账号使用的地区'),region,toolbar(btn('同步家庭登录',async()=>{await api('xiaomi.share');await update();scheduleRefresh()}),btn('登录米家',()=>api('xiaomi.login',{region:region.value}),'primary'),btn('同步设备',async()=>{await api('xiaomi.refresh');await update();scheduleRefresh();notify('米家设备已同步')}),btn('退出本机米家连接',async()=>{if(!disconnectConfirm){disconnectConfirm=true;notify('再次点击退出，仅断开本 App 的连接，不删除米家设备');setTimeout(()=>disconnectConfirm=false,6000);return}await api('xiaomi.logout');await update();scheduleRefresh()})),el('p','优先局域网，连接失败再尝试小米云。登录凭据通过家庭加密通道同步到已配对终端，并加密保存；同步完成后可独立访问米家云端，不依赖最初登录的手机在线。退出仅断开本机，并暂停自动导入。','muted'));
 await update();const timer=setInterval(()=>{if(!d.isConnected){clearInterval(timer);return}update().catch(()=>{})},3000);
}
