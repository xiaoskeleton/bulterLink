function capturePageScroll(root){
 const rows=[],home=root.dataset.page==='总览';
 const nodes=home?root.querySelectorAll('[data-scroll-key]'):root.querySelectorAll('*');
 for(const node of [root,...nodes]){
  if(!node.scrollTop&&!node.scrollLeft)continue;
  const path=[];
  if(!node.dataset.scrollKey)for(let p=node;p!==root;p=p.parentElement)path.unshift([...p.parentElement.children].indexOf(p));
  rows.push({path,top:node.scrollTop,left:node.scrollLeft,key:node.dataset.scrollKey||''});
 }
 return rows;
}
function restorePageScroll(root,rows){
 for(const row of rows){
  let node=row.key?root.querySelector('[data-scroll-key="'+CSS.escape(row.key)+'"]'):root;
  if(!row.key)for(const index of row.path)node=node?.children[index];
  if(node){node.scrollTop=row.top;node.scrollLeft=row.left}
 }
}
let pageScrollRefreshTimer,homeTouchPointer=null;
function pageRefreshHeld(){return homeDashboardDragBusy||homeTouchPointer!==null||Date.now()<(window.pageScrollingUntil||0)}
function holdScrollRefresh(){
 window.pageScrollingUntil=Date.now()+350;
 clearTimeout(pageScrollRefreshTimer);
 pageScrollRefreshTimer=setTimeout(()=>{if(typeof refresh==='function')refresh()},400);
}
document.querySelector('main')?.addEventListener('scroll',event=>{
 holdScrollRefresh();
 if(event.target.closest?.('.control-devices,.control-layout,.home-device-thumbnails'))touchHomeRoomView();
},{capture:true,passive:true});
document.addEventListener('pointerdown',event=>{
 if(event.pointerType!=='mouse'&&event.isPrimary&&event.target.closest('.home-device-lane,.home-device-thumbnails'))homeTouchPointer=event.pointerId;
},{passive:true,capture:true});
for(const type of ['pointerup','pointercancel'])window.addEventListener(type,event=>{
 if(homeTouchPointer!==event.pointerId)return;
 homeTouchPointer=null;holdScrollRefresh();
},{passive:true,capture:true});
window.addEventListener('blur',()=>{if(homeTouchPointer!==null){homeTouchPointer=null;holdScrollRefresh()}});
