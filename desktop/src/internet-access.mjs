import http from 'node:http';
import {MeshCrypto, digest} from './crypto.mjs';
import {clientViewerPath,pipePreview,previewSource} from './preview-stream.mjs';
import {randomBytes, randomUUID} from 'node:crypto';
import {readFileSync, renameSync, writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {bundledEasyTier,writeEasyTierConfig} from './easytier-runtime.mjs';
import {enrollmentLanAddress} from './lan-enrollment.mjs';
import {lanAddresses} from './discovery.mjs';

const cookie = 'butler_internet';
const appForwardHost = '127.0.0.1:18968';
const headers = {'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"};
const assets = new Map([['/', ['internet.html','text/html']], ['/internet.js',['internet.js','text/javascript']],
  ['/internet.css',['internet.css','text/css']]]);

export function internetAccessCandidate(config) {
  return config?.enabled===true && !!config.virtualIP && !!config.networkName && !!config.networkSecret && !!config.peers?.length;
}

export function selectInternetGateway(node) {
  const candidates = [];
  if (internetAccessCandidate(node.private.internetAccess)) {
    candidates.push({id:node.id,score:node.mesh.capacity().score,name:node.displayName()});
  }
  for (const peer of node.mesh.live()) {
    if (peer.resources?.internet_access_candidate===true) {
      candidates.push({id:peer.id,score:peer.resources.capacity?.score||0,name:peer.resources.name||peer.id});
    }
  }
  return candidates.find(candidate=>candidate.id===node.mesh.leader) ||
    candidates.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))[0];
}

function reply(res, status, data, extra = {}) {
  res.writeHead(status, {...headers, 'Content-Type':'application/json; charset=utf-8', ...extra});
  res.end(JSON.stringify(data));
}

function miotPower(d) {
  return d.common_fields?.find(field=>field.key==='on' && field.format==='bool' &&
    field.access?.includes('write') && field.siid && field.piid);
}

function deviceView(d) {
  const entity = d.entity_id || d.id;
  const canToggleHA = d.source === 'ha' && /^(light|switch|fan|humidifier|media_player)\.[a-z0-9_]+$/.test(entity);
  const power = miotPower(d);
  return {id:String(d.did || d.id), name:d.name, room:d.room, online:d.connectivity!=='offline',
    state:typeof power?.value==='boolean'?(power.value?'on':'off'):typeof d.state==='string'?d.state:'',
    toggle:!!(canToggleHA || (d.did && power?.siid && power?.piid))};
}

function waitForDrain(response) {
  return new Promise(resolve=>{
    function ready() {
      response.off('drain',ready);
      response.off('close',ready);
      resolve();
    }
    response.once('drain',ready);
    response.once('close',ready);
    if (response.destroyed) ready();
  });
}

export const householdClientPath='/household-client/v1';
export const householdCameraPath=householdClientPath+'/camera';
const clientCrypto=new WeakMap();
const approvedProof=/^[a-f0-9]{64}$/;
const householdCommands=new Set(`
 state devices mesh.devices configure device.presentation.adapt
 rooms.list rooms.save rooms.assign rooms.delete rooms.sync
 member.create member.observed.manage member.assets.summary member.assets.list member.assets.get member.assets.thumbnail
 member.thumbnail member.assets.update member.appearance.supplement
 life.object.list life.object.detail life.object.references life.object.profile life.object.merge life.object.edit
 life.object.delete life.object.event.photo life.object.photo.original life.detail life.screen.suggest
 life.care life.care.pending life.care.answer
 relations.list relations.entities relations.get relations.save relations.delete relations.core
 records.operations records.life records.errors records.errors.detail records.errors.unread records.profile records.evidence
 events.read events.query events.activities events.lifecycle household.recent household.data
 monitor.records monitor.frame monitor.tasks monitor.view attention attention.stop attention.configure attention.focus attention.lifecycle rules.list rules.save rules.delete
 scene.map scene.baseline scene.baseline.frame scene.baseline.recalibrate camera.preview camera.snapshot
 household.region.initialize
 recordings.list recordings.open recordings.protect inputs.list
 schedule.list schedule.history schedule.save schedule.finish schedule.cancel
 models.list model.limits.status usage.stats speech.status agent terminal.capture xiaomi.status xiaomi.check
`.trim().split(/\s+/));
function clientBox(node,config){
  let box=clientCrypto.get(node);
  const key=digest(['butlermesh-household-client-v1',config.networkName,config.networkSecret].join('\n'));
  if(box?.secret!==key)clientCrypto.set(node,box=new MeshCrypto(key));
  return box;
}

