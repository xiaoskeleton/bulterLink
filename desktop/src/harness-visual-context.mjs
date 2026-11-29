import {readFileSync} from 'node:fs';

const legacyLabel=/下面是同一成员的\d+张参考照片拼图，不是当前现场。member_id=P[1-8]/;

// Earlier releases appended these labelled images as ordinary user history.
export function withoutLegacyReferences(messages){
 return messages.flatMap(message=>{
  if(message.role!=='user')return [message];
  const content=[];
  let changed=false;
  for(let i=0;i<message.content.length;i++){
   const block=message.content[i];
   const start=block.type==='text'?block.text.search(legacyLabel):-1;
   if(start<0||message.content[i+1]?.type!=='image'){content.push(block);continue;}
   if(start>0)content.push({...block,text:block.text.slice(0,start)});
   changed=true;
   i++;
  }
  if(!changed)return [message];
  return content.length?[{...message,content}]:[];
 });
}

let snapshot, referenceMessage;
export async function withVisualReferences(messages,sessionId,attachments){
 const history=withoutLegacyReferences(messages);
 const file=process.env.BUTLERLINK_VISUAL_REFERENCES;
 if(!file||!attachments)return history;
 let data;
 try{data=readFileSync(file,'utf8');}catch(error){if(error.code==='ENOENT')return history;throw error;}
 const current=JSON.parse(data);
 if(current.sessionId!==sessionId||!current.blocks.length)return history;
 if(snapshot!==data){
  const images=current.blocks.filter(block=>block.type==='image').map(block=>({
   mediaType:block.mimeType,data:Buffer.from(block.data,'base64')
  }));
  const saved=await attachments.saveImages(images);
  let index=0;
  referenceMessage={role:'user',content:current.blocks.map(block=>block.type==='image'?
   {type:'image',attachment:saved[index++]}:block)};
  snapshot=data;
 }
 const first=history.findIndex(message=>message.role!=='system');
 const at=first<0?history.length:first;
 return [...history.slice(0,at),referenceMessage,...history.slice(at)];
}
