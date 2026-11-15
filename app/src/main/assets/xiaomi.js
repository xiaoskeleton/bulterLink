async function xiaomiPanel(){
 const d=drawer('米家账号与设备');
 const status=el('p'),region=el('select');
 for(const [value,label]of Object.entries({cn:'中国大陆',sg:'新加坡',de:'欧洲',us:'美国',ru:'俄罗斯',i2:'印度',tw:'中国台湾'})){const o=el('option',label);o.value=value;region.append(o)}
 let disconnectConfirm=false;
 async function update(){const r=await api('xiaomi.status');region.value=r.region;region.disabled=r.local_logged_in??r.logged_in;status.textContent=(r.logged_in?(r.via_household?'家庭米家已连接 · 授权终端：'+(r.authorization_name||r.authorization_node):r.replicated?'家庭登录已安全同步 · 本机可独立访问米家云端':'本机米家账号已连接')+' · '+r.devices+' 台设备':'尚未连接米家账号')+(r.error?' · '+r.error:'')}
 d.append(el('h2','米家'),status,el('label','米家账号使用的地区'),region,toolbar(btn('同步家庭登录',async()=>{await api('xiaomi.share');await update();scheduleRefresh()}),btn('登录米家',()=>api('xiaomi.login',{region:region.value}),'primary'),btn('同步设备',async()=>{await api('xiaomi.refresh');await update();scheduleRefresh();notify('米家设备已同步')}),btn('退出本机米家连接',async()=>{if(!disconnectConfirm){disconnectConfirm=true;notify('再次点击退出，仅断开本 App 的连接，不删除米家设备');setTimeout(()=>disconnectConfirm=false,6000);return}await api('xiaomi.logout');await update();scheduleRefresh()})),el('p','优先局域网，连接失败再尝试小米云。登录凭据通过家庭加密通道同步到已配对终端，并加密保存；同步完成后可独立访问米家云端，不依赖最初登录的手机在线。退出仅断开本机，并暂停自动导入。','muted'));
 await update();const timer=setInterval(()=>{if(!d.isConnected){clearInterval(timer);return}update().catch(()=>{})},3000);
}

async function miotDevicePanel(device){
 const dialog=modal(device.name||'设备'),d=entityDetailShell(dialog,'device',device.did||device.id,device.name),hero=el('div',undefined,'device-dialog-hero');hero.innerHTML=terminalArt((device.name||'')+' '+(device.model||''));hero.append(el('p',device.room||'未分配房间','muted'));d.append(hero);if(terminalCanTranscribe(device))d.append(btn('文字转录',()=>terminalTranscriptHistory(device.id,device.name)));const status=el('p','正在读取常用参数…','device-state-note'),controls=el('div',undefined,'device-control-grid');d.append(controls,status);
 try{const did=device.did,spec=await api('miio',{operation:'spec',did}),priority=['on','mode','fan-level','brightness','volume','mute','target-temperature','pm2.5-density','temperature','relative-humidity','filter-life-level','battery-level'],labels={on:'电源',mode:'模式','fan-level':'风速',brightness:'亮度',volume:'音量',mute:'静音','target-temperature':'设定温度','pm2.5-density':'PM2.5',temperature:'温度','relative-humidity':'湿度','filter-life-level':'滤芯余量','battery-level':'电量'},rows=[];
 for(const service of spec.services||[]){if(['screen','alarm','custom-service','filter-debug','filter-tag','indicator-light'].includes((service.type||'').split(':')[3]))continue;for(const property of service.properties||[]){const key=(property.type||'').split(':')[3];if(priority.includes(key))rows.push({service,property,key})}}
 rows.sort((a,b)=>priority.indexOf(a.key)-priority.indexOf(b.key));const seen=new Set(),selected=rows.filter(r=>{if(seen.has(r.key))return false;seen.add(r.key);return true}).slice(0,10),readable=selected.filter(r=>(r.property.access||[]).includes('read'));
 let values=new Map((device.common_fields||[]).filter(f=>f.code===0).map(f=>[f.siid+':'+f.piid,{code:0,value:f.value}]));
 async function paint(refresh){if(refresh&&readable.length){const result=await api('miio',{did,method:'get_properties',params:readable.map(r=>({did,siid:r.service.iid,piid:r.property.iid}))});values=new Map((result.result||[]).map(v=>[v.siid+':'+v.piid,v]));status.textContent='刚刚更新'}controls.replaceChildren();
 for(const r of selected){const p=r.property,label=labels[r.key],v=values.get(r.service.iid+':'+p.iid),valid=v?.code===0&&v.value!=null,writable=(p.access||[]).includes('write');const write=async value=>{const receipt=await api('miio',{did,method:'set_properties',operationId:globalThis.crypto?.randomUUID?.()||Date.now()+'-'+Math.random(),params:[{did,siid:r.service.iid,piid:p.iid,value}]});if(receipt.error)throw Error(receipt.error);for(const result of receipt.result||[])if(result.code!==0)throw Error('设备未接受设置（'+result.code+'）');values.set(r.service.iid+':'+p.iid,{code:0,value});scheduleRefresh();status.textContent='设备已受理';};
 if(!writable||!valid){controls.append(metricLine(label,valid?deviceValue({key:r.key,format:p.format,value:v.value,value_list:p['value-list'],unit:p.unit}):'暂无读数'));continue}
 if(p.format==='bool'){appendSwitch(controls,label,!!v.value,write);continue}
 const choices=p['value-list'];if(choices?.length){const row=el('div',undefined,'typed-control'),group=el('div',undefined,'enum-choices');row.append(el('span',label),group);for(const item of choices){const b=el('button',deviceValue({key:r.key,value:item.value,value_list:choices}));b.setAttribute('aria-pressed',String(v.value===item.value));b.onclick=async()=>{for(const c of group.children)c.disabled=true;try{await write(item.value);for(const c of group.children)c.setAttribute('aria-pressed',String(c===b))}catch(e){notify(e.message)}finally{for(const c of group.children)c.disabled=false}};group.append(b)}controls.append(row);continue}
 if(p['value-range'])appendRange(controls,label,v.value,p['value-range'],write,{percentage:'%',celsius:'℃'}[p.unit]||'');else controls.append(metricLine(label,deviceValue({value:v.value,unit:p.unit})))
 }
 if(!selected.length)controls.append(el('p','该设备暂未提供常用参数。','muted'));
 }
 await paint(false);await paint(true);d.append(btn('刷新状态',()=>paint(true)));if(!readable.length)status.textContent='此设备没有可读取的常用参数';
 }catch(e){status.textContent='读取失败：'+e.message;d.append(btn('重新读取',()=>{d.remove();return miotDevicePanel(device)}))}
}

