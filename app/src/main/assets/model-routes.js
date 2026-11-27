function modelCloud(m){if(m?.kind!=='cloud'||m.vendor==='local')return false;try{return !['localhost','127.0.0.1','::1','[::1]'].includes(new URL(m.url).hostname)}catch{return false}}
function genericModelRoute(m){return !m.model&&!m.id&&['self','local','peer','pool'].includes(m.kind)}
function modelIdentityKey(m){if(genericModelRoute(m))return 'automatic:'+m.kind+'|'+(m.node||'');return modelCloud(m)?'cloud:'+String(m.url).replace(/\/+$/,'')+'|'+m.model:'terminal:'+m.node+'|'+(m.id||'')+'|'+m.model}
function modelRouteValue(m){const {terminal,key,authorizedHere,...r}=m;if(modelCloud(r)){delete r.node;r.scope='cloud'}return r}
function modelUniqueRoutes(routes){const seen=new Set();return routes.map(modelRouteValue).filter(r=>{const key=modelIdentityKey(r);if(seen.has(key))return false;seen.add(key);return true})}
function modelRouteMatches(a,b){return modelIdentityKey(a)===modelIdentityKey(b)||!!a.model&&a.model===b.model&&modelCloud(a)===modelCloud(b)&&(modelCloud(a)?String(a.url).replace(/\/+$/,'')===String(b.url).replace(/\/+$/,''):a.node===b.node)}
function modelDisplayLabel(m,s=state){return(m.label||m.model)+((m.kind==='agent'||m.protocol?.startsWith('xiaoyun-'))?' · Agent':'')+(m.protocol==='xiaoyun-lan-agent-v1'?'（内网直连）':modelCloud(m)?'（云端）':'（终端'+(m.terminal||s.terminals?.find(t=>t.id===m.node)?.name||(m.node===s.id?s.name:m.node)||'未指定')+'）')}
function householdModelCatalog(s=state){const all=[],seen=new Set();for(const t of [{id:s.id,name:s.name,resources:s.resources},...(s.terminals||[]),...(s.peers||[])])for(const model of t.resources?.model_catalog||[]){const origin=model.node||t.id,m=modelRouteValue({...model,node:origin}),key=modelIdentityKey(m);if(seen.has(key))continue;seen.add(key);all.push({...m,terminal:modelCloud(m)?'云端':t.name||terminalDisplayName(s,{id:origin}),authorizedHere:t.id===s.id,key})}return all}
function modelSupportsStage(m,stage){stage=stage==='video'?'vision':stage;return (m.stages?.includes(stage)||stage==='task'&&m.stages?.some(x=>['fast','deep'].includes(x)))&&(stage!=='vision'||m.inputs?.some(k=>['video','image'].includes(k)))}
function modelPriority(stage,m){return m.vendor==='local'?(['asr','speaker'].includes(stage)?0:4):({qwen:1,deepseek:2,mimo:3}[m.vendor]||5)}
function activeHarnessRoute(s,stage){
 const key=stage==='video'?'vision':stage;
 const local=s.resources?.harness_route;
 if(local?.stages?.includes(key))return harnessStageRoute(local,key);
 if(key!=='vision')return null;
 const coordinator=(s.peers||[]).filter(peer=>peer.trusted&&peer.online!==false&&
  peer.resources?.harness_video_coordinator&&peer.resources.harness_route?.stages?.includes(key))
  .sort((a,b)=>a.id.localeCompare(b.id))[0];
 return coordinator?harnessStageRoute(coordinator.resources.harness_route,key):null;
}
function harnessStageRoute(route,key){return {...(route.active?.[key]||route),routes:route.routes?.[key],options:route.options}}
function harnessRouteLabel(route){return route.model?(route.model==='deepseek-flash'?'DeepSeek Flash':route.label||route.model)+'（云端）':'无可用模型'}
function modelRouteEditor(parent,stage){
 const active=activeHarnessRoute(state,stage);
 if(active)parent.append(el('p','当前执行模型　'+harnessRouteLabel(active),'muted'));
 const routeStage=stage==='video'?'vision':stage,settings=cfg('pipeline'),catalog=(active?.options?.map(m=>({...modelRouteValue(m),key:modelIdentityKey(m)}))||householdModelCatalog()).filter(m=>modelSupportsStage(m,routeStage)&&(!active||routeStage!=='vision'||m.inputs?.includes('image')));let entries=modelUniqueRoutes(structuredClone((active&&(settings.harnessStages?.[routeStage]||active.routes))||settings.stagesByNode?.[state.id]?.[routeStage]||settings.stages?.[routeStage]||(routeStage==='task'?(settings.stagesByNode?.[state.id]?.deep||settings.stages?.deep||settings.stages?.fast):null)||[]));const box=el('section',undefined,'route-editor');parent.append(box);
 function paint(){box.replaceChildren();const head=el('div',undefined,'route-editor-heading');head.append(el('h3','模型优先级'),btn('恢复推荐顺序',()=>{entries=catalog.filter(m=>m.kind!=='agent'&&!m.protocol?.startsWith('xiaoyun-')).filter(m=>routeStage!=='archive'||!['qwen-deep','deepseek-deep'].includes(m.id)).sort((a,b)=>active?(Number(b.model==='deepseek-flash')-Number(a.model==='deepseek-flash')||modelDisplayLabel(a).localeCompare(modelDisplayLabel(b))):(modelPriority(routeStage,a)-modelPriority(routeStage,b)||modelDisplayLabel(a).localeCompare(modelDisplayLabel(b)))).map(m=>({...modelRouteValue(m),catalogId:m.id}));paint()}));box.append(head,el('p','按顺序尝试模型。云端模型由当前终端直接请求；本地模型按来源终端调用。','muted'));
 entries.forEach((entry,index)=>{const row=el('div',undefined,'route-row'),select=el('select');select.setAttribute('aria-label','第'+(index+1)+'优先模型');const match=catalog.find(m=>modelRouteMatches(m,entry)),placeholder=el('option',match?'请选择具体模型':entry.model?modelDisplayLabel(entry):({self:'本机默认模型',local:'本机默认模型',peer:'其他在线终端',pool:'组网自动选择'})[entry.kind]||'请选择具体模型');placeholder.value='';placeholder.disabled=!!match;placeholder.hidden=!!match;select.append(placeholder);for(const m of catalog){const o=el('option',modelDisplayLabel(m));o.value=m.key;select.append(o)}select.value=catalog.find(m=>modelRouteMatches(m,entry))?.key||'';select.onchange=()=>{const m=catalog.find(m=>m.key===select.value);if(m){entries[index]={...modelRouteValue(m),catalogId:m.id};entries=modelUniqueRoutes(entries);paint()}};row.append(el('span',index===0?'首选':String(index+1),'route-priority'),select,btn('上移',()=>{if(index){[entries[index-1],entries[index]]=[entries[index],entries[index-1]];paint()}}),btn('下移',()=>{if(index<entries.length-1){[entries[index+1],entries[index]]=[entries[index],entries[index+1]];paint()}}),btn('移除',()=>{entries.splice(index,1);paint()}));box.append(row)});
 if(!catalog.length)box.append(el('p','暂时没有适用的已授权模型，请配置云端授权或连接本地模型终端。','muted'));const bar=toolbar();bar.append(btn('添加模型',()=>{const candidate=catalog.find(m=>!entries.some(e=>modelRouteMatches(e,m)));if(!candidate)return notify('所有适用模型都已加入');entries.push({...modelRouteValue(candidate),catalogId:candidate.id});paint()}),btn('保存优先级',async()=>{if(!entries.length||entries.some(e=>!genericModelRoute(e)&&(!e.model||!modelCloud(e)&&!e.node||!catalog.some(m=>modelRouteMatches(m,e)))))throw Error('请选择具体且适用于此节点的模型');entries=modelUniqueRoutes(entries);await api('configure',{key:'pipeline',value:active?{harnessStages:{[routeStage]:entries}}:routeStage==='asr'?{stagesByNode:{[state.id]:{[routeStage]:entries}}}:{stages:{[routeStage]:entries}},patch:true});notify('模型优先级已保存')},'primary'));box.append(bar)
 }paint()
}

