import {spawn} from 'node:child_process';
import{parseInvitation}from'./membership.mjs';
import{isEnrollmentPath}from'./lan-enrollment.mjs';
import{DesktopHouseholdNetwork,networkPauseMessage}from'./household-network.mjs';
import{MeshCrypto}from'./crypto.mjs';
import{renameSync}from'node:fs';
import http from 'node:http';
import {attachUiChannel} from './ui-channel.mjs';
import {localPreviewUrl,streamLocalPreview} from './live-preview.mjs';
import {meshPreviewPath,clientViewerPath,pipePreview,previewSource,serveMeshPreview} from './preview-stream.mjs';
import {once} from 'node:events';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {mkdirSync,existsSync,readFileSync,writeFileSync,statSync,createReadStream,createWriteStream,readdirSync,unlinkSync} from 'node:fs';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {saveMemberVideo} from './member-video.mjs';
import {HomeNode} from './node.mjs';
import {PresentationBundle} from './presentation-bundle.mjs';
import {WebDevelopment} from './web-development.mjs';
import {safePath} from './store.mjs';
import {manageInternetAccess,householdClientPath,householdClient,householdCameraPath,householdCameraUpload,householdPreviewDownload} from './internet-access.mjs';
export async function readBody(req,limit=4000000){const chunks=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>limit)throw Error('请求内容过大');chunks.push(chunk)}return Buffer.concat(chunks)}
const json=(res,value,status=200)=>{const data=JSON.stringify(value);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(data)};
export async function createServers(node,{uiPort=18900,meshPort=node.meshPort,uiHost='127.0.0.1',meshHost='0.0.0.0',watchNetwork=false,readNetwork}={}){
 if(watchNetwork){node.networkEnvironment=new DesktopHouseholdNetwork(node,readNetwork);node.networkEnvironment.watch();}
 function bindHouseholdRuntime(){node.resetHousehold=async mode=>{if(!['create','join'].includes(mode)||!node.membership.status().removed)throw Error('只有已移出的终端可以初始化家庭');const old=node;await old.networkEnvironment?.close();await old.close();const backup=path.join(old.root,'families',new Date().toISOString().replaceAll(':','-'));mkdirSync(backup,{recursive:true});for(const name of ['mesh.db','mesh.db-wal','mesh.db-shm','private.json','wiki','wiki-git','members','audio','frames','recordings','operations.jsonl','logs']){const file=path.resolve(old.root,name),destination=path.resolve(backup,name),boundary=path.resolve(old.root)+path.sep;if(!file.startsWith(boundary)||!destination.startsWith(boundary))throw Error('家庭备份路径无效');if(existsSync(file))renameSync(file,destination)}const config={familyKey:randomBytes(32).toString('hex'),setupRequired:true,setupMode:mode};writeFileSync(path.join(old.root,'private.json'),JSON.stringify(config));node=new HomeNode({project:old.project,root:old.root,secret:config.familyKey,privateConfig:config,name:old.name,meshPort:old.meshPort});node.webDevelopment=new WebDevelopment(node,presentation);if(watchNetwork){node.networkEnvironment=new DesktopHouseholdNetwork(node,readNetwork);node.networkEnvironment.watch();}bindHouseholdRuntime();channel.rebind(node);await node.start({join:true,loadModels:false});return{reset:true,backed_up:true}};
 node.finishOnboarding=async (b,issuerUrl)=>{if(!node.private.setupRequired)throw Error('终端已经加入家庭');const name=String(b.name||'').trim();if(!name||name.length>40)throw Error('请填写终端名称');if(b.mode==='join'){const invitation=parseInvitation(String(b.invitation||''));if(invitation.familyKey.length<32)throw Error('家庭邀请无效');const previousCrypto=node.crypto,previousMembers=new Set(node.mesh.members),previousPeers=[...node.mesh.peers].map(([url,p])=>[url,{...p}]);node.private.joiningFamily=true;node.mesh.stop();node.crypto=new MeshCrypto(invitation.familyKey);node.crypto.sender=node.id;node.private.familyKey=invitation.familyKey;node.mesh.members=new Set([node.id]);node.mesh.start();for(const peer of node.mesh.peers.values())Object.assign(peer,{trusted:false,sentCursor:0,receivedCursor:0});let joined=!invitation.token;const until=Date.now()+12000;while(Date.now()<until){const peers=[...node.mesh.peers.values()];if(issuerUrl)peers.sort((a,b)=>Number(new URL(b.url).origin===issuerUrl)-Number(new URL(a.url).origin===issuerUrl));for(const peer of peers)try{if(!joined&&(!issuerUrl||new URL(peer.url).origin===issuerUrl)){const result=await node.crypto.call(peer.url,'/join',{id:node.id,token:invitation.token},3000);if(result.joined){node.store.merge([result.op]);joined=true}}if(joined)await node.mesh.sync(peer)}catch{};if(joined&&node.mesh.live().length)break;await new Promise(r=>setTimeout(r,200))}node.private.joiningFamily=false;if(!joined||!node.mesh.live().length){node.mesh.stop();node.crypto=previousCrypto;node.private.familyKey=previousCrypto.secret;node.mesh.members=previousMembers;node.mesh.peers=new Map(previousPeers);node.mesh.rememberMembers([]);node.mesh.start();throw Error('未能通过家庭认证，请确认已有终端在线后重试')}}else if(b.mode==='create'){const familyName=String(b.familyName??'我的家').trim();if(!familyName||familyName.length>40)throw Error('请填写1–40个字符的家庭名称');const assistant=String(b.assistantName??'小云').trim();if(!/^[\p{L}\p{N}]{1,12}$/u.test(assistant))throw Error('请输入1–12个文字或数字');node.store.configure('household',{name:familyName});if(b.guided===true)node.store.configure('voice',{assistantName:assistant,wakeKeyword:assistant},{patch:true})}else throw Error('请选择新建或加入家庭');node.store.put('terminal-labels/'+node.id,{device_id:node.id,name});node.private.setupRequired=false;node.private.setupStep=b.mode==='create'&&b.guided===true?'models':'room';writeFileSync(path.join(node.root,'private.json'),JSON.stringify(node.private));return{saved:true}}}
 bindHouseholdRuntime();
 const authFile=path.join(node.root,'ui-session.json'),auth=existsSync(authFile)?JSON.parse(readFileSync(authFile,'utf8')):{csrf:randomBytes(32).toString('hex'),session:randomBytes(32).toString('hex')};writeFileSync(authFile,JSON.stringify(auth));const {csrf,session}=auth;const assets=path.join(node.project,'app/src/main/assets'),web=path.join(node.project,'desktop/web');
 const presentation=new PresentationBundle(node.root);
 node.webDevelopment=new WebDevelopment(node,presentation);
 const uiAssets=()=>presentation.active()?.dir||assets;
 const uiVersion=()=>Math.max(...[uiAssets(),web].flatMap(dir=>readdirSync(dir).filter(f=>/\.(js|css|html)$/.test(f)).map(f=>statSync(path.join(dir,f)).mtimeMs)));
 const internet=manageInternetAccess(()=>node,readBody);
 const mesh=http.createServer(async(req,res)=>{const url=new URL(req.url,'http://mesh');if(req.url===householdClientPath)return householdClient(node,req,res,readBody);if(req.url===householdCameraPath)return householdCameraUpload(node,req,res);if(req.url===clientViewerPath)return householdPreviewDownload(node,req,res,readBody);if(node.networkEnvironment?.blocked){json(res,{error:networkPauseMessage},503);return}if(node.membership.status().removed){json(res,{error:'终端已从家庭组网中移出'},403);return}if(req.url===meshPreviewPath)return serveMeshPreview(node,req,res,readBody);if(isEnrollmentPath(url.pathname)){
  try{
   if(req.method!=='POST'){json(res,{error:'仅允许 POST'},405);return}
   json(res,await node.enrollment.acceptHttp(url.pathname,req.socket.remoteAddress,JSON.parse((await readBody(req,8192)).toString())));
  }catch(error){json(res,{error:error.message})}
  return;
 }if(url.pathname.startsWith('/agent-gateway/v1/manage/')){
  try{
   if(req.method!=='POST'){json(res,{error:'仅允许加密 POST'},405);return;}
   const answer=await node.lanAgentManagement.respond(url.pathname,req.socket.remoteAddress,req.headers.authorization,
    async()=>JSON.parse((await readBody(req,512000)).toString()));
   json(res,answer||{error:'内网管理未授权'},answer?200:401);
  }catch{json(res,{error:'任务请求无效'},400);}
  return;
 }if(!node.crypto.authenticated(req.headers.authorization)){json(res,{error:'unauthorized'},401);return}try{if(req.method!=='POST')throw Error('仅允许加密POST');const b=node.crypto.open(JSON.parse((await readBody(req,url.pathname==='/resource'?24000000:4000000)).toString()),url.pathname,true);let result;try{if(url.pathname!=='/join'&&b._sender&&node.membership.removed(b._sender)&&url.pathname!=='/sync')throw Error('终端已被移出家庭');if(url.pathname==='/join'){result=await node.membership.join(b)}else if(url.pathname==='/sync'){if(!node.running)throw Error('节点服务已停止');result=node.mesh.receiveSync(b,req.socket.remoteAddress)}else if(url.pathname==='/lease')result=await node.mesh.vote(b);else if(url.pathname==='/state')result=node.state(b.view);else if(url.pathname==='/resource')result=await node.resource(b.capability,b.payload||{},b._sender);else if(url.pathname==='/command'){const blocked=['network.environment.confirm','dashboard.layout.save','model.limits.configure','model.limits.reset','model.gateways.save','model.gateways.remove','private','private.configure','desktop.publish','desktop.model.register','desktop.join','household.reset','onboarding.finish','onboarding.home','onboarding.complete','invitation'];if(b.operation==='enrollment.decide.forward'&&(!node.mesh.members.has(b._sender)||node.membership.removed(b._sender)))throw Error('审批需要认证家庭终端');if(['wiki.index','wiki.check','wiki.maintain'].includes(b.operation)&&!node.mesh.members.has(b._sender))throw Error('Wiki 需要家庭认证');if(blocked.includes(b.operation)||b.operation.startsWith('desktop.')||b.operation.startsWith('onboarding.lan.')||b.operation==='enrollment.decide')throw Error('此操作只允许本机管理台');result=b.operation==='action.vote'?node.mesh.actionVote(b.data):await node.command(b.operation,b.data||{})}else throw Error('接口不存在')}catch(e){result={error:e.message}}json(res,node.crypto.seal(result,url.pathname))}catch(e){json(res,{error:'加密请求无效'},400)}});mesh.requestTimeout=30000;
 const ui=http.createServer(async(req,res)=>{const host=req.headers.host||'';if(!['127.0.0.1:'+uiPort,'localhost:'+uiPort].includes(host)){json(res,{error:'管理台仅允许本机访问'},403);return}const url=new URL(req.url,'http://'+host),cookie=req.headers.cookie?.split(';').some(x=>x.trim()==='xiaoyun_ui='+session);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('Content-Security-Policy',"default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:"+uiPort+" ws://localhost:"+uiPort+"; media-src 'self' data: blob:; img-src 'self' data: blob:; frame-ancestors 'none'");try{
 if(node.networkEnvironment?.blocked&&url.pathname.startsWith('/agent-gateway/')){json(res,{error:networkPauseMessage},503);return}
 if(url.pathname==='/agent-gateway/v1/protocol'&&req.method==='GET'){
  res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
  res.end(readFileSync(path.join(node.project,'docs/agent-gateway-v1.md')));return;
 }
 if(url.pathname==='/agent-gateway/v1/register'&&req.method==='POST'){
  const registration=JSON.parse((await readBody(req,8192)).toString()||'{}');
  const worker=node.running&&!node.membership.status().removed?node.agentGateway.redeem(req.headers.authorization,registration):null;
  if(!worker){json(res,{error:'邀请无效或已过期'},401);return}
  json(res,worker);return;
 }
 if(['/agent-gateway/v1/manifest','/agent-gateway/v1/claim','/agent-gateway/v1/tool','/agent-gateway/v1/capabilities','/agent-gateway/v1/web-source','/agent-gateway/v1/web-preview','/agent-gateway/v1/complete'].includes(url.pathname)&&req.method==='POST'){
  const worker=node.agentGateway.authenticate(req.headers.authorization);
  if(!worker){json(res,{error:'Agent 凭据无效'},401);return}
  if(url.pathname.endsWith('/manifest')){json(res,node.agentGateway.manifest(worker));return}
  if(url.pathname.endsWith('/claim')){
   await readBody(req,1024);
   if(node.agentGateway.authenticate(req.headers.authorization)!==worker){json(res,{error:'Agent 接入已撤销'},401);return}
   json(res,node.agentGateway.claim(worker));return;
  }
  const result=JSON.parse((await readBody(req,url.pathname.endsWith('/web-preview')?7_000_000:128000)).toString());
  if(node.agentGateway.authenticate(req.headers.authorization)!==worker){json(res,{error:'Agent 接入已撤销'},401);return}
  if(url.pathname.endsWith('/capabilities')){json(res,node.agentGateway.capabilities(worker,result));return}
  if(url.pathname.endsWith('/web-source')){json(res,node.webDevelopment.source(worker,result.id));return}
  if(url.pathname.endsWith('/web-preview')){json(res,await node.webDevelopment.preview(worker,result));return}
  json(res,url.pathname.endsWith('/tool')?await node.agentGateway.tool(worker,result):node.agentGateway.complete(worker,result));return;
 }
 if(url.pathname==='/presentation-recovery'){
  if(req.method==='POST'){
   const form=new URLSearchParams((await readBody(req,2048)).toString());
   if(!cookie||form.get('csrf')!==csrf)throw Error('管理台请求来源无效');
   presentation.reset();res.writeHead(303,{Location:'/','Cache-Control':'no-store'});res.end();return;
  }
  if(req.method!=='GET')throw Error('方法不允许');
  res.setHeader('Set-Cookie','xiaoyun_ui='+session+'; HttpOnly; SameSite=Strict; Path=/');
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>网页恢复</title><form method="post" action="/presentation-recovery"><input type="hidden" name="csrf" value="'+csrf+'"><button>恢复内置网页</button></form></html>');return;
 }
 if(req.method==='GET'&&url.pathname==='/'){res.setHeader('Set-Cookie','xiaoyun_ui='+session+'; HttpOnly; SameSite=Strict; Path=/');let html=readFileSync(path.join(uiAssets(),'index.html'),'utf8');html=html.replace('<meta charset="UTF-8">','<meta charset="UTF-8"><meta name="desktop-csrf" content="'+csrf+'"><meta name="desktop-ui-version" content="'+uiVersion()+'">').replace('<script src="agent.js">','<script src="desktop-bridge.js"></script><script src="agent.js">');html+='\n<link rel="stylesheet" href="desktop.css"><script src="desktop-capture.js"></script><script src="desktop-ui.js"></script>';res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(html);return}
 if(url.pathname.startsWith('/ui/')){if(!cookie)throw Error('管理台会话已失效，请刷新页面');if(req.method==='POST'&&(req.headers['x-home-csrf']!==csrf||req.headers.origin&&!['http://127.0.0.1:'+uiPort,'http://localhost:'+uiPort].includes(req.headers.origin)))throw Error('管理台请求来源无效');
 if(!['/ui/events','/ui/command'].includes(url.pathname)){
  if(node.networkEnvironment?.blocked)throw Error(networkPauseMessage);
  const activeNode=node;
  if(activeNode.networkEnvironment){
   const stop=event=>{if(event.type==='network_environment'&&activeNode.networkEnvironment.blocked)res.destroy()};
   activeNode.events.on('event',stop);
   res.once('close',()=>activeNode.events.off('event',stop));
  }
 }
 if(url.pathname==='/ui/input-video'&&req.method==='GET'){
  const id=url.searchParams.get('device'),sourceUrl=localPreviewUrl(node.inputs.source(id));
  if(!node.running||!sourceUrl||node.inputs.ownerId(id)!==node.id)throw Error('此节点当前未接入该视频来源');
  streamLocalPreview(node,res,sourceUrl);
  return;
 }
 if(url.pathname==='/ui/terminal-preview'&&req.method==='GET'){
  const active=node,device=url.searchParams.get('device');
  const stream=previewSource(active,device);
  await pipePreview(res,stream,{format:url.searchParams.get('format')==='length'?'length':'mjpeg',
   available:()=>active===node&&active.running&&!active.networkEnvironment?.blocked});
  return;
 }
 if(url.pathname==='/ui/live-video'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'multipart/x-mixed-replace; boundary=frame','Cache-Control':'no-store','Connection':'keep-alive'});res.flushHeaders();const send=jpeg=>{if(res.destroyed||res.writableLength>1500000)return;res.write('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: '+jpeg.length+'\r\n\r\n');res.write(jpeg);res.write('\r\n')};try{send(Buffer.from(node.media.preview().jpeg,'base64'))}catch{}node.events.on('video-frame',send);res.once('close',()=>node.events.off('video-frame',send));return}
 if(url.pathname==='/ui/events'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});res.write('event: connected\ndata: {}\n\n');res.write('data: '+JSON.stringify({type:'ui_version',version:uiVersion()})+'\n\n');const onEvent=event=>res.write('data: '+JSON.stringify(event)+'\n\n'),keep=setInterval(()=>res.write('data: '+JSON.stringify({type:'ui_version',version:uiVersion()})+'\n\n'),15000);node.uiClients++;node.events.on('event',onEvent);req.on('close',()=>{clearInterval(keep);node.events.off('event',onEvent);node.uiClients--});return}
 if(url.pathname==='/ui/command'&&req.method==='POST'){const raw=await readBody(req,6_000_000),b=JSON.parse(raw.toString());
 if(raw.length>4_000_000&&b.operation!=='presentation.install')throw Error('请求内容过大');
 if(b.operation.startsWith('internet.access.')){
  json(res,await internet.manage(b.operation,b.data||{}));return;
 }
 if(b.operation==='presentation.development.pending'){json(res,{preview:node.webDevelopment.pendingFor(node.id)});return}
 if(b.operation==='presentation.development.decide'){json(res,await node.webDevelopment.confirmLocal(b.data||{}));return}
 if(b.operation==='presentation.status'){json(res,presentation.status());return}
 if(b.operation==='presentation.install'){json(res,presentation.install(b.data));return}
 if(b.operation==='presentation.rollback'){json(res,presentation.rollback());return}
 const started=performance.now(),result=await node.command(b.operation,b.data||{});res.setHeader('Server-Timing','app;dur='+(performance.now()-started).toFixed(2));json(res,result);return}
 if(url.pathname==='/ui/capture'&&req.method==='POST'){const b=JSON.parse((await readBody(req,5000000)).toString());if(!node.running&&b.kind!=='speech_done')throw Error('管家已停止');const result=b.kind==='audio'?node.media.audio(b):b.kind==='frame'?node.media.frame(b):b.kind==='speech_done'?node.speechDone(b):node.media.heartbeat(b);json(res,result);return}
 if(url.pathname==='/ui/member-video'&&req.method==='POST'){json(res,await saveMemberVideo(node,await readBody(req,10000000),{memberId:url.searchParams.get('memberId'),source:url.searchParams.get('source'),started_ms:Number(url.searchParams.get('started_ms'))}));return}
 if(url.pathname==='/ui/record-chunk'&&req.method==='POST'){const b={session:url.searchParams.get('session'),seq:Number(url.searchParams.get('seq')),started_ms:Number(url.searchParams.get('started_ms')),ended_ms:Number(url.searchParams.get('ended_ms')),final:url.searchParams.get('final')==='true'};json(res,node.media.recordChunk(await readBody(req,12000000),b));return}
 if(url.pathname==='/ui/remote-recording'&&req.method==='GET'){const device=url.searchParams.get('device'),file=url.searchParams.get('file');if(!/^[A-Za-z0-9_.-]+\.(mp4|webm|mov)$/.test(file||''))throw Error('录像文件名无效');const initial=await node.mesh.resource(device,'recordings.chunk',{file,offset:0}),size=initial.total??initial.bytes,range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/),start=range?Number(range[1]):0,end=range&&range[2]?Math.min(Number(range[2]),size-1):size-1;if(!Number.isSafeInteger(size)||size<1||start>=size||end<start){res.writeHead(416,{'Content-Range':'bytes */'+size});res.end();return}res.writeHead(range?206:200,{'Content-Type':file.endsWith('.webm')?'video/webm':file.endsWith('.mov')?'video/quicktime':'video/mp4','Content-Length':end-start+1,'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end}/${size}`}:{})});let offset=start;while(offset<=end&&!res.destroyed){const chunk=offset===0?initial:await node.mesh.resource(device,'recordings.chunk',{file,offset}),bytes=Buffer.from(chunk.data||'','base64');if(chunk.offset!==offset||!bytes.length||bytes.length>262144)throw Error('录像分块无效');const data=bytes.subarray(0,Math.min(bytes.length,end-offset+1));if(!res.write(data))await Promise.race([once(res,'drain'),once(res,'close')]);offset+=data.length}res.end();return}
 if(url.pathname==='/ui/recording'&&req.method==='GET'){const file=safePath(path.join(node.root,'recordings'),url.searchParams.get('file')),size=statSync(file).size,range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/),start=range?Number(range[1]):0,end=range&&range[2]?Math.min(Number(range[2]),size-1):size-1;if(start<0||start>=size||end<start){res.writeHead(416,{'Content-Range':'bytes */'+size});res.end();return}res.writeHead(range?206:200,{'Content-Type':file.endsWith('.mp4')?'video/mp4':'video/webm','Content-Length':end-start+1,'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end}/${size}`}:{})});createReadStream(file,{start,end}).pipe(res);return}
 if(url.pathname==='/ui/releases'&&req.method==='GET'){const dir=path.join(node.project,'releases'),files=readdirSync(dir).filter(f=>f.endsWith('.apk')).map(f=>({name:f,file:path.join(dir,f),bytes:statSync(path.join(dir,f)).size})).sort((a,b)=>b.name.localeCompare(a.name,undefined,{numeric:true}));json(res,{files});return}
 if(url.pathname==='/ui/upload-apk'&&req.method==='POST'){const file=path.join(node.root,'updates','upload-'+randomUUID()+'.apk');let count=0;try{await pipeline(req,new Transform({transform(chunk,encoding,cb){count+=chunk.length;cb(count>1500000000?Error('APK超过1.5GB'):null,chunk)}}),createWriteStream(file));json(res,{file,metadata:node.publisher.verify(file)})}catch(e){try{unlinkSync(file)}catch{}throw e}return}
 throw Error('管理台接口不存在')}
 if(req.method!=='GET')throw Error('方法不允许');const name=decodeURIComponent(url.pathname.slice(1));const desktopOnly=['desktop-ui.js','desktop.css'].includes(name);
 const root=['desktop-bridge.js','desktop-capture.js','audio-worklet.js'].includes(name)||desktopOnly&&!existsSync(path.join(uiAssets(),name))?web:uiAssets();const file=safePath(root,name);if(!existsSync(file)||!statSync(file).isFile()){res.writeHead(404);res.end();return}const type={'.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.jpg':'image/jpeg','.json':'application/json'}[path.extname(file)]||'application/octet-stream';res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-cache'});createReadStream(file).pipe(res)
 }catch(e){if(res.headersSent)res.destroy(e);else json(res,{error:e.message,...(e.code?{code:e.code}:{})},400)}});ui.requestTimeout=15*60000;ui.keepAliveTimeout=65000;ui.keepAliveTimeoutBuffer=5000;ui.headersTimeout=70000;
 const channel=attachUiChannel(ui,node,{uiPort,session,uiVersion});
 await Promise.all([new Promise((resolve,reject)=>{mesh.once('error',reject);mesh.listen(meshPort,meshHost,resolve)}),new Promise((resolve,reject)=>{ui.once('error',reject);ui.listen(uiPort,uiHost,resolve)})]);
 return{mesh,ui,currentNode:()=>node,url:'http://127.0.0.1:'+uiPort,close:async()=>{await internet.close();await node.networkEnvironment?.close();await node.close();channel.close();ui.closeAllConnections();mesh.closeAllConnections();await Promise.all([new Promise(r=>ui.close(r)),new Promise(r=>mesh.close(r))])}}
}
export function localConfig(project,root,isolated){
 mkdirSync(root,{recursive:true,mode:0o700});
 const file=path.join(root,'private.json');
 const config=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
 if(!config.familyKey){
  if(isolated){
   config.familyKey=randomBytes(32).toString('hex');
  }else{
   const provisionFile=path.join(project,'secrets/phone-provision.json');
   const provision=existsSync(provisionFile)?JSON.parse(readFileSync(provisionFile,'utf8')):{};
   if(!provision.familyKey){
    config.familyKey=randomBytes(32).toString('hex');
    config.setupRequired=true;
   }
   for(const key of ['familyKey','modelUrl','modelKey','model','visionUrl','visionKey','visionModel']){
    if(provision[key])config[key]=provision[key];
   }
   config.codexAuthSource=path.join(os.homedir(),'.codex/auth.json');
   config.codexModel='gpt-6-luna';
  }
 }
 writeFileSync(file,JSON.stringify(config,null,2),{mode:0o600});
 return config;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);
 const option=(key,fallback)=>{const i=args.lastIndexOf(key);return i<0?fallback:args[i+1]};
 const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
 const isolated=args.includes('--isolated');
 const root=path.resolve(option('--data',path.join(project,'desktop/data',isolated?'isolated':'live')));
 const config=localConfig(project,root,isolated);
 const node=new HomeNode({project,root,secret:config.familyKey,privateConfig:config,meshPort:Number(option('--mesh-port',18890))});
 const peer=option('--peer');
 if(peer&&!isolated)node.mesh.addPeer({url:peer,name:'手动指定的家庭终端'});
 const servers=await createServers(node,{
  uiPort:Number(option('--ui-port',18900)),watchNetwork:!isolated,
  ...(isolated?{meshHost:'127.0.0.1'}:{})
 });
 if(!args.includes('--paused'))await node.start({join:!isolated,loadModels:!args.includes('--no-models')});
 if(!isolated){
 const workerConfig=path.join(root,'agent-codex-worker.json');
 let worker;
 const ensureWorker=()=>{
  const active=servers.currentNode();
  if(active.networkEnvironment?.blocked||!active.running){worker?.kill();return;}
  if(worker||!existsSync(workerConfig))return;
  worker=spawn(process.execPath,[path.join(project,'tools/codex-agent-worker.mjs'),workerConfig],
   {cwd:project,windowsHide:true,stdio:['ignore','inherit','inherit']});
  worker.on('error',error=>node.log('agent_worker',error.message));
  worker.on('close',()=>{worker=undefined;});
 };
 ensureWorker();
 const workerTimer=setInterval(ensureWorker,5000);
 node.events.on('event',event=>{if(event.type==='network_environment'||event.type==='system_stopped'||event.type==='service_started')ensureWorker();});
 servers.ui.once('close',()=>{clearInterval(workerTimer);worker?.kill();});
}console.log(JSON.stringify({desktop:true,url:servers.url,meshPort:node.meshPort,nodeId:node.id,isolated,data:root}));
if(process.platform==='darwin'&&args.includes('--open')&&!args.includes('--no-browser'))spawn('/usr/bin/open',[servers.url],{stdio:'ignore'}).on('error',error=>console.error(error.message));
const stop=async()=>{await servers.close();process.exit(0)};process.once('SIGINT',stop);process.once('SIGTERM',stop)}
