import {spawn,execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {desktopPython} from './desktop-platform.mjs';
import path from 'node:path';
import {accessSync, constants, existsSync} from 'node:fs';
const ffmpegPaths = new Map();
const executeFile = promisify(execFile);

async function frameConvert(project, source, filters, output) {
 const bytes = Buffer.isBuffer(source);
 const cmd = executeFile(ffmpeg(project), ['-v','error','-i',bytes?'pipe:0':source,'-frames:v','1',
  '-vf',filters,...output,'pipe:1'], {encoding:'buffer', windowsHide:true, maxBuffer:1024*1024, timeout:15000});
 if (bytes) {
  cmd.child.stdin.on('error', ()=>{});
  cmd.child.stdin.end(source);
 }
 return (await cmd).stdout;
}

export async function reviewPreview(project, file) {
 const stdout = await frameConvert(project, file,
  'scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=960:540:(ow-iw)/2:(oh-ih)/2,setsar=1',
  ['-q:v','4','-f','image2pipe','-vcodec','mjpeg']);
 if (stdout.length < 4 || stdout.readUInt16BE() !== 0xffd8) throw Error('送审预览生成失败');
 return stdout;
}

export async function windowPreview(project,images){
 const cmd=executeFile(ffmpeg(project),['-v','error','-f','image2pipe','-c:v','mjpeg','-i','pipe:0',
  '-vf','scale=532:300:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=532:300:(ow-iw)/2:(oh-ih)/2,setsar=1,tile=3x3,pad=1600:900:0:0',
  '-frames:v','1','-q:v','4','-f','image2pipe','-vcodec','mjpeg','pipe:1'],
  {encoding:'buffer',windowsHide:true,maxBuffer:2*1024*1024,timeout:15000});
 cmd.child.stdin.on('error',()=>{});
 cmd.child.stdin.end(Buffer.concat(images));
 const {stdout}=await cmd;
 if(stdout.length<4||stdout.readUInt16BE()!==0xffd8)throw Error('变化窗口拼图生成失败');
 return stdout;
}

export function reviewSignature(project, image) {
 return frameConvert(project,image,'scale=64:36,format=gray',['-f','rawvideo']);
}

export async function recordingEvidenceFrame(project, file, offsetMs, original) {
 const filters=original?'showinfo':'showinfo,scale=960:-2';
 const {stdout,stderr}=await executeFile(ffmpeg(project), [
  '-hide_banner','-loglevel','info','-ss',String(offsetMs/1000),'-copyts','-i',file,'-frames:v','1',
  '-vf',filters,'-q:v','3','-f','image2pipe','-vcodec','mjpeg','pipe:1'
 ], {encoding:'buffer',windowsHide:true,maxBuffer:5*1024*1024,timeout:15000});
 if (stdout.length<4) throw Error('原始录像没有可读画面');
 const pts=Number(stderr.toString().match(/showinfo[^\n]+\bpts_time:([\d.e+-]+)/i)?.[1]);
 return {jpeg:stdout.toString('base64'), offset_ms:Number.isFinite(pts)?Math.round(pts*1000):null};
}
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
