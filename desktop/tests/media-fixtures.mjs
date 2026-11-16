import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {ffmpeg} from '../src/video-tools.mjs';

const project=path.resolve(import.meta.dirname,'../..');

function encode(input,output){
 return execFileSync(ffmpeg(project),[
  '-hide_banner','-loglevel','error','-y',...input,'-threads','1',...output
 ],{windowsHide:true});
}

export function fixtureJpeg(){
 return encode(['-f','lavfi','-i','testsrc2=size=640x480'],[
  '-frames:v','1','-c:v','mjpeg','-f','image2pipe','pipe:1'
 ]).toString('base64');
}

export function fixtureVideo(file,{seconds=4,width=640,height=480}={}){
 const input=[
  '-f','lavfi','-i',`testsrc2=size=${width}x${height}:rate=30`,
  '-f','lavfi','-i','sine=frequency=440:sample_rate=48000'
 ];
 const codecs=file.endsWith('.webm')
  ? ['-c:v','libvpx','-deadline','realtime','-c:a','libopus']
  : ['-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac'];
 encode(input,['-t',String(seconds),...codecs,file]);
 return file;
}
