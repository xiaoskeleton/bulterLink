// The desktop service owns capture. The shared player consumes one stream per source.
(()=>{
 async function setCapture(audio,video){
  const snapshot=(typeof state!=='undefined'&&state)||await api('state');
  await api('terminal.capture',{device:snapshot.id,audio,video});
  scheduleRefresh();
  window.dispatchEvent(new Event('desktop-capture-changed'));
 }
 window.desktopCapture={
  get active(){
   const capture=typeof state!=='undefined'&&state?.resources?.capture;
   return !!(capture?.camera||capture?.microphone_active);
  },
  start({audio=true,video=true}={}){return setCapture(audio,video)},
  stop(){return setCapture(false,false)},
  showPreview(container){
   const snapshot=typeof state!=='undefined'&&state;
   if(!snapshot)return;
   const image=dashboardPreviewImage(snapshot,{id:snapshot.id,self:true});
   image.className='desktop-native-preview';
   image.alt='电脑摄像头实时画面';
   container.append(image);
  }
 };
 standby=()=>{const overlay=document.querySelector('#standby');if(overlay)overlay.hidden=true};
 window.addEventListener('desktop-event',({detail})=>{
  if(detail.type==='changed')window.dispatchEvent(new Event('desktop-capture-changed'));
 });
})();