export async function householdCameraUpload(node,req,res){
  const config=node.private.internetAccess;
  if(req.method!=='POST')return reply(res,405,{error:'仅允许 POST'});
  const available=()=>node.running&&!node.private.setupRequired&&!node.networkEnvironment?.blocked&&
    !node.membership.status().removed&&internetAccessCandidate(config)&&node.private.internetAccess===config;
  if(!available())return reply(res,503,{error:'家庭服务暂不可用'});
  const box=clientBox(node,config);
  let data='',proof='',frames=0;
  try{
    req.setEncoding('utf8');
    req.setTimeout(5000,()=>req.destroy());
    for await(const chunk of req){
      if(!available())break;
      data+=chunk;
      if(data.length>600000)throw Error('画面块超过大小限制');
      let end;
      while((end=data.indexOf('\n'))>=0){
        const line=data.slice(0,end);
        data=data.slice(end+1);
        const packet=box.open(JSON.parse(line),householdCameraPath,true);
        if(!proof){
          if(!approvedProof.test(packet.proof||'')||!Number.isSafeInteger(packet.at)||Math.abs(Date.now()-packet.at)>15000||
             node.enrollment.internetStatus(packet.proof).status!=='joined')throw Error('画面来源未授权');
          proof=packet.proof;
        }else{
          if(!node.enrollment.acceptClientFrame(proof,packet))return reply(res,200,{frames});
          frames++;
        }
      }
    }
    return reply(res,200,{frames});
  }catch{
    if(!res.destroyed)return reply(res,401,{error:'终端画面流已断开'});
  }
}
export async function householdPreviewDownload(node,req,res,readBody){
  const config=node.private.internetAccess;
  const available=()=>node.running&&!node.private.setupRequired&&!node.networkEnvironment?.blocked&&
    !node.membership.status().removed&&internetAccessCandidate(config)&&node.private.internetAccess===config;
  if(req.method!=='POST')return reply(res,405,{error:'仅允许 POST'});
  if(!available())return reply(res,503,{error:'家庭服务暂不可用'});
  const box=clientBox(node,config);
  let selection;
  try{
    selection=box.open(JSON.parse(await readBody(req,4096)),clientViewerPath,true);
    if(!approvedProof.test(selection.proof||'')||!Number.isSafeInteger(selection.at)||Math.abs(Date.now()-selection.at)>15000||
       node.enrollment.internetStatus(selection.proof).status!=='joined')throw Error();
  }catch{return reply(res,401,{error:'终端画面未授权'});}
  try{
    const stream=previewSource(node,selection.source);
    await pipePreview(res,stream,{format:'sealed',encode:frame=>box.seal({...frame,source:selection.source},clientViewerPath+':frame'),
      available:()=>available()&&node.enrollment.internetStatus(selection.proof).status==='joined'});
  }catch(error){if(!res.headersSent)return reply(res,404,{error:error.message});}
}
export async function householdClient(node,req,res,readBody,transport='lan') {
  const config=node.private.internetAccess;
  if(req.method!=='POST')return reply(res,405,{error:'仅允许 POST'});
  if(!node.running||node.private.setupRequired||node.networkEnvironment?.blocked||
      node.membership.status().removed||!internetAccessCandidate(config))return reply(res,503,{error:'家庭服务暂不可用'});
  const box=clientBox(node,config);
  let query;
  try {
    query=box.open(JSON.parse(await readBody(req,6_000_000)),householdClientPath,true);
    if(typeof query.nonce!=='string'||!approvedProof.test(query.nonce)||
        !Number.isSafeInteger(query.at)||Math.abs(Date.now()-query.at)>60_000)throw Error();
  } catch {return reply(res,401,{error:'家庭连接校验无效'});}
  const send=value=>reply(res,200,box.seal({...value,nonce:query.nonce},householdClientPath+':reply'));
  const proof=query.proof||'';
  try {
    if(query.operation==='connect.apply'){
      if(!approvedProof.test(proof))throw Error('终端凭据无效');
      const previous=node.enrollment.internetStatus(proof);
      if(['pending','joined'].includes(previous.status))return send(previous);
      return send(await node.enrollment.requestInternet(proof,query.data?.name,req.socket.remoteAddress));
    }
    const enrollment=node.enrollment.internetStatus(proof);
    if(enrollment.status==='joined')node.enrollment.noteClient(proof,transport,query.data?.capture_status);
    if(query.operation==='connect.status'){
      const lan_endpoints=transport==='internet'&&enrollment.status==='joined'
        ?lanAddresses().filter(enrollmentLanAddress).slice(0,8).map(host=>'http://'+host+':'+node.meshPort)
        :undefined;
      return send({...enrollment,lan_endpoints});
    }
    if(enrollment.status==='removed'&&query.operation==='state')return send({membership:{removed:true},running:false,
      id:node.enrollment.clientIdentity(proof).id,data:{},resources:{},terminals:[]});
    if(enrollment.status!=='joined')return send({error:'需要终端入网审批',enrollment:enrollment.status});
    const op=query.operation, data=query.data||{};
    const client=node.enrollment.clientIdentity(proof);
    if(op==='connect.lan.invitation'){
      if(transport!=='lan'||!enrollmentLanAddress(req.socket.remoteAddress))throw Error('请通过家庭局域网升级接入方式');
      return send(node.enrollment.lanInvitation(proof,data.native_id));
    }
    if(op==='device.capture.poll')return send(node.enrollment.pollClientCapture(proof,data));
    if(op==='update.package'){
      if(query.platform!=='android')throw Error('安卓更新仅供安卓终端使用');
      if(data.offset!==undefined&&(!Number.isSafeInteger(data.offset)||data.offset<0||!/^[a-f0-9]{64}$/.test(data.sha256||'')))
        throw Error('更新分块参数无效');
      return send(node.publisher.serve(data.offset===undefined?{}:{offset:data.offset,sha256:data.sha256}));
    }
    if(op==='onboarding.complete')return send({saved:true});
    if(op==='member.enroll.media'&&typeof data.photo==='string'){
      const source=data.capture_device||client.id;
      if(source!==client.id&&!node.domain.displayTerminals().some(terminal=>terminal.id===source))throw Error('摄像头不属于本家庭');
      return send(await node.command(op,{...data,device:node.id,video:false,capture_device:source}));
    }
    if(op==='recordings.read.chunk'){
      if(!/^[A-Za-z0-9_.-]+\.(mp4|webm|mov)$/.test(data.file||'')||
         !/^[A-Za-z0-9_-]{1,100}$/.test(data.owner||'')||!node.store.value('recordings/index/'+data.owner+'/'+data.file))
        throw Error('录像不存在');
      const input={file:data.file,offset:data.offset};
      return send(await (data.owner===node.id?node.resource('recordings.chunk',input):
        node.mesh.resource(data.owner,'recordings.chunk',input)));
    }
    if(op==='terminal.capture'&&data.device===client.id)throw Error('这个终端当前未接入本地采集');
    if(op==='terminal.rename'){
      const name=String(data.name||'').trim();
      if(data.device!==client.id||!name||name.length>40||/[\x00-\x1f]/.test(name))throw Error('请填写有效的本机名称');
      node.store.put('terminal-labels/'+client.id,{device_id:client.id,name,updated_at:Date.now()});
      node.emit({type:'changed',key:'terminal-labels/'+client.id});
      return send({saved:true,device:client.id,name});
    }
    if(op==='configure'&&!['assistant','voice','video','monitor','archive','pipeline','model_routes','tts','appearance','standby'].includes(data.key)&&
        !(data.key==='household'&&data.patch===true&&Object.keys(data.value||{}).join()==='weather_location'))
      throw Error('此设置需要在对应终端上修改');
    if((typeof data!=='object'||Array.isArray(data))||!householdCommands.has(op)&&!['ha','miio'].includes(op))throw Error('此操作需要在对应终端上执行');
    if(op==='ha'&&!/^(states(?:\/[a-z0-9_]+\.[a-z0-9_]+)?|services\/(?:light|switch|fan|humidifier|media_player|climate|cover|lock|vacuum|water_heater|valve|button|number|select|input_boolean|input_number|input_select)\/[a-z0-9_]+)$/.test(data.path||''))
      throw Error('仅开放设备状态和家居操作接口');
    if(op==='miio'&&!['get_properties','set_properties','action'].includes(data.method)&&
        !['list','spec'].includes(data.operation))throw Error('此设备接口不可用');
    const result=await node.command(op,data);
    if(op==='state'){
      const {id,name}=client;
      const {data:values,...state}=result;
      const householdData=Object.fromEntries(Object.entries(values||{}).filter(([key])=>
        !/^config\/(?:agent_gateway|models_private|cloud_credentials|internet_access|xiaomi_private)/.test(key)));
      return send({...state,id,name,desktop:undefined,voice:undefined,network_environment:undefined,
        onboarding:node.store.value('room-assignments/'+id)?undefined:{required:false,step:'room'},
        pairing_requests:[],internet_terminals:node.enrollment.internetTerminals().map(row=>({...row,self:row.id===id})),
        room:node.domain.room?.(id)||'',room_id:node.domain.roomId?.(id)||'',microphone:false,
        resources:{platform:query.platform==='ios'?'ios':'android',capture_supported:false},
        data:householdData});
    }
    if(op==='recordings.open'&&result.url){
      const source=new URL(result.url,'http://localhost');
      return send({remote_recording:{file:source.searchParams.get('file'),owner:source.searchParams.get('device')||node.id}});
    }
    return send(result);
  }catch(error){return send({error:error.message});}
}
export async function startInternetAccess({port, publicUrl, currentNode, readBody}) {
  const external = new URL(publicUrl);
  if (external.protocol!=='http:' || external.username || external.password ||
      external.pathname !== '/' || external.search || external.hash) throw Error('互联网入口地址配置无效');
  const files = new Map([...assets].map(([route,[name,type]])=>
    [route,[readFileSync(new URL('../web/'+name,import.meta.url)),type]]));
  const attempts = new Map();
  const enabled = node => node.private.internetAccess?.publicUrl===publicUrl &&
    node.running && !node.private.setupRequired && !node.networkEnvironment?.blocked && !node.membership.status().removed;
  const server = http.createServer(async (req,res)=>{
    if(req.url===householdCameraPath)return householdCameraUpload(currentNode(),req,res);
    if(req.url===clientViewerPath)return householdPreviewDownload(currentNode(),req,res,readBody);
    if(req.url===householdClientPath)return householdClient(currentNode(),req,res,readBody,'internet');
    try {
      const node = currentNode();
      const host=req.headers.host;
      if (host!==external.host && host!==appForwardHost) return reply(res,403,{error:'互联网入口地址不符'});
      const origin='http://'+host, url=new URL(req.url,origin);
      if (url.origin!==origin) return reply(res,403,{error:'互联网入口地址不符'});
      const asset = files.get(url.pathname);
      if (asset && req.method==='GET') {
        const [contents,type]=asset;
        res.writeHead(200,{...headers,'Content-Type':type+'; charset=utf-8'});
        return res.end(contents);
      }
      if (!enabled(node)) return reply(res,503,{error:'家庭服务暂不可用'});
      if (req.method==='POST' && req.headers.origin!==origin) return reply(res,403,{error:'请求来源无效'});
      const session = req.headers.cookie?.split(';').map(value=>value.trim())
        .find(value=>value.startsWith(cookie+'='))?.slice(cookie.length+1)||'';
      if (url.pathname==='/connect' && req.method==='POST') {
        const now=Date.now();
        const key=req.socket.remoteAddress;
        let rate=attempts.get(key);
        if (!rate || rate.until<now) attempts.set(key,rate={count:0,until:now+60000});
        if (++rate.count>20) return reply(res,429,{error:'尝试次数过多，请稍后重试'});
        const {name} = JSON.parse(await readBody(req,2048));
        const previous=node.enrollment.internetStatus(session);
        if (['pending','joined'].includes(previous.status)) return reply(res,200,previous);
        const access = randomBytes(32).toString('hex');
        const result=await node.enrollment.requestInternet(access,name,req.socket.remoteAddress);
        return reply(res,200,result,{'Set-Cookie':cookie+'='+access+
          '; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000'});
      }
      const enrollment=node.enrollment.internetStatus(session);
      if (url.pathname==='/connect/status' && req.method==='POST') return reply(res,200,enrollment);
      if (enrollment.status!=='joined') return reply(res,401,{error:'需要终端入网审批'});
      if (url.pathname==='/api' && req.method==='POST') {
        const {operation,device,enabled:turnOn} = JSON.parse(await readBody(req,4096));
        if (operation==='overview') {
          const {devices}=await node.command('devices');
          return reply(res,200,{home:node.store.value('config/household',{}).name||'我的家',
            leader:node.mesh.leader,devices:devices.filter(d=>d.source!=='mesh-terminal').map(deviceView),
            cameras:node.domain.terminals().filter(t=>t.online && (t.resources?.camera || t.resources?.recording || t.external))
              .map(t=>({id:t.id,name:t.name,room:t.room}))});
        }
        if (operation==='snapshot' || operation==='recordings') {
          if (!node.domain.terminals().some(t=>t.id===device)) return reply(res,404,{error:'机位不存在'});
          if (operation==='snapshot') {
            const shot=await node.command('camera.snapshot',{device});
            const jpeg=Buffer.from(shot.jpeg||'','base64');
            if (!jpeg.length) return reply(res,404,{error:'当前没有可用画面'});
            res.writeHead(200,{...headers,'Content-Type':'image/jpeg','Content-Length':jpeg.length});
            return res.end(jpeg);
          }
          const result=await node.command('recordings.list',{device,limit:12});
          const segments=(result.segments||[]).filter(row=>row.complete).slice(0,12).map(row=>({
            file:row.file, owner:row.owner_node_id || row.device || device,
            start:row.started_ms, end:row.ended_ms
          }));
          return reply(res,200,{segments});
        }
        if (operation==='power' && typeof turnOn==='boolean') {
          const {devices}=await node.command('devices');
          const target=devices.find(d=>d.source!=='mesh-terminal' && String(d.did||d.id)===device);
          if (!target || !deviceView(target).toggle) return reply(res,400,{error:'设备没有可用的电源控制'});
          const operationId=randomUUID();
          if (target.source==='ha') {
            await node.command('ha',{path:'services/'+(target.entity_id||target.id).split('.')[0]+'/'+(turnOn?'turn_on':'turn_off'),
              operationId,body:{entity_id:target.entity_id||target.id}});
          } else {
            const {siid,piid}=miotPower(target);
            const result=await node.command('miio',{did:target.did,method:'set_properties',operationId,
              params:[{did:target.did,siid,piid,value:turnOn}]});
            if (!Array.isArray(result.result) || !result.result.length || result.result.some(row=>row.code!==0)) {
              return reply(res,409,{error:'设备未确认操作成功'});
            }
          }
          return reply(res,200,{ok:true});
        }
        return reply(res,404,{error:'未开放的互联网操作'});
      }
      if (url.pathname==='/recording' && req.method==='GET') {
        const file=url.searchParams.get('file'), owner=url.searchParams.get('owner');
        if (!/^[A-Za-z0-9_.-]+\.(mp4|webm|mov)$/.test(file||'') ||
            !/^[A-Za-z0-9_-]{1,100}$/.test(owner||'') || !node.store.value('recordings/index/'+owner+'/'+file)) {
          return reply(res,404,{error:'录像不存在'});
        }
        const chunk = b=>owner===node.id?node.resource('recordings.chunk',b):node.mesh.resource(owner,'recordings.chunk',b);
        const first=await chunk({file,offset:0}), size=first.total??first.bytes;
        const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
        const start=range?Number(range[1]):0, end=range?.[2]?Math.min(Number(range[2]),size-1):size-1;
        if (!Number.isSafeInteger(size) || !Number.isSafeInteger(start) || size<1 ||
            start>=size || end<start || (req.headers.range && !range)) {
          res.writeHead(416,{'Content-Range':'bytes */'+size}); return res.end();
        }
        res.writeHead(range?206:200,{...headers,'Content-Type':file.endsWith('.webm')?'video/webm':file.endsWith('.mov')?'video/quicktime':'video/mp4',
          'Content-Length':end-start+1,'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${start}-${end}/${size}`}:{})});
        for (let offset=start;offset<=end && !res.destroyed;) {
          if (!enabled(node) || node.enrollment.internetStatus(session).status!=='joined') return res.destroy();
          const part=offset===0?first:await chunk({file,offset});
          const bytes=Buffer.from(part.data||'','base64').subarray(0,end-offset+1);
          if (part.offset!==offset || !bytes.length || bytes.length>262144) throw Error('录像分块无效');
          if (!res.write(bytes)) await waitForDrain(res);
          offset+=bytes.length;
        }
        return res.end();
      }
      return reply(res,404,{error:'页面不存在'});
    } catch (error) {
      if (res.headersSent) return res.destroy();
      return reply(res,400,{error:error.message});
    }
  });
  server.requestTimeout=15000;
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,'127.0.0.1',resolve);
  });
  return {server,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})};
}