function modelStageLabel(s,stage){const active=activeHarnessRoute(s,stage);if(active)return harnessRouteLabel(active);const key=stage==='video'?'vision':stage==='wiki_merge'?'compression':stage,chosen=s.resources?.selected_routes?.[key],route=(s.data?.['config/pipeline']?.stagesByNode?.[s.id]?.[key]||s.data?.['config/pipeline']?.stages?.[key]||(key==='task'?(s.data?.['config/pipeline']?.stagesByNode?.[s.id]?.deep||s.data?.['config/pipeline']?.stages?.deep||s.data?.['config/pipeline']?.stages?.fast):null))?.[0],name=chosen?.model||route?.model;if(!name)return '';const catalog=householdModelCatalog(s),entry=catalog.find(m=>m.model===name&&(chosen?.scope==='cloud'?modelCloud(m):m.node===(chosen?.provider||route?.node)))||catalog.find(m=>m.model===name&&route&&modelRouteMatches(m,route))||catalog.find(m=>m.model===name);return modelDisplayLabel(entry||{...route,model:name},s)}

function providerAuthorizations(){const d=modal('云模型授权'),catalog=householdModelCatalog().filter(m=>modelCloud(m)?m.authorizedHere:m.node===state.id);d.append(el('p','家庭组网自动同步云端授权，每个终端直接调用云端服务。页面不显示已有密钥。','muted'));for(const[id,label]of[['qwen','千问'],['deepseek','DeepSeek'],['mimo','小米 MiMo']]){const row=el('section',undefined,'provider-account');row.append(el('h3',label),el('small',catalog.some(m=>m.vendor===id)?'已配置云端授权':'云端授权尚未就绪','muted'));const key=field(row,'API Key（留空保留）','','password');key.autocomplete='off';row.append(btn('保存'+label+'授权',async()=>{if(!key.value.trim())throw Error('请输入新的API Key');await api('private',{modelCredentials:{[id]:key.value.trim()}});key.value='';notify(label+'授权已保存');scheduleRefresh()},'primary'));d.append(row)}d.append(btn('自定义接口与联网搜索',modelConnectionSettings))}

