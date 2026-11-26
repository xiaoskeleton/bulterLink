import {openSync,closeSync,readSync,writeSync,renameSync,statSync,existsSync,copyFileSync,mkdirSync,readFileSync,readdirSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
export class Publisher {
 constructor(node){this.n=node;this.dir=path.join(node.root,'updates');mkdirSync(this.dir,{recursive:true});this.active=node.store.meta('publishedApk',null);this.busy=new Set()}
 verify(file){const tool='E:/software/codex/Codex-Projects/Android-Camera/toolchain/sdk/build-tools/34.0.0',java='C:/Program Files/Java/jdk-17/bin/java.exe';const info=spawnSync(path.join(tool,'aapt2.exe'),['dump','badging',file],{encoding:'utf8',windowsHide:true,maxBuffer:2e6});if(info.status!==0)throw Error('APK元信息读取失败');const match=info.stdout.match(/package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/);if(!match||match[1]!=='com.xiaoyun.mesh')throw Error('只接受独立管家App正式包');const signatures=spawnSync(java,['-jar',path.join(tool,'lib/apksigner.jar'),'verify','--print-certs',file],{encoding:'utf8',windowsHide:true});if(signatures.status!==0)throw Error('APK签名校验失败');const cert=signatures.stdout.match(/certificate SHA-256 digest: ([a-f0-9]+)/i)?.[1]?.toLowerCase(),trusted=this.n.private.releaseCertificate||'460cb245e156306fe26ef708d347664d181cb1a93422b35400457ea9e597caad';if(cert!==trusted)throw Error('APK不属于家庭管家正式签名');const hash=createHash('sha256'),fd=openSync(file,'r'),buffer=Buffer.alloc(1024*1024);try{let length;while((length=readSync(fd,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,length))}finally{closeSync(fd)}return{package:match[1],version:Number(match[2]),name:match[3],bytes:statSync(file).size,sha256:hash.digest('hex'),certificateSha256:cert}}
 publish(file,{install=true,targets}={}){const meta=this.verify(file),saved=path.join(this.dir,meta.version+'-'+meta.sha256.slice(0,12)+'.apk');if(this.n.store.meta('withdrawnApkHashes',[]).includes(meta.sha256))throw Error('此安装包已撤回');if(this.active&&meta.version<this.active.version)throw Error('不允许发布低于当前版本的包');if(path.resolve(file)!==saved&&!existsSync(saved))copyFileSync(file,saved);this.active={...meta,file:saved};this.n.store.setMeta('publishedApk',this.active);for(const old of readdirSync(this.dir)){if(!/^\d+-[a-f0-9]+\.apk$/.test(old))continue;const full=path.join(this.dir,old);if(full!==saved)try{unlinkSync(full)}catch{}}const release={...meta,source_node_id:this.n.id,published_at:new Date().toISOString()};this.n.store.put('updates/android/latest',release);const id=randomUUID(),devices=targets||this.n.domain.terminals().filter(t=>!t.self&&t.resources?.platform!=='desktop').map(t=>t.id);this.n.store.put('updates/deployments/'+id,{id,release,install,devices,created_at:new Date().toISOString(),initiator:this.n.id});for(const target of devices)this.status(id,target,{state:'等待终端上线',version:meta.version});this.tick();return{published:true,id,release,devices}}
 status(deployment,device,value){this.n.store.put('updates/status/'+deployment+'/'+device,{deployment,device,...value,at:new Date().toISOString()});this.n.emit({type:'changed'})}
 serve(b){if(!this.active)throw Error('电脑尚未发布安卓更新');const {file,...meta}=this.active;if(b.offset===undefined)return meta;if(b.sha256&&b.sha256!==meta.sha256)throw Error('更新源版本已改变，请重新检查');const offset=Number(b.offset);if(!Number.isSafeInteger(offset)||offset<0||offset>=meta.bytes)throw Error('更新分块偏移无效');const fd=openSync(file,'r'),data=Buffer.alloc(Math.min(262144,meta.bytes-offset));try{readSync(fd,data,0,data.length,offset)}finally{closeSync(fd)}return{offset,data:data.toString('base64')}}
 async tick(){
  this.checkPeers().catch(e=>this.n.log('update_sync',e.message));
  const deployments=Object.values(this.n.store.prefix('updates/deployments/',100))
   .filter(job=>job.initiator===this.n.id)
   .sort((a,b)=>b.release.version-a.release.version||Date.parse(b.created_at)-Date.parse(a.created_at));
  const peers=new Map(this.n.mesh.live().map(peer=>[peer.id,peer]));
  for(const job of deployments)for(const device of job.devices){
   const old=this.n.store.value('updates/status/'+job.id+'/'+device);
   if(['已完成','已替换','等待系统安装确认','安装已请求'].includes(old?.state)||!job.install&&old?.state==='已校验')continue;
   if(this.active?.version>job.release.version){
    if(!this.busy.has(device))this.status(job.id,device,{state:'已替换',version:job.release.version,replaced_by:this.active.version});
    continue;
   }
   if(this.busy.size>=2||this.busy.has(device)||!peers.has(device)||
      ['失败','等待下载完成'].includes(old?.state)&&Date.now()-Date.parse(old.at)<15000)continue;
   this.busy.add(device);
   this.perform(job,device).finally(()=>this.busy.delete(device));
  }
 }
 async perform(job,device){
  const target=job.release.version;
  try{
   const peer=this.n.mesh.peer(device),version=peer.resources?.app_version||peer.resources?.version_code||0;
   if(version>=target){this.status(job.id,device,{state:'已完成',version});return}
   this.status(job.id,device,{state:'下载并校验',version:target});
   const result=await this.n.mesh.command(device,'update.check',{},600000);
   if(this.active?.version>target){
    this.status(job.id,device,{state:'已替换',version:target,replaced_by:this.active.version});
    return;
   }
   if(result.checking){
    this.status(job.id,device,{state:'等待下载完成',version:target});
    return;
   }
   if(!result.ready){
    if(result.version>=target){this.status(job.id,device,{state:'已完成',version:result.version});return}
    throw Error('终端尚未取得更新包，请查看终端更新日志');
   }
   if(Number(result.version)<target)throw Error('终端缓存的更新版本较旧，将重新获取目标版本');
   this.status(job.id,device,{state:'已校验',version:target});
   if(job.install){
    const receipt=await this.n.mesh.command(device,'update.install',{},30000);
    this.status(job.id,device,{state:receipt.system_confirmation?'等待系统安装确认':'安装已请求',version:target,receipt});
   }
  }catch(e){this.status(job.id,device,{state:'失败',error:e.message,version:target})}
 }
 async checkPeers(force=false){const peers=this.n.mesh.live().filter(p=>p.resources?.platform==='android'),signature=peers.map(p=>p.id+':'+p.resources?.app_version).sort().join('|'),now=Date.now();if(this.checkingPeers)return{checking:true,ready:false,version:this.active?.version||0};if(!force&&signature===this.peerSignature&&now<(this.nextPeerCheck||0))return;this.peerSignature=signature;this.nextPeerCheck=now+600000;this.checkingPeers=true;try{const candidates=[];for(const peer of peers)try{const meta=await this.n.mesh.resource(peer.id,'update',{},10000);if(meta.package==='com.xiaoyun.mesh'&&meta.version>(this.active?.version||0)&&!this.n.store.meta('withdrawnApkHashes',[]).includes(meta.sha256))candidates.push({peer,meta})}catch{};const highest=Math.max(0,...candidates.map(c=>c.meta.version));for(const {peer,meta}of candidates.filter(c=>c.meta.version===highest)){const temp=path.join(this.dir,'receiving.apk.part');let fd;try{if(!Number.isSafeInteger(meta.bytes)||meta.bytes<100000||meta.bytes>1500000000)throw Error('安装包大小无效');fd=openSync(temp,'w');for(let offset=0;offset<meta.bytes;){const chunk=await this.n.mesh.resource(peer.id,'update',{offset,sha256:meta.sha256},30000),bytes=Buffer.from(chunk.data,'base64');if(chunk.offset!==offset||!bytes.length||bytes.length>262144||offset+bytes.length>meta.bytes)throw Error('更新分块无效');writeSync(fd,bytes);offset+=bytes.length}closeSync(fd);fd=undefined;const verified=this.verify(temp);if(verified.sha256!==meta.sha256||verified.version!==meta.version)throw Error('网内安装包校验不一致');this.publish(temp,{install:true});return{ready:true,version:meta.version}}catch(e){this.n.log('update_sync',e.message)}finally{if(fd!==undefined)closeSync(fd);try{unlinkSync(temp)}catch{}}}return{ready:false,version:this.active?.version||0}}finally{this.checkingPeers=false}}
 reconcile(){for(const[k,v]of Object.entries(this.n.store.prefix('updates/status/',500))){if(!['等待系统安装确认','安装已请求','已校验'].includes(v.state))continue;const p=this.n.mesh.live().find(p=>p.id===v.device),version=p?.resources?.app_version||p?.resources?.version_code;if(version>=v.version)this.status(v.deployment,v.device,{state:'已完成',version})}}
 list(){return{published:this.active?Object.fromEntries(Object.entries(this.active).filter(([k])=>k!=='file')):null,deployments:Object.values(this.n.store.prefix('updates/deployments/',100)),statuses:Object.values(this.n.store.prefix('updates/status/',500))}}
}
