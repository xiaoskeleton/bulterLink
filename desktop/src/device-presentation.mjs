import cards from '../../app/src/main/assets/core/device-presentation.js';

export class DevicePresentations {
 constructor(node){this.node=node;this.active=new Map();this.recent=new Map();}
 adapt({key,input}){
  if(!/^v1-[0-9a-f]{1,8}$/.test(key))throw Error('设备展示配置标识无效');
  const data=cards.presentationInput(input);
  const store=this.node.store;
  const saved=store.value('config/device_cards',{}).profiles?.[key];
  if(saved)return{profile:cards.validateProfile(saved,data),cached:true};
  if(this.active.has(key))return this.active.get(key);
  const now=Date.now();
  for(const [id,at] of this.recent)if(now-at>=600000)this.recent.delete(id);
  if(this.active.size>=1||this.recent.has(key)||this.recent.size>=8)throw Error('设备适配暂缓，请稍后重试');
  this.recent.set(key,now);
  const job=(async()=>{
   const reply=await this.node.models.run('model',{_stage:'task',request:cards.request(data)});
   const profile=cards.accept(reply,data);
   store.configure('device_cards',{profiles:{[key]:profile}},{patch:true});
   this.node.emit({type:'changed',key:'config/device_cards'});
   return{profile};
  })().finally(()=>this.active.delete(key));
  this.active.set(key,job);
  return job;
 }
}
