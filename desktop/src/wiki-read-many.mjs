// Bounded, on-demand bodies. The catalogue itself never loads document text.
export async function readWikiMany(paths,read){
 if(!Array.isArray(paths)||!paths.length||paths.length>8||paths.some(p=>typeof p!=='string'||!p)||new Set(paths).size!==paths.length)throw Error('请选择1至8个不同的Wiki路径');
 let remaining=36000;const documents=[];
 for(const path of paths){if(remaining<=0){documents.push({path,not_loaded:true,reason:'本次批量读取达到文字预算，请按需另读'});continue}const value=await read(path),text=String(value.text||'');documents.push({...value,text:text.slice(0,remaining),truncated:!!value.truncated||text.length>remaining});remaining-=Math.min(text.length,remaining)}
 return{documents,character_budget:36000};
}
