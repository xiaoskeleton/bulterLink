const $=q=>document.querySelector(q),main=$('main');let current='总览',state=null,generation=0,busy=false,lastTouch=Date.now();const glyphs=['M3 11l9-8 9 8v10H3z M9 21v-8h6v8','M5 4h14v16H5z M9 8h6 M9 12h6 M9 16h3','M3 4h18v13H9l-6 4z','M3 12h5m8 0h5 M8 5h8v14H8z M12 2v3m0 14v3','M16 21v-3a4 4 0 00-8 0v3 M12 3a4 4 0 100 8 4 4 0 000-8','M3 4h7l2 2h9v15H3z','M4 4h16v16H4z M8 8h8m-8 4h8m-8 4h4','M12 9V3m-6 9H2m16 0h4 M6 19l3-4m6 0 3 4 M12 8a4 4 0 100 8 4 4 0 000-8','M4 7h16M4 17h16 M8 4v6m8 4v6','M3 4h18v13H3z M8 22h8 M12 17v5','M3 7h12v10H3z M15 10l6-3v10l-6-3'];const pageGroups=[['总控',['总览']],['设备',['设备']],['任务',['临时关注','观察要求','监控任务','提醒']],['家庭',['人员','物品','房间','关系图谱']],['记录',['事件','对话','操作记录','错误日志']],['系统',['设置','信息流','模型','模型消耗']]];const pages=pageGroups.flatMap(g=>g[1]);const pageIcons={'总览':0,'设备':1,'对话':2,'人员':4,'物品':6,'关系图谱':7,'事件':6,'信息流':7,'组网':9,'模型':3,'设置':8,'临时关注':10,'视频理解':6,'房间':0,'操作记录':6,'错误日志':6};const pageLabels={'总览':'总控','设备':'家居设备','对话':'对话','人员':'家人','物品':'物品','提醒':'闹钟与提醒','事件':'生活事件','组网':'家庭终端','信息流':'信息流','模型':'模型资源','设置':'设置','房间':'房间管理','操作记录':'操作记录','模型消耗':'模型消耗'};function icon(path){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>'}if(typeof terminalIcon==='function'&&$('nav strong'))$('nav strong').innerHTML='<i class="assistant-mark">'+terminalIcon('cloud').replace('viewBox="0 0 26 26"','viewBox="-1.26 -2.82 26 26"')+'</i><span>小云</span>';for(const[group,items]of pageGroups){const b=document.createElement('button');b.dataset.page=items[0];b.dataset.group=group;b.title=group;b.innerHTML='<span class="nav-icon">'+(group==='系统'?terminalIcon('system'):icon(glyphs[pageIcons[items[0]]]))+'</span>';b.append(el('span',group,'nav-label'));if(group==='设备'){b.dataset.enrollmentBadge='true';const badge=el('span','','error-unread-badge mesh-request-badge');badge.hidden=true;b.append(badge)}b.setAttribute('aria-label',group);b.onclick=()=>{if(items[0]===current)return;terminalGo(items[0])};$('nav').append(b)};


let navigationTimer;function collapseNavigation(){clearTimeout(navigationTimer);$('nav').classList.remove('expanded')}function expandNavigation(){clearTimeout(navigationTimer);$('nav').classList.add('expanded');navigationTimer=setTimeout(collapseNavigation,4500)}
$('nav').addEventListener('pointerdown',expandNavigation);$('nav').addEventListener('pointerenter',expandNavigation);$('nav').addEventListener('focusin',expandNavigation);$('nav').addEventListener('pointerleave',()=>{clearTimeout(navigationTimer);navigationTimer=setTimeout(collapseNavigation,1000)});document.addEventListener('pointerdown',e=>{if(!$('nav').contains(e.target))collapseNavigation()});
function paintAssistantBrand(snapshot){
 const brand=$('nav strong span');
 if(!brand)return;
 const name=snapshot?.data?.['config/voice']?.assistantName||'小云';
 if(brand.textContent===name&&brand.hasAttribute('data-literal'))return;
 brand.dataset.literal='';brand.textContent=name;brand.title=name;
 const length=[...name].length;
 brand.style.setProperty('--assistant-name-scale',String(length<=2?1:Math.max(.55,2.7/length)));
}
function paintSyncStatus(active){const brand=$('nav strong');if(brand){brand.classList.toggle('is-syncing',!!active);brand.title=active?'家庭资料同步中，暂用本地资料':'家庭资料';brand.setAttribute('aria-label',active?'家庭资料同步中':'家庭资料')}const badge=$('#sync-badge');if(badge)badge.hidden=true}
function el(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e}function btn(text,fn,cls){const b=el('button',text,cls);b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){notify(e.message,false,'global','error')}finally{b.disabled=false}};return b}let noticeTimer,transientNotice="";const persistentNotices=new Map();function paintNotice(){const text=transientNotice||[...persistentNotices.values()].join("；");$("#warnings").textContent=text?"△ "+text:"";$("#warnings").hidden=!text;$("#warnings").title=text;document.body?.classList?.toggle('has-warning',!!text);$("#warnings").onclick=()=>{if(!text)return;const d=modal('提醒详情');d.append(el('p',text))};$("#warnings").onkeydown=e=>{if(['Enter',' '].includes(e.key))$("#warnings").onclick()}}function notify(text,persistent=false,source="global",level){if(/录像空间.*接近预算.*滚动清理/.test(text||'')){persistentNotices.delete(source);paintNotice();return}const error=level==='error'||(!level&&!/成功|已保存|已完成|已下发|已连接|已更新/.test(text||'')&&(/错误|失败|异常|失联|中断|不足|超时|无法|未授权|未配置|not found|error|fail/i.test(text||'')||persistent&&!!text));if(!error){if(persistent){persistentNotices.delete(source);paintNotice()}if(!text)return;let toast=document.querySelector('#toast-notice');if(!toast){toast=el('div',undefined,'toast-notice');toast.id='toast-notice';toast.setAttribute('role','status');toast.setAttribute('aria-live','polite');document.body.append(toast)}toast.textContent=text;toast.hidden=false;clearTimeout(toast.hideTimer);toast.hideTimer=setTimeout(()=>toast.hidden=true,4500);return}if(persistent){if(text)persistentNotices.set(source,text);else persistentNotices.delete(source);paintNotice();return}clearTimeout(noticeTimer);transientNotice=text||"";paintNotice();if(text)noticeTimer=setTimeout(()=>{transientNotice="";paintNotice()},6000)}function card(title,detail){const e=el('section',undefined,'card');e.dataset.icon=/灯/.test(title)?'light':/电视|投影/.test(title)?'tv':/净化|空气/.test(title)?'air':/温|暖/.test(title)?'climate':/猫|宠物/.test(title)?'pet':'home';e.append(el('h3',title),el('p',detail));return e}function cfg(key){return state?.data?.['config/'+key]||{}}function field(parent,label,value,type='text'){const wrap=el('label',undefined,'form-field'),l=el('span',label,'form-label'),i=el('input');i.type=type;if(type==='number')i.step='any';i.value=value??'';i.setAttribute('aria-label',label);wrap.append(l,i);parent.append(wrap);return i}function toolbar(...items){const e=el('div',undefined,'toolbar');e.append(...items);return e}function drawer(title){return modal(title)}
const nodes=[['input','音频输入',95,105],['videoInput','视频输入',95,390],['asr','语音转写',295,90],['speaker','声纹 · 多人',295,240],['video','视觉理解',295,400],['task','任务处理',625,175],['tts','语音合成',960,90],['archive','记忆归档',515,440],['compression','对话压缩',735,440],['wiki','家庭数据库',960,440],['device','家电 API',960,240]];
function available(cap){return state.resources?.[cap]||state.peers?.some(p=>p.trusted&&p.resources?.[cap])}function flow(main=$('main')){const shell=el('div',undefined,'flow-shell');const names={input:(flowInputDevices(state,'audio').length)+' 台输入设备',videoInput:(flowInputDevices(state,'video').length)+' 台输入设备',video:available('vision')?'云视觉 · 可用':'待配置视觉 API',asr:available('asr')?(state.resources.asr_model?.includes('paraformer')?'Paraformer · 本地':'SenseVoice · 本地'):state.resources.model_stage||'未加载',speaker:available('diarization')?'ERes2NetV2 / Pyannote':'未加载',task:available('agent')?state.resources.agent_model||'云模型':'待配置密钥',tts:available('tts')?(state.resources.tts_model?.includes('mimo')?'MiMo · 云端':state.resources.tts_model?.includes('cosy')?'CosyVoice 3 · 本地':state.resources.tts_model?.includes('qwen')?'Qwen3-TTS · 本地':state.resources.tts_model?.includes('kokoro')?'Kokoro · 本地':'家庭语音 · 可用'):'尚未选择模型',compression:(state.resources.agent_model||'快速模型')+' · 后台',archive:householdAgentLabel(state,'archive'),wiki_merge:'快速模型 · 按需合并',wiki:'实体资料与事件 · 全网同步',device:available('home')||available('miio')?'HA / miIO 可用':'等待接入'};for(const stage of ['video','task','archive','wiki_merge','compression','asr','tts']){const label=modelStageLabel(state,stage);if(label)names[stage]=label}let markup='<svg viewBox="0 0 1080 690" role="img" aria-label="模型与家庭信息流"><defs><radialGradient id="glow"><stop stop-color="#23565a"/><stop offset="1" stop-color="#10202a"/></radialGradient></defs>';for(const[a,b]of[['videoInput','video'],['video','task'],['video','archive'],['input','asr'],['input','speaker'],['asr','task'],['speaker','task'],['task','device'],['task','tts'],['task','wiki'],['task','archive'],['archive','wiki'],['task','compression'],['compression','wiki']]){const A=nodes.find(n=>n[0]===a),B=nodes.find(n=>n[0]===b);markup+='<path class="flow-path" d="M'+A[2]+' '+A[3]+' C'+((A[2]+B[2])/2)+' '+A[3]+','+((A[2]+B[2])/2)+' '+B[3]+','+B[2]+' '+B[3]+'"/>'}for(const[id,name,x,y]of nodes)markup+='<g class="flow-node'+(flowNodeHealth(state,id).error?' is-error':'')+'" data-node="'+id+'" transform="translate('+x+' '+y+')"><circle r="43" fill="url(#glow)" stroke="#60cdbb88"/>'+flowQuotaSVG(state,id)+'<circle r="35" fill="none" stroke="#81efdf15"/><g class="flow-glyph" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" transform="translate(-15 -15) scale(1.15)">'+terminalIcon(({input:'mic',videoInput:'camera',video:'camera',asr:'levels',speaker:'person',task:'steps',tts:'audio',archive:'book',wiki_merge:'merge',compression:'levels',wiki:'book',device:'home'})[id]).replace(/^<svg[^>]*>/,'').replace(/<\/svg>$/,'')+'</g><text text-anchor="middle" y="65" fill="#e6eff3" font-size="15">'+name+'</text><text text-anchor="middle" y="85" fill="#809fa8" font-size="11">'+String(flowNodeHealth(state,id).error?'异常 · 点击查看':names[id]).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</text></g>';shell.innerHTML=markup+'</svg>';shell.querySelectorAll('[data-node]').forEach(n=>{n.setAttribute('role','button');n.setAttribute('tabindex','0');n.setAttribute('aria-label',nodes.find(v=>v[0]===n.dataset.node)?.[1]+'，配置模型与参数');n.onclick=()=>nodeSettings(n.dataset.node);n.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();n.onclick()}}});const tools=el('div',undefined,'flow-view-tools'),svg=shell.querySelector('svg');svg.setAttribute('role','group');let zoom=1;function scale(change){zoom=Math.max(1,Math.min(2.5,change));const w=1080/zoom,h=690/zoom;svg.setAttribute('viewBox',[(1080-w)/2,(690-h)/2,w,h].join(' '));reset.textContent=zoom===1?'全图':Math.round(zoom*100)+'%'}const minus=btn('−',()=>scale(zoom-.25)),reset=btn('全图',()=>scale(1)),plus=btn('+',()=>scale(zoom+.25));minus.setAttribute('aria-label','缩小信息流');plus.setAttribute('aria-label','放大信息流');reset.setAttribute('aria-label','重置信息流缩放');tools.append(minus,reset,plus);shell.prepend(tools);main.append(shell)}
function nodeSettings(id){const d=drawer(nodes.find(n=>n[0]===id)?.[1]||id);if(id==='task'){const flag=el('div');appendSwitch(flag,'允许接入的 Agent 改造端侧网页',cfg('pipeline').allowWebDevelopment===true,enabled=>api('configure',{key:'pipeline',patch:true,value:{allowWebDevelopment:enabled}}));d.append(flag)}if(['asr','video','task','tts','archive','compression','wiki_merge'].includes(id))modelRouteEditor(d,id==='wiki_merge'?'compression':id);modelLimitEditor(d,id);const health=flowNodeHealth(state,id);if(health.error)d.append(el('p','△ '+health.detail,'node-error-detail'));if(id==='input'||id==='videoInput'){for(const n of flowInputDevices(state,id==='input'?'audio':'video'))d.append(card(n.room||n.name||'本机',(n.external?'外部来源 · ':'家庭终端 · ')+(n.online===false?'离线或已暂停':'已接入')));d.append(btn('管理音视频来源',inputSourcesPanel));d.append(btn('授权当前设备摄像头',()=>window.DevicePermissions?.request('camera')),btn(state.microphone?'暂停助手转写（录像仍保留声音）':'开始持续收音',()=>api(state.microphone?'microphone.stop':'microphone.start').catch(e=>{DevicePermissions.request('microphone');throw e})));return}if(id==='asr'||id==='speaker'){const c=cfg('voice');d.append(el('p',state.microphone?'正在持续聆听 · 叫“'+(c.wakeKeyword||assistantName())+'”唤醒':'当前未开启日常聆听'),btn(state.microphone?'暂停助手转写':'开启日常聆听',async()=>{await api(state.microphone?'microphone.stop':'microphone.start');d.remove();render()}));const max=field(d,'切片上限 / 秒',c.maxSeconds||10,'number'),quiet=field(d,'静音断句 / 秒',c.silenceSeconds||1,'number'),keyword=field(d,'唤醒关键词',c.wakeKeyword||assistantName()),follow=field(d,'同人连续对话窗口 / 秒',c.continuationSeconds??10,'number'),similarity=field(d,'续聊声纹相似度（独立于姓名确认）',c.continuationSimilarity??.55,'number'),identity=field(d,'全局身份匹配阈值',c.speakerMatchThreshold??.60,'number');identity.min='.5';identity.max='.9';identity.step='.01';const echo=el('select');for(const [v,label]of [['system','系统回声消除（AEC）'],['off','关闭声学回声消除']]){const o=el('option',label);o.value=v;echo.append(o)}echo.value=c.echoCancellation||'system';d.append(el('label','回声处理'),echo,el('p','系统 AEC 在采音阶段抑制扬声器回声；是否提供取决于终端硬件。更改后重新开启麦克风生效。','muted'));const cue=el('select');for(const[v,l]of [['true','开启识别提示音'],['false','关闭识别提示音']]){const o=el('option',l);o.value=v;cue.append(o)}cue.value=String(c.cueEnabled!==false);d.append(el('label','识别提示'),cue);const vad=el('select');for(const[v,l]of[['silero','Silero · 语音检测'],['rms','RMS · 声能门限']]){const o=el('option',l);o.value=v;vad.append(o)}vad.value=c.vadEngine||'silero';d.append(el('label','断句检测'),vad);d.append(btn('保存并同步',()=>api('configure',{key:'voice',value:{...c,cueEnabled:cue.value==='true',vadEngine:vad.value,maxSeconds:+max.value,silenceSeconds:+quiet.value,wakeKeyword:keyword.value,continuationSeconds:+follow.value,continuationSimilarity:+similarity.value,speakerMatchThreshold:+identity.value,echoCancellation:echo.value}}),'primary'),el('p','SenseVoice 离线分段转写；声纹分辨与多人分段独立运行。重叠且无法归属的语音只记录，不自动操作。','muted'),btn('加载端侧模型',()=>api('speech.load')));return}if(id==='tts'){ttsPanel(d);return}if(id==='video'){d.classList.add('video-config');const c=cfg('video'),clip=field(d,'变化片段最长 / 秒',c.clipSeconds??4,'number'),settle=field(d,'静止断片 / 秒',c.settleSeconds??1,'number'),threshold=field(d,'变化面积阈值 / %',(c.changeThreshold??.02)*100,'number'),storage=field(d,'录像空间上限 / GB',c.storageGB??10,'number'),days=field(d,'录像保留天数',c.retentionDays??7,'number');const audioMode=el('select');for(const[v,l]of[['true','按模型能力提供同步音轨'],['false','仅分析画面']]){const o=el('option',l);o.value=v;audioMode.append(o)}audioMode.value=String(c.audioAnalysis!==false);d.append(el('label','声音分析'),audioMode);const enabled=el('select');for(const[v,l]of[['false','暂停录像和自动分析'],['true','连续录像，本地筛选后分析']]){const o=el('option',l);o.value=v;enabled.append(o)}enabled.value=String(!!c.enabled);d.append(el('label','视频监控'),enabled,btn('保存感知设置',async()=>{if(!(+clip.value>=.333&&+clip.value<=4&&+settle.value>=.333&&+settle.value<=4&&+threshold.value>=.1&&+threshold.value<=100))throw Error('请填写有效的片段时长及变化面积阈值');await api('configure',{key:'video',patch:true,value:{audioAnalysis:audioMode.value==='true',enabled:enabled.value==='true',clipSeconds:+clip.value,settleSeconds:+settle.value,changeThreshold:+threshold.value/100,storageGB:+storage.value,retentionDays:+days.value}});notify('感知设置已保存')},'primary'),el('p','每秒本地检查约3帧；像素亮度差超过25才计入变化面积。达到阈值才开始收集，不定时发送静止画面。支持视频的模型收到原始视频片段；否则按能力接收图片与声音。','muted'),btn('打开终端详情配置',()=>{d.remove();openHouseholdTerminals()}));return}if(id==='archive'){const n=field(d,'归档间隔 / 分钟',cfg('archive').intervalMinutes||120,'number');d.append(el('p','02:00–08:00 暂停。原始记录永久保留，归档成功写入后才推进游标。'),btn('保存',()=>api('configure',{key:'archive',value:{intervalMinutes:+n.value}})),btn('立即归档',()=>archive()));return}if(id==='wiki_merge'){d.append(el('p','仅合并冲突的目标资料；最多三轮，成功写入一次即结束。共用对话压缩的快速模型优先级，另有每天16次上限。'));return}if(id==='wiki'){d.append(el('p','家人、物品、房间和设备的资料在各自的「详细档案」里查看。'));return}if(id==='device'){d.append(el('p','由具备接入授权的终端直接执行 Home Assistant 或米家设备操作。'),btn('接入设置',()=>{d.remove();current='设置';render()}));return}d.append(el('p','任务处理可按需查文件、联网、看摄像头、读取和播放媒体，以及执行家电工具。'),btn('配置云模型',()=>{d.remove();current='设置';render()}))}
function householdNetworkDialog(network){
 const existing=$('#household-network-dialog');
 if(!network||network.phase==='ready'){
  if(existing){existing.remove();lastTouch=Date.now()}
  document.body.classList.remove('household-network-paused');
  return false;
 }
 document.body.classList.add('household-network-paused');
 if(existing?.dataset.revision===String(network.revision))return true;
 existing?.remove();
 const dialog=el('dialog',undefined,'household-network-dialog');
 dialog.id='household-network-dialog';
 dialog.dataset.revision=String(network.revision);
 dialog.setAttribute('aria-labelledby','household-network-title');
 dialog.addEventListener('cancel',event=>event.preventDefault());
 if(network.phase==='saved_connection'){
  const title=el('h2','家庭连接暂未恢复');title.id='household-network-title';
  const actions=el('div',undefined,'household-network-actions');
  actions.append(btn('重新连接',()=>window.householdConnection.retry(),'primary'),btn('互联网接入',()=>{
   const panel=el('section');
   dialog.replaceChildren(panel);
   showInternetAccess(panel,()=>{dialog.remove();render({force:true})});
  }));
  dialog.append(title,el('p','已保存家庭连接。检查当前网络后，可以重新连接。'),actions);
  document.body.append(dialog);dialog.showModal();
  return true;
 }
 const checking=network.phase==='checking',repair=network.phase==='repair';
 const title=el('h2',checking?'正在检查家庭网络':repair?'等待原网络恢复':'家庭网络发生变化');
 title.id='household-network-title';
 dialog.append(title,el('p',checking?'正在核对这个终端的局域网连接。':repair?
  (network.approved?'请恢复原来的 Wi‑Fi 或有线连接。恢复后，此终端会自动继续运行。':'请恢复 Wi‑Fi 或有线连接。IPv4 恢复后，请确认要使用的网络。'):
  '此终端的家庭服务已暂停。请确认是主动换网，还是网络连接异常。'));
 if(!checking){
  const details=el('dl');
  const name=value=>value?[value.ssid,value.subnet,'网关 '+(value.gateway||'暂未获取'),({wifi:'Wi-Fi',ethernet:'有线',lan:'局域网'})[value.transport]||value.transport].filter(Boolean).join(' · '):'未检测到可用的局域网 IPv4';
  for(const [label,value] of [['原家庭网络',network.approved],['当前网络',network.current]]){
   details.append(el('dt',label),el('dd',label==='原家庭网络'&&!value?'尚无已记录的网络':name(value)));
  }
  dialog.append(details);
  const confirm=async decision=>{
   try{await api('network.environment.confirm',{decision,revision:network.revision});await render({force:true})}
   catch(e){const feedback=dialog.querySelector('[role=alert]');if(feedback)feedback.textContent=e.message;else await render({force:true})}
  };
  const actions=el('div',undefined,'household-network-actions');
  actions.append(btn(repair?'等待修复':'网络异常，等待修复',()=>confirm('repair')));
  actions.append(btn('互联网接入',()=>{
   const current=[...dialog.children];
   const panel=el('section');
   for(const item of current)item.hidden=true;
   dialog.append(panel);
   showInternetAccess(panel,()=>{
    panel.remove();
    for(const item of current)item.hidden=false;
   });
  }));
  const change=btn('确认切换网络',()=>confirm('change'),'primary');
  change.disabled=!network.current;
  actions.append(change);
  const feedback=el('p',network.current?'':'当前连接无法组网，请检查路由器是否给这台终端分配了 IPv4 地址。');
  feedback.setAttribute('role','alert');
  dialog.append(actions,feedback);
 }
 document.body.append(dialog);
 if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');
 return true;
}
async function render(options={}){const token=++generation;const root=$('main');const main=el('div');const keepsVideoCards=['总览','设备'].includes(current)&&['总览','设备'].includes(root.dataset.page);document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',pageGroups.find(g=>g[1].includes(current))?.[0]===b.dataset.group));try{const s=options.snapshot||await api('state',{view:current});if(token!==generation)return;state=s;document.body.classList.toggle('handheld-terminal',isHandheldTerminal(s));const inSetup=!!s.onboarding?.required||s.onboarding?.step==='room';if(inSetup&&!document.body.classList.contains('household-onboarding-active')){persistentNotices.clear();transientNotice='';paintNotice();$('#standby').hidden=true}document.body.classList.toggle('household-onboarding-active',inSetup);if(inSetup&&window.interfaceLanguage.needsChoice()){if(!root.querySelector('.setup-language-step')){interfaceLanguageScreen(main);root.replaceChildren(main)}root.dataset.page='家庭引导';return}if(householdNetworkDialog(s.network_environment))return;initializeHouseholdRegion(s);paintJoinBadges(s);if(s.membership?.removed){removedHouseholdPage(main,s);return}document.body.classList.remove('household-removed');paintAssistantBrand(s);if(typeof syncHomePalette==='function')syncHomePalette(s);paintSyncStatus(s.syncing);if(s.voice){dialogueStage(!!s.voice.processing);listeningDeadline=Number(s.voice.listening_until)||0;if(document.body)document.body.dataset.voice=s.voice.processing?'thinking':listeningDeadline>Date.now()?'listening':'idle'}const h=el('header');h.append(el('span',(s.room||'家庭空间')+' / '+current,'brand'),btn('待机',()=>standby()),btn(s.running===false?'启动管家':'停止服务',async()=>{await api(s.running===false?'system.start':'system.stop');await sleep(700);render()}));main.append(h);const group=pageGroups.find(g=>g[1].includes(current));if(group&&group[1].length>1){const tabs=el('div',undefined,'section-tabs');for(const p of group[1]){
 const tab=btn(p==='设备'?'家居设备':pageLabels[p]||p,()=>terminalGo(p),p===current?'selected':'');
 if(p==='错误日志'){
  tab.dataset.errorLogTab='true';
  const badge=el('span','','error-unread-badge');
  badge.hidden=true;tab.append(badge);
 }
 tabs.append(tab);
}main.append(tabs)}if(s.running===false){main.append(card('管家已停止','语音、视频、模型与组网资源已释放。'),btn('启动管家',async()=>{await api('system.start');await sleep(700);render()},'primary'));return}
if(!s.onboarding?.required&&s.onboarding?.step!=='room'&&!options.preserve&&!keepsVideoCards&&!(current==='设备'&&cachedDeviceInventory(s))&&(s.desktop||root.dataset.page&&root.dataset.page!==current)){const loading=el('div','正在读取…','page-loading');main.append(loading);root.replaceChildren(main);loading.remove()}
if(s.onboarding?.required){if(root.querySelector('.household-welcome')&&!options.force){main.dataset.keepExisting='true';return};householdWelcome(main,s);root.replaceChildren(main);root.dataset.page='家庭引导';return}if(['models','home'].includes(s.onboarding?.step)){if(root.querySelector('.new-household-step')&&!options.force){main.dataset.keepExisting='true';return};await (s.onboarding.step==='models'?householdModelSetup:householdDeviceSetup)(main,s);root.replaceChildren(main);root.dataset.page='家庭引导';return}if(s.onboarding?.step==='room'){if(root.querySelector('.welcome-room-step')&&!root.querySelector('.welcome-room-step').dataset.waiting&&!options.force){main.dataset.keepExisting='true';return};await householdSetupGuide(main,s);root.replaceChildren(main);root.dataset.page='家庭引导';return}
if(current==='总览'){await customerOverview(main,s,options.devices)}
else if(current==='提醒')await schedulePage(main,s);
else if(current==='信息流')flow(main);
else if(current==='设备')await devicesPage(main,s,options.devices);
else if(current==='房间')await roomsPage(main,s);
else if(current==='操作记录')await operationsPage(main);
else if(current==='错误日志')await errorLogPage(main,s);
else if(current==='对话')conversationPage(main,s);
else if(current==='人员')await familyPage(main,s);
else if(current==='物品')await householdObjectsPage(main,s);
else if(current==='模型消耗')await usagePage(main,s);

