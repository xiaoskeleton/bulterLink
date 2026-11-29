import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {desktopPython} from './desktop-platform.mjs';
import {observedMemberOrder} from './observed-members.mjs';
import{ReadCache}from'./cache.mjs';import{spawn}from'node:child_process';import path from'node:path';import{digest}from'./crypto.mjs';
export class MemberReferences{
 constructor(n){this.n=n;this.cache=new ReadCache({bytes:8*1024*1024,entries:16,maxEntry:1024*1024});this.pending=new Map()}
 sheet(photos,{objectGrid=false}={}){return new Promise((resolve,reject)=>{const p=spawn(desktopPython(this.n.project),[path.join(this.n.project,'desktop/src/reference-sheet.py')],{windowsHide:true,env:{...process.env,PYTHONUTF8:'1'},stdio:['pipe','pipe','pipe']});let out='',error='';const timer=setTimeout(()=>{p.kill();reject(Error('参考图拼接超时'))},10000);p.stdout.on('data',b=>{out+=b;if(out.length>2000000)p.kill()});p.stderr.on('data',b=>error+=b.toString().slice(0,200));p.on('error',reject);p.on('close',code=>{clearTimeout(timer);if(code!==0)return reject(Error('参考图拼接失败'));try{resolve(JSON.parse(out))}catch(e){reject(e)}});p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify({photos,objectGrid}))})}
 async member(id,{includeLast=false,stableLast=false}={}){const last=includeLast?this.n.store.value('person-appearance/last/'+id):null,primary=this.n.store.op('people/'+id+'/appearance'),photos=this.n.domain.media(id).filter(m=>m.type?.startsWith('image/')&&m.enabled!==false&&(rules.personAppearanceSupplementsEnabled()||!rules.isSupplementalPortrait(m))&&(m.portrait_role!=='body'||m.id===primary?.value?.media_id)).sort((a,b)=>Number(b.id===(primary?.value?.media_id||primary?.value?.id))-Number(a.id===(primary?.value?.media_id||primary?.value?.id))||a.id.localeCompare(b.id)).slice(0,5),version=digest([primary?.clock,stableLast?(last?.clothing_observation?.text||Boolean(last?.jpeg)):last?.at,photos.map(m=>[m.id,this.n.store.op('people/'+id+'/media/'+m.id)?.clock])]),key=id+':'+(stableLast?'stable:':'')+version,old=this.cache.get(key);if(old)return old;if(this.pending.has(key))return this.pending.get(key);const job=(async()=>{const inputs=[],ids=[];for(const m of photos)try{const owner=m.asset_owner_id;if(owner&&owner!==this.n.id&&!this.n.mesh.live().some(p=>p.id===owner)&&!this.n.memberReplicas?.has({memberId:id,kind:'media',id:m.id}))continue;const value=await this.n.domain.assetRead({memberId:id,kind:'media',id:m.id},true);if(value.data){inputs.push(value.data);ids.push(m.id)}}catch{}if(!inputs.length&&primary&&!primary.deleted&&primary.value?.data){inputs.push(primary.value.data);ids.push(primary.value.media_id||primary.value.id||'legacy-primary')}const formal=inputs.length;if(last?.jpeg)inputs.push(last.jpeg);if(!inputs.length)throw Error('没有可读取的成员参考照片');const sheet=await this.sheet(inputs),cell=last?.jpeg?sheet.indices?.indexOf(formal)??-1:-1,result={...sheet,photo_ids:ids,version,partial:formal<photos.length,...(cell>=0?{last_seen_cell:cell+1,last_seen_at:last.at,last_seen_clothing:last.clothing}:{})};this.cache.set(key,result,result.partial?30000:3600000);return result})().finally(()=>this.pending.delete(key));this.pending.set(key,job);return job}
 async build(camera,{limit=8,stable=false}={}){
  const references=[],members=[],unavailable=[];
  const profiles=Object.entries(this.n.store.prefix('people/%/profile',200));
  const ordered=observedMemberOrder(this.n.store,profiles,camera);
  if(stable)ordered.sort(([a,p],[b,q])=>Number(p.status==='observed')-Number(q.status==='observed')||a.localeCompare(b));
  for(const [key,profile] of ordered){
   if(profile.deleted)continue;
   const id=profile.id||key.split('/')[1];
   if(!this.n.store.op('people/'+id+'/appearance')&&!this.n.domain.media(id).some(m=>m.type?.startsWith('image/'))&&!this.n.store.value('person-appearance/last/'+id))continue;
   if(members.length>=limit||(profile.status==='observed'&&members.length>=6&&!camera)){
    unavailable.push({member_id:id,reason:'成员参考图数量上限'});
    continue;
   }
   try{
    const sheet=await this.member(id,{includeLast:true,stableLast:stable});
    const records=profile.status==='observed'?[]:
     this.n.knowledge.read({kind:'person',id,name:profile.name,limit:16}).records;
    const spouses=profile.kind==='person'?this.n.store.eventDb?.relations?.core('person',id).spouses||[]:[];
    const reference=rules.visualMemberReference(profile,records,spouses,'P'+(members.length+1),sheet.photo_count);
    references.push({type:'text',text:reference.text+rules.visualMemberLastSeen(sheet)},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+sheet.data}});
    members.push({member_id:id,status:profile.status||'family',kind:profile.kind,name:profile.name,
     photo_count:sheet.photo_count,photo_ids:sheet.photo_ids,image_version:digest([sheet.version,sheet.photo_ids]),version:stable?digest([sheet.version,sheet.photo_ids,reference.text.replace(/member_id=P[1-8]/,'member_id')]):sheet.version,
     reference_bytes:Math.floor(sheet.data.length*3/4),partial:sheet.partial,
     basic_profile_attached:reference.has_basics,core_archive_records:reference.archive_count});
   }catch(error){unavailable.push({member_id:id,reason:error.message})}
  }
  return {references,members,unavailable};
 }
}
