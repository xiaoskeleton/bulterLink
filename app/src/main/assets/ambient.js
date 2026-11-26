const standbyScenes=[
 {id:'coast',name:'海岸浪花'},
 {id:'clouds',name:'流云延时'},
 {id:'desert',name:'荒漠日落'}
];
const standbySceneryPhotos=['yosemite','crater','ruby','teton'];
const standbyLocalModes=['local-photos','local-videos'];
const standbyPlaylistModes=[...standbyLocalModes,'scenery','scenic-videos'];
function standbySceneryUrl(file){
 return (window.StandbyMediaHost?'/':'')+'standby-scenes/'+file;
}
function standbyMediaModeAvailable(mode){
 if(standbyLocalModes.includes(mode))return !!window.StandbyMediaHost;
 return mode==='scenic-videos'&&(!!window.StandbyMediaHost||state?.resources?.platform==='ios');
}
function standbyPlaylistSettings(){
 try{return JSON.parse(localStorage.getItem('standby-playlist')||'{}')||{}}catch{return {}}
}
const standbySettingsKey='butlerlink.standby.local';
function standbyLocalSettings(){
 try{
  const settings=localStorage.getItem(standbySettingsKey);
  if(settings)return JSON.parse(settings);
 }catch{}
 const defaults={mode:'black',seconds:120,wakeOnAttention:false};
 if(!state)return defaults;
 const legacy=cfg('standby'),playlist=standbyPlaylistSettings();
 // Only import the legacy profile on a terminal that previously saved standby settings.
 const settings=localStorage.getItem('standby-playlist')?{...defaults,...legacy,mode:playlist.mode||legacy.mode||'black'}:defaults;
 saveStandbyLocalSettings(settings);
 return settings;
}
function saveStandbyLocalSettings(settings){
 localStorage.setItem(standbySettingsKey,JSON.stringify(settings));
}
function standbyEffectiveMode(){
 const {mode}=standbyLocalSettings();
 return standbyLocalModes.includes(mode)||mode==='scenic-videos'?standbyMediaModeAvailable(mode)?mode:'black':mode;
}
function standbyLocalItems(){
 try{return JSON.parse(window.StandbyMediaHost?.list()||'[]')}catch{return []}
}
function standbyPlaylistItems(mode,sceneIds=standbyPlaylistSettings().scenes){
 if(mode==='scenery')return standbySceneryPhotos.map(id=>({id,url:standbySceneryUrl(id+'.jpg')}));
 if(mode==='scenic-videos')return standbyScenes.filter(row=>!Array.isArray(sceneIds)||sceneIds.includes(row.id))
  .map(row=>({...row,url:standbySceneryUrl(row.id+'.mp4')}));
 return standbyLocalItems().filter(row=>row.kind===(mode==='local-photos'?'photo':'video'))
  .map(row=>({...row,url:'/standby-local/'+row.id}));
}
let stopStandbyPlaylist=()=>{};
function startStandbyPlaylist(panel,mode,items=standbyPlaylistItems(mode),seconds=standbyPlaylistSettings().seconds){
 stopStandbyPlaylist();
 let timer,index=0,failures=0,active=null;
 const photo=mode==='local-photos'||mode==='scenery';
 const clear=()=>{clearTimeout(timer);if(active?.tagName==='VIDEO'){active.pause();active.removeAttribute('src');active.load()}active=null};
 const stop=()=>{clear();observer.disconnect();if(stopStandbyPlaylist===stop)stopStandbyPlaylist=()=>{}};
 const next=()=>{
  clear();
  if(panel.hidden||!panel.isConnected||!items.length||failures>=items.length){panel.replaceChildren();return}
  const item=items[index++%items.length];
  const media=el(photo?'img':'video',undefined,'ambient-playlist-media');
  active=media;
  media.addEventListener('error',()=>{if(active===media){failures++;next()}},{once:true});
  if(photo){
   media.alt='';media.addEventListener('load',()=>{if(active===media){failures=0;timer=setTimeout(next,1000*Math.min(120,Math.max(3,Number(seconds)||8)))}},{once:true});
  }else{
   media.autoplay=true;media.muted=true;media.playsInline=true;
   media.addEventListener('playing',()=>{failures=0},{once:true});
   media.addEventListener('ended',()=>{if(active===media)next()},{once:true});
  }
  panel.replaceChildren(media);
  media.src=item.url;
 };
 const observer=new MutationObserver(()=>{if(panel.hidden||!panel.isConnected||(active&&!panel.contains(active)))stop()});
 observer.observe(panel,{attributes:true,attributeFilter:['hidden','class'],childList:true});
 stopStandbyPlaylist=stop;next();
}
window.addEventListener('pagehide',()=>stopStandbyPlaylist());
function standbyPlaylistEditor(panel,select,selection,rerender){
 panel.replaceChildren();
 const mode=select.value;
 if(!standbyPlaylistModes.includes(mode))return;
 const interval=(key,value)=>{
  const input=field(panel,'每张显示（秒）',value,'number');input.min='3';input.max='120';
  input.oninput=()=>{selection[key]=Number(input.value)};
 };
 if(mode==='scenery'){interval('scenerySeconds',selection.scenerySeconds);return}
 if(mode==='scenic-videos'){
  standbyScenes.forEach(row=>appendSwitch(panel,row.name,selection.scenes.includes(row.id),value=>{
   selection.scenes=standbyScenes.filter(scene=>scene.id===row.id?value:selection.scenes.includes(scene.id)).map(scene=>scene.id);
  }));
  panel.append(el('p','内置片段 · 离线静音循环','muted'));
  return;
 }
 const photo=mode==='local-photos',rows=standbyPlaylistItems(mode);
 panel.append(btn(photo?'添加本机照片':'添加本机视频',()=>window.StandbyMediaHost.choose(photo?'photo':'video'),'primary'));
 if(!rows.length)panel.append(el('p','播放列表为空，可一次选多个文件。','muted'));
 if(photo)interval('seconds',selection.seconds);
 const list=el('div',undefined,'standby-list');
 rows.forEach((row,index)=>{
  const item=el('div',undefined,'standby-list-item');
  if(photo){const thumb=el('img');thumb.alt='';thumb.loading='lazy';thumb.src=row.url;item.append(thumb)}
  const name=el('span',row.name,'standby-media-name');name.title=row.name;item.append(name);
  for(const [action,label,disabled]of [['up','上移',index===0],['down','下移',index===rows.length-1],['remove','移除',false]]){
   const button=btn(action==='up'?'↑':action==='down'?'↓':'×',()=>{window.StandbyMediaHost.update(row.id,action);rerender()});
   button.disabled=disabled;button.title=label;button.setAttribute('aria-label',label+' '+row.name);item.append(button);
  }
  list.append(item);
 });
 panel.append(list);
}
let standbyEnvironmentBusy=false;
let standbyEnvironmentAt=0;
const ambientReadingBands={
 temperature:[
  [v=>v<16,'寒冷','cold'],[v=>v<20,'偏冷','cool'],[v=>v<=26,'舒适','balanced'],
  [v=>v<30,'偏热','warm'],[()=>true,'炎热','hot']
 ],
 'relative-humidity':[
  [v=>v<30,'干燥','dry'],[v=>v<40,'较干','warm'],[v=>v<=60,'适宜','balanced'],
  [v=>v<=70,'较湿','cool'],[()=>true,'潮湿','cold']
 ],
 'pm2.5-density':[
  [v=>v<=35,'空气清新','balanced'],[v=>v<=60,'空气良好','good'],[v=>v<=115,'轻度污染','warm'],
  [v=>v<=150,'中度污染','hot'],[()=>true,'严重污染','severe']
 ]
};
function paintStandbyEnvironment(panel,snapshot,measurements,status=''){
 const signature=JSON.stringify([snapshot.room,status,measurements.map(row=>[row.key,row.value,row.local,row.sourceRoom])]);
 if(signature===panel.dataset.signature)return;
 panel.dataset.signature=signature;
 const grid=el('div',undefined,'ambient-environment-grid');
 grid.dataset.count=String(measurements.length);
 grid.classList.add('has-temperature');
 const formatter=new Intl.NumberFormat(window.interfaceLanguage.language(),{maximumFractionDigits:1});
 for(const {key,label,unit,icon,value,sourceRoom,local} of measurements){
  const tile=el('section',undefined,'ambient-reading');
  tile.dataset.metric=key;
  tile.dataset.available=String(value!==null);
  const title=el('div',undefined,'ambient-reading-label');
  const air=key==='pm2.5-density';
  title.innerHTML=terminalIcon(air?'air':icon);
  title.append(el('span',air?'空气质量':label));
  if(air)title.title='PM2.5';
  if(value!==null&&!local)title.append(el('small',sourceRoom||'未分配','ambient-reading-source'));
  const number=el('div',undefined,'ambient-reading-value');
  const amount=el('div',undefined,'ambient-reading-amount');
  amount.append(el('strong',value===null?'--':formatter.format(value)),el('span',unit));
  number.append(amount);
  if(value!==null){
   const band=ambientReadingBands[key]?.find(([matches])=>matches(value));
   if(band){
    tile.dataset.band=band[2];
    number.append(el('span',band[1],'ambient-reading-grade'));
   }
  }
  tile.append(title,number);
  grid.append(tile);
 }
 panel.replaceChildren();
 if(snapshot.room&&snapshot.room!=='未知位置')panel.append(el('span',snapshot.room,'ambient-environment-room'));
 panel.append(grid);
 if(status)panel.append(el('p',status,'ambient-environment-status'));
}
async function refreshStandbyEnvironment(panel){
 if(standbyEnvironmentBusy||!state)return;
 standbyEnvironmentBusy=true;standbyEnvironmentAt=Date.now();
 const snapshot=state;
 try{
  const cached=dashboardInventoryCache;
  const data=cached?.id===snapshot.id&&Date.now()-cached.at<10000?cached.data:await readDashboardInventory(snapshot);
  if(panel.isConnected&&standbyMode==='thermometer')
   paintStandbyEnvironment(panel,snapshot,terminalEnvironment(data.devices||[],data.rooms||[],snapshot));
 }catch{
  if(panel.isConnected&&!panel.querySelector('[data-available="true"]'))
   paintStandbyEnvironment(panel,snapshot,terminalEnvironment([],[],snapshot),'暂时无法读取环境数据');
 }finally{standbyEnvironmentBusy=false}
}

