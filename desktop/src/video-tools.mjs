import {spawn,execFileSync} from 'node:child_process';
import path from 'node:path';
import {existsSync} from 'node:fs';
let cached;
export function ffmpeg(project){if(cached&&existsSync(cached))return cached;cached=execFileSync(path.join(project,'desktop/.venv/Scripts/python.exe'),['-c','import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],{encoding:'utf8',windowsHide:true}).trim();if(!existsSync(cached))throw Error('FFmpeg尚未部署');return cached}
export function videoFrame(project,file,seconds,region){
 const detail=region!==undefined;
 if(detail&&(!Array.isArray(region)||region.length!==4||!region.every(Number.isFinite)||region[0]<0||region[1]<0||region[2]<.02||region[3]<.02||region[0]+region[2]>1.000001||region[1]+region[3]>1.000001))throw Error('无效的放大区域');
 const scale="scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease";
 const [x,y,w,h]=region||[0,0,1,1];
 const filter=detail?`crop=iw*${w}:ih*${h}:iw*${x}:ih*${y},${scale}`:'scale=960:-2';
 return new Promise((resolve,reject)=>{const child=spawn(ffmpeg(project),['-hide_banner','-loglevel','error','-ss',String(Math.max(0,seconds)),'-i',file,'-frames:v','1','-vf',filter,...(detail?['-q:v','2']:[]),'-f','image2pipe','-vcodec','mjpeg','pipe:1'],{windowsHide:true,stdio:['ignore','pipe','pipe']});let size=0,error='';const chunks=[];child.stdout.on('data',b=>{size+=b.length;if(size>1500000)child.kill();else chunks.push(b)});child.stderr.on('data',b=>error+=b.toString().slice(0,1000));child.on('error',reject);child.on('exit',code=>{const bytes=Buffer.concat(chunks);if(code!==0||bytes.length<4)reject(Error('历史录像取帧失败：'+error.slice(0,300)));else resolve(bytes.toString('base64'))})})}
export function listWindowsDevices(project){return new Promise((resolve,reject)=>{const child=spawn(ffmpeg(project),['-hide_banner','-list_devices','true','-f','dshow','-i','dummy'],{windowsHide:true,stdio:['ignore','ignore','pipe']});let output='';child.stderr.on('data',b=>output+=b.toString());child.on('error',reject);child.on('exit',()=>{const devices=[...output.matchAll(/"(.+?)" \((video|audio)\)/g)].map(m=>({name:m[1],kind:m[2]}));resolve({devices})})})}