else if(current==='关系图谱')await entityRelationPanel(main);
else if(current==='事件')await lifeEventsPage(main,options.timeline);
else if(['视频理解','临时关注','观察要求','监控任务'].includes(current))monitorWorkspace(main,s,current);
else if(current==='模型'){await modelResourcesPage(main,s)}
else if(current==='设置')settingsPage(main,s);
}catch(e){if(token===generation)main.append(card('暂未就绪',e.message))}finally{if(token===generation&&!(options.preserve&&(homeDashboardDragBusy||current==='总览'&&pageRefreshHeld()))&&!main.dataset.keepExisting){const preserved=options.preserve?capturePageScroll(root):[];const enteringErrors=current==='错误日志'&&root.dataset.page!==current;if(keepsVideoCards||options.preserve&&root.dataset.page===current)preserveTerminalPreview(root,main);root.dataset.page=current;root.replaceChildren(...main.childNodes);mountErrorUnread(enteringErrors);paintJoinBadges(state);if(options.preserve)restorePageScroll(root,preserved);if(main.dataset.devicesSignature!==undefined)lastDevicesSignature=main.dataset.devicesSignature;lastSnapshotSignature=viewSignature(state)}}}

async function ttsPanel(d){try{if(cfg('pipeline').stages?.tts?.some(r=>r.kind==='cloud')){const c=cfg('tts'),voice=el('select');for(const[v,label]of[['longanlingxin_v3.1','灵心 · 自然温柔'],['longanfengyue_v3.1','风月 · 轻柔舒缓']]){const o=el('option',label);o.value=v;voice.append(o)}voice.value=c.qwenVoice||'longanlingxin_v3.1';const speed=field(d,'播报速度',c.speed||1.6,'range');speed.min='.5';speed.max='2';speed.step='.05';const value=el('span',speed.value+'倍','muted');speed.oninput=()=>value.textContent=speed.value+'倍';d.append(el('label','千问音色'),voice,value,el('p','“好的”“稍等，我来查查”“稍等，我思考一下”首次合成后固定复用。更换模型或音色后重新生成。','muted'),btn('保存音色与语速',async()=>{await api('configure',{key:'tts',patch:true,value:{qwenVoice:voice.value,speed:+speed.value}});notify('音色与语速已保存')},'primary'),btn('试听当前声音',()=>api('speak',{text:'好的。'})));return}
 const r=await api('models.list'),packs=r.packs.filter(p=>p.kind.startsWith('tts-'));
 if(!packs.length){d.append(el('p','尚无可用的本地语音模型。模型包推送完成后会自动显示。'));return}
 const selected=el('select'),voice=el('select');for(const p of packs){const o=el('option',p.label);o.value=p.id;selected.append(o)}
 selected.value=packs.some(p=>p.id===r.active_tts)?r.active_tts:packs[0].id;
 const backend=el('select');for(const [v,l] of [['cpu','CPU · 兼容模式'],['opencl','GPU / OpenCL · 试验']]){const o=el('option',l);o.value=v;backend.append(o)}backend.value=r.flow_backend||'cpu';const note=el('p','','muted'),status=el('p',state.resources?.tts_status||'未加载'),text=el('textarea');text.value='你好，我是'+assistantName()+'。你可以慢慢说，我在听。有需要的时候，随时叫我。';
 function choices(){voice.replaceChildren();const p=packs.find(p=>p.id===selected.value);backend.disabled=p.kind!=='tts-cosy-mnn';for(const v of p.voices||[]){const o=el('option',v.label);o.value=v.id;voice.append(o)}const v=String(cfg('tts').speaker??0);if([...voice.options].some(o=>o.value===v))voice.value=v;note.textContent=p.kind==='tts-cloud'?'MiMo 云端合成 · 只发送回复文字':p.kind==='tts-cosy-mnn'?'手机本地 · CosyVoice 3 蒸馏版':p.kind==='tts-qwen-gguf'?'手机本地 · Qwen3-TTS 0.6B Q8 · CPU':'手机本地 · Kokoro';}
 selected.onchange=choices;choices();
 async function apply(){status.textContent='正在加载模型…';await api('models.activate',{id:selected.value,voice:+voice.value,flowBackend:backend.value});status.textContent='已选用 '+packs.find(p=>p.id===selected.value).label}
 const audition=el('button','播放试听');audition.onclick=async()=>{if(audition.disabled)return;audition.disabled=true;try{await apply();const job=await api('speech.audition',{text:text.value});status.textContent='开始合成 · '+job.id}catch(e){status.textContent=e.message;notify(e.message,false,'global','error');audition.disabled=false}};d.append(el('label','语音模型'),selected,el('label','音色'),voice,note,el('label','CosyVoice 合成后端'),backend,el('label','语速（倍速，保持音高）'),(()=>{const input=el('input');input.type='range';input.min='.8';input.max='1.8';input.step='.05';input.value=cfg('tts').speed||1.4;const value=el('p',Number(input.value).toFixed(2)+' 倍');input.oninput=()=>value.textContent=Number(input.value).toFixed(2)+' 倍';input.onchange=async()=>{await api('configure',{key:'tts',value:{...cfg('tts'),speed:+input.value}});state.data['config/tts']={...cfg('tts'),speed:+input.value};notify('语速已保存')};const wrap=el('div');wrap.append(input,value);return wrap})(),btn('应用模型与音色',apply,'primary'),el('label','试听文案'),text,audition,btn('停止并释放语音模型',async()=>{await api('speech.unload');status.textContent='已停止，内存已释放'}),status);
 const timer=setInterval(async()=>{if(!d.isConnected){clearInterval(timer);return}try{const j=await api('speech.jobs');if(['完成','异常','已停止'].includes(j.status))audition.disabled=false;if(j.id)status.textContent=j.status+(j.generation_ms?' · 生成 '+(j.generation_ms/1000).toFixed(1)+' 秒':'')+(j.error?' · '+j.error:'')}catch{}},1500);
 }catch(e){d.append(el('p',e.message))}}
