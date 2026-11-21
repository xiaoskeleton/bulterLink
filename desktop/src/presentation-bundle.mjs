import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

export class PresentationBundle {
 constructor(root){this.root=path.join(root,'presentation')}
 get pointer(){return path.join(this.root,'active')}
 active() {
  if(!fs.existsSync(this.pointer))return null;
  const id=fs.readFileSync(this.pointer,'utf8').trim();
  if(!/^[a-zA-Z0-9_-]{1,48}$/.test(id))return null;
  const dir=path.join(this.root,'v-'+id);
  return fs.existsSync(path.join(dir,'index.html'))?{version:id,dir}:null;
 }
 install(bundle) {
  const {schema,version,files}=bundle||{};
  if(!files||!rules.presentationManifest(schema,version,Object.keys(files)))throw Error('网页包格式或版本无效');
  fs.mkdirSync(this.root,{recursive:true});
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
   const pointer=path.join(this.root,randomUUID()+'.tmp');
   fs.writeFileSync(pointer,version);fs.renameSync(pointer,this.pointer);
   return {version};
  }finally{if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true,force:true})}
 }
 rollback() {
  if(fs.existsSync(this.pointer))fs.unlinkSync(this.pointer);
  return {version:'builtin'};
 }
}