function settings(input,previous={}) {
  const virtualIP=String(input.virtualIP??previous.virtualIP??'').trim(), ip=virtualIP.split('.').map(Number), port=Number(input.port??previous.port??18947);
  const privateAddress=/^\d+(?:\.\d+){3}$/.test(virtualIP) && ip.every(value=>value>=0&&value<=255) &&
    (ip[0]===10 || ip[0]===172&&ip[1]>=16&&ip[1]<=31 || ip[0]===192&&ip[1]===168);
  if (!privateAddress || ip.join('.')!==virtualIP || !Number.isInteger(port) || port<1024 || port>65535) throw Error('请填写有效的虚拟 IPv4 地址和服务端口');
  const networkName=String(input.networkName||'').trim(), networkSecret=String(input.networkSecret||previous.networkSecret||'');
  if (!networkName || networkName.length>80 || networkSecret.length<8 || networkSecret.length>256 ||
      /[\x00-\x1f\x7f]/.test(networkName+networkSecret)) throw Error('请填写网络名称和至少 8 字符的网络密钥');
  const peers=Array.isArray(input.peers)?input.peers:String(input.peers||'').split(/[\s,，]+/).filter(Boolean);
  if (!peers.length || peers.length>8 || peers.some(value=>{
    try {
      const uri=new URL(value);
      return !['tcp:','udp:'].includes(uri.protocol)||!uri.hostname||!uri.port||uri.pathname||uri.username||uri.password||uri.search||uri.hash;
    } catch {return true;}
  })) throw Error('请填写共享节点地址，例如 tcp://主机名:端口');
  return {port,publicUrl:'http://'+virtualIP+':'+port,virtualIP,networkName,networkSecret,peers};
}

