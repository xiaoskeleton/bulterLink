import {spawn} from 'node:child_process';
import {ffmpeg} from './video-tools.mjs';

// The desktop window bridge is loopback-only. Other cameras retain mesh preview.
export function localPreviewUrl(source) {
 if(!source?.videoUrl||source.enabled===false)return null;
 try{
  const url=new URL(source.videoUrl);
  if(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname.endsWith('.mjpg'))return url.href;
 }catch{}
 return null;
}

export function streamLocalPreview(node,res,url) {
 const child=spawn(ffmpeg(node.project),[
  '-hide_banner','-loglevel','error','-analyzeduration','0','-probesize','32768',
  '-rw_timeout','7000000','-i',url,'-an','-vf','scale=640:-2',
  '-c:v','libx264','-preset','ultrafast','-tune','zerolatency','-threads','2',
  '-profile:v','baseline','-level','3.0','-pix_fmt','yuv420p','-r','24','-g','24',
  '-movflags','+frag_keyframe+empty_moov+default_base_moof','-frag_duration','250000',
  '-f','mp4','-flush_packets','1','pipe:1',
 ],{windowsHide:true,stdio:['ignore','pipe','ignore']});
 res.setHeader('Content-Type','video/mp4');
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Accept-Ranges','none');
 child.stdout.pipe(res,{end:false});
 child.on('error',()=>{if(!res.headersSent)res.writeHead(503);res.end()});
 child.on('close',code=>{if(code!==0&&!res.headersSent)res.writeHead(503);res.end()});
 res.once('close',()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')});
}
