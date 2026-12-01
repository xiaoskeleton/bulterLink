import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {randomUUID} from 'node:crypto';

export function monitorView(node,b){
 const row=rules.monitorViewer(b.session,b.cameras,node.id,Date.now());
 node.store.put('runtime/monitor-viewers/'+node.id+'/'+b.session,row);
 return {saved:true};
}

export async function deliverAttention(node,b){
 if(typeof b.delivery_id!=='string'||b.delivery_id.length>160||typeof b.text!=='string'||!b.text.trim()||b.text.length>700||
    typeof b.label!=='string'||b.label.length>12||typeof b.jpeg!=='string'||b.jpeg.length>800000||!b.jpeg.startsWith('/9j/')||typeof b.speak!=='boolean')throw Error('关注通知参数无效');
 if(b.monitor_terminal===node.id&&b.localReminder!==true)return {accepted:false,excluded:true};
 const key='attention-delivery/'+b.delivery_id,old=node.store.value(key);
 if(old){const {notification,seen,...receipt}=old;return {...receipt,deduplicated:true}}
 node.store.put(key,{accepted:true,status:'reserved',target:node.id,notification:b,seen:false,at:Date.now()});
 node.emit({...b,type:'attention_notification'});
 let audio={};
 if(b.speak)try{audio=await node.speech({text:b.text,_input_device:node.id,_reason:'短期关注检查结果通知'})}catch(error){audio={audio_error:error.message}}
 const receipt={accepted:true,status:'delivered',at:Date.now(),target:node.id,notification:b,seen:node.store.value(key)?.seen===true,...audio};
 node.store.put(key,receipt);const {notification,seen,...publicReceipt}=receipt;return publicReceipt;
}

export async function dispatchAttention(node,row){
 const key='assist/followups/'+row.id,task=node.store.value('config/attention/'+row.attention_id),state=node.store.value('runtime/attention/'+row.attention_id),at=Date.now();
 if(!node.running||!task||task.enabled===false||task.paused||task.expiresAt<=at||task.revision!==row.attention_revision||node.store.value('runtime/attention-foreground/'+(task.camera_terminal||task.camera),{})?.foreground===false||
    row.expires_at<=at||state?.status!=='watching'||state.label!==row.attention_label){node.store.put(key,{...row,status:'completed'});return}
 const terminals=node.domain.terminals(),viewers=Object.values(node.store.prefix('runtime/monitor-viewers/'));
 const presence=()=>[...node.assist.presence].map(([member_id,p])=>({...p,member_id,room_id:node.domain.roomId(p.source)}));
 let targets=rules.attentionNotificationTargets(task,viewers,terminals,presence(),at);
 if(!targets.some(t=>t.reason==='watching')&&task.creator_member_id&&!targets.some(t=>t.reason==='creator_room')){
  await node.assist.locateAttention({...row,member_id:task.creator_member_id});
  if(!node.running||node.store.value('config/attention/'+row.attention_id)?.revision!==task.revision)return;
  targets=rules.attentionNotificationTargets(task,Object.values(node.store.prefix('runtime/monitor-viewers/')),node.domain.terminals(),presence(),Date.now());
 }
 if(!targets.length)return;
 const token='attention:'+row.id+':'+row.first_at;
 const work=async()=>{
  const current=node.store.value(key),live=node.store.value('config/attention/'+row.attention_id),check=node.store.value('runtime/attention/'+row.attention_id);
  if(current?.status!=='watching'||current.first_at!==row.first_at||!live||live.revision!==task.revision||live.enabled===false||live.paused||live.expiresAt<=Date.now()||check?.status!=='watching'||check.label!==row.attention_label)return {skipped:true};
  const receipts={...current.deliveries};
  for(const target of targets){
   if(node.store.value('config/attention/'+row.attention_id)?.revision!==task.revision)break;
   if(receipts[target.id]?.accepted)continue;
   const body={delivery_id:token+':'+target.id,id:row.attention_id,camera:task.camera,monitor_terminal:task.camera_terminal||task.camera,localReminder:task.plan.localReminder,
    label:row.attention_label,text:row.note,jpeg:row.jpeg,speak:target.speak,reason:target.reason};
   try{receipts[target.id]=target.id===node.id?await deliverAttention(node,body):await node.mesh.command(target.id,'attention.deliver',body,15000)}catch(error){receipts[target.id]={error:error.message}}
  }
  const saved=node.store.value(key);
  if(saved?.first_at===row.first_at&&saved.status==='watching')node.store.put(key,{...saved,deliveries:receipts,status:targets.every(t=>receipts[t.id]?.accepted)?'notified':'watching',notified_at:Date.now()});
  return {deliveries:receipts};
 };
 return node.mesh.joined?node.mesh.withLease(token,work):work();
}

export function configureAttention(node,b){
 const id=b.attentionId;if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw Error('关注ID无效');
 const old=node.store.value('config/attention/'+id);if(!old||old.enabled===false||old.expiresAt<=Date.now())throw Error('关注已结束');
 if(b.expected_revision!==old.revision)throw Error('关注已更新，请重新打开高级设置');
 const plan=rules.attentionPlan(b.plan),revision=randomUUID();
 const creator=b.creator_member_id??old.creator_member_id??'';
 if(creator&&!node.assist.member(creator))throw Error('发起人必须是已建档的家人');
 const durationChanged=plan.durationMinutes!==old.plan?.durationMinutes;
 const configuration={...old,plan,creator_member_id:creator,revision,expiresAt:durationChanged?Date.now()+plan.durationMinutes*60000:old.expiresAt};
 node.store.put('config/attention/'+id,configuration);node.attention.buffers.delete(id);
 node.store.put('runtime/attention/'+id,{revision,status:'watching',usage:node.store.value('runtime/attention/'+id,{})?.usage,next_at:Date.now()+plan.intervalSeconds*1000});
 return {saved:true,configuration};
}

export function attentionInbox(node,b,ack=false){
 if(ack){const key='attention-delivery/'+b.delivery_id,old=node.store.value(key);if(old?.target===node.id)node.store.put(key,{...old,seen:true});return {saved:true}}
 return {notifications:Object.values(node.store.prefix('attention-delivery/')).filter(row=>row.target===node.id&&row.notification&&!row.seen&&Date.now()-row.at<3600000).slice(-8).map(row=>row.notification)};
}
