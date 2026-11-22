const standbyScenes=[
 {id:'coast',name:'海岸浪花'},
 {id:'clouds',name:'流云延时'},
 {id:'desert',name:'荒漠日落'}
];
const standbyPlaylistModes=['local-photos','local-videos','scenic-videos'];
function standbyPlaylistSettings(){
 try{return JSON.parse(localStorage.getItem('standby-playlist')||'{}')||{}}catch{return {}}
}
function standbyEffectiveMode(){
 const mode=standbyPlaylistSettings().mode;
 return window.StandbyMediaHost&&standbyPlaylistModes.includes(mode)?mode:cfg('standby').mode||'black';
}
function standbyLocalItems(){
 try{return JSON.parse(window.StandbyMediaHost?.list()||'[]')}catch{return []}
}
function standbyPlaylistItems(mode,sceneIds=standbyPlaylistSettings().scenes){
 if(mode==='scenic-videos')return standbyScenes.filter(row=>!Array.isArray(sceneIds)||sceneIds.includes(row.id))
  .map(row=>({...row,url:'/standby-scenes/'+row.id+'.mp4'}));
 return standbyLocalItems().filter(row=>row.kind===(mode==='local-photos'?'photo':'video'))
  .map(row=>({...row,url:'/standby-local/'+row.id}));
}
let stopStandbyPlaylist=()=>{};
function startStandbyPlaylist(panel,mode,items=standbyPlaylistItems(mode),seconds=standbyPlaylistSettings().seconds){
 stopStandbyPlaylist();
 let timer,index=0,failures=0,active=null;
 const photo=mode==='local-photos';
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
 if(photo){const seconds=field(panel,'每张显示（秒）',selection.seconds,'number');seconds.min='3';seconds.max='120';seconds.oninput=()=>{selection.seconds=Number(seconds.value)}}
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
const faceActions=['calm','look-left','happy','curious','look-right','wink','squint','laugh','surprised','nod','sleepy','double-blink','scan','calm'];
let faceAction=0,faceNext=0,standbyMode='',standbyFrameBusy=false,standbyFrameAt=0;
standby=function(){
 const mode=standbyEffectiveMode();if(mode==='none')return;
 const panel=$('#standby');if(!panel.hidden&&standbyMode===mode)return;
 stopStandbyPlaylist();standbyMode=mode;panel.className='ambient '+mode;panel.replaceChildren();panel.dataset.mood='calm';
 if(mode==='eyes'){const face=el('div',undefined,'face-stage'),eyes=el('div',undefined,'eyes');eyes.append(el('i',undefined,'eye'),el('i',undefined,'eye'));face.append(eyes);panel.append(face);faceNext=Date.now()+3500}
 if(mode==='camera'){const picture=el('img');picture.id='standby-camera';picture.alt='';panel.append(picture);appendLiveCaptions(panel,state?.id);standbyFrameAt=0}
 if(mode==='scenery'){panel.innerHTML='<svg viewBox="0 0 1600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="ambient-sky" x2="0" y2="1"><stop stop-color="#1d304b"/><stop offset="1" stop-color="#d6a681"/></linearGradient><linearGradient id="ambient-water" x2="0" y2="1"><stop stop-color="#426776"/><stop offset="1" stop-color="#101f31"/></linearGradient></defs><path fill="url(#ambient-sky)" d="M0 0h1600v800H0z"/><circle cx="1180" cy="210" r="54" fill="#f8d9a9"/><path fill="#6d7e8e" d="m-100 640 350-360 290 220 310-290 290 300 310-230 250 430z"/><path fill="#354e65" d="m-100 680 390-290 340 260 310-300 300 250 300-200 250 360z"/><path fill="url(#ambient-water)" d="M0 650q400-60 800 0t800 0v150H0z"/><path class="water-shine" d="M700 720h420m-330 25h290m-200 25h150" stroke="#deb49144" stroke-width="3"/></svg>'}
 panel.hidden=false;if(standbyPlaylistModes.includes(mode))startStandbyPlaylist(panel,mode);panel.onclick=()=>{panel.hidden=true;lastTouch=Date.now()};
};
setInterval(async()=>{
 const panel=$('#standby');if(panel.hidden)return;
 if(standbyMode==='eyes'&&!['thinking','speaking','listening'].includes(document.body?.dataset?.voice)&&Date.now()>=faceNext){panel.dataset.mood=faceActions[faceAction++%faceActions.length];faceNext=Date.now()+4000+(faceAction%3)*1200}
 if(standbyMode==='camera'&&!standbyFrameBusy&&Date.now()-standbyFrameAt>2000){standbyFrameBusy=true;standbyFrameAt=Date.now();try{const r=await api('camera.preview');const img=$('#standby-camera');if(img&&!panel.hidden)img.src='data:image/jpeg;base64,'+r.jpeg}catch{}finally{standbyFrameBusy=false}}
},700);
const previousHomeEvent=window.homeEvent;
window.homeEvent=event=>{previousHomeEvent(event);if(event.type==='voice_stage'){document.body.dataset.voice=event.stage;$('#standby').dataset.mood=event.stage==='thinking'?'focused':event.stage==='speaking'?'laugh':'calm'}if(event.type==='listening'){document.body.dataset.voice=Number(event.until)>Date.now()?'listening':'idle';$('#standby').dataset.mood='curious'}};

let attentionAt=0,attentionBusy=false;
setInterval(async()=>{
 const panel=$('#standby');if(panel.hidden||!cfg('standby').wakeOnAttention||attentionBusy||Date.now()-attentionAt<8000||!state?.resources?.camera)return;
 attentionBusy=true;attentionAt=Date.now();try{const found=await api('attention.check');if(found.facing_terminal&&!panel.hidden){panel.hidden=true;lastTouch=Date.now()}}catch{}finally{attentionBusy=false}
},2000);