function standby(){const mode=standbyEffectiveMode();if(mode==='none')return;const d=$('#standby');d.className=mode==='scenery'?'scenery':'';d.replaceChildren();if(mode==='eyes'){const eyes=el('div',undefined,'eyes');eyes.append(el('div',undefined,'eye'),el('div',undefined,'eye'));d.append(eyes)}d.hidden=false;d.onclick=()=>{d.hidden=true;lastTouch=Date.now()}}

let refreshBusy=false,refreshTimer,lastSnapshotSignature='',lastDevicesSignature='';
function viewSignature(s){if(s?.network_environment)return "network:"+s.network_environment.revision;if(!s)return '';if(current==='总览')return homeDashboardSnapshotSignature(s);if(current==='设备')return JSON.stringify([s.id,s.running,s.room_id,s.cluster?.leader,s.pairing_requests,s.data?.['config/device_cards'],s.data?.['config/appearance'],s.data?.['config/inputs'],(s.terminals||[]).map(homeDashboardTerminalState),(s.internet_terminals||[]).map(homeDashboardTerminalState)]);if(['操作记录','物品','事件'].includes(current))return JSON.stringify({page:current,running:s.running});const roster=undefined;if(window.desktopViewSignature)return JSON.stringify([window.desktopViewSignature(s,current),roster]);return JSON.stringify({roster,page:current,running:s.running,room:s.room,resources:s.resources,terminals:s.terminals?.map(t=>({id:t.id,online:t.online,trusted:t.trusted,resources:t.resources})),cluster:s.cluster,count:['总览','事件','人员','房间','操作记录','设备','对话','Wiki','提醒'].includes(current)?s.operationCount:undefined,peers:(s.peers||[]).map(p=>({id:p.id,name:p.name,trusted:p.trusted,resources:p.resources})).sort((a,b)=>(a.id||a.name||'').localeCompare(b.id||b.name||''))})}
let lifeTimelineRefreshTimer;
function scheduleLifeTimelineRefresh(){clearTimeout(lifeTimelineRefreshTimer);lifeTimelineRefreshTimer=setTimeout(()=>{if(current==='事件')window.refreshLifeTimeline?.()},350)}
function scheduleRefresh(){clearTimeout(refreshTimer);refreshTimer=setTimeout(refresh,250)}
async function refresh(){
 if(pageRefreshHeld())return;
 if(!document.hidden&&(current==='信息流'||document.querySelector('.model-limit-editor'))){
  await refreshModelQuota();if(document.querySelector('.model-limit-editor'))return;
 }
 if(refreshBusy||document.hidden||!['总览','设备','房间','操作记录','设置','人员','信息流','模型','模型消耗','对话','提醒'].includes(current)||
  document.activeElement.matches('input,textarea,select')||document.querySelector('.drawer,.modal-layer')||
  (current==='对话'&&document.querySelector('main details[open]')))return;
 refreshBusy=true;
 try{
  if(current==='模型消耗'){await window.refreshUsageCharts?.();return}
  const page=current,s=await api('state',{view:page});
  if(current!==page||page==='总览'&&pageRefreshHeld())return;
  paintJoinBadges(s);if(page==='设备')paintJoinRequests(s);
  if(current==='对话'&&document.querySelector('main details[open]')){state=s;return}
  if(current==='操作记录')window.refreshOperationTable?.();
  let devices,deviceChanged=false;
  if(['设备','总览'].includes(page)&&s.running!==false){
   devices=page==='总览'&&s.desktop?await readDashboardInventory(s):await api('devices');
   if(current!==page||page==='总览'&&pageRefreshHeld())return;
   const inventory=page==='总览'?devices:{devices:(devices.devices||[]).filter(device=>device.source!=='mesh-terminal')};
   const signature=homeDashboardDevicesSignature(inventory);
   deviceChanged=signature!==lastDevicesSignature;
   if(page!=='总览')lastDevicesSignature=signature;
  }
  paintSyncStatus(s.syncing);
  paintAssistantBrand(s);
  syncHomePalette(s);
  refreshTerminalCaptureViews(s);
  refreshTerminalAttentionViews(s);
  if(viewSignature(s)!==lastSnapshotSignature||deviceChanged)await render({snapshot:s,devices,preserve:true});
  else{
   state=s;
   const clock=page==='总览'&&$('main .terminal-clock');
   if(clock){
    const time=new Date().toLocaleTimeString(window.interfaceLanguage.language(),{hour:'2-digit',minute:'2-digit',hour12:false});
    if(clock.textContent!==time)clock.textContent=time;
   }
  }
 }catch(e){notify(e.message,false,'global','error')}finally{refreshBusy=false}
}
document.addEventListener('pointerdown',()=>lastTouch=Date.now());let subtitleTimer,listeningDeadline=0,dialogueThinking=false,subtitleUntil=0,assistantTurnSpoken=false,subtitlePlaybackJob=null;
function subtitle(kind,text,ttl=6500){clearTimeout(subtitleTimer);const node=$('#subtitle');if(kind==='thinking'&&(subtitlePlaybackJob!==null||assistantTurnSpoken))return;node.dataset.kind=kind;
 if(Array.isArray(text))node.replaceChildren(...text.map(line=>el('div',line,'subtitle-line')));
 else node.textContent=text;
 node.hidden=false;subtitleUntil=kind==='thinking'?0:Date.now()+ttl;if(kind!=='thinking'){const expire=()=>{if(node.dataset.kind==='assistant'&&(subtitlePlaybackJob!==null||dialogueThinking&&assistantTurnSpoken)){subtitleTimer=setTimeout(expire,250);return}subtitleUntil=0;if(dialogueThinking&&!assistantTurnSpoken)subtitle('thinking',assistantName()+(window.interfaceLanguage.language()==='en'?' is thinking…':'思考中'));else node.hidden=true};subtitleTimer=setTimeout(expire,ttl)}}
