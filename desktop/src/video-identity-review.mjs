import {readFileSync} from 'node:fs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const instructions=readFileSync(new URL('../../app/src/main/assets/video-identity-review-prompt.txt',import.meta.url),'utf8');

const recentProbes=new WeakMap();

export async function reviewVideoIdentity(node,analysis,frames,camera,ongoing,objectAnalysis){
 const rows=analysis.sightings||[],people={};
 for(const event of ongoing){
  if(!event.member_id)continue;
  const profile=node.store.value('people/'+event.member_id+'/profile');
  if(profile?.kind==='person'&&!['removed','merged'].includes(profile.status))people[event.member_id]=profile.name;
 }
 const confirmed=rules.applyVideoEventContinuity(analysis,ongoing,camera,people);
 let last=recentProbes.get(node);
 if(!last){last=new Map();recentProbes.set(node,last)}
 const at=frames[0]?.time_ms??Date.now();
 const items=rules.videoIdentityReviewItems(rows,confirmed,at-(last.get(camera)||0)>=60000);
 if(items.some(item=>item.probe))last.set(camera,at);
 if(!items.length||!frames.length)return new Set(confirmed);
 const needPerson=items.some(item=>item.kind==='person'),needObjects=items.some(item=>item.kind==='object');
 const catalog=needObjects?[...new Map([...(objectAnalysis.hints?.candidates||[]),...(objectAnalysis.hints?.nearby_catalog||[])]
  .map(row=>{const id=row.object_id||row.track_id||row.id;return [id,{id,name:row.name,position:row.position,label:row.label}]}).filter(([id])=>id)).values()].slice(0,18):[];
 let answer='',personIds=[];
 try{
  const bundle=needPerson?await node.models.memberReferences.build(camera):{references:[],members:[]};
  personIds=bundle.members.map(member=>member.member_id);
  if(personIds.length||catalog.length){
   const sample=rules.portraitFrameIndices(frames.length).map(index=>frames[index]);
   answer=await node.models.describe(sample,instructions+'\n'+JSON.stringify({items,object_candidates:catalog}),
    {references:[...bundle.references,...(node.personAppearance?.recentReferences(personIds,camera,at)||[])],sceneReference:needObjects?objectAnalysis.references:[],maxTokens:340});
  }
 }catch(error){node.log('video_identity_review',error.message)}
 return new Set([...confirmed,...rules.applyVideoIdentityReview(answer,rows,items,personIds,catalog.map(row=>row.id))]);
}
