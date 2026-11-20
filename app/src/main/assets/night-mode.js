let nightSignalsSnapshot=null,nightBusy=false,nightModeState={night:false,screen:'normal'};
const nightController=new NightMode.Controller();
let nightScreenValue=-1,nightOwned=false,nightLastPoll=0;
function nightNative(value){
 if(nightScreenValue===value)return;
 nightScreenValue=value;
 if(window.NightScreen)window.NightScreen.apply(value);
 else if(state?.resources?.platform==='ios')api('night.screen',{brightness:value}).catch(()=>{nightScreenValue=-1});
}
function nightRestore(){
 const panel=$('#standby');
 if(nightOwned){panel.hidden=true;panel.classList.remove('night-white','night-black');delete panel.dataset.nightScreen;nightOwned=false;}
 nightNative(-1);
}
function nightPaint(result){
 const panel=$('#standby');
 if(result.screen==='normal'){nightRestore();return;}
 if(!panel.hidden&&!nightOwned&&!result.night)return;
 nightOwned=true;
 panel.hidden=false;panel.className='night-'+result.screen;
 if(!panel.dataset.nightScreen||panel.dataset.nightScreen!==result.screen){
  panel.replaceChildren();panel.dataset.nightScreen=result.screen;
  if(result.screen==='white'){
   const mark=el('div',undefined,'night-flashlight');
   mark.setAttribute('aria-label','屏幕照明，点击返回操作');
   mark.innerHTML='<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 23h12l-2 17h-8zM18 23l-5-9h22l-5 9M19 10l-2-5m7 4V3m5 7 2-5M23 29h2v5h-2z"/></svg>';
   panel.append(mark);
  }
 }
 panel.onclick=()=>{panel.hidden=true;nightOwned=false;lastTouch=Date.now();nightNative(-1)};
 nightNative(result.screen==='white'?result.brightness:0);
}
async function nightTick(){
 if(nightBusy||document.hidden)return;
 if(!state?.resources?.night_screen||state.running===false||state.network_environment){
  nightSignalsSnapshot=null;nightModeState={night:false,screen:'normal'};nightRestore();return;
 }
 nightBusy=true;
 try{
  if(Date.now()-nightLastPoll>900){
   nightSignalsSnapshot=await api('night.status');nightLastPoll=Date.now();
  }
  if(!nightSignalsSnapshot)return;
  const now=Date.now(),date=new Date(now);
  nightModeState=nightController.step(nightSignalsSnapshot.config,nightSignalsSnapshot,now,now-lastTouch,date.getHours()*60+date.getMinutes());
  nightPaint(nightModeState);
 }catch{nightModeState={night:false,screen:'normal'};nightRestore();}
 finally{nightBusy=false}
}
const normalStandby=standby;
standby=function(){const c=nightSignalsSnapshot?.config;if(nightModeState.night&&(c?.screenOff||c?.lighting))return;normalStandby()};
setInterval(nightTick,500);
document.addEventListener('visibilitychange',()=>{if(document.hidden)nightRestore();else nightLastPoll=0});
window.addEventListener('pagehide',nightRestore);
const nightPreviousEvent=window.homeEvent;
window.homeEvent=e=>{nightPreviousEvent(e);if(e.type==='system_stopped'||e.type==='network_environment')nightRestore();if(e.type==='changed'&&e.key==='config/night_mode')nightLastPoll=0;};
function nightAdvancedSettings(){
 if(!state?.resources?.night_screen)return;
 const d=modal('高级设置');d.classList.add('night-advanced-dialog');
 const current=NightMode.validate(cfg('night_mode').nodes?.[state.id]||{});
 const draft={...current};
 const heading=el('div',undefined,'night-heading');
 heading.append(el('small','仅应用于 '+(state.name||'当前终端')));
 d.append(heading);
 const tabs=el('div',undefined,'section-tabs night-tabs');d.append(tabs);
 const form=el('div',undefined,'night-settings');d.append(form);
 const section=(title)=>{const box=el('section',undefined,'night-settings-section');box.append(el('h3',title));form.append(box);return box;};
 const toggle=(box,label,key)=>appendSwitch(box,label,draft[key],v=>{draft[key]=v;visibility()});
 const choice=(box,label,key,options)=>{
  const row=el('label',undefined,'night-field');row.append(el('span',label));const select=el('select');
  for(const [value,text]of options){const o=el('option',text);o.value=value;select.append(o)}
  select.value=draft[key];select.onchange=()=>{draft[key]=select.value;visibility()};row.append(select);box.append(row);return select;
 };
 const input=(box,label,key,min,max,type='number')=>{
  const row=el('label',undefined,'night-field');row.append(el('span',label));
  const value=el('input');value.type=type;value.value=draft[key];if(type!=='time'){value.min=min;value.max=max;value.step=key==='motionThreshold'?'.001':'1';}
  value.oninput=()=>draft[key]=type==='time'?value.value:Number(value.value);
  row.append(value);box.append(row);return row;
 };
 const enabled=section('进入夜间');
 toggle(enabled,'启用夜间模式','enabled');
 const entry=choice(enabled,'进入方式','entry',[['time','按时间'],['light','按房间光线']]);
 const time=el('div',undefined,'night-form-grid');enabled.append(time);
 input(time,'开始时间','start',0,0,'time');input(time,'结束时间','end',0,0,'time');
 const dark=el('div',undefined,'night-form-grid');enabled.append(dark);
 input(dark,'画面亮度低于（0–100）','darkThreshold',1,90);input(dark,'持续时间（秒）','darkSeconds',10,1800);
 const availability=el('p','正在检查房间监控…','form-help');enabled.append(availability);
 const screen=section('屏幕待机');
 toggle(screen,'夜间自动黑屏','screenOff');
 input(screen,'无操作后进入夜间待机（秒）','idleSeconds',5,1800);
 screen.append(el('p','覆盖“不待机”设置。触碰屏幕可返回操作，闲置后再次进入夜间待机。','form-help'));
 const light=section('屏幕照明');
 toggle(light,'启用自动照明','lighting');
 const details=el('div');light.append(details);
 choice(details,'触发方式','lightMode',[['constant','持续照明'],['sound','声音触发'],['passage','经过触发']]);
 input(details,'白屏亮度（%）','brightness',1,100);
 const hold=input(details,'每次照明保持（秒）','holdSeconds',5,1800);
 const sound=input(details,'声音阈值（dBFS）','soundThreshold',-80,0);
 const motion=input(details,'画面变化阈值（比例）','motionThreshold',.001,1);
 const explanation=el('p','','form-help');details.append(explanation);
 function visibility(){
  time.hidden=draft.entry!=='time';dark.hidden=draft.entry!=='light';
  details.hidden=!draft.lighting;hold.hidden=draft.lightMode==='constant';
  sound.hidden=draft.lightMode!=='sound';motion.hidden=draft.lightMode!=='passage';
  explanation.textContent=draft.lightMode==='constant'?'夜间待机改为白屏常亮。':
   draft.lightMode==='sound'?'dBFS 是相对声强，越接近 0 越响。复用本房间已开启的收音，忽略管家播放期间的声音。':
   '本房间监控画面变化或其他机位明确识别到有人正向本房间移动时亮屏。';
 }
 visibility();
 api('night.status').then(signals=>{
  if(!d.isConnected)return;
  const now=Date.now(),cams=(signals.cameras||[]).filter(v=>now-v.at<6000);
  availability.textContent=cams.length?'房间监控已开启 · 当前画面亮度 '+Math.round(Math.max(...cams.map(c=>c.light)))+' / 100'+(cams.some(c=>c.uncertain||c.blocked)?' · 存在遮挡或光线不确定，暂停低光计时':''):
   '按光线进入需要当前房间开启监控；画面过期、疑似遮挡时暂停判断。';
  entry.querySelector('option[value=light]').disabled=!cams.length;
 }).catch(()=>availability.textContent='暂时无法读取房间监控状态');
 const schedules=section('音视频自动启停');
 const panels=[enabled,screen,light];
 for(const [key,label]of [['night','夜间模式'],['capture','音视频启停']]){
  const tab=btn(label,()=>{for(const p of panels)p.hidden=key!=='night';schedules.hidden=key!=='capture';tabs.querySelectorAll('button').forEach(b=>b.classList.toggle('selected',b===tab))});
  tab.classList.toggle('selected',key==='night');tabs.append(tab);
 }
 schedules.hidden=true;
 schedules.append(el('p','按本终端时间执行；重叠时关闭优先，结束后恢复手动设置。','form-help'));
 draft.captureRules=current.captureRules.map(r=>({...r}));
 const rules=el('div',undefined,'night-capture-rules');schedules.append(rules);
 function drawRules(){
  rules.replaceChildren();
  draft.captureRules.forEach((rule,index)=>{
   const row=el('section',undefined,'night-rule');
   const title=el('div',undefined,'night-rule-title');
   title.append(el('strong','时段 '+(index+1)),btn('删除',()=>{draft.captureRules.splice(index,1);drawRules()},'quiet'));
   row.append(title);appendSwitch(row,'启用此时段',rule.enabled,v=>rule.enabled=v);
   const grid=el('div',undefined,'night-form-grid');row.append(grid);
   function select(label,key,values){
    const line=el('label',undefined,'night-field'),input=el('select');line.append(el('span',label),input);
    for(const [value,text]of values){const o=el('option',text);o.value=value;input.append(o)}
    input.value=rule[key];input.onchange=()=>{rule[key]=input.value;times.hidden=rule.when!=='time'};grid.append(line);
   }
   const times=el('div',undefined,'night-form-grid');
   select('生效条件','when',[['time','指定时间段'],['night','夜间模式期间']]);
   select('采集范围','target',[['all','音频和视频'],['audio','仅音频'],['video','仅视频']]);
   select('操作','action',[['on','开启'],['off','关闭']]);
   times.hidden=rule.when!=='time';
   for(const [key,label]of [['start','开始'],['end','结束']]){
    const line=el('label',undefined,'night-field'),input=el('input');input.type='time';input.value=rule[key]||'22:00';
    input.oninput=()=>rule[key]=input.value;line.append(el('span',label),input);times.append(line);
   }
   row.append(times);rules.append(row);
  });
 }
 drawRules();
 schedules.append(btn('添加启停时段',()=>{if(draft.captureRules.length>=24)throw Error('最多24条时段');draft.captureRules.push({enabled:true,when:'time',target:'all',action:'off',start:'22:00',end:'07:00'});drawRules()}));
 const actions=el('div',undefined,'night-actions');actions.append(btn('保存',async()=>{
  const value=NightMode.validate(draft);
  if(value.enabled&&value.entry==='light'&&value.captureRules.some(r=>r.enabled&&r.when==='night'&&r.action==='off'&&['all','video'].includes(r.target))){
   throw Error('按光线进入夜间时，请保留房间监控；关闭唯一画面会失去光线判断。');
  }
  if(value.enabled&&value.entry==='light'){
   const signal=await api('night.status');
   if(!(signal.cameras||[]).some(v=>Date.now()-v.at<6000))throw Error('请先开启当前房间的监控。');
  }
  const nodes={...(cfg('night_mode').nodes||{}),[state.id]:value};
  await api('configure',{key:'night_mode',value:{nodes}});
  state.data['config/night_mode']={nodes};nightLastPoll=0;
  d.remove();notify('夜间模式已保存');
 },'primary'));d.append(actions);
}
