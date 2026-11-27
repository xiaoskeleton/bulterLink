import {readFileSync} from 'node:fs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

const instructions=readFileSync(new URL('../../app/src/main/assets/video-identity-review-prompt.txt',import.meta.url),'utf8');

export async function reviewVideoObjects(node,analysis,frames,camera,ongoing,objectAnalysis){
 const rows=analysis.sightings||[];
 rules.applyVideoEventContinuity(analysis,ongoing,camera);
 const items=rules.videoObjectReviewItems(rows);
 if(!items.length||!frames.length)return;
 const catalog=[...new Map([...(objectAnalysis.hints?.candidates||[]),...(objectAnalysis.hints?.nearby_catalog||[])]
  .map(row=>{const id=row.object_id||row.track_id||row.id;return [id,{id,name:row.name,position:row.position,label:row.label}]}).filter(([id])=>id)).values()].slice(0,18);
 let answer='';
 try{
  if(catalog.length){
   const sample=rules.portraitFrameIndices(frames.length).map(index=>frames[index]);
   answer=await node.models.describe(sample,instructions+'\n'+JSON.stringify({items,object_candidates:catalog}),
    {references:[],sceneReference:objectAnalysis.references||[],maxTokens:340});
  }
 }catch(error){node.log('video_object_review',error.message)}
 rules.applyVideoObjectReview(answer,rows,items,catalog.map(row=>row.id));
}
