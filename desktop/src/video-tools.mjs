import {spawn,execFileSync} from 'node:child_process';
import {desktopPython} from './desktop-platform.mjs';
import path from 'node:path';
import {accessSync, constants, existsSync} from 'node:fs';
const ffmpegPaths = new Map();
export function ffmpeg(project) {
 const override = process.env.BUTLERMESH_FFMPEG;
 if(override)return override;
 const cached=ffmpegPaths.get(project);
 if(cached&&existsSync(cached))return cached;
 if(process.platform!=='win32'){
  for(const dir of (process.env.PATH||'').split(path.delimiter).filter(Boolean)){
   const candidate=path.resolve(dir,'ffmpeg');
   try{
    accessSync(candidate,constants.X_OK);
   }catch{continue}
   ffmpegPaths.set(project,candidate);
   return candidate;
  }
 }
 const python=desktopPython(project);
 if(!existsSync(python))throw Error('请安装 FFmpeg 或配置电脑端 Python 环境');
 const bundled=execFileSync(python,['-c','import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],{encoding:'utf8',windowsHide:true}).trim();
 if(!existsSync(bundled))throw Error('FFmpeg尚未部署');
 ffmpegPaths.set(project,bundled);
 return bundled;
}

export function parseCaptureDevices(output, platform) {
 if(platform==='win32'){
  return [...output.matchAll(/"(.+?)" \((video|audio)\)/g)].map(([,name,kind])=>({name,kind}));
 }
 let kind;
 const devices=[];
 for(const line of output.split(/\r?\n/)){
  const section=line.match(/AVFoundation (video|audio) devices:/);
  if(section){kind=section[1];continue}
  const device=line.match(/^\[AVFoundation[^\]]*\]\s*\[(\d+)\]\s+(.+)$/);
  if(kind&&device)devices.push({name:device[2].trim(),kind,index:Number(device[1])});
 }
 return devices;
}

export function listDesktopDevices(project) {
 const platform=process.platform;
 if(!['win32','darwin'].includes(platform))throw Error('此系统尚不支持后台音视频采集');
 const args=platform==='darwin'
  ? ['-hide_banner','-f','avfoundation','-list_devices','true','-i','']
  : ['-hide_banner','-list_devices','true','-f','dshow','-i','dummy'];
 return new Promise((resolve,reject)=>{
  const child=spawn(ffmpeg(project),args,{windowsHide:true,stdio:['ignore','ignore','pipe']});
  let output='';
  child.stderr.on('data',chunk=>output+=chunk.toString());
  child.on('error',reject);
  child.on('close',()=>resolve({devices:parseCaptureDevices(output,platform)}));
 });
}
export function videoFrame(project,file,seconds,region){
 const detail=region!==undefined;
 if(detail&&(!Array.isArray(region)||region.length!==4||!region.every(Number.isFinite)||region[0]<0||region[1]<0||region[2]<.02||region[3]<.02||region[0]+region[2]>1.000001||region[1]+region[3]>1.000001))throw Error('无效的放大区域');
 const scale="scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease";
 const [x,y,w,h]=region||[0,0,1,1];
 const filter=detail?`crop=iw*${w}:ih*${h}:iw*${x}:ih*${y},${scale}`:'scale=960:-2';
 return new Promise((resolve,reject)=>{const child=spawn(ffmpeg(project),['-hide_banner','-loglevel','error','-ss',String(Math.max(0,seconds)),'-i',file,'-frames:v','1','-vf',filter,...(detail?['-q:v','2']:[]),'-f','image2pipe','-vcodec','mjpeg','pipe:1'],{windowsHide:true,stdio:['ignore','pipe','pipe']});let size=0,error='';const chunks=[];child.stdout.on('data',b=>{size+=b.length;if(size>1500000)child.kill();else chunks.push(b)});child.stderr.on('data',b=>error+=b.toString().slice(0,1000));child.on('error',reject);child.on('exit',code=>{const bytes=Buffer.concat(chunks);if(code!==0||bytes.length<4)reject(Error('历史录像取帧失败：'+error.slice(0,300)));else resolve(bytes.toString('base64'))})})}
