import {estimateTokens} from './event-tokens.mjs';
import {archivePack} from './archive-pack.mjs';
const commitSourceLimit=1024;
const packedTokens=events=>estimateTokens(JSON.stringify(archivePack(events)));
const sourceBudget=(events,budget)=>events.some(e=>e.kind==='life_activity'&&e.verified_member===true&&e.confidence>=.9)
 ?budget-Math.min(4000,Math.floor(budget*.15)):budget;
const fits=(events,budget)=>packedTokens(events)<=sourceBudget(events,budget);

function fittingPrefix(batch,rows,budget){
 let low=0,high=Math.min(rows.length,commitSourceLimit-batch.length);
 if(high&&fits([...batch,...rows.slice(0,high)],budget))return high;
 if(high)high--;
 while(low<high){
  const middle=Math.ceil((low+high)/2);
  if(fits([...batch,...rows.slice(0,middle)],budget))low=middle;
  else high=middle-1;
 }
 return low;
}

function boundedEvent(original,budget){
 const entry={...original};
 while(!fits([entry],budget)&&entry.text.length){
  entry.text=entry.text.slice(0,Math.floor(entry.text.length/2));
  entry.excerpt_truncated=true;
 }
 if(!fits([entry],budget))throw Error('单条事件索引超过归档预算，请增大batchInputTokens；原文已保留');
 return entry;
}
export function archiveContextWindow(config={}){return Math.max(4096,Math.min(1000000,Number(config.contextWindowTokens)||128000))}
export function archiveBudget(config={}){const window=archiveContextWindow(config),reserve=Math.max(2048,Number(config.reserveTokens)||8192);return Math.max(512,Math.min(Number(config.batchInputTokens)||96000,Number(config.targetBatchInputTokens)||24000,window-reserve))}
export async function* archiveBatches(journal,through,config={}){
 await journal.start();
 const budget=archiveBudget(config);
 let batch=[];
 const result=()=>({events:batch,estimated_tokens:packedTokens(batch),budget});
 for(const scope of ['interactions','structured','transcript']){
  let after='';
  while(true){
   let rows=journal.pending(through,after,scope==='interactions'?12:128,scope);
   if(!rows.length)break;
   after=rows.at(-1).source_key;
   while(rows.length){
    const count=fittingPrefix(batch,rows,budget);
    if(!count&&batch.length){yield result();batch=[];continue}
    if(!count){
     batch.push(boundedEvent(rows[0],budget));rows=rows.slice(1);
    }else{
     batch.push(...rows.slice(0,count));rows=rows.slice(count);
    }
    if(rows.length||batch.length===commitSourceLimit){yield result();batch=[]}
   }
   if(scope==='interactions'&&batch.length){yield result();batch=[]}
  }
  if(scope==='interactions'&&batch.length){yield result();batch=[]}
 }
 if(batch.length)yield result();
}
