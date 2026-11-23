import {readFileSync} from 'node:fs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const prompt=readFileSync(new URL('../../app/src/main/assets/video-association-prompt.txt',import.meta.url),'utf8');

export class VideoAssociation {
 active=false;
 constructor(node){this.node=node;}
 async run(prefix,entries,sightings,candidates,source){
  if(this.active||!entries?.length)return;
  const n=this.node;
  entries=entries.filter(({row})=>rules.videoAssociationNeeded(row,sightings,n.store.value('runtime/video-association/'+row.id)));
  const input=rules.videoAssociationInput(entries.map(x=>x.row),sightings,candidates);
  if(!input)return;
  this.active=true;
  try{
   const request=rules.videoAssociationRequest(prefix,input,prompt);
   if(!source?.call_id||!source.route)return;
   const original=await this.readOriginal(source.call_id,source.route.provider);
   const answer=original?.response?.choices?.[0]?.message?.content;
   if(!original?.request?.messages?.length||!answer)return;
   const review=await n.models.run('vision',{_stage:'vision',_route_stage:'vision',_vision_route:source.route,request:{
    messages:[...original.request.messages,{role:'assistant',content:answer},request.messages[1]],
    max_tokens:request.max_tokens
   }});
   const response=JSON.parse((review.choices?.[0]?.message?.content||'').trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));
   if(!Array.isArray(response.links))throw Error('事件关联输出格式异常');
   for(const edit of rules.videoAssociationEdits(response,input)){
    const target=entries[edit.index];
    for(const key of target?.keys||[]){
     const live=n.store.value(key);
     if(live?.evidence?.event_key!==target.row.evidence.event_key)continue;
     const merged=rules.mergeVideoAssociation(live,edit);
     if(merged)n.store.put(key,merged);
    }
   }
   for(const {row,keys} of entries)if(keys.every(key=>n.store.value(key)?.evidence?.event_key===row.evidence.event_key))n.store.put('runtime/video-association/'+row.id,{at:row.observed_ms,identities:rules.videoAssociationSignature(sightings)});
  }catch(error){n.log('video_association',error.message)}
  finally{this.active=false;}
 }
 async readOriginal(callId,provider){
  try{
   const get=offset=>{
    const query={call_id:callId,offset};
    return !provider||provider===this.node.id?this.node.modelTraces.read(query):this.node.mesh.resource(provider,'model.trace.read',query,4000);
   };
   let chunk=await get(0);
   if(chunk.total>10000000)return null;
   const parts=[Buffer.from(chunk.data,'base64')];
   while(chunk.next_offset<chunk.total){
    const offset=chunk.next_offset;
    chunk=await get(offset);
    if(chunk.next_offset<=offset)return null;
    parts.push(Buffer.from(chunk.data,'base64'));
   }
   return JSON.parse(Buffer.concat(parts).toString('utf8'));
  }catch{return null;}
 }
}
