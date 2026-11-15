import {spawn} from 'node:child_process';
import {ffmpeg} from './video-tools.mjs';

export function appearanceSignature(project,jpeg){
 return new Promise(resolve=>{
  const p=spawn(ffmpeg(project),['-v','error','-i','pipe:0','-frames:v','1','-threads','1','-vf','scale=24:32','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const chunks=[];p.stdout.on('data',b=>chunks.push(b));p.stdin.on('error',()=>{});
  p.once('error',()=>resolve(null));
  p.once('close',code=>{
   const rgb=Buffer.concat(chunks);
   if(code||rgb.length!==2304){resolve(null);return}
   const lum=i=>(rgb[i]*3+rgb[i+1]*6+rgb[i+2])/10;
   let min=255,max=0,detail=0,mean=0,count=0;
   for(let y=3;y<29;y++)for(let x=4;x<20;x++){
    const i=(y*24+x)*3,l=lum(i);
    min=Math.min(min,l);max=Math.max(max,l);mean+=l;count++;
    detail+=Math.abs(l-lum(i+3))+Math.abs(l-lum(i+72));
   }
   const signature=[];
   for(let y=4;y<28;y+=4)for(let x=4;x<20;x+=4){
    for(let c=0;c<3;c++){
     let sum=0;
     for(let dy=0;dy<4;dy++)for(let dx=0;dx<4;dx++)sum+=rgb[((y+dy)*24+x+dx)*3+c];
     signature.push(Math.round(sum/16));
    }
   }
   resolve(max-min>=35&&mean/count>=26&&mean/count<=232&&detail/(2*count)>=4?signature:null);
  });
  p.stdin.end(Buffer.from(jpeg,'base64'));
 });
}
export function appearanceDistance(a,b){
 if(!Array.isArray(a)||!Array.isArray(b)||a.length!==72||b.length!==72)return Infinity;
 return a.reduce((sum,n,i)=>sum+Math.abs(n-b[i]),0)/72;
}