const faceActions=['calm','look-left','happy','curious','look-right','wink','squint','laugh','surprised','nod','sleepy','double-blink','scan','calm'];
let faceAction=0,faceNext=0,standbyMode='';
standby=function(){
 const mode=standbyEffectiveMode();if(mode==='none')return;
 const panel=$('#standby');if(!panel.hidden&&standbyMode===mode)return;
 stopStandbyPlaylist();standbyMode=mode;panel.className='ambient '+mode;panel.replaceChildren();panel.dataset.mood='calm';
 if(mode==='thermometer'){
  const surface=el('div',undefined,'ambient-environment');
  const snapshot=state||{};
  paintStandbyEnvironment(surface,snapshot,terminalEnvironment([],[],snapshot),'正在读取环境数据…');
  panel.append(surface);void refreshStandbyEnvironment(surface);
 }
 if(mode==='eyes'){const face=el('div',undefined,'face-stage'),eyes=el('div',undefined,'eyes');eyes.append(el('i',undefined,'eye'),el('i',undefined,'eye'));face.append(eyes);panel.append(face);faceNext=Date.now()+3500}
 if(mode==='camera'){
  const picture=el('img');picture.id='standby-camera';picture.alt='摄像头实时预览';
  const current=state&&(state.terminals||[]).find(t=>t.id===state.id);
  const source=current&&terminalPreviewSource(state,current);
  if(source){
   picture.dataset.stream='true';attachTerminalPreview(picture,source);
   const visibility=new MutationObserver(()=>{if(panel.hidden||!picture.isConnected){clearTerminalPreview(picture);visibility.disconnect()}});
   visibility.observe(panel,{attributes:true,attributeFilter:['hidden'],childList:true});
  }
  panel.append(picture);appendLiveCaptions(panel,state?.id);
 }
 panel.hidden=false;if(standbyPlaylistModes.includes(mode))startStandbyPlaylist(panel,mode,undefined,mode==='scenery'?(standbyPlaylistSettings().scenerySeconds||12):undefined);panel.onclick=()=>{panel.hidden=true;lastTouch=Date.now()};
};
setInterval(async()=>{
 const panel=$('#standby');if(panel.hidden)return;
 if(standbyMode==='thermometer'&&Date.now()-standbyEnvironmentAt>=15000){const surface=panel.querySelector('.ambient-environment');if(surface)void refreshStandbyEnvironment(surface)}
 if(standbyMode==='eyes'&&!['thinking','speaking','listening'].includes(document.body?.dataset?.voice)&&Date.now()>=faceNext){panel.dataset.mood=faceActions[faceAction++%faceActions.length];faceNext=Date.now()+4000+(faceAction%3)*1200}
},700);
const standbyScreen=$('#standby');
let wakeGesture=false;
window.addEventListener('pointerdown',event=>{
 wakeGesture=!standbyScreen.hidden;
 if(wakeGesture)event.stopImmediatePropagation();
},true);
window.addEventListener('click',event=>{
 if(!wakeGesture&&standbyScreen.hidden)return;
 wakeGesture=false;
 event.stopImmediatePropagation();
 event.preventDefault();
 if(!standbyScreen.hidden)standbyScreen.onclick?.();
},true);

const previousHomeEvent=window.homeEvent;
window.homeEvent=event=>{previousHomeEvent(event);if(event.type==='voice_stage'){document.body.dataset.voice=event.stage;$('#standby').dataset.mood=event.stage==='thinking'?'focused':event.stage==='speaking'?'laugh':'calm'}if(event.type==='listening'){document.body.dataset.voice=Number(event.until)>Date.now()?'listening':'idle';$('#standby').dataset.mood='curious'}};

let attentionAt=0,attentionBusy=false;
setInterval(async()=>{
 const panel=$('#standby');if(panel.hidden||!standbyLocalSettings().wakeOnAttention||attentionBusy||Date.now()-attentionAt<8000||!state?.resources?.camera)return;
 attentionBusy=true;attentionAt=Date.now();try{const found=await api('attention.check');if(found.facing_terminal&&!panel.hidden){panel.hidden=true;lastTouch=Date.now()}}catch{}finally{attentionBusy=false}
},2000);
