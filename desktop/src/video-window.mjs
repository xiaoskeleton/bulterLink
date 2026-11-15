import {mp4Streams} from './mp4-streams.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {ffmpeg} from './video-tools.mjs';
import {safePath} from './store.mjs';

const maxGapMs=250;
export function continuousSegments(records,from,to){
 const first=records.filter(r=>r.started_ms<=from&&r.ended_ms>=from).sort((a,b)=>b.ended_ms-a.ended_ms)[0];
 if(!first)return [];
 const selected=[first];
 let covered=first.ended_ms;
 while(covered<to){
  const next=records.filter(r=>r.started_ms>=covered-maxGapMs&&r.started_ms<=covered+maxGapMs&&r.ended_ms>covered)
   .sort((a,b)=>b.ended_ms-a.ended_ms)[0];
  if(!next)return [];
  selected.push(next);
  covered=next.ended_ms;
 }
 return selected;
}
function encode(n,{list,out,seek,duration,audio}){
 return new Promise((resolve,reject)=>{
  const args=['-hide_banner','-loglevel','error','-y','-f','concat','-safe','0','-i',list,'-ss',String(seek/1000),'-t',String(duration/1000),
   '-map','0:v:0',...(audio?['-map','0:a:0?']:['-an']),'-c:v','libx264','-preset','veryfast','-crf','20','-c:a','aac',
   '-fps_mode','passthrough','-movflags','+faststart','-progress','pipe:1',out];
  const child=spawn(ffmpeg(n.project),args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
  n.videoExporters??=new Set();
  n.videoExporters.add(child);
  let progress='',error='';
  child.stdout.on('data',data=>{progress+=data});
  child.stderr.on('data',data=>{error+=data.toString().slice(0,1000)});
  child.once('error',failure=>{n.videoExporters.delete(child);reject(failure)});
  child.once('exit',code=>{
   n.videoExporters.delete(child);
   if(code!==0)return reject(Error('原始视频裁切失败：'+error.slice(0,200)));
   const durations=[...progress.matchAll(/out_time_us=(\d+)/g)].map(x=>Number(x[1])/1000);
   resolve(Math.max(0,...durations));
  });
 });
}
export async function exportVideoWindow(n,source,from,to,{includeAudio}={}){
 if(!(to>from&&to-from<=4000))throw Error('视频时间窗口超出限制');
 const stem=path.join(n.root,'tmp','vision-'+randomUUID()),out=stem+'.mp4',list=stem+'.txt';
 const recordingRoot=path.join(n.root,'recordings');
 const config=n.store.value('config/video',{});
 const audio=(includeAudio??config.cameras?.[source]?.audioAnalysis??config.audioAnalysis)!==false;
 const file=entry=>safePath(recordingRoot,entry.file);
 try{
  let last='原始录像尚未就绪';
  const feed=n.inputs?.feeds.get(source);
  const attempts=feed?.recording?7:5;
  for(let attempt=0;attempt<attempts;attempt++){
   if(feed?.recording)feed.scan(false,from);
   const records=n.store.recordingQuery(n.id,{camera:source,from,to,limit:8}).filter(r=>fs.existsSync(file(r)));
   // A growing Windows file can report stale size and mtime. Only the encoder verifies coverage.
   const live=feed?.liveRecording?.();
   if(live&&live.started_ms<=to&&live.ended_ms>=from){
    const previous=records.findIndex(row=>row.file===live.file);
    if(previous<0)records.push(live);else if(!records[previous].complete)records[previous]=live;
   }
   const selected=continuousSegments(records,from,to);
   if(!selected.length){
    last=records.length?'录像文件未连续覆盖事件时段':'原始录像尚未就绪或已清理';
   }else try{
    const lines=selected.flatMap((entry,i)=>{
     const current="file '"+file(entry).replaceAll('\\','/').replaceAll("'","'\\''")+"'";
     const next=selected[i+1];
     return next?[current,'duration '+((next.started_ms-entry.started_ms)/1000)]:[current];
    });
    fs.writeFileSync(list,lines.join('\n'));
    const duration=await encode(n,{list,out,seek:from-selected[0].started_ms,duration:to-from,audio});
    if(duration>=to-from-300){
     const bytes=fs.readFileSync(out);
     if(bytes.length>2500000)throw Error('视频片段超过传输预算');
     const streams=mp4Streams(bytes);
     if(!streams.video_present)throw Error('裁切片段没有视频轨');
     return{...streams,data:bytes.toString('base64'),format:'mp4',source_device_id:source,owner_node_id:n.id,started_ms:from,ended_ms:to,source_segments:selected.length,original_frame_rate:true};
    }
    last='编码尚未覆盖完整片段';
   }catch(error){last=error.message}
   if(attempt<attempts-1)await new Promise(resolve=>setTimeout(resolve,feed?.recording?500:400));
  }
  throw Error(last);
 }finally{
  for(const filePath of [out,list])try{fs.unlinkSync(filePath)}catch{}
 }
}
