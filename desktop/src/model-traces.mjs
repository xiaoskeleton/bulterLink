import fs from 'node:fs';
import path from 'node:path';

const maxBytes=64*1024*1024,chunkBytes=512*1024;
const validId=/^[a-f0-9-]{36}$/i;

// Files are local to this node and keyed by the model call ID.
export class ModelTraces {
 constructor(dir){this.dir=dir;this.entries=null;this.bytes=0}
 prune(incoming=0){
  if(!this.entries){
   const files=fs.existsSync(this.dir)?fs.readdirSync(this.dir,{withFileTypes:true}):[];
   const entries=[];
   for(const item of files){
    if(!item.isFile()||!/^[a-f0-9-]{36}\.json(?:\.tmp)?$/i.test(item.name))continue;
    const file=path.join(this.dir,item.name);
    if(item.name.endsWith('.tmp')){fs.rmSync(file,{force:true});continue}
    const stat=fs.statSync(file);
    entries.push([item.name.slice(0,-5),{file,size:stat.size,mtimeMs:stat.mtimeMs}]);
   }
   this.entries=new Map(entries.sort((a,b)=>a[1].mtimeMs-b[1].mtimeMs));
   this.bytes=entries.reduce((sum,[,entry])=>sum+entry.size,0);
  }
  for(const [id,entry] of this.entries){
   if(this.bytes+incoming<=maxBytes)break;
   fs.rmSync(entry.file,{force:true});
   this.entries.delete(id);
   this.bytes-=entry.size;
  }
 }
 maintain(){try{this.prune()}catch{}}
 save(id,stage,model,body){
  if(!validId.test(id)||typeof body!=='string')return;
  const header=JSON.stringify({call_id:id,stage,model,captured_at:new Date().toISOString()});
  const size=Buffer.byteLength(body)+Buffer.byteLength(header)+20;
  if(size>maxBytes)return;
  try{
   fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
   this.prune();
   if(this.entries.has(id))return;
   this.prune(size);
   const file=path.join(this.dir,id+'.json'),temporary=file+'.tmp';
   try{
    fs.writeFileSync(temporary,'{"trace":'+header+',"request":'+body+'}',{mode:0o600});
    fs.renameSync(temporary,file);
   }finally{fs.rmSync(temporary,{force:true})}
   const stat=fs.statSync(file);
   this.entries.set(id,{file,size:stat.size,mtimeMs:stat.mtimeMs});
   this.bytes+=stat.size;
  }catch{}
 }
 saveResponse(id,response){
  try{
   const suffix=Buffer.from(',"response":'+JSON.stringify(response)+'}');
   this.prune();
   const entry=this.entries.get(id);
   if(!entry||entry.size+suffix.length>maxBytes)return;
   const request=fs.readFileSync(entry.file),temporary=entry.file+'.tmp';
   try{
    fs.writeFileSync(temporary,Buffer.concat([request.subarray(0,-1),suffix]),{mode:0o600});
    fs.renameSync(temporary,entry.file);
   }finally{fs.rmSync(temporary,{force:true})}
   const size=request.length-1+suffix.length;
   this.bytes+=size-entry.size;entry.size=size;
   this.prune();
  }catch{}
 }
 list({offset=0,limit=50}={}){
  this.prune();
  const start=Math.max(0,Math.floor(Number(offset)||0)),size=Math.max(1,Math.min(200,Math.floor(Number(limit)||50)));
  const traces=[...this.entries].reverse().slice(start,start+size).map(([call_id,file])=>
   ({call_id,bytes:file.size,captured_at:new Date(file.mtimeMs).toISOString()}));
  return {traces,total:this.entries.size,next_offset:start+traces.length};
 }
 read({call_id,offset=0}){
  if(!validId.test(call_id)||!Number.isSafeInteger(offset)||offset<0)throw Error('无效的 trace 编号或读取位置');
  this.prune();
  const entry=this.entries.get(call_id);
  if(!entry)throw Error('trace 不存在或已清理');
  if(offset>entry.size)throw Error('无效的 trace 读取位置');
  const buffer=Buffer.alloc(Math.min(chunkBytes,entry.size-offset)),fd=fs.openSync(entry.file,'r');
  try{
   const bytes=fs.readSync(fd,buffer,0,buffer.length,offset);
   return {call_id,offset,total:entry.size,data:buffer.subarray(0,bytes).toString('base64'),next_offset:offset+bytes};
  }finally{fs.closeSync(fd)}
 }
}