function dialogueStage(processing){dialogueThinking=!!processing;const node=$('#subtitle');if(dialogueThinking){if(!assistantTurnSpoken&&subtitlePlaybackJob===null&&(node.hidden||node.dataset.kind==='thinking'||subtitleUntil<=Date.now()))subtitle('thinking',assistantName()+(window.interfaceLanguage.language()==='en'?' is thinking…':'思考中'))}else if(node.dataset.kind==='thinking')node.hidden=true}
function showPresentationPreview(event){
 if(!event?.id||!event?.image||event.expires<=Date.now())return;
 const existing=[...document.querySelectorAll('[data-presentation-review]')].find(dialog=>dialog.dataset.presentationReview===event.id);if(existing)return;
 const dialog=modal('确认网页改造',{stack:true});dialog.dataset.presentationReview=event.id;
 const image=el('img');image.alt='目标终端的实际网页预览';image.src='data:image/png;base64,'+event.image;
 image.style.cssText='display:block;max-width:100%;max-height:52dvh;object-fit:contain;margin:0 auto';
 const status=el('p',event.description+' · '+event.version,'muted');
 const decide=async approved=>{
  status.textContent=approved?'正在校验并应用网页包…':'正在取消…';
  await api('presentation.development.decide',{id:event.id,hash:event.hash,approved});
  dialog.remove();
  if(approved)location.reload();
 };
 const submit=btn('提交到本机',()=>decide(true),'primary');submit.disabled=true;
 image.onload=()=>{submit.disabled=false};image.onerror=()=>{status.textContent='截图加载失败，请重新获取预览。'};
 dialog.append(status,image,toolbar(btn('取消改造',()=>decide(false)),submit));
}
window.homeEvent=event=>{if(event.type==='attention_notification'){showAttentionNotification(event);return}if(event.type==='terminal_capture_changed'){updateTerminalCapture(event.device,event.desired,event.resources);return}if(event.type==='presentation_applied'){if(!window.PresentationHost?.nativeReload)location.reload();return}if(event.type==='presentation_preview'){showPresentationPreview(event);return}if(event.type==='network_environment'){render({force:true});return}if(event.type==='text_conversation_progress'){updateTextConversationProgress(event);return}if(event.type==='task_media'){openTaskMedia(event).catch(e=>notify(e.message));return}if(event.type==='reminder'){showScheduledReminder(event);return}if(event.type==='membership_removed'){current='总览';render({force:true});return}if(event.type==='system_stopped'){assistantTurnSpoken=false;subtitlePlaybackJob=null;dialogueStage(false);persistentNotices.clear();transientNotice='';paintNotice();listeningDeadline=0;$('#subtitle').hidden=true;$('#standby').hidden=true;if(typeof memberPortraits!=='undefined')memberPortraits.clear();if(document.body)document.body.dataset.voice='idle'}if(event.type==='sync')paintSyncStatus(event.active);if(event.type==='voice_stage'&&(!event.reason||event.reason==='user_dialogue'))dialogueStage(event.stage==='thinking');if(event.type==='speech_playback'){if(event.active)subtitlePlaybackJob=String(event.job_id);else if(subtitlePlaybackJob===String(event.job_id))subtitlePlaybackJob=null}if(event.type==='caption'){$('#standby').hidden=true;const name=['陌生人','暂无法确认','未知用户'].includes(event.speaker)?'未知用户':event.speaker||'未知用户',kind=name===assistantName()?'assistant':'user';if(kind==='assistant')assistantTurnSpoken=true;else assistantTurnSpoken=false;subtitle(kind,name==='多人对话'?String(event.text||'').split('\n').filter(Boolean):window.interfaceLanguage.translate(name)+'：'+event.text,event.duration_ms||6500);lastTouch=Date.now()}if(event.type==='listening')listeningDeadline=Number(event.until)||0;if(event.type==='alert'&&!document.body.classList.contains('household-onboarding-active'))notify(event.text,!!event.persistent,event.source||'global',event.level);if(event.type==='device_state_changed'){if(current!=='总览')lastDevicesSignature='';scheduleRefresh()}if(event.type==='device_inventory_refreshed'&&current==='总览')scheduleRefresh();if(event.type==='changed'){if(current==='事件'&&(['life_activity','life_journey'].includes(event.record_kind)||event.key?.startsWith('events/household-lifecycle/')))scheduleLifeTimelineRefresh();if(/^scene\/object-(merge|hidden)\//.test(event.key||''))window.dispatchEvent(new Event('object-catalog-changed'));if((event.key||'').endsWith('/replica')){if(typeof memberPortraits!=='undefined')memberPortraits.clear();lastSnapshotSignature=''}scheduleRefresh();if((event.key||'').startsWith('wiki/'))window.refreshWikiReader?.()}};setInterval(()=>{$('#listening').hidden=listeningDeadline<=Date.now();const seconds=standbyLocalSettings().seconds??120;if(!document.body.classList.contains('household-onboarding-active')&&seconds>0&&Date.now()-lastTouch>seconds*1000&&!document.querySelector('.drawer,.modal-layer')&&current!=='对话')standby()},500);setInterval(refresh,5000);setInterval(()=>{if(current==='事件')window.refreshLifeTimeline?.()},20000);render();

function watchMediaLoading(host,media){
 host.setAttribute('data-media-loading','');
 const done=()=>host.removeAttribute('data-media-loading');
 media.addEventListener(media.tagName==='IMG'?'load':'loadeddata',()=>{
  media.removeAttribute('data-media-failed');done();
 });
 media.addEventListener('error',()=>{media.setAttribute('data-media-failed','');done()});
}

async function openTaskMedia(event){
 const panel=drawer(event.title||({image:'现场截图',video:'事件录像',audio:'原声录音'})[event.kind]||'媒体');
 panel.classList.add('task-media-panel');
 const status=el('div',undefined,'task-media-loading muted');
 status.setAttribute('aria-label','正在读取媒体…');status.setAttribute('data-media-loading','');
 panel.append(status);
 try{
  const media=await api('task.media.open',{media_id:event.media_id});
  if(!panel.isConnected)return;
  const bytes=Uint8Array.from(atob(media.data),c=>c.charCodeAt(0));
  const url=URL.createObjectURL(new Blob([bytes],{type:media.mime}));
  let closeTimer;
  const closeLater=()=>{
   clearTimeout(closeTimer);
   if(panel.isConnected)closeTimer=setTimeout(()=>panel.remove(),30000);
  };
  const observer=new MutationObserver(()=>{if(!panel.isConnected){clearTimeout(closeTimer);panel.querySelector("video,audio")?.pause();URL.revokeObjectURL(url);observer.disconnect()}});
  observer.observe(document.body,{childList:true,subtree:true});
  const capturedAt=Number(media.at_ms);
  if(media.historical===true&&Number.isFinite(capturedAt)&&capturedAt>0){
   const time=el('time',new Date(capturedAt).toLocaleString(window.interfaceLanguage.language(),{timeZone:'Asia/Shanghai',hour12:false}),'muted task-media-time');
   time.dateTime=new Date(capturedAt).toISOString();
   panel.append(el('span','历史画面 · ','muted'),time);
  }
  if(media.kind==='image'){
   const frame=el('div',undefined,'task-media-image'),image=el('img');
   image.alt=event.title||'现场截图';image.addEventListener('load',closeLater,{once:true});
   watchMediaLoading(frame,image);image.src=url;frame.append(image);
   if(Array.isArray(media.box)&&media.box.length===4){
    const [x,y,x2,y2]=media.box,mark=el('span',undefined,'task-media-box');
    mark.style.cssText='left:'+x/10+'%;top:'+y/10+'%;width:'+(x2-x)/10+'%;height:'+(y2-y)/10+'%';
    frame.append(mark);
   }
   panel.append(frame);
  }else{
   const player=el(media.kind==='video'?'video':'audio');
   player.controls=true;player.preload='metadata';player.src=url;
   const terminal=state?.terminals?.find(t=>t.id===state.id)||{id:state?.id,resources:state?.resources};
   const syncMute=s=>{player.muted=!terminalCaptureState(s,terminalForCapture(s,terminal)).sound};
   if(state)syncMute(state);
   bindTerminalCaptureView(player,terminal.id,syncMute);
   if(media.kind==='video'){
    player.playsInline=true;player.autoplay=true;
    player.addEventListener('ended',closeLater);
    player.addEventListener('play',()=>clearTimeout(closeTimer));
   }
   if(media.kind==='video'){
    const frame=el('div',undefined,'task-media-loading');
    watchMediaLoading(frame,player);player.addEventListener('waiting',()=>frame.setAttribute('data-media-loading',''));
    player.addEventListener('playing',()=>frame.removeAttribute('data-media-loading'));
    frame.append(recordingCaptionPlayer(player,media.source_device_id,Number(media.at_ms)));panel.append(frame);
   }
   else panel.append(player);
  }
  status.remove();
 }catch(e){status.removeAttribute('data-media-loading');status.textContent=e.message||'媒体暂不可用'}
}

setInterval(()=>refreshTerminalAttentionViews(terminalAttentionSnapshot||state),1000);
setInterval(refreshTerminalAttentionStatus,5000);
