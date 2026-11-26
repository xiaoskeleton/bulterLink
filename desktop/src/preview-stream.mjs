import {setTimeout as wait} from 'node:timers/promises';
import {once} from 'node:events';

export const meshPreviewPath='/preview/stream';
export const previewFrameContext=meshPreviewPath+':frame';
export const clientViewerPath='/household-client/v1/preview';

export function localPreview(node,device){
 if(device===node.id)return ()=>node.media.preview();
 if(node.inputs?.source(device)?.xiaomiDid&&node.inputs.ownerId(device)!==node.id)return null;
 if(node.inputs?.source(device)?.enabled!==false&&node.inputs?.feeds.has(device)){
  return ()=>node.inputs.media(device).preview();
 }
 return null;
}

async function* localFrames(read,signal){
 let previous='';
 while(!signal.aborted){
  let frame;
  try{frame=read()}catch{}
  if(frame?.jpeg&&frame.captured_at&&frame.captured_at!==previous){
   previous=frame.captured_at;
   yield frame;
  }
  await wait(62,null,{signal});
 }
}

async function* peerFrames(node,peer,source,signal){
 const box=node.crypto;
 const response=await fetch(peer.url+meshPreviewPath,{method:'POST',redirect:'error',signal,
  headers:{Authorization:'Bearer '+box.token,'Content-Type':'application/json'},
  body:JSON.stringify(box.seal({_sender:node.id,source},meshPreviewPath))});
 if(!response.ok||!response.body)throw Error(response.status===404?'来源终端需要更新后才能查看实时流':'来源终端的视频流暂未就绪');
 const decoder=new TextDecoder();
 let buffer='';
 for await(const chunk of response.body){
  buffer+=decoder.decode(chunk,{stream:true});
  if(buffer.length>1_200_000)throw Error('画面流数据过大');
  let end;
  while((end=buffer.indexOf('\n'))>=0){
   const line=buffer.slice(0,end);
   buffer=buffer.slice(end+1);
   if(line){
    const frame=box.open(JSON.parse(line),previewFrameContext);
    const sourceId=frame.source||frame.camera||frame.source_device_id;
    if(sourceId!==source)throw Error('视频帧机位与请求不符');
    yield frame;
   }
  }
 }
}

export function previewSource(node,device){
 const local=localPreview(node,device);
 if(local)return {frames:signal=>localFrames(local,signal),available:()=>!node.inputs?.source(device)?.xiaomiDid||node.inputs.ownerId(device)===node.id};
 if(node.enrollment.isInternetClient(device)){
  node.enrollment.requestClientPreview(device);
  return {frames:signal=>localFrames(()=>node.enrollment.requestClientPreview(device),signal)};
 }
 const source=node.inputs.source(device);
 if(source?.enabled===false)throw Error('音视频来源已暂停');
 const owner=source?node.inputs.ownerId(device):device;
 const peer=node.mesh.peer(owner);
 if(peer.resources?.preview_stream!==1)throw Error('来源终端需要更新后才能查看实时流');
 return {frames:signal=>peerFrames(node,peer,device,signal),available:()=>!source?.xiaomiDid||node.inputs.ownerId(device)===owner};
}

export async function pipePreview(res,stream,{format='mjpeg',encode,available:allowed=()=>true}={}){
 const available=()=>allowed()&&stream.available?.()!==false;
 const controller=new AbortController();
 const stop=()=>controller.abort();
 const guard=setInterval(()=>{if(!available())stop()},500);
 res.once('close',stop);
 const type=format==='length'?'application/octet-stream':
  format==='sealed'?'application/x-ndjson':'multipart/x-mixed-replace; boundary=frame';
 res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 res.flushHeaders();
 try{
  for await(const frame of stream.frames(controller.signal)){
   if(controller.signal.aborted||!available())break;
   if(typeof frame.jpeg!=='string'||frame.jpeg.length>530000)continue;
   let packet;
   if(format==='sealed')packet=JSON.stringify(encode(frame))+'\n';
   else{
    const jpeg=Buffer.from(frame.jpeg,'base64');
    if(!jpeg.length)continue;
    if(format==='length'){
     const size=Buffer.alloc(4);
     size.writeUInt32BE(jpeg.length);
     packet=Buffer.concat([size,jpeg]);
    }else packet=Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: '+jpeg.length+'\r\n\r\n'),jpeg,Buffer.from('\r\n')]);
   }
   if(!res.write(packet))await once(res,'drain',{signal:controller.signal});
  }
 }catch{}finally{
  clearInterval(guard);
  res.off('close',stop);
  if(!res.destroyed)res.end();
 }
}

export async function serveMeshPreview(node,req,res,readBody){
 try{
  if(req.method!=='POST'||!node.crypto.authenticated(req.headers.authorization))throw Error();
  const box=node.crypto;
  const {_sender:sender,source}=box.open(JSON.parse(await readBody(req,4096)),meshPreviewPath,true);
  if(!node.mesh.members.has(sender)||node.membership.removed(sender))throw Error();
  const read=localPreview(node,source);
  if(!read){res.writeHead(404).end();return;}
  const isXiaomi=!!node.inputs?.source(source)?.xiaomiDid;
  await pipePreview(res,{frames:signal=>localFrames(read,signal),available:()=>!isXiaomi||node.inputs.ownerId(source)===node.id},{format:'sealed',
   encode:frame=>box.seal({...frame,source},previewFrameContext),
   available:()=>node.running&&!node.networkEnvironment?.blocked&&node.crypto===box&&!node.membership.removed(sender)});
 }catch{if(!res.headersSent)res.writeHead(401).end();}
}
