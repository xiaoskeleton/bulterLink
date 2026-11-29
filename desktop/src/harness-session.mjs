import {readdirSync,readFileSync,statSync} from 'node:fs';
import path from 'node:path';
import {zstdDecompressSync} from 'node:zlib';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

// ACP keeps the same session ID when an in-flight prompt is cancelled.
export class HarnessSession {
 constructor({file,args=[],cwd,env,runtimeHome,mcpServers=[],spawnProcess=spawn}) {
  this.cwd=cwd;
  this.runtimeHome=runtimeHome;
  this.mcpServers=mcpServers;
  this.child=spawnProcess(file,[...args,'--profile','acp'],{
   cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']
  });
  this.requests=new Map();
  this.seq=0;
  this.child.once('error',error=>this.fail(error));
  this.child.once('exit',()=>this.fail(Error('Harness 运行时已退出')));
  this.child.stdin.on('error',error=>this.fail(error));
  this.lines=createInterface({input:this.child.stdout});
  this.lines.on('line',line=>this.onLine(line));
 }

 fail(error) {
  this.failure=error;
  for (const request of this.requests.values()) request.reject(error);
  this.requests.clear();
 }

 send(message) {
  if (this.failure || !this.child.stdin.writable) throw this.failure||Error('Harness 连接已关闭');
  this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
 }

 rpc(method,params) {
  if (this.failure) return Promise.reject(this.failure);
  return new Promise((resolve,reject)=>{
   const id=++this.seq;
   this.requests.set(id,{resolve,reject});
   try {this.send({id,method,params});}
   catch(error) {this.requests.delete(id);reject(error);}
  });
 }

 onLine(line) {
  let message;
  try {message=JSON.parse(line);} catch {return;}
  if (message.method==='session/update') {
   const {sessionId,update}=message.params||{};
   if (sessionId===this.sessionId && this.inflight &&
       update?.sessionUpdate==='agent_message_chunk' && update.content?.type==='text') {
    this.inflight.text+=update.content.text;
   }
   return;
  }
  if (message.method && message.id!==undefined) {
   // The household MCP bridge provides tools, so ACP does not grant ambient access.
   this.send({id:message.id,...(message.method==='session/request_permission'?
    {result:{outcome:{outcome:'cancelled'}}}:{error:{code:-32601,message:'Unsupported client request'}})});
   return;
  }
  const request=this.requests.get(message.id);
  if (!request) return;
  this.requests.delete(message.id);
  if (message.error) request.reject(Object.assign(Error(message.error.message||'Harness ACP 请求失败'),{acpCode:message.error.code}));
  else request.resolve(message.result);
 }

 async open(savedId) {
  await this.rpc('initialize',{
   protocolVersion:1,clientCapabilities:{},clientInfo:{name:'butlerlink',version:'1'}
  });
  if (savedId) {
   await this.rpc('session/resume',{sessionId:savedId,cwd:this.cwd,mcpServers:this.mcpServers});
   this.sessionId=savedId;
  } else {
   const created=await this.rpc('session/new',{cwd:this.cwd,mcpServers:this.mcpServers});
   if (!created?.sessionId) throw Error('Harness 没有返回会话 ID');
   this.sessionId=created.sessionId;
  }
  return this.sessionId;
 }

 contextRevision(){
  if(!this.runtimeHome||!/^[-\w]+$/.test(this.sessionId||''))return 0;
  try{
   const root=path.join(this.runtimeHome,'sessions');
   if(!this.journal){
    for(const folder of readdirSync(root,{withFileTypes:true})){
     if(!folder.isDirectory())continue;
     const file=path.join(root,folder.name,this.sessionId,'session.v4.jsonl.zstd');
     try{statSync(file);this.journal=file;break;}catch{}
    }
   }
   if(!this.journal)return this.compactionRevision||0;
   const {mtimeMs,size}=statSync(this.journal),version=mtimeMs+':'+size;
   if(version===this.journalVersion)return this.compactionRevision||0;
   const text=zstdDecompressSync(readFileSync(this.journal)).toString('utf8');
   const marker='"type":"compaction/end"';
   let at=text.lastIndexOf(marker);
   while(at>=0){
    const row=JSON.parse(text.slice(text.lastIndexOf('\n',at)+1,text.indexOf('\n',at)<0?text.length:text.indexOf('\n',at)));
    if(Number.isSafeInteger(row.seq)&&!row.data?.error){this.compactionRevision=row.seq;break;}
    at=text.lastIndexOf(marker,at-1);
   }
   this.journalVersion=version;
  }catch{} // An atomic journal replacement can overlap the read. The next call retries.
  return this.compactionRevision||0;
 }

 async prompt(content) {
  if (!this.sessionId || this.inflight) throw Error('Harness 会话未打开或已有任务正在执行');
  const turn={text:''};
  this.inflight=turn;
  turn.done=this.rpc('session/prompt',{sessionId:this.sessionId,prompt:content});
  const timeout=setTimeout(()=>this.close(),180000);
  try {
   const result=await turn.done;
   return {text:turn.text,reason:result.stopReason,sessionId:this.sessionId};
  } finally {
   clearTimeout(timeout);
   if (this.inflight===turn) this.inflight=null;
  }
 }

 selectModel(provider,model) {
  if(!this.sessionId)throw Error('Harness 会话未打开');
  return this.rpc('session/set_config_option',{
   sessionId:this.sessionId,configId:'model',value:JSON.stringify([provider,model])
  });
 }

 async interrupt() {
  const current=this.inflight;
  if (!current) return false;
  this.send({method:'session/cancel',params:{sessionId:this.sessionId}});
  const result=await current.done;
  return result.stopReason==='cancelled';
 }

 async shutdown() {
  if(this.sessionId&&!this.failure){
   const timer=setTimeout(()=>this.close(),3000);
   try {await this.rpc('session/close',{sessionId:this.sessionId});}
   catch {}
   finally {clearTimeout(timer);}
  }
  this.close();
 }

 close() {
  this.lines.close();
  this.child.stdin.end();
  this.child.kill();
  this.fail(Error('Harness 已关闭'));
 }
}
