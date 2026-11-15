export function normalizeVoice(text,keyword='小云'){return String(text).normalize('NFKC').toLowerCase().split(keyword.toLowerCase()).join('').replace(/[\p{P}\p{Z}\s]/gu,'').replace(/帮我|麻烦|请|给我|一下|吧$/g,'').slice(0,2000)}
export function similarVoice(a,b,threshold=.86){
 if(a===b)return true;if(Math.min(a.length,b.length)<6)return false;
 const rooms=s=>[...s.matchAll(/客厅|餐厅|书房|厨房|卧室|主卧|次卧|卫生间|浴室|阳台/g)].map(m=>m[0]).join('|');if(rooms(a)!==rooms(b))return false;
 const polarity=s=>[...s.matchAll(/不要|别|不|打开|开启|关闭|关掉|停止|调高|调低|增加|减少/g)].map(m=>({打开:'开',开启:'开',关闭:'关',关掉:'关'}[m[0]]||m[0])).join('|');
 if(polarity(a)!==polarity(b)||(a.match(/\d+/g)||[]).join('|')!==(b.match(/\d+/g)||[]).join('|'))return false;
 const limit=Math.floor(Math.max(a.length,b.length)*(1-threshold));if(Math.abs(a.length-b.length)>limit)return false;
 let row=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){const next=[i];for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+(a[i-1]===b[j-1]?0:1));row=next}return row[b.length]<=limit;
}

export function voiceAnchor(rows,keyword,fallback,started){if(!rows?.length)return{text:fallback,started};const wake=rows.find(r=>r.text?.includes(keyword)),voice=wake?.speaker?.conversation_voice_id,selected=wake?rows.filter(r=>r===wake||voice&&r.speaker?.conversation_voice_id===voice):[[...rows].sort((a,b)=>normalizeVoice(b.text,keyword).length-normalizeVoice(a.text,keyword).length)[0]];let text=selected.map(r=>r.text).join(' ');if(!normalizeVoice(text,keyword)){const next=rows.slice(rows.indexOf(wake)+1).find(r=>normalizeVoice(r.text,keyword));if(next)text+=' '+next.text}return{text,started:(wake||selected[0]).start_ms??started}}
