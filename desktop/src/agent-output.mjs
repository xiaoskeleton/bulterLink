// A provider may prepend prose to the required reply object. Never speak both.
export function agentOutput(raw){
 const text=String(raw||'').trim();if(!text)return{reply:'',ignored:false};
 let data;
 for(let i=0;i<text.length;i++)if(text[i]==='{'){
  let depth=0,quoted=false,escaped=false;
  for(let j=i;j<text.length;j++){
   const c=text[j];if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue}
   if(c==='"')quoted=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0){try{const candidate=JSON.parse(text.slice(i,j+1));if(Object.hasOwn(candidate,'reply')||candidate.ignored===true)data=candidate}catch{}i=j;break}
  }
 }
 if(!data){if(/[{}]|```|<\/?(?:tool_call|function|parameter|think)\b|"(?:tool_calls|tool_call_id|arguments|reply|ignored)"\s*:/i.test(text))throw Error('助手回复格式错误，已阻止播报内部参数');data={reply:text}}
 if(data.ignored===true)return{reply:'',ignored:true};
 if(typeof data.reply!=='string'||/[{}]|```|<\/?(?:tool_call|function|parameter|think)\b|"(?:tool_calls|tool_call_id|arguments|reply|ignored)"\s*:/i.test(data.reply))throw Error('助手返回了内部工具参数，已阻止播报');
 return{reply:data.reply.trim(),ignored:false};
}

export function voiceInstructionDecision(message){
 if(message?.tool_calls?.length)return null;
 const parse=text=>{
  const body=String(text||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  try{return JSON.parse(body)}catch{return null}
 };
 const outer=parse(message?.content);
 const data=typeof outer?.reply==='string'?parse(outer.reply):outer;
 return typeof data?.is_instruction==='boolean'?data.is_instruction:null;
}
