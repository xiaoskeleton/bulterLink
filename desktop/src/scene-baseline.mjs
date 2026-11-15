import fs from 'node:fs';
import path from 'node:path';
import {digest} from './crypto.mjs';
import {screenMask} from './screen-mask.mjs';

const sampleEvery = 2000, refreshAfter = 6 * 3600000, stableFor = 12000, largeChangeFor = 60000, manualStableFor = 6000;
const shapeHistoryLimit = 128, maxSampleGap = 3000;
const difference = (a,b) => a.reduce((sum,v,i)=>v===null||b[i]===null?sum:sum+Math.abs(v-b[i]),0)/a.filter(v=>v!==null).length;
export function savedBaseline(root,camera,beforeAt=Infinity){
 const key=digest(camera).slice(0,24);
 const rows=['lit','dark'].flatMap(lighting=>{
  try {
   const file=path.join(root,'scene-baselines',key+'-'+lighting+'.json');
   if(fs.statSync(file).size>1600000)return [];
   const {at,jpeg}=JSON.parse(fs.readFileSync(file,'utf8'));
   return typeof jpeg==='string'&&jpeg.length&&Number.isFinite(at)&&at>0&&at<=beforeAt?[{jpeg,lighting,captured_at:new Date(at).toISOString(),at}]:[];
  }catch{return []}
 });
 return rows.sort((a,b)=>b.at-a.at)[0]||{};
}
export class SceneBaseline{
 constructor(node,camera){
  this.dir=path.join(node.root,'scene-baselines');
  this.key=digest(camera).slice(0,24);
  this.last=0;this.quietSince=0;this.candidate=null;this.current=null;this.references=new Map();this.shapeHistory=[];
  this.originalImages=new Map();this.maskKey='';this.mask=null;
 }
 sample(frame,pixels,region,manualSince=0){
  const regionKey=region?JSON.stringify(region):'';
  if(this.maskKey!==regionKey){
   this.maskKey=regionKey;this.mask=screenMask(64,36,region);
   this.references.clear();this.originalImages.clear();this.shapeHistory=[];this.current=null;
   this.quietSince=0;this.last=0;this.candidate=null;this.approved=null;
  }
  if(frame.score>.025){this.quietSince=0;if(!manualSince)this.candidate=null}
  else if(!this.quietSince)this.quietSince=frame.time;
  if(!pixels||pixels.length!==2304||frame.time-this.last<sampleEvery)return;
  this.last=frame.time;
  const grid=[];
  for(let y=0;y<36;y+=6)for(let x=0;x<64;x+=8){
   let sum=0,masked=false;
   for(let row=y;row<y+6;row++)for(let col=x;col<x+8;col++){
    const index=row*64+col;sum+=pixels[index];if(this.mask?.[index])masked=true;
   }
   grid.push(masked?null:Math.round(sum/48));
  }
  const visible=grid.filter(v=>v!==null);
  if(!visible.length)return;
  const mean=visible.reduce((a,b)=>a+b,0)/visible.length;
  const mode=mean<52?'dark':'lit';
  const spread=Math.max(...visible)-Math.min(...visible);
  const shape=grid.map(v=>v===null?null:v-mean);
  this.current={mode,shape,usable:spread>=24};
  this.shapeHistory.push({at:frame.time,shape:this.current});
  if(this.shapeHistory.length>shapeHistoryLimit)this.shapeHistory.shift();
  if(!this.references.has(mode)){
   let reference;
   try{const v=JSON.parse(fs.readFileSync(path.join(this.dir,this.key+'-'+mode+'.json'),'utf8'));if(v.shape?.length===shape.length&&(v.mask_key||'')===this.maskKey)reference=v}catch{}
   this.references.set(mode,reference);
  }
  if(!this.current.usable||(!manualSince&&!this.quietSince)){this.candidate=null;return}
  if(this.candidate?.mode!==mode||difference(shape,this.candidate.shape)>6)this.candidate={mode,shape,since:frame.time};
  const old=this.references.get(mode),delta=old?difference(shape,old.shape):0;
  const large=!!old&&delta>18;
  const wait=manualSince?manualStableFor:large?largeChangeFor:stableFor;
  if(frame.time-Math.max(this.candidate.since,manualSince||this.quietSince)<wait)return;
  if(!manualSince&&old&&frame.time-old.at<refreshAfter&&delta<7)return;
  if(!manualSince&&large&&(!this.approved||this.approved.mode!==mode||frame.time-this.approved.at>1800000||difference(shape,this.approved.shape)>6))return;
  const next={at:frame.time,mode,shape,jpeg:frame.jpeg,mask_key:this.maskKey};
  fs.mkdirSync(this.dir,{recursive:true});
  const dest=path.join(this.dir,this.key+'-'+mode+'.json');
  fs.writeFileSync(dest+'.tmp',JSON.stringify(next));
  fs.renameSync(dest+'.tmp',dest);
  this.references.set(mode,next);this.candidate=null;
  this.originalImages.delete(mode);
  if(manualSince){
   const opposite=mode==='lit'?'dark':'lit';
   fs.rmSync(path.join(this.dir,this.key+'-'+opposite+'.json'),{force:true});
   this.references.delete(opposite);this.originalImages.delete(opposite);
  }
  return next;
 }
 classify(verdict,at){
  if(verdict?.type!=='camera_repositioned'||!(Number(verdict.confidence)>=.92&&Number(verdict.confidence)<=1)||at<=(this.approved?.at||0))return false;
  const shape=this.shapeAt(at);
  if(!shape?.usable)return false;
  this.approved={...shape,at};
  return true;
 }
 shapeAt(at){
  const sample=this.shapeHistory.findLast(s=>s.at<=at);
  return sample&&at-sample.at<=maxSampleGap?sample.shape:null;
 }
 reference(at){
  const current=at===undefined?this.current:this.shapeAt(at);
  if(!current)return null;
  const ref=this.references.get(current.mode);
  if(!ref||at!==undefined&&ref.at>at)return null;
  const include=!current.usable||difference(ref.shape,current.shape)>=12;
  return {captured_at:new Date(ref.at).toISOString(),lighting:ref.mode,image:include?ref.jpeg:null};
 }
 async referenceForAnalysis(at,loadOriginal){
  const ref=this.reference(at);
  if(!ref?.image)return ref;
  const {lighting:mode,captured_at:captured}=ref;
  const cached=this.originalImages.get(mode);
  if(cached?.captured===captured)return {...ref,image:cached.jpeg,image_source:'original_recording'};
  let original;
  try{original=await loadOriginal(Date.parse(captured))}catch{}
  if(!original)return {...ref,image_source:'sampled_preview'};
  if(this.references.get(mode)?.at===Date.parse(captured))this.originalImages.set(mode,{captured,jpeg:original});
  return {...ref,image:original,image_source:'original_recording'};
 }
}
