// The desktop service owns capture and playback; pages only display and control it.
(()=>{window.desktopCapture={get active(){const c=typeof state!=='undefined'&&state?.resources?.capture;return !!(c?.camera||c?.microphone_active)},async start({audio=true,video=true}={}){const s=typeof state!=='undefined'&&state||await api('state');await api('terminal.capture',{device:s.id,audio,video});scheduleRefresh();window.dispatchEvent(new Event('desktop-capture-changed'))},async stop(){const s=typeof state!=='undefined'&&state||await api('state');await api('terminal.capture',{device:s.id,audio:false,video:false});scheduleRefresh();window.dispatchEvent(new Event('desktop-capture-changed'))},showPreview(container){const img=document.createElement('img');img.className='desktop-native-preview';img.alt='电脑摄像头实时画面';img.dataset.background='true';if(window.desktopLastFrame)img.src=window.desktopLastFrame;container.append(img);const observer=new MutationObserver(()=>{if(!container.isConnected){img.removeAttribute('src');observer.disconnect()}});observer.observe(document.body,{childList:true,subtree:true})}};standby=()=>{const overlay=document.querySelector('#standby');if(overlay)overlay.hidden=true};window.addEventListener('desktop-event',({detail:e})=>{if(e.type==='changed')window.dispatchEvent(new Event('desktop-capture-changed'))});let lastFrameAt=0,previewEpoch=0,polling=false,pendingFrame,painting=false;
function paintFrame(url){
 const previous=window.desktopLastFrame;
 window.desktopLastFrame=url;
 lastFrameAt=Date.now();
 for(const image of document.querySelectorAll('img[data-background]')){
  image.src=url;
  const stamp=image.parentElement?.querySelector('.frame-stamp');
  if(stamp)stamp.textContent=new Date().toLocaleTimeString('zh-CN')+' · 实时';
 }
 if(previous?.startsWith('blob:'))requestAnimationFrame(()=>URL.revokeObjectURL(previous));
}
window.addEventListener('desktop-event',({detail})=>{
 if(detail.type!=='desktop_preview_stopped')return;
 previewEpoch++;
 lastFrameAt=0;
 pendingFrame=null;
 const previous=window.desktopLastFrame;
 window.desktopLastFrame=null;
 if(previous?.startsWith('blob:'))URL.revokeObjectURL(previous);
 for(const image of document.querySelectorAll('img[data-background]'))image.removeAttribute('src');
});
window.addEventListener('desktop-frame',({detail})=>{
 pendingFrame=detail;
 if(painting)return;
 painting=true;
 requestAnimationFrame(()=>{
  painting=false;
  if(!pendingFrame)return;
  const frame=pendingFrame;
  pendingFrame=null;
  paintFrame(URL.createObjectURL(new Blob([frame],{type:'image/jpeg'})));
 });
});
setInterval(async()=>{
 if(polling||document.hidden||Date.now()-lastFrameAt<1500||!document.querySelector('img[data-background]'))return;
 polling=true;
 const epoch=previewEpoch,started=Date.now();
 try{
  const frame=await desktopRequest('/ui/command',{operation:'camera.preview',data:{}});
  if(epoch===previewEpoch&&lastFrameAt<started&&frame.jpeg)paintFrame('data:image/jpeg;base64,'+frame.jpeg);
 }catch{}finally{polling=false}
},1000);
})();