const modelStageNames={task:'任务处理',fast:'任务处理',deep:'任务处理',archive:'资料归纳',compression:'上下文压缩',vision:'视觉分析',asr:'语音转写',speaker:'声纹识别',tts:'语音合成'};
async function modelResourcesPage(main,s){
 const [packs,configured]=await Promise.all([api('models.list'),s.resources?.platform==='ios'?api('model.gateways.list').catch(()=>({gateways:[]})):api('model.gateways.list')]);if(s.resources?.models_paused||s.data?.['config/model_runtime']?.paused)main.append(el('p','模型调用已暂停：费用排查期间不会发起新的模型请求。','model-paused-notice'));
 const heading=el('div',undefined,'model-resource-heading');heading.append(el('div',undefined,'model-resource-intro'),toolbar(btn('云模型授权',providerAuthorizations),btn('添加模型接入',()=>modelGatewayEditor(),'primary')));heading.firstChild.append(el('h2','模型资源'),el('p','统一管理云模型、自定义网关和家庭端侧模型。','muted'));main.append(heading);
 if(s.resources?.agent_gateway)heading.lastChild.append(btn('Agent 网关',agentGatewayDialog));
 const catalog=householdModelCatalog(s),groups=new Map();for(const m of catalog.filter(m=>m.kind==='cloud'&&m.vendor!=='local')){const key=m.vendor+':'+m.model+':'+m.url;if(!groups.has(key))groups.set(key,{...m,sources:[]});groups.get(key).sources.push(m)}
 const cloud=el('section',undefined,'model-resource-section');cloud.append(el('h3','云端与网关'));const grid=el('div',undefined,'model-resource-grid');
 for(const m of groups.values()){const c=el('article',undefined,'model-resource-card'),title=el('div',undefined,'model-resource-title'),vendor=({qwen:'千问',deepseek:'DeepSeek',mimo:'MiMo',custom:'自定义网关'})[m.vendor]||m.vendor;title.append(el('span',vendor,'model-vendor '+m.vendor),el('span','已接入','model-resource-state'));c.append(title,el('h3',m.label||m.model),el('code',m.model,'model-resource-id'));const stages=el('div',undefined,'model-stage-chips');for(const label of new Set((m.stages||[]).map(stage=>modelStageNames[stage]||stage)))stages.append(el('span',label));c.append(stages,el('small',m.protocol==='xiaoyun-lan-agent-v1'?'内网 · 当前终端直接调用':modelCloud(m)?'云端 · 当前终端直接调用':'来源：'+m.sources.map(x=>[s.terminals?.find(t=>t.id===x.node)?.room,x.terminal].filter(Boolean).join(' · ')).join('、'),'muted'));if(m.vendor==='custom'){const g=configured.gateways.find(g=>g.id===m.id);if(g)c.append(btn('编辑接入',()=>modelGatewayEditor(g)))}grid.append(c)}
 for(const g of configured.gateways.filter(g=>!g.authorized)){const c=el('article',undefined,'model-resource-card');c.append(el('span','授权待同步','model-resource-state'),el('h3',g.name),el('code',g.model),btn('配置授权',()=>modelGatewayEditor(g)));grid.append(c)}
 if(!groups.size&&!configured.gateways.length)grid.append(el('p','还没有已授权的云模型，可添加授权或自定义模型接入。','muted'));cloud.append(grid);main.append(cloud);
 const local=el('section',undefined,'model-resource-section local-model-section');
 const tabs=el('div',undefined,'local-model-tabs');
 const localTab=btn('本地模型',()=>show('local')),cloudTab=btn('云端与网关',()=>show('cloud'));
 tabs.append(localTab,cloudTab);
 heading.after(tabs);main.append(local);
 function show(tab){
  modelResourceTab=tab;
  local.hidden=tab!=='local';cloud.hidden=tab!=='cloud';
  localTab.setAttribute('aria-pressed',String(tab==='local'));
  cloudTab.setAttribute('aria-pressed',String(tab==='cloud'));
 }
 show(modelResourceTab);
 await localModelResources(local,s,packs.packs||[]);
}
let modelResourceTab='cloud';
const collapsedModelGroups=new Set();
const localModelStages={asr:'语音转写',speaker:'声纹识别与多人分段',vad:'语音活动检测',tts:'语音合成',model:'文字理解',vision:'视觉理解'};
function localModelRequirement(row,platform){
 if(row.node)return row.origin;
 if(platform==='ios')return row.download_bytes?Math.round(row.download_bytes/1048576)+' MiB 模型文件':'';
 const requirement=row.requirements?.[platform]||row.requirements?.desktop;
 if(!requirement)return '已接入运行环境';
 return [platform==='android'&&!row.requirements.android?'仅限 PC':requirement.arm64?'ARM64':'',
  requirement.ram+' GB 内存',requirement.vram?'NVIDIA CUDA · '+requirement.vram+' GB 显存':'',
  requirement.disk?requirement.disk+' GB 可用存储':''].filter(Boolean).join(' · ');
}
function desktopLocalModelDialog(mode,reload){
 const gguf=mode==='gguf',dialog=modal(gguf?'部署 GGUF 模型':'登记本地模型服务');
 dialog.classList.add('model-gateway-dialog');
 const form=el('div',undefined,'gateway-form-grid');
 const id=field(form,'资源标识',(gguf?'gguf-':'local-')+Date.now());
 let values;
 if(gguf){
  const executable=field(form,'llama-server.exe 路径（E盘）','');
  const weights=field(form,'GGUF 权重路径（E盘）','');
  const layers=field(form,'GPU 卸载层数（0 使用 CPU）',99,'number');
  const context=field(form,'上下文长度',4096,'number');
  values=()=>({executable:executable.value.trim(),weights:weights.value.trim(),gpuLayers:+layers.value,context:+context.value});
 }else{
  const name=field(form,'显示名称',''),model=field(form,'模型名称','');
  const url=field(form,'本机 OpenAI 兼容地址','http://127.0.0.1:18910/v1','url');
  const capability=monitorSelect(form,'处理能力',[['model','文字理解'],['vision','视觉理解']],'model');
  values=()=>({name:name.value.trim(),model:model.value.trim(),url:url.value.trim(),capability:capability.value});
 }
 dialog.append(form,toolbar(btn('取消',()=>dialog.remove()),btn(gguf?'启动并共享':'检查并登记',async()=>{
  await api(gguf?'desktop.model.start':'desktop.model.register',{id:id.value.trim(),...values(),...(gguf?{activate:true}:{})});
  dialog.remove();await reload();
  notify(gguf?'模型正在启动，通过健康检查后即可使用':'本地模型已登记');
 },'primary')));
}
async function localModelResources(section,s,packs){
 let timer,previous='';
 const platform=s.resources?.platform==='ios'?'ios':document.querySelector('meta[name="desktop-csrf"]')?'desktop':'android';
 const desktop=platform==='desktop';
 const title=el('div',undefined,'local-model-summary');
 title.append(el('h3','本机模型'));
 const results=el('div');
 if(desktop){
  const deploy=toolbar(
   btn('部署 GGUF',()=>desktopLocalModelDialog('gguf',update)),
   btn('登记本地服务',()=>desktopLocalModelDialog('service',update)));
  deploy.classList.add('local-model-deploy');title.append(deploy);
 }
 section.append(title,results);
 const builtins=new Set(['sensevoice-builtin','speakers-builtin','eres2netv2-builtin','vad-builtin']);
 const stageFor=p=>p.kind?.startsWith('asr-')?'asr':p.kind?.startsWith('tts-')||p.kind==='legacy-vits'?'tts':p.kind==='speaker'?'speaker':p.kind==='vision'?'vision':'model';
 async function update(){
  const [catalog,deployments]=await Promise.all([
   api('models.local.list').catch(error=>({entries:[],error:error.message})),
   desktop?api('desktop.providers').catch(error=>({error:error.message})):null
  ]);
  const known=new Set(catalog.entries.map(row=>row.id));
  const extras=packs.filter(p=>!p.node&&!known.has(p.id)&&!builtins.has(p.id)&&p.kind!=='tts-cloud').map(p=>({
   id:p.id,label:p.label||p.model||p.id,stage:stageFor(p),status:p.active||p.state==='正常'?'运行中':'已安装',
   installed:true,active:!!p.active,released:!!p.released,external:true,legacy:p.kind==='legacy-vits',
   description:p.bytes?Math.round(p.bytes/1024/1024)+' MiB':'已接入本机运行环境'
  }));
  const providers=deployments?.providers??(desktop?packs.filter(p=>p.node):[]);
  const hosted=[...new Map(providers.map(p=>[p.node+'|'+p.id,p])).values()].map(p=>{
   const owner=s.terminals?.find(t=>t.id===p.node),local=p.node===s.id,offline=!local&&owner?.online===false;
   return {id:p.id,node:p.node,label:p.label||p.model||p.id,stage:stageFor(p),status:offline?'不可用':p.state==='正常'?'运行中':'已安装',
    origin:local?'本机':owner?.name||'家庭终端',external:true,managedProcess:!!p.executable,description:p.model||'',error:p.error,
    reason:offline?'来源终端离线':p.state==='正常'?'':p.state,starting:!offline&&p.state==='启动中',canManage:local};
  });
  const rows=[...catalog.entries,...extras,...hosted],error=catalog.error||deployments?.error;
  const signature=JSON.stringify([rows,error]);
  if(signature!==previous){
   previous=signature;results.replaceChildren();
   if(error)results.append(el('p',error,'muted'));
   for(const [stage,name] of Object.entries(localModelStages)){
    const models=rows.filter(row=>row.stage===stage);
    if(!models.length)continue;
    const group=el('details',undefined,'local-model-group'),grid=el('div',undefined,'model-resource-grid');
    group.open=!collapsedModelGroups.has(stage);
    group.addEventListener('toggle',()=>group.open?collapsedModelGroups.delete(stage):collapsedModelGroups.add(stage));
    const summary=el('summary',undefined,'local-model-group-heading');
    summary.append(el('span',name),el('small',models.length+' 个模型'));
    group.append(summary,grid);
    for(const row of models){
     const card=el('article',undefined,'model-resource-card local-model-card');
     card.dataset.modelId=row.id;card.dataset.modelStatus=row.status;
     if(row.node)card.dataset.modelNode=row.node;
     const head=el('div',undefined,'model-resource-title'),badge=el('span',row.job==='安装中'?(row.phase||'正在准备'):row.status,'model-resource-state');
     head.append(el('h3',row.label),badge);
     card.append(head,el('p',row.description||'','muted'),el('small',localModelRequirement(row,platform),'local-model-requirement'));
     if(row.reason||row.error||row.released)card.append(el('small',row.error||row.reason||'已释放资源','local-model-reason'));
     const bar=toolbar();
     if(row.source){
      const source=el('a','模型来源');source.href=row.source;source.target='_blank';source.rel='noopener noreferrer';
      bar.append(source);
     }
     const routable=platform!=='ios'&&['asr','tts'].includes(row.stage);
     if(!row.external&&row.status!=='不可用'&&row.job!=='安装中'&&(!row.active||routable)){
      const action=row.active?'设为首选':row.installed?'加载模型':'一键安装';
      bar.append(btn(action,async()=>{
       if(row.active||!routable)return launch(row,!!row.active,routable);
       const dialog=modal(action+' · '+row.label);
       const form=el('div',undefined,'local-model-priority-form');
       const priority=monitorSelect(form,'家庭模型优先级',[['fallback','加入备选'],['preferred','设为首选']],'fallback');
       dialog.append(form,toolbar(btn('取消',()=>dialog.remove()),btn(row.installed?'加载':'安装',async()=>{
        await launch(row,priority.value==='preferred',true);
        dialog.remove();
       },'primary')));
      },row.status==='可安装'?'primary':''));
     }
     if(row.installed&&!row.node&&row.job!=='安装中'&&(!row.external||platform==='android')){
      const release=btn('释放',async()=>{await api('models.local.release',{id:row.id});await render()});
      release.title=desktop&&row.stage==='vad'?'释放后暂停本机音频转写，采集继续保留':'释放模型占用的资源，保留已安装文件';
      release.disabled=row.released===true;
      bar.append(release);
     }
     if(row.external&&row.stage==='tts'&&platform==='android')bar.append(btn('音色设置',()=>nodeSettings('tts')));
     if(row.external&&row.released&&!row.legacy&&platform==='android')bar.append(btn('加载模型',async()=>{
      await api('models.activate',{id:row.id});await render();
     }));
     if(row.external&&platform==='android')bar.append(btn('卸载',async()=>{await api('models.remove',{id:row.id});await render()}));
     if(row.canManage){
      if(row.status==='运行中')bar.append(btn('设为本机资源',async()=>{
       await api('desktop.model.select',{capability:row.stage,id:row.id});notify('本机资源选择已全网同步');
      }));
      if(row.status==='运行中'||row.starting)bar.append(btn(row.managedProcess?'释放':'停止共享',async()=>{
       await api('desktop.model.stop',{id:row.id});await update();
      }));
     }
     if(bar.childElementCount)card.append(bar);
     grid.append(card);
    }
    results.append(group);
   }
  }
  clearTimeout(timer);
  if(rows.some(row=>row.job==='安装中'||row.starting))timer=setTimeout(()=>{if(section.isConnected)update()},2000);
 }
 async function launch(row,preferred,adjust){
  await api(row.installed?'models.local.activate':'models.local.install',{id:row.id,preferred,adjust});
  await update();
 }
 await update();
}
async function agentGatewayDialog(){
 const d=modal('Agent 网关');
 const protocol=el('a','查看接入协议');
 protocol.href='/agent-gateway/v1/protocol';protocol.target='_blank';protocol.rel='noopener';
 d.append(protocol);
 const desktop=!!document.querySelector('meta[name="desktop-csrf"]');
 const prefix=desktop?'desktop.agent_gateway.':'agent.gateway.';
 const {workers,gateway}=await api(prefix+'list');
 if(!desktop){protocol.remove();d.append(el('p','本机网关 '+gateway,'muted'));}
 const list=el('div',undefined,'model-resource-grid');
 for(const worker of workers){
  const item=card(worker.name,worker.online?'已连接':'等待 Agent 连接');
  item.append(el('small',worker.stages.map(stage=>modelStageNames[stage]||stage).join('、')),
   btn('撤销接入',()=>{
    const confirm=modal('撤销 Agent 接入');
    confirm.append(el('p','撤销后，'+worker.name+' 的凭据立即失效。'),
     toolbar(btn('取消',()=>confirm.remove()),btn('确认撤销',async()=>{
      await api(prefix+'remove',{id:worker.id});
      confirm.remove();d.remove();await agentGatewayDialog();
     },'danger')));
   }));
  list.append(item);
 }
 d.append(list);
 const name=field(d,'Agent 名称','');
 const stages=el('fieldset',undefined,'gateway-checks');
 stages.append(el('legend','处理节点'));
 const checks=['task','archive','compression'].map(stage=>{
  const label=el('label'),input=el('input');input.type='checkbox';input.checked=stage==='task';
  label.append(input,el('span',modelStageNames[stage]||stage));stages.append(label);
  return {stage,input};
 });
 d.append(stages,btn('生成接入凭据',async()=>{
  const worker=await api(prefix+'invite',{name:name.value.trim(),
   stages:checks.filter(({input})=>input.checked).map(({stage})=>stage)});
  const secret=modal('Agent 接入凭据');
  const instructions=el('textarea');instructions.readOnly=true;instructions.rows=6;
  instructions.value=JSON.stringify({gateway:desktop?location.origin+'/agent-gateway/v1':gateway,
   invitation:worker.invitation,expires_in:worker.expires_in},null,2);
  secret.append(el('p','把这份十分钟内有效的单次邀请和接入协议交给 Agent，由它注册并取得自己的凭据。'),
   instructions,btn('复制配置',()=>navigator.clipboard.writeText(instructions.value)));
  d.remove();
 },'primary'));
}
function modelGatewayEditor(g={},onSaved){
 const d=modal(g.id?'编辑模型接入':'添加模型接入');d.classList.add('model-gateway-dialog');if(!onSaved)d.append(el('p','公网 Agent 可由各终端直接调用。保存后，在信息流选择处理节点。','muted'));const fields=el('div',undefined,'gateway-form-grid');const body=onSaved?el('div',undefined,'setup-gateway-body'):d;if(onSaved){d.classList.add('setup-gateway-dialog');d.append(body)}body.append(fields);const name=field(fields,'显示名称',g.name||''),url=field(fields,'网关地址',g.url||''),model=field(fields,'模型名称',g.model||''),key=field(fields,g.id?'API Key（留空保留）':'API Key','','password');const protocol=monitorSelect(fields,'接入协议',[['openai-chat',onSaved?'OpenAI 兼容接口':'OpenAI Chat Completions'],['xiaoyun-cloud-agent-v1','小云公网 Agent'],['xiaoyun-lan-agent-v1','小云内网直连 Agent']],g.protocol||'openai-chat');key.autocomplete='new-password';key.spellcheck=false;url.type='url';url.placeholder='https://example.com/v1';model.spellcheck=false;
 const stages=el('fieldset',undefined,'gateway-checks'),inputs=el('fieldset',undefined,'gateway-checks');stages.append(el('legend','用于哪些处理节点'));inputs.append(el('legend','模型支持的输入'));const stageChecks={},inputChecks={};for(const id of ['task','archive','compression','vision']){const label=el('label'),box=el('input');box.type='checkbox';box.checked=g.stages?g.stages.includes(id):id!=='vision';stageChecks[id]=box;label.append(box,el('span',modelStageNames[id]));stages.append(label)}for(const [id,title]of [['image','图片'],['video','原始视频'],['audio','音频']]){const label=el('label'),box=el('input');box.type='checkbox';box.checked=g.inputs?.includes(id)||false;inputChecks[id]=box;label.append(box,el('span',title));inputs.append(label)}const setProtocol=()=>{
  const agent=protocol.value.startsWith('xiaoyun-');
  inputs.hidden=agent;
  const lan=protocol.value==='xiaoyun-lan-agent-v1';
  for(const stage of ['vision','archive','compression']){
   const disabled=stage==='vision'?agent:lan;
   stageChecks[stage].disabled=disabled;
   if(disabled)stageChecks[stage].checked=false;
  }
 };
 protocol.onchange=setProtocol;setProtocol();
 if(onSaved){const capabilities=el('div',undefined,'setup-gateway-capabilities');capabilities.append(stages,inputs);body.append(capabilities)}else body.append(stages,inputs);
 const actions=toolbar(btn('取消',()=>d.remove()),btn('保存接入',async()=>{await api('model.gateways.save',{...(g.id?{id:g.id}:{}),name:name.value.trim(),url:url.value.trim(),model:model.value.trim(),apiKey:key.value.trim(),protocol:protocol.value,stages:Object.keys(stageChecks).filter(id=>stageChecks[id].checked),inputs:['text',...Object.keys(inputChecks).filter(id=>inputChecks[id].checked)]});key.value='';d.remove();if(onSaved)await onSaved();else{notify('模型接入已保存，正在同步到家庭终端');await render()}},'primary'));if(g.id)actions.prepend(btn('删除接入',()=>{const confirm=modal('删除模型接入');confirm.append(el('p','删除「'+g.name+'」后，所有终端将停用此接入。请先确认它不再用于模型优先级。'),toolbar(btn('取消',()=>confirm.remove()),btn('确认删除',async()=>{await api('model.gateways.remove',{id:g.id});confirm.remove();d.remove();await render()},'danger')))}));d.append(actions)
}


