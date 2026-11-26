import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ffmpeg} from './video-tools.mjs';
export class AudioOutput {
 constructor(node){this.n=node;this.children=new Set();this.epoch=0}
 stop(){this.epoch++;for(const child of this.children)child.kill();this.children.clear()}
 run(exe,args){return new Promise((resolve,reject)=>{const p=spawn(exe,args,{cwd:this.n.root,windowsHide:true,stdio:['ignore','ignore','pipe']});this.children.add(p);let error='';p.stderr.on('data',b=>error+=b.toString().slice(-1000));p.on('error',reject);p.on('exit',code=>{this.children.delete(p);code===0?resolve():reject(Error('电脑音频播放失败：'+error))})})}
 async bytes(bytes,{format='f32le',rate=24000,speed=1,onStart}={}){const token=this.epoch,id=randomUUID(),source=path.join(this.n.root,'tmp',id+'.raw'),wav=path.join(this.n.root,'tmp',id+'.wav');fs.writeFileSync(source,bytes);try{await this.run(ffmpeg(this.n.project),['-hide_banner','-loglevel','error','-y',...(format?['-f',format,'-ar',String(rate),'-ac','1']:[]),'-i',source,'-af','atempo='+Math.max(.5,Math.min(2,speed)),'-c:a','pcm_s16le',wav]);if(token!==this.epoch)return;
 if(process.platform==='darwin'){
  onStart?.();
  await this.run('/usr/bin/afplay',[wav]);
  return;
 }
 const script=path.join(this.n.root,'tmp','play-sound.ps1');if(!fs.existsSync(script))fs.writeFileSync(script,"param([string]$AudioPath)\n$player = New-Object System.Media.SoundPlayer $AudioPath\n$player.PlaySync()\n$player.Dispose()\n");onStart?.();await this.run('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-AudioPath',wav])}catch(error){if(token===this.epoch)throw error}finally{for(const file of[source,wav])try{fs.unlinkSync(file)}catch{}}}
 play(audio,speed,onStart){return this.bytes(Buffer.from(audio.samples,'base64'),{rate:audio.rate,speed,onStart})}
 asset(e){this.stop();return this.bytes(Buffer.from(e.data,'base64'),{format:null})}
 cue(){const rate=24000,b=Buffer.alloc(Math.floor(rate*.18)*4);for(let i=0;i<b.length/4;i++){const t=i/rate,envelope=Math.sin(Math.PI*t/.18)**2;b.writeFloatLE(Math.sin(2*Math.PI*(1568*t+525*t*t))*.1*envelope,i*4)}return this.bytes(b,{rate})}
}
