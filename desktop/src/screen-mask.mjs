export function screenMask(width,height,region,rotation=0){
 if(!Array.isArray(region)||region.length!==4||!region.every(Number.isFinite))return null;
 const [x,y,w,h]=region;
 if(x<0||y<0||w<=0||h<=0||x+w>1.000001||y+h>1.000001||w*h>.35)return null;
 const mask=new Uint8Array(width*height);
 for(let row=0;row<height;row++)for(let col=0;col<width;col++){
  const u=(col+.5)/width,v=(row+.5)/height;
  const [a,b]=rotation===90?[1-v,u]:rotation===180?[1-u,1-v]:rotation===270?[v,1-u]:[u,v];
  if(a>=x&&a<x+w&&b>=y&&b<y+h)mask[row*width+col]=1;
 }
 return mask;
}

export function screenProposal(analysis){
 const proposal=analysis?.screen_region,box=proposal?.box;
 if(proposal?.visible_edges!==true||!(proposal.confidence>=.96&&proposal.confidence<=1))return null;
 if(!Array.isArray(box)||box.length!==4||!box.every(Number.isFinite))return null;
 const [x,y,w,h]=box;
 if(x<0||y<0||w<=0||h<=0||x+w>1.000001||y+h>1.000001||w*h<.005||w*h>.28)return null;
 return box;
}
export function screenOverlap(a,b){
 if(!Array.isArray(a)||!Array.isArray(b))return 0;
 const w=Math.max(0,Math.min(a[0]+a[2],b[0]+b[2])-Math.max(a[0],b[0]));
 const h=Math.max(0,Math.min(a[1]+a[3],b[1]+b[3])-Math.max(a[1],b[1]));
 const intersection=w*h;
 return intersection/(a[2]*a[3]+b[2]*b[3]-intersection);
}