function modelQuota(s,id){const stage=id==='video'?'vision':id,q=s?.resources?.model_limits?.[stage];if(!q)return null;const limits=q.limits||q,used=q.current||{},ratio=key=>Number(limits[key])>0?Math.max(0,Number(used[key])||0)/Number(limits[key]):0;return{stage,q,limits,used,qph:ratio('qph'),tph:ratio('tph'),ratio:Math.max(ratio('qph'),ratio('tph'))}}
function quotaPercent(ratio){return (Math.round(Math.max(0,ratio)*1000)/10).toLocaleString(window.interfaceLanguage.language(),{maximumFractionDigits:1})+'%'}
function flowQuotaSVG(s,id){const v=modelQuota(s,id);if(!v)return '';const fraction=Math.min(1,v.ratio),height=86*fraction,y=43-height,tone=v.q.tripped||v.ratio>=.95?'critical':v.ratio>=.8?'high':'normal',clip='quota-clip-'+id;return '<g class="flow-quota '+tone+'" data-percent="'+(v.ratio*100)+'"><title>QPH '+quotaPercent(v.qph)+' · TPH '+quotaPercent(v.tph)+'</title><defs><clipPath id="'+clip+'"><path d="M -41 0 A 41 41 0 1 0 41 0 A 41 41 0 1 0 -41 0"/></clipPath></defs><g clip-path="url(#'+clip+')"><rect class="flow-water" x="-43" y="'+y+'" width="86" height="'+height+'"/>'+(fraction>0&&fraction<1?'<path class="flow-water-surface" d="M -43 '+y+' Q -22 '+(y-3)+' 0 '+y+' T 43 '+y+'"/>':'')+'</g></g>'}
function paintFlowQuotas(){document.querySelectorAll('.flow-node[data-node]').forEach(node=>{const old=node.querySelector('.flow-quota');if(old){old.outerHTML=flowQuotaSVG(state,node.dataset.node);node.classList.toggle('is-error',flowNodeHealth(state,node.dataset.node).error)}})}
let modelQuotaRefreshing=false,modelQuotaRefreshedAt=0,modelQuotaSequence=0;
async function refreshModelQuota(force=false){if(!force&&(modelQuotaRefreshing||Date.now()-modelQuotaRefreshedAt<3000))return;const sequence=++modelQuotaSequence;modelQuotaRefreshing=true;try{const latest=await api('model.limits.status');if(sequence!==modelQuotaSequence)return;state.resources||={};state.resources.model_limits=latest;modelQuotaRefreshedAt=Date.now();document.querySelectorAll('.model-limit-editor').forEach(box=>box.paintQuota?.(latest[box.dataset.limitStage]));paintFlowQuotas()}catch(e){if(force)throw e}finally{if(sequence===modelQuotaSequence)modelQuotaRefreshing=false}}
function modelLimitEditor(parent,id){
 const stage=id==='video'?'vision':id,q=state.resources?.model_limits?.[stage];if(!q)return;
 const box=el('section',undefined,'route-editor model-limit-editor');box.dataset.limitStage=stage;
 box.append(el('h3','模型用量保护'),el('p','滚动60分钟，含进行中的请求预留。重置只清零对应本轮用量，上限不变。节点水位取 QPH、TPH 已用比例的较高值。','muted'));
 const controls={};
 for(const [key,title,label,unit,min,max]of [['qph','QPH · 每小时请求','每小时请求上限 · QPH','次',1,1000000],['tph','TPH · 每小时 Token','每小时 Token 上限 · TPH','Token',1000,1000000000]]){
  const row=el('section',undefined,'quota-metric');row.dataset.metric=key;const heading=el('div',undefined,'quota-metric-heading'),amount=el('span',undefined,'quota-amount'),percent=el('strong',undefined,'quota-percent');heading.append(el('h4',title),percent);const progress=el('div',undefined,'quota-progress'),fill=el('i');progress.setAttribute('role','progressbar');progress.setAttribute('aria-label',key.toUpperCase()+'使用量');progress.setAttribute('aria-valuemin','0');progress.setAttribute('aria-valuemax','100');progress.append(fill);row.append(heading,amount,progress);const form=el('div',undefined,'quota-limit-form'),input=field(form,label,(q.limits||q)[key],'number');input.min=min;input.max=max;input.step=1;input.dataset.savedValue=input.value;
  const save=btn('保存 '+key.toUpperCase()+' 上限',async()=>{const value=Number(input.value);if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('请输入 '+min.toLocaleString()+' 到 '+max.toLocaleString()+' 的整数');await api('model.limits.configure',{stage,[key]:value});input.dataset.savedValue=String(value);await refreshModelQuota(true);notify(key.toUpperCase()+' 上限已保存并同步')},'primary');const reset=btn('重置 '+key.toUpperCase()+' 用量',async()=>{if(!window.confirm('仅清零本轮 '+key.toUpperCase()+' 用量，上限不变，另一项用量保留。确认重置？'))return;await api('model.limits.reset',{stage,metric:key});await refreshModelQuota(true);notify(key.toUpperCase()+' 本轮用量已重置，上限未变')});const actions=el('div',undefined,'quota-limit-actions');actions.append(save,reset);form.append(actions);row.append(form);box.append(row);controls[key]={row,amount,percent,progress,fill,input,unit};
 }
 const warning=el('p',undefined,'node-error-detail'),reset=btn('手动重置并恢复节点',async()=>{if(!window.confirm('确认重置此节点的限额锁定及本轮计数？请先确认异常调用已经停止。'))return;await api('model.limits.reset',{stage});notify('节点限额已重置；全局费用暂停仍单独生效');parent.remove();await render()});box.append(warning,reset,el('p','超限后锁定节点；修改上限、切换模型或等待一小时均不会自动解锁。联网时联合计数，离网时保留本机限额。TPH 请求前预估，返回后结算。','muted'));
 box.paintQuota=latest=>{if(!latest)return;const limits=latest.limits||latest,used=latest.current||{};for(const key of ['qph','tph']){const c=controls[key],value=Math.max(0,Number(used[key])||0),limit=Number(limits[key]),ratio=limit>0?value/limit:0;c.amount.textContent=value.toLocaleString(window.interfaceLanguage.language())+' / '+limit.toLocaleString(window.interfaceLanguage.language())+' '+c.unit;c.percent.textContent=quotaPercent(ratio);c.fill.style.width=Math.min(100,ratio*100)+'%';c.progress.setAttribute('aria-valuenow',Math.min(100,ratio*100).toFixed(1));c.progress.setAttribute('aria-valuetext',value+' / '+limit+'，'+quotaPercent(ratio));c.row.dataset.level=latest.tripped||ratio>=.95?'critical':ratio>=.8?'high':'normal';if(c.input!==document.activeElement&&c.input.value===c.input.dataset.savedValue)c.input.value=String(limit);c.input.dataset.savedValue=String(limit)}warning.hidden=!latest.tripped;reset.hidden=!latest.tripped;warning.textContent=latest.tripped?'△ '+(latest.trip?.reason||'限额已触发')+'；需手动重置。':''};box.paintQuota(q);parent.append(box);modelQuotaRefreshedAt=0;refreshModelQuota().catch(()=>{});
}
