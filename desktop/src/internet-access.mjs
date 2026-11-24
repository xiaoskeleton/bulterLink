import http from 'node:http';
import {randomBytes, randomUUID} from 'node:crypto';
import {readFileSync, renameSync, statSync, writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {digest} from './crypto.mjs';

const prefix = 'internet-access/credentials/';
const cookie = 'butler_internet';
const isToken = value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const headers = {'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"};
const assets = new Map([['/', ['internet.html','text/html']], ['/internet.js',['internet.js','text/javascript']],
  ['/internet.css',['internet.css','text/css']]]);

export function internetAccessCandidate(config) {
  return config?.enabled===true && !!config.corePath && !!config.configPath && !!config.publicUrl;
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

function accessDevices(node) {
  return Object.entries(node.store.prefix(prefix)).filter(([,row])=>!row.revoked && (row.active || row.expires>Date.now()))
    .map(([key,row])=>({id:key.slice(prefix.length),name:row.name,active:row.active}));
}

function revokeAccess(node,id) {
  if (!isToken(id)) throw Error('接入记录无效');
  const row=node.store.value(prefix+id);
  if (row) node.store.put(prefix+id,{...row,revoked:true});
  return {revoked:true};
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

export async function startInternetAccess({port, publicUrl, currentNode, readBody}) {
  const external = new URL(publicUrl);
  if (external.protocol!=='http:' || external.username || external.password ||
      external.pathname !== '/' || external.search || external.hash) throw Error('互联网入口地址配置无效');
  const files = new Map([...assets].map(([route,[name,type]])=>
    [route,[readFileSync(new URL('../web/'+name,import.meta.url)),type]]));
  const attempts = new Map();
  const credential = (node, value) => isToken(value) && node.store.value(prefix+digest(value));
  const enabled = node => node.private.internetAccess?.publicUrl===publicUrl &&
    node.running && !node.private.setupRequired && !node.networkEnvironment?.blocked && !node.membership.status().removed;
  function manage(operation, data) {
    const node = currentNode();
    if (operation === 'internet.access.status') return {enabled:enabled(node), address:external.origin,
      devices:accessDevices(node)};
    if (!enabled(node)) throw Error('家庭服务未运行');
    if (operation === 'internet.access.revoke') return revokeAccess(node,data.id);
    if (operation !== 'internet.access.invite') throw Error('未知的互联网接入操作');
    const invitation = randomBytes(32).toString('hex');
    const name = String(data.name||'外网终端').trim().slice(0,40)||'外网终端';
    const expires = Date.now()+15*60000;
    node.store.put(prefix+digest(invitation),{name,expires,active:false});
    return {url:external.origin+'/#'+invitation,expires};
  }
  const server = http.createServer(async (req,res)=>{
    try {
      const node = currentNode();
      const url = new URL(req.url,external.origin);
      if (req.headers.host!==external.host || url.origin!==external.origin) return reply(res,403,{error:'互联网入口地址不符'});
      const asset = files.get(url.pathname);
      if (asset && req.method==='GET') {
        const [contents,type]=asset;
        res.writeHead(200,{...headers,'Content-Type':type+'; charset=utf-8'});
        return res.end(contents);
      }
      if (!enabled(node)) return reply(res,503,{error:'家庭服务暂不可用'});
      if (req.method==='POST' && req.headers.origin!==external.origin) return reply(res,403,{error:'请求来源无效'});
      const session = req.headers.cookie?.split(';').map(value=>value.trim())
        .find(value=>value.startsWith(cookie+'='))?.slice(cookie.length+1)||'';
      if (url.pathname==='/connect' && req.method==='POST') {
        const now=Date.now();
        const key=req.socket.remoteAddress;
        let rate=attempts.get(key);
        if (!rate || rate.until<now) attempts.set(key,rate={count:0,until:now+60000});
        if (++rate.count>20) return reply(res,429,{error:'尝试次数过多，请稍后重试'});
        const {invitation} = JSON.parse(await readBody(req,2048));
        const row = credential(node,invitation);
        if (!row || row.active || row.revoked || row.expires<=now) return reply(res,401,{error:'接入码已失效'});
        const access = randomBytes(32).toString('hex');
        node.store.put(prefix+digest(invitation),{...row,revoked:true});
        node.store.put(prefix+digest(access),{name:row.name,active:true});
        return reply(res,200,{connected:true},{'Set-Cookie':cookie+'='+access+
          '; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000'});
      }
      const sessionRow=credential(node,session);
      if (!sessionRow?.active || sessionRow.revoked) return reply(res,401,{error:'需要家庭接入码'});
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
          if (!enabled(node) || node.store.value(prefix+digest(session))?.revoked) return res.destroy();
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
  return {server,manage,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})};
}

function settings(input) {
  let url;
  try {url=new URL(input.publicUrl);} catch {throw Error('请填写 EasyTier 虚拟 IPv4 服务地址');}
  const ip=url.hostname.split('.').map(Number), port=Number(url.port);
  const privateAddress=/^\d+(?:\.\d+){3}$/.test(url.hostname) &&
    (ip[0]===10 || ip[0]===172&&ip[1]>=16&&ip[1]<=31 || ip[0]===192&&ip[1]===168);
  if (!privateAddress || !port || url.protocol!=='http:' || url.pathname!=='/' || url.hash || url.search ||
      url.username || url.password) throw Error('请填写带端口的 EasyTier 虚拟 IPv4 服务地址');
  const core=String(input.corePath||'').trim(), config=String(input.configPath||'').trim();
  const file=value=>path.isAbsolute(value) && statSync(value,{throwIfNoEntry:false})?.isFile();
  if (!file(core) || !/^easytier-core(?:\.exe)?$/i.test(path.basename(core))) throw Error('请填写本机 EasyTier 程序路径');
  if (!file(config) || !/\.toml$/i.test(config)) throw Error('请填写本机 EasyTier TOML 配置文件路径');
  if (statSync(config).size>128000) throw Error('EasyTier 配置文件过大');
  const text=readFileSync(config,'utf8');
  if (!/^\s*no_tun\s*=\s*true\s*(?:#.*)?$/m.test(text) ||
      /^\s*enable_encryption\s*=\s*false\s*(?:#.*)?$/m.test(text)) {
    throw Error('请在 EasyTier 配置中开启 no_tun 和加密');
  }
  return {port,publicUrl:url.origin,corePath:core,configPath:config};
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
      gateway=await startInternetAccess({...validated,currentNode,readBody});
      if (closed) return disconnect();
      child=spawn(validated.corePath,['-c',validated.configPath,'--tcp-whitelist',String(validated.port)],
        {cwd:path.dirname(validated.configPath),windowsHide:true,stdio:'ignore'});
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
    const file=path.join(node.root,'private.json'), next={...node.private,internetAccess:config};
    const temporary=file+'.internet.tmp';
    writeFileSync(temporary,JSON.stringify(next,null,2),{mode:0o600});
    renameSync(temporary,file);
    node.private.internetAccess=config;
  }
  function status() {
    const node=currentNode(), config=node.private.internetAccess||{};
    const selected=node.mesh?.live?selectInternetGateway(node):undefined;
    return {supported:true,enabled:config.enabled===true,running:!!child,configured:!!(config.configPath&&config.corePath&&config.publicUrl),
      address:config.publicUrl||'',corePath:config.corePath||'',configPath:config.configPath||'',error,
      selected:selected?.name||'', standby:!!selected&&selected.id!==node.id&&config.enabled===true,
      devices:node.store?accessDevices(node):[]};
  }
  const timer=setInterval(()=>sequential(reconcile).catch(()=>{}),2500);
  timer.unref();
  return {
    manage(operation,data) {
      return sequential(async()=>{
        if (operation==='internet.access.status') return status();
        const node=currentNode(), config=node.private.internetAccess||{};
        if (operation==='internet.access.revoke') return revokeAccess(node,data.id);
        if (operation==='internet.access.configure') {
          save(node,{...settings(data),enabled:config.enabled===true});
        } else if (operation==='internet.access.enable') {
          if (typeof data.enabled!=='boolean') throw Error('开关值无效');
          if (data.enabled) settings(config);
          save(node,{...config,enabled:data.enabled});
        } else {
          if (!gateway || !config.enabled) throw Error('请先在系统设置开启互联网接入');
          return gateway.manage(operation,data);
        }
        error='';retryAt=0;
        await reconcile();
        return status();
      });
    },
    close() {closed=true;clearInterval(timer);return sequential(disconnect);}
  };
}
