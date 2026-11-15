export const normalizeEcho=s=>String(s).replaceAll('摄氏度','度').replaceAll('℃','度').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const acknowledgements=new Set(['ok','okay','okayokay','嗯','嗯嗯','哦','哦哦','啊','好','好的','好好','行','可以','收到','知道了']);
export const isAcknowledgement=text=>acknowledgements.has(normalizeEcho(text));
export function addEcho(recent,text,start,duration,now=Date.now(),local=false,job=null,{source="",segment="",session=""}={}){
 if(typeof text!=='string'||text.length>4000||!Number.isFinite(start)||!Number.isFinite(duration)||duration<0||duration>180000||start>now+5000||now>start+duration+5000)return;
 const key=JSON.stringify([source,segment]),ended=segment?completed.get(recent)?.get(key):undefined;
 if(segment&&recent.some(e=>e.source===source&&e.segment===segment))return;
 const until=Math.min(start+duration,ended??Infinity);if(until<start)return;
 recent.push({text:normalizeEcho(text),start,until,local,job,source,segment,session});while(recent.length>24)recent.shift();
}
function nearSubstring(candidate,reference){
 if(reference.includes(candidate))return true;if(candidate.length<6||candidate.length>256)return false;
 const limit=Math.floor(candidate.length*.18),prev=new Uint16Array(reference.length+1),next=new Uint16Array(reference.length+1);
 for(let i=1;i<=candidate.length;i++){next[0]=i;for(let j=1;j<=reference.length;j++)next[j]=Math.min(prev[j]+1,next[j-1]+1,prev[j-1]+(candidate[i-1]===reference[j-1]?0:1));prev.set(next)}
 for(let j=1;j<prev.length;j++)if(prev[j]<=limit)return true;return false;
}
export function matchesEcho(recent,text,start,end){
 const n=normalizeEcho(text);if(n.length<2)return false;const active=recent.filter(e=>start<=e.until+1500&&end>=e.start-300).sort((a,b)=>a.start-b.start);
 const sources=Map.groupBy(active,e=>e.source);
 return active.some(e=>nearSubstring(n,e.text)||(isAcknowledgement(n)&&isAcknowledgement(e.text)))||[...sources.values()].some(chunks=>chunks.length>1&&nearSubstring(n,chunks.map(e=>e.text).join('').slice(0,8000)));
}

const completed=new WeakMap();
export function finishSegment(recent,source,segment,end,now=Date.now()){
 if(!segment||!Number.isFinite(end)||Math.abs(now-end)>5000)return;
 if(!completed.has(recent))completed.set(recent,new Map());
 const ends=completed.get(recent),key=JSON.stringify([source,segment]);
 ends.set(key,Math.min(end,ends.get(key)??Infinity));
 while(ends.size>48)ends.delete(ends.keys().next().value);
 for(const entry of recent)if(entry.source===source&&entry.segment===segment)entry.until=Math.min(entry.until,end);
}
export function relevantPlayback(recent,start,end,session,sameRoom){
 return recent.filter(e=>start<e.until&&end>e.start&&(e.local||session&&e.session===session||e.source&&sameRoom(e.source)));
}
export const playingDuring=(recent,start,end)=>recent.some(e=>e.local&&start<e.until&&end>e.start);
export function finishLocalPlayback(recent,job=null){const now=Date.now();for(const e of recent)if(e.local&&(job==null||e.job===job)&&e.until>now)e.until=now}