export function manageInternetAccess(currentNode,readBody) {
  let gateway, child, active, error='', retryAt=0, closed=false, queue=Promise.resolve();
  const sequential=work=>{
    const result=queue.then(work);
    queue=result.catch(()=>{});
    return result;
  };
  async function disconnect() {
    const process=child, listener=gateway;
    child=gateway=active=undefined;
    if (process && process.exitCode===null && process.signalCode===null) {
      const stopped=new Promise(resolve=>process.once('close',resolve));
      process.kill();
      await stopped;
    }
    await listener?.close();
  }
  function observe(core) {
    const died=()=>{
      if (child!==core) return;
      child=undefined;
      error='EasyTier 已退出，稍后重试';
      retryAt=Date.now()+15000;
      sequential(disconnect).catch(()=>{});
    };
    core.once('error',died);
    core.once('close',died);
  }
  async function reconcile() {
    const node=currentNode(), config=node.private.internetAccess;
    const shouldRun=(!closed && internetAccessCandidate(config) && node.running && !node.private.setupRequired &&
      !node.networkEnvironment?.blocked && !node.membership.status().removed && selectInternetGateway(node)?.id===node.id);
    if (!shouldRun || active!==config) await disconnect();
    if (!shouldRun || gateway || Date.now()<retryAt) return;
    try {
      const validated=settings(config);
      const executable=bundledEasyTier(path.join(node.project,'desktop','vendor'));
      const tunnelConfig=writeEasyTierConfig(node.root,node.id,validated);
      gateway=await startInternetAccess({...validated,currentNode,readBody});
      if (closed) return disconnect();
      child=spawn(executable,['-c',tunnelConfig,'--tcp-whitelist',String(validated.port)],
        {cwd:path.dirname(tunnelConfig),windowsHide:true,stdio:'ignore'});
      active=config;
      observe(child);
      error='';
    } catch (failure) {
      error=failure.message;
      retryAt=Date.now()+15000;
      await disconnect();
    }
  }
  function save(node, config) {
    if (isDeepStrictEqual(node.private.internetAccess,config)) return;
    const file=path.join(node.root,'private.json'), next={...node.private,internetAccess:config};
    const temporary=file+'.internet.tmp';
    writeFileSync(temporary,JSON.stringify(next,null,2),{mode:0o600});
    renameSync(temporary,file);
    node.private.internetAccess=config;
  }
  function status() {
    const node=currentNode(), config=node.private.internetAccess||{};
    const selected=node.mesh?.live?selectInternetGateway(node):undefined;
    return {supported:true,enabled:config.enabled===true,running:!!child,configured:internetAccessCandidate({...config,enabled:true}),
      address:config.publicUrl||'',virtualIP:config.virtualIP||'',port:config.port||18947,networkName:config.networkName||'',
      hasSecret:!!config.networkSecret,peers:config.peers||[],error,selected:selected?.name||'',
      standby:!!selected&&selected.id!==node.id&&config.enabled===true};
  }
  const timer=setInterval(()=>sequential(reconcile).catch(()=>{}),2500);
  timer.unref();
  return {
    manage(operation,data) {
      return sequential(async()=>{
        if (operation==='internet.access.status') return status();
        const node=currentNode(), config=node.private.internetAccess||{};
        if (operation==='internet.access.secret') return {networkSecret:config.networkSecret||''};
        if (operation==='internet.access.configure') {
          if (data.enabled!==undefined && typeof data.enabled!=='boolean') throw Error('开关值无效');
          const enabled=data.enabled??(config.enabled===true);
          const hasFields=!!(data.virtualIP||data.networkName||data.networkSecret||data.peers?.length);
          const next=!enabled&&!hasFields?config:settings(data,config);
          save(node,{...next,enabled});
        } else if (operation==='internet.access.enable') {
          if (typeof data.enabled!=='boolean') throw Error('开关值无效');
          if (data.enabled) settings(config);
          save(node,{...config,enabled:data.enabled});
        } else throw Error('未知的互联网接入操作');
        error='';retryAt=0;
        await reconcile();
        return status();
      });
    },
    close() {closed=true;clearInterval(timer);return sequential(disconnect);}
  };
}
