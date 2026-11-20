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
standby=function(){
 const c=nightSignalsSnapshot?.config;
 const lighting=c?.lighting&&(c.constantLighting!==false||c.lightMode!=='constant');
 if(nightModeState.night&&(c?.screenOff||lighting))return;
 normalStandby();
};
setInterval(nightTick,500);
document.addEventListener('visibilitychange',()=>{if(document.hidden)nightRestore();else nightLastPoll=0});
window.addEventListener('pagehide',nightRestore);
const nightPreviousEvent=window.homeEvent;
window.homeEvent=e=>{nightPreviousEvent(e);if(e.type==='system_stopped'||e.type==='network_environment')nightRestore();if(e.type==='changed'&&e.key==='config/night_mode')nightLastPoll=0;};
function nightSettingsAvailable(target,s){
 const r=target?.resources;
 return !!target&&!target.external&&(r?.night_screen===true||['android','ios'].includes(r?.platform)||
  (!r?.platform&&Object.hasOwn(s.data?.['config/night_mode']?.nodes||{},target.id)));
}
function nightRoomCameras(s,target,now=Date.now()){
 const room=s.terminals?.find(t=>t.id===target.id)?.room_id||target.room_id;
 if(!room)return [];
 const cameras=new Map();
 for(const t of s.terminals||[]){
  if(!t.online)continue;
  const r=t.resources||{};
  for(const camera of r.night_inputs?.cameras||[]){
   if(camera.room_id===room&&camera.monitoring!==false&&camera.at<=now+2000&&now-camera.at<6000)cameras.set(camera.id,camera);
  }
  if(!r.night_inputs&&t.room_id===room&&r.recording&&!cameras.has(t.id))cameras.set(t.id,{id:t.id});
 }
 return [...cameras.values()];
}
function nightAdvancedSettings(target={id:state.id,name:state.name,resources:state.resources},panel,cameraSettings){
 if(!nightSettingsAvailable(target,state))return;
 const own=target.id===state.id;
 const d=panel||modal('高级设置');d.classList.add('night-advanced-dialog');
 const current=NightMode.validate(cfg('night_mode').nodes?.[target.id]||{});
 const draft={...current};
 let passageTrigger=current.lightMode==='passage';
 const tools=el('div',undefined,'night-settings-tools');
 const tabs=el('div',undefined,'night-tabs');tabs.setAttribute('role','group');tabs.setAttribute('aria-label','高级设置分类');tools.append(tabs);d.append(tools);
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
 choice(enabled,'进入方式','entry',[['time','按时间'],['light','按房间光线']]);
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
 toggle(details,'夜间常亮','constantLighting');
 const brightness=input(details,'常亮亮度（%）','brightness',1,100);
 toggle(details,'声音触发','soundTrigger');
 appendSwitch(details,'经过触发',passageTrigger,value=>{passageTrigger=value;visibility()});
 const hold=input(details,'触发照明时长（秒）','holdSeconds',5,1800);
 const sound=input(details,'声音阈值（dBFS）','soundThreshold',-80,0);
 const motion=input(details,'画面变化阈值（比例）','motionThreshold',.001,1);
 const explanation=el('p','','form-help');details.append(explanation);
 function visibility(){
  time.hidden=draft.entry!=='time';dark.hidden=draft.entry!=='light';
  const triggered=draft.soundTrigger||passageTrigger;
  details.hidden=!draft.lighting;brightness.hidden=!draft.constantLighting;hold.hidden=!triggered;
  sound.hidden=!draft.soundTrigger;motion.hidden=!passageTrigger;
  explanation.hidden=!triggered;
  explanation.textContent='任一条件满足即升到满亮度，再次触发会延长。'+
   (draft.soundTrigger?' dBFS 越接近 0 越响，忽略管家播放期间的声音。':'')+
   (passageTrigger?' 本房间画面变化或其他机位确认有人正向本房间移动时触发。':'');
 }
 visibility();
 async function roomCameras(){
  if(!own)return nightRoomCameras(state,target);
  const signals=await api('night.status');
  const now=Date.now();
  return (signals.cameras||[]).filter(v=>v.monitoring!==false&&v.at<=now+2000&&now-v.at<6000);
 }
 roomCameras().then(cams=>{
  if(!d.isConnected)return;
  const levels=cams.map(c=>c.light).filter(Number.isFinite);
  availability.textContent=cams.length?'房间监控已开启'+(levels.length?' · 当前画面亮度 '+Math.round(Math.max(...levels))+' / 100':'')+(cams.some(c=>c.uncertain||c.blocked)?' · 存在遮挡或光线不确定，暂停低光计时':''):
   '可以先保存光线设置。房间监控开启并提供有效画面后，才按光线判断。';
 }).catch(()=>availability.textContent='暂时无法读取房间监控状态');
 const schedules=section('音视频自动启停');
 const camera=cameraSettings&&el('div');
 if(camera){camera.hidden=true;d.append(camera)}
 const panels={night:[enabled,screen,light],capture:[schedules],camera:camera?[camera]:[]};
 for(const [key,label]of [['night','夜间模式'],['capture','音视频启停'],...(camera?[['camera','摄像头灵敏度']]:[])]){
  const tab=btn(label,()=>{
   for(const [name,sections]of Object.entries(panels))for(const p of sections)p.hidden=key!==name;
   form.hidden=key==='camera';actions.hidden=key==='camera';
   if(key==='camera'&&!camera.hasChildNodes())cameraSettings(camera);
   tabs.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===tab)));
  });
  tab.setAttribute('aria-pressed',String(key==='night'));tabs.append(tab);
 }
 schedules.hidden=true;
 schedules.append(el('p','按本终端时间执行；重叠时关闭优先，结束后恢复手动设置。','form-help'));
 const slots=[];
 for(const {target:channel,action,...timing}of current.captureRules){
  const slot={...timing,audio:channel==='video'?null:action==='on',video:channel==='audio'?null:action==='on'};
  const previous=slots.at(-1);
  if(previous&&previous.enabled===slot.enabled&&previous.when===slot.when&&previous.start===slot.start&&previous.end===slot.end&&
   (previous.audio===null&&slot.video===null||previous.video===null&&slot.audio===null)){
   previous.audio??=slot.audio;previous.video??=slot.video;
  }else slots.push(slot);
 }
 const captureRules=()=>slots.flatMap(({audio,video,...slot})=>{
  if(audio!==null&&audio===video)return [{...slot,target:'all',action:audio?'on':'off'}];
  return Object.entries({audio,video}).filter(([,value])=>value!==null)
   .map(([target,value])=>({...slot,target,action:value?'on':'off'}));
 });
 const rules=el('div',undefined,'night-capture-rules');schedules.append(rules);
 function drawRules(){
  rules.replaceChildren();
  slots.forEach((rule,index)=>{
   const row=el('section',undefined,'night-rule');
   const title=el('div',undefined,'night-rule-title');
   title.append(el('strong','时段 '+(index+1)),btn('删除',()=>{slots.splice(index,1);drawRules()},'quiet'));
   row.append(title);appendSwitch(row,'启用此时段',rule.enabled,v=>rule.enabled=v);
   const times=el('div',undefined,'night-form-grid');
   const condition=el('label',undefined,'night-field'),select=el('select');
   for(const [value,label]of [['time','指定时间段'],['night','夜间模式期间']]){
    const option=el('option',label);option.value=value;select.append(option);
   }
   select.value=rule.when;select.onchange=()=>{rule.when=select.value;times.hidden=rule.when!=='time'};
   condition.append(el('span','生效条件'),select);row.append(condition);
   times.hidden=rule.when!=='time';
   for(const [key,label]of [['start','开始'],['end','结束']]){
    const line=el('label',undefined,'night-field'),input=el('input');input.type='time';input.value=rule[key]||'22:00';
    input.oninput=()=>rule[key]=input.value;line.append(el('span',label),input);times.append(line);
   }
   const channels=el('div',undefined,'night-channels');
   for(const [key,label]of [['audio','音频'],['video','视频']]){
    const channel=el('div',undefined,'night-channel');
    const status=el('small',rule[key]===null?'保持原状':rule[key]?'开启':'关闭','muted');
    appendSwitch(channel,label,rule[key]===true,value=>{rule[key]=value;status.textContent=value?'开启':'关闭'});
    channel.querySelector('.typed-control span').append(status);channels.append(channel);
   }
   row.append(times,channels);rules.append(row);
  });
 }
 drawRules();
 schedules.append(btn('添加启停时段',()=>{if(slots.length>=24)throw Error('最多24条时段');slots.push({enabled:true,when:'time',audio:false,video:false,start:'22:00',end:'07:00'});drawRules()}));
 const actions=el('div',undefined,'night-actions');actions.append(btn('保存',async()=>{
  // Keep the legacy mode meaningful on terminals that have not updated.
  const lightMode=passageTrigger?'passage':draft.soundTrigger?'sound':'constant';
  const value=NightMode.validate({...draft,lightMode,captureRules:captureRules()});
  if(value.enabled&&value.entry==='light'&&value.captureRules.some(r=>r.enabled&&r.when==='night'&&r.action==='off'&&['all','video'].includes(r.target))){
   throw Error('按光线进入夜间时，请保留房间监控；关闭唯一画面会失去光线判断。');
  }
  await api('configure',{key:'night_mode',value:{nodes:{[target.id]:value}},base:null,patch:true});
  const previous=cfg('night_mode');
  state.data['config/night_mode']={...previous,nodes:{...previous.nodes,[target.id]:value}};
  if(own)nightLastPoll=0;
  if(!panel)d.remove();
  notify('高级设置已保存');
 },'primary'));(panel?tools:d).append(actions);
}
