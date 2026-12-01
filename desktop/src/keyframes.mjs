import {desktopPython} from './desktop-platform.mjs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export function selectKeyframes(frames){
 if(frames.length<=4)return frames;
 const first=frames[0],last=frames.at(-1);
 const peak=frames.slice(1,-1).reduce((best,frame)=>(frame.score||0)>(best.score||0)?frame:best);
 const kept=[first,peak,last];
 const spacing=Math.min(333,(last.time-first.time)/5);
 const remaining=frames.filter(f=>!kept.includes(f)).map(frame=>({
  frame,distance:Math.min(...kept.map(f=>Math.abs(frame.time-f.time)))
 })).filter(f=>f.distance>=spacing);
 if(remaining.length){
  remaining.sort((a,b)=>(b.frame.score||0)-(a.frame.score||0)||b.distance-a.distance);
  kept.push(remaining[0].frame);
 }
 return kept.sort((a,b)=>a.time-b.time);
}

export async function createKeyframeSheets(project,frames){
 const sheets=[];
 for(let i=0;i<frames.length;i+=6){
  const group=frames.slice(i,i+6),sheet=await createKeyframeSheet(project,group);
  if(sheet)sheets.push(sheet);else for(const frame of group)sheets.push(frame.jpeg);
 }
 return sheets;
}

export function createKeyframeSheet(project,frames,{eventCheck=false}={}){
 const minimum=eventCheck?1:2,maximum=eventCheck?4:6;
 if(frames.length<minimum||frames.length>maximum||frames.some(f=>!Number.isFinite(f.offset_ms)))return Promise.resolve(null);
 const script=fileURLToPath(new URL('./keyframe-sheet.py',import.meta.url));
 return new Promise(resolve=>{
  const child=spawn(desktopPython(project),eventCheck?[script,'--event-check']:[script],{
   windowsHide:true,stdio:['pipe','pipe','ignore']
  });
  const output=[];
  let size=0;
  const timeout=setTimeout(()=>child.kill(),5000);
  child.stdout.on('data',data=>{
   size+=data.length;
   if(size>400000)child.kill();
   else output.push(data);
  });
  child.stdin.on('error',()=>{});
  child.on('error',()=>{clearTimeout(timeout);resolve(null)});
  child.on('close',code=>{
   clearTimeout(timeout);
   if(code!==0||size<=100||size>400000)return resolve(null);
   const data=Buffer.concat(output);
   if(!eventCheck)return resolve(data.toString('base64'));
   try{resolve(JSON.parse(data.toString('utf8')))}catch{resolve(null)}
  });
  child.stdin.end(JSON.stringify(frames));
 });
}
