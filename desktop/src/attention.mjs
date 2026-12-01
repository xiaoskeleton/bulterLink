import {digest} from './crypto.mjs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {randomUUID} from 'node:crypto';
import {createKeyframeSheet} from './keyframes.mjs';

// Camera ownership determines the runner. Plans and decisions are shared with Android/iPhone.
export class Attention {
 constructor(node){this.n=node;this.pending=new Map();this.buffers=new Map();this.busy=new Set();this.saving=new Map();this.foreground=true}
 addUsage(id,usage){const key='runtime/attention/'+id,old=this.n.store.value(key,{});const total=rules.attentionUsage(old.usage,usage);if(usage)this.n.store.put(key,{...old,usage:total});return total}
 async plan(text){
  const result=await this.n.models.run('model',{_stage:'fast',request:{messages:[{role:'user',content:rules.attentionPlanPrompt(text)}],max_tokens:1800,temperature:0}});
  return {...rules.attentionPlan(result.choices?.[0]?.message?.content||''),_usage:result.usage};
 }
 async save(b){
  const id=b.attentionId||b.id||randomUUID(),text=typeof b.text==='string'?b.text.trim():'',camera=b.camera||this.n.id;
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(id)||!text||text.length>2000)throw Error('关注要求或ID无效');
  if(b.durationMinutes!==undefined&&(!Number.isSafeInteger(b.durationMinutes)||b.durationMinutes<1||b.durationMinutes>120))throw Error('关注任务最多120分钟');
  if(!this.n.domain.terminals().some(t=>t.id===camera))throw Error('机位不存在');
  this.capacity(camera,id);
  const token=randomUUID();this.saving.set(id,token);
  try{
   const generated=await this.plan(text),plan=rules.attentionPlan(generated);
   if(this.saving.get(id)!==token)throw Error('关注任务已停止或已被更新');
   this.capacity(camera,id);
   const at=Date.now(),configuration={camera,text,triggerMode:'quick_check',plan,revision:token,
    camera_terminal:this.n.inputs?.source(camera)?this.n.inputs.ownerId(camera):camera,creator_member_id:b._creator_member_id||'',creator_device:b._creator_device||this.n.id,createdAt:at,active_since:at,active_ms:0,expiresAt:at+(b.durationMinutes??plan.durationMinutes)*60000,enabled:true};
   this.n.store.put('config/attention/'+id,configuration);
   this.n.store.put('runtime/attention/'+id,{revision:token,status:'watching',usage:this.addUsage(id,generated._usage),next_at:at+plan.intervalSeconds*1000});
   this.buffers.delete(id);
   if(!this.foreground&&(configuration.camera_terminal||camera)===this.n.id)this.lifecycle({action:'pause',attentionId:id});
   return {id,configuration:this.n.store.value('config/attention/'+id)};
  }finally{if(this.saving.get(id)===token)this.saving.delete(id)}
 }
 capacity(camera,id){const targets=new Set(Object.entries(this.n.store.prefix('config/attention/')).filter(([key,a])=>key!=='config/attention/'+id&&a.enabled!==false&&a.expiresAt>Date.now()).map(([,a])=>a.camera));targets.add(camera);if(targets.size>2)throw Error('同时最多关注2个机位')}
 stop(id){if(!/^[A-Za-z0-9_-]{1,100}$/.test(id||''))throw Error('关注ID无效');this.saving.delete(id);this.buffers.delete(id);const task=this.n.store.value('config/attention/'+id);if(task)this.n.store.put('config/attention/'+id,{...task,enabled:false,expiresAt:Date.now()});return {stopped:true}}
 current(id,task){const live=this.n.store.value('config/attention/'+id);return this.n.running&&!this.n.store.value('config/model_runtime',{}).paused&&live?.enabled!==false&&!live?.paused&&live?.expiresAt>Date.now()&&this.n.store.value('runtime/attention-foreground/'+(live?.camera_terminal||live?.camera),{})?.foreground!==false&&live?.revision===task.revision&&live?.text===task.text}
 sample(camera,frame){
  if(!this.n.running||this.n.store.value('config/model_runtime',{}).paused)return;
  if(!this.foreground)this.lifecycle({action:'pause'});
  const at=Date.now();
  const tasks=Object.entries(this.n.store.prefix('config/attention/')).filter(([,t])=>t.enabled!==false&&!t.paused&&t.expiresAt>at&&t.camera===camera);
  const ids=new Set(tasks.map(([key])=>key.split('/').at(-1)));
  for(const [id,buffer] of this.buffers)if(buffer.camera===camera&&!ids.has(id))this.buffers.delete(id);
  for(const [key,task] of tasks){
   const id=key.split('/').at(-1);
   if(this.busy.has(id))continue;
   if(!task.plan){if(at>=(this.buffers.get(id)?.next||0))this.migrate(id,task);continue}
   let plan;try{plan=rules.attentionPlan(task.plan)}catch(error){this.n.log('attention_plan',error.message);continue}
   const previous=this.n.store.value('runtime/attention/'+id,{});
   let buffer=this.buffers.get(id);
   if(!buffer||buffer.revision!==task.revision){buffer={camera,revision:task.revision,frames:[],start:at,next:previous.revision===task.revision&&previous.next_at>at?previous.next_at:at+plan.intervalSeconds*1000};this.buffers.set(id,buffer)}
   if(frame&&(!buffer.latest||frame.time>buffer.latest.time))buffer.latest=frame;
   const spacing=plan.intervalSeconds*1000/Math.max(1,plan.frameCount-1);
   if(frame&&frame.time>=(buffer.frames.at(-1)?.time||0)+spacing || frame&&!buffer.frames.length)buffer.frames.push(frame);
   if(buffer.frames.length>plan.frameCount)buffer.frames.shift();
   if(at<buffer.next)continue;
   const candidates=[...buffer.frames,...(buffer.latest?[buffer.latest]:[])];
   const frames=rules.attentionFrames(candidates,plan,at,buffer.start-1);
   buffer.frames=[];buffer.start=at;buffer.next=at+plan.intervalSeconds*1000;
   if(frames.length!==plan.frameCount){this.n.store.put('runtime/attention/'+id,{...previous,revision:task.revision,status:'no_frames',label:'',count:0,next_at:buffer.next,error:'画面不足或采集中断，未判断为正常'});continue}
   this.busy.add(id);
   this.check(id,task,frames,buffer.next).catch(error=>{
    if(this.current(id,task))this.n.store.put('runtime/attention/'+id,{...previous,revision:task.revision,status:'error',usage:this.n.store.value('runtime/attention/'+id,{})?.usage,error:error.message,next_at:buffer.next,label:'',count:0});
   }).finally(()=>this.busy.delete(id));
  }
 }
 migrate(id,task){
  this.busy.add(id);
  const before=this.n.store.op('config/attention/'+id)?.clock;
  this.plan(task.text).then(plan=>{const live=this.n.store.op('config/attention/'+id);if(this.n.running&&live?.clock===before&&live.value.enabled!==false&&live.value.expiresAt>Date.now())this.n.store.put('config/attention/'+id,{...task,triggerMode:'quick_check',plan,revision:randomUUID(),createdAt:Date.now()})}).catch(error=>{this.n.log('attention_plan',error.message);this.buffers.set(id,{camera:task.camera,revision:task.revision,frames:[],start:Date.now(),next:Date.now()+30000})}).finally(()=>this.busy.delete(id));
 }
 focus(report=false){if(report)this.foregroundSeen=Date.now();const at=Date.now();return {terminal:this.n.id,now:at,tasks:Object.entries(this.n.store.prefix('config/attention/')).filter(([,t])=>(t.camera_terminal||t.camera)===this.n.id&&t.enabled!==false&&(t.paused||t.expiresAt>at)).map(([key,t])=>({...t,id:key.split('/').at(-1),runtime:this.n.store.value('runtime/attention/'+key.split('/').at(-1),{})}))}}
 setForeground(value){if(typeof value!=='boolean')throw Error('前台状态无效');this.foreground=value;this.n.store.put('runtime/attention-foreground/'+this.n.id,{foreground:value,at:Date.now()});return value?{changed:0}:this.lifecycle({action:'pause'})}
 lifecycle(b){let changed=0;const at=Date.now();if(b.action==='resume'){this.foreground=true;this.foregroundSeen=at;this.n.store.put('runtime/attention-foreground/'+this.n.id,{foreground:true,at})}for(const task of this.focus().tasks){if(b.attentionId&&task.id!==b.attentionId)continue;const next=rules.attentionLifecycle(task,b.action,at);if(!next)continue;delete next.runtime;delete next.id;next.revision=randomUUID();this.n.store.put('config/attention/'+task.id,next);const old=this.n.store.value('runtime/attention/'+task.id,{});this.n.store.put('runtime/attention/'+task.id,{...old,revision:next.revision,status:next.paused?'paused':next.enabled===false?'stopped':'watching',next_at:next.paused?0:at+next.plan.intervalSeconds*1000,label:'',count:0});this.buffers.delete(task.id);changed++}return {changed}}
 tick(){if(this.foreground&&this.foregroundSeen&&Date.now()-this.foregroundSeen>6000)this.setForeground(false);for(const [id,buffer] of this.buffers)if(!this.n.store.value('config/attention/'+id)?.enabled||this.n.store.value('config/attention/'+id)?.expiresAt<=Date.now())this.buffers.delete(id);for(const camera of new Set([...this.buffers.values()].map(b=>b.camera)))this.sample(camera,null)}
 async check(id,task,frames,next){
  const plan=rules.attentionPlan(task.plan),start=frames[0].time;
  const images=frames.map(f=>({jpeg:f.jpeg,time_ms:f.time,offset_ms:f.time-start}));
  const sheet=frames.length>1?await createKeyframeSheet(this.n.project,images):null;
  if(frames.length>1&&!sheet)throw Error('关注截图拼接失败');
  if(!this.current(id,task))return;
  const started=Date.now();let usage;
  const raw=await this.n.models.describe(sheet?[{jpeg:sheet,time_ms:start,offset_ms:0}]:images,rules.attentionCheckPrompt(plan),{
   references:[],onMedia:media=>{usage=media.usage},maxTokens:32,keyframeMontage:false,structuredVideo:false});
  this.addUsage(id,usage);
  if(!this.current(id,task))return;
  const old=this.n.store.value('runtime/attention/'+id,{}),decision=rules.attentionDecision(plan,old.revision===task.revision?old:{},raw,Date.now());
  const state={...decision,usage:old.usage||rules.attentionUsage({},null),revision:task.revision,status:'watching',next_at:next,elapsed_ms:Date.now()-started,frame_times:frames.map(f=>f.time),error:''};
  delete state.steps;
  this.n.store.put('runtime/attention/'+id,state);
  // Invalidate queued notices when the situation changes, including evidence becoming unavailable.
  const noticeKey='assist/followups/'+digest('attention:'+id).slice(0,24),notice=this.n.store.value(noticeKey);
  if(notice?.attention_id===id&&notice.attention_label!==decision.label&&notice.status==='watching')this.n.store.put(noticeKey,{...notice,status:'completed'});
  let evidence='';
  for(const step of decision.steps){
   if(!this.current(id,task))break;
   if(!evidence)evidence=this.n.record('attention_check',{attention_id:id,camera:task.camera,label:decision.label,uncertain:decision.uncertain,frame_times:state.frame_times,elapsed_ms:state.elapsed_ms}).key;
   if(step.type==='record')this.n.record('attention_step',{attention_id:id,label:decision.label,text:step.text,evidence});
   if(step.type==='review'){
    // A full task is entered only for a generated review branch. It must stay silent until a resident is located.
    const answer=await this.n.agent.run({mode:'task',text:'短期关注快速检查待复核，不是住户新指令。禁止播报或控制设备；只查证，最终reply必须严格为确认、未确认、无法判断之一。确认是直接证据支持当前检查标签。'+JSON.stringify({requirement:task.text,label:decision.label,instruction:step.text,camera:task.camera,evidence}),inputDevice:task.camera,_background_task:true,_attention_review:true,_attention_id:id});
    this.n.record('attention_review',{attention_id:id,evidence,reply:answer.reply||''});
    if(answer.reply?.trim()!=='确认')break;
   }
   if(step.type==='notify'){const notice=rules.attentionNotice(id,task,decision.label,step.text,Date.now(),evidence);this.n.store.put(noticeKey,{...notice,id:noticeKey.split('/').at(-1),jpeg:frames.at(-1).jpeg});}
   if(step.type==='stop')this.stop(id);
  }
 }
}
