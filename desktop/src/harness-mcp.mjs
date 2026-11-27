import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';

export async function harnessMcp({tools, call}) {
 const secret=randomBytes(32).toString('hex');
 const expected=Buffer.from('Bearer '+secret);
 const available=new Map(tools.map(({function:tool})=>[tool.name,tool]));
 const server=createServer(async (req,res)=>{
  const authorization=Buffer.from(req.headers.authorization||'');
  if (authorization.length!==expected.length||!timingSafeEqual(authorization,expected)) {
   res.writeHead(401).end();
   return;
  }
  if (req.method!=='POST'||req.url!=='/mcp') {
   res.writeHead(405).end();
   return;
  }
  let input, result;
  try {
   let size=0;
   const chunks=[];
   for await (const chunk of req) {
    size+=chunk.length;
    if (size>128*1024) throw Error('家庭工具请求过大');
    chunks.push(chunk);
   }
   input=JSON.parse(Buffer.concat(chunks).toString());
   if (input.id===undefined) {
    res.writeHead(202).end();
    return;
   }
   if (input.method==='initialize') result={
    protocolVersion:input.params?.protocolVersion||'2025-03-26',capabilities:{tools:{}},
    serverInfo:{name:'butlerlink-household',version:'1'}
   };
   else if(input.method==='ping') result={};
   else if(input.method==='tools/list') result={tools:[...available.values()].map(
    ({name,description,parameters})=>({name,description,inputSchema:parameters})
   )};
   else if(input.method==='tools/call'){
    const name=input.params?.name, args=input.params?.arguments||{};
    if (!available.has(name)||!args||typeof args!=='object'||Array.isArray(args)) throw Error('未授权的家庭工具或参数无效');
    const receipt=await call(name,args);
    const content=[{type:'text',text:JSON.stringify(receipt.data??receipt)}];
    for (const [index,image] of (receipt.images||[]).entries()){
     const match=/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(image);
     if (!match) continue;
     if (receipt.frameLabels?.[index]) content.push({type:'text',text:receipt.frameLabels[index]});
     content.push({type:'image',mimeType:match[1],data:match[2]});
    }
    result={content,isError:!!receipt.error};
   } else throw Error('不支持的家庭工具协议请求');
   res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:input.id,result}));
  } catch(error) {
   res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
    jsonrpc:'2.0',id:input?.id??null,error:{code:-32602,message:error.message}
   }));
  }
 });
 await new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',resolve);
 });
 const {port}=server.address();
 return {
  endpoint:{type:'http',name:'household',url:'http://127.0.0.1:'+port+'/mcp',
   headers:[{name:'Authorization',value:'Bearer '+secret}]},
  close:()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));}
 };
}
