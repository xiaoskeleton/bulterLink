import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

export class PresentationBundle {
 constructor(root){this.root=path.resolve(root,'presentation');this.prune(this.versions())}
 get pointer(){return path.join(this.root,'active')}
 versions(){
  if(!fs.existsSync(this.pointer))return [];
  const [current,previous]=fs.readFileSync(this.pointer,'utf8').trim().split(/\r?\n/,2);
  return [...new Set([current,previous].filter(id=>/^[a-zA-Z0-9_-]{1,48}$/.test(id||'')&&fs.existsSync(path.join(this.root,'v-'+id,'index.html'))))];
 }
 active(){
  const [version]=this.versions();
  return version?{version,dir:path.join(this.root,'v-'+version)}:null;
 }
 status(){
  const [version='builtin',previous='builtin']=this.versions();
  return {version,previous};
 }
 select(versions){
  fs.mkdirSync(this.root,{recursive:true});
  const pointer=path.join(this.root,randomUUID()+'.tmp');
  fs.writeFileSync(pointer,versions.join('\n'));fs.renameSync(pointer,this.pointer);
  this.prune(versions);
  return this.status();
 }
 prune(versions){
  if(!fs.existsSync(this.root))return;
  const keep=new Set(versions.map(id=>'v-'+id));
  for(const entry of fs.readdirSync(this.root,{withFileTypes:true})){
   if(!entry.isDirectory()||keep.has(entry.name)||!/^v-[a-zA-Z0-9_-]{1,48}$/.test(entry.name))continue;
   const target=path.resolve(this.root,entry.name);
   if(path.dirname(target)!==this.root)throw Error('网页包清理路径无效');
   try{fs.rmSync(target,{recursive:true,force:true})}catch(error){console.error('网页旧版本清理失败',error.code||error.message)}
  }
 }
 install(bundle) {
  const {schema,version,files}=bundle||{};
  if(!files||!rules.presentationManifest(schema,version,Object.keys(files)))throw Error('网页包格式或版本无效');
  fs.mkdirSync(this.root,{recursive:true});
  const [current]=this.versions();
  const target=path.join(this.root,'v-'+version);
  if(fs.existsSync(target))throw Error('此版本已导入，请使用新的网页包版本号');
  const stage=fs.mkdtempSync(path.join(this.root,'bundle-'));
  try{
   let total=0;
   for(const [name,value] of Object.entries(files)){
    if(typeof value!=='string'||value.length>3_200_000||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('网页文件编码无效：'+name);
    const data=Buffer.from(value,'base64');
    if(data.toString('base64')!==value||(total+=data.length)>4_000_000)throw Error('网页包内容无效或过大');
    const file=path.join(stage,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,data);
   }
   const html=fs.readFileSync(path.join(stage,'index.html'),'utf8');
   if(!rules.presentationEntry(html,Object.keys(files)))throw Error('网页包缺少启动入口');
   fs.renameSync(stage,target);
   return this.select(current?[version,current]:[version]);
  }finally{if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true,force:true})}
 }
 rollback() {
  const [,previous]=this.versions();
  return this.select(previous?[previous]:[]);
 }
 reset(){return this.select([])}
}
