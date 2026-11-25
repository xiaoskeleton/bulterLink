const SCROLL_MORE_LABEL='滚动加载更多';
class ScrollMoreHint extends HTMLElement {
 connectedCallback(){
  this.observer=new IntersectionObserver(entries=>{
   this.near=entries.some(entry=>entry.isIntersecting);
   if(this.near)void this.loadMore();
  },{rootMargin:'0px 0px 40px'});
  this.observer.observe(this);
  this.onContinue=event=>{
   if(this.near&&(event.type!=='wheel'||event.deltaY>0))void this.loadMore();
  };
  for(const type of ['wheel','touchend','scroll'])document.addEventListener(type,this.onContinue,{capture:true,passive:true});
 }
 disconnectedCallback(){
  this.observer?.disconnect();
  for(const type of ['wheel','touchend','scroll'])document.removeEventListener(type,this.onContinue,true);
  this.near=false;
 }
 async loadMore(){
  if(this.hidden||this.disabled||this.loading||!this.isConnected||Date.now()<(this.nextLoadAt||0))return;
  const before=this.getBoundingClientRect().top;
  this.loading=true;this.textContent='正在加载…';
  try{await this.load()}catch(error){if(this.isConnected)notify(error.message,false,'global','error')}
  finally{
   this.loading=false;
   if(this.textContent===window.interfaceLanguage.translate('正在加载…')||this.textContent==='正在加载…')this.textContent=SCROLL_MORE_LABEL;
   this.nextLoadAt=Date.now()+350;
   if(this.isConnected&&!this.hidden&&this.getBoundingClientRect().top>before+2){
    const observer=this.observer;
    setTimeout(()=>{if(this.isConnected&&!this.hidden&&observer===this.observer){observer.unobserve(this);observer.observe(this)}},360);
   }
  }
 }
}
customElements.define('scroll-more-hint',ScrollMoreHint);
function scrollMore(load,cls=''){
 const hint=el('scroll-more-hint',SCROLL_MORE_LABEL,cls);
 hint.load=load;hint.hidden=true;return hint;
}
