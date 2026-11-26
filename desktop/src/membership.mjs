import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import{randomUUID,randomBytes}from'node:crypto';import{digest}from'./crypto.mjs';
export class Membership{
 constructor(n){this.n=n;this.confirmations=new Map()}
 removed(id){return this.n.store.value('mesh/members/'+id)?.status==='removed'}
 status(){return{removed:this.n.store.meta('membership:removed',false)||this.removed(this.n.id)}}
 preview(b){const target=this.n.domain.terminals().find(t=>t.id===b.device&&!t.external)||this.n.enrollment.internetTerminals().find(t=>t.id===b.device);if(!target)throw Error('终端不存在');const token=randomUUID();this.confirmations.set(token,{id:target.id,until:Date.now()+120000});return{token,id:target.id,name:target.name,room:target.room,self:target.self}}
 async remove(b){const confirmation=this.confirmations.get(b.token);if(!b.confirmed||!confirmation||confirmation.id!==b.device||confirmation.until<Date.now())throw Error('请在醒目的确认弹窗中确认移出终端');this.confirmations.delete(b.token);const peer=this.n.mesh.live().find(p=>p.id===b.device);const key='mesh/members/'+b.device,remote=this.n.store.value(key)?.access==='internet',revoke=()=>this.n.store.put(key,{id:b.device,status:'removed',removed_at:new Date().toISOString(),actor:this.n.id});const op=remote?revoke():await this.n.mesh.withLease('membership:'+b.device,async()=>revoke());if(peer)try{await this.n.crypto.call(peer.url,'/command',{operation:'terminal.removed',data:{op}},4000)}catch{};this.apply();return{removed:true,device:b.device}}
 accept(b){if(this.n.private.joiningFamily)return{join_required:true};const op=b.op;if(op?.key!=='mesh/members/'+this.n.id||op.value?.status!=='removed')throw Error('移出记录无效');this.n.store.merge([op]);this.apply();return{removed:true}}
 denied(id){const op=this.n.store.op('mesh/members/'+id);return{removed:true,id:this.n.id,membership_op:op,ops:op?[op]:[],cursor:0,ack:0,has_more:false,resources:{service_running:false},members:[]}}
 apply(){if(this.n.private.joiningFamily)return;for(const id of this.n.mesh.members)if(this.removed(id))this.n.mesh.members.delete(id);if(this.removed(this.n.id)&&!this.n.store.meta('membership:removed',false)){this.n.store.setMeta('membership:removed',true);this.n.emit({type:'membership_removed'});setTimeout(()=>this.n.stop().catch(()=>{}),200)}}
 invitation(){if(this.status().removed)throw Error('已退出家庭，无法发出邀请');const token=randomBytes(24).toString('hex');this.n.store.put('mesh/invitations/'+digest(token),{expires_at:Date.now()+86400000,issued_by:this.n.id});return{familyKey:JSON.stringify({familyKey:this.n.crypto.secret,token}),expires_at:Date.now()+86400000}}
 async join(b){
  if(this.status().removed||!this.n.running)throw Error('已移出的终端不能签发加入许可');
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(b.id))throw Error('终端ID无效');
  const token=digest(String(b.token||'')),key='mesh/invitations/'+token;
  const read=()=>{
   const invite=this.n.store.value(key);
   const approval=meshRules.invitation(invite,b.id,b._sender,this.n.id,Date.now());
   if(approval==='invalid')throw Error('邀请已失效，请从家庭内的终端重新获取邀请');
   if(approval==='wrong-issuer')throw Error('请通过接收申请的终端完成入网');
   return {invite,approval};
  };
  const consume=()=>{
   const {invite:current}=read();
   const receipt=op=>{
    if(!current.gateway_id)return {joined:true,op};
    const assignment='room-assignments/'+b.id;
    const assigned=this.n.store.value(assignment)?.room_id;
    const roomIds=new Set([assigned,this.n.domain?.roomId?.(b.id)].filter(Boolean));
    const keys=[assignment,'terminal-labels/'+b.id,'config/appearance','config/household','config/voice','config/pipeline','config/video','config/model_runtime'];
    for(const id of roomIds)keys.push('rooms/'+id,'room-labels/'+id,'room-aliases/'+id);
    return {joined:true,op,setup_ops:keys.map(key=>this.n.store.op(key)).filter(Boolean)};
   };
   if(current.used_by){
    const op=this.n.store.op('mesh/members/'+b.id);
    if(!this.removed(b.id)&&op?.value?.status==='active')return receipt(op);
    throw Error('邀请已失效');
   }
   if(current.gateway_id)this.n.enrollment.linkLan(current.gateway_id,b.id);
   const op=this.n.store.put('mesh/members/'+b.id,{id:b.id,status:'active',joined_at:new Date().toISOString(),actor:this.n.id});
   this.n.store.put(key,{...current,used_by:b.id});
   this.n.mesh.members.add(b.id);this.n.mesh.rememberMembers([]);
   return receipt(op);
  };
  if(read().approval==='issuer')return consume();
  return this.n.mesh.withLease('join:'+token,consume);
 }
}
export function parseInvitation(value){try{const parsed=JSON.parse(value);if(parsed.familyKey)return parsed}catch{}return{familyKey:value}}
