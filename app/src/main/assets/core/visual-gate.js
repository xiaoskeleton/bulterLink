(function () {
function matchesEarlier(earlier,pixels,mask,used){
 if(earlier?.length!==pixels.length)return false;
 let different=0;
 for(let i=0;i<pixels.length;i++){
  if(!mask?.[i]&&Math.abs(earlier[i]-pixels[i])>5&&++different*1000>used)return false;
 }
 return true;
}
function isUniformExposure(old,pixels,width,mask,variance,meanOld,meanNew,cross,used){
 const gain=variance<4?1:Math.max(.2,Math.min(5,(cross-meanOld*meanNew)/variance));
 const offset=meanNew-gain*meanOld,height=Math.ceil(pixels.length/width);
 if(width<8||height<6)return false;
 const tiles=new Uint32Array(48),tileLimit=Math.max(1,Math.floor(width*height/16384));
 let residuals=0;
 for(let i=0;i<pixels.length;i++){
  if(mask?.[i])continue;
  const predicted=Math.max(0,Math.min(255,gain*old[i]+offset));
  if(Math.abs(pixels[i]-predicted)<=12)continue;
  if(++residuals*1000>used)return false;
  const tile=Math.floor(Math.floor(i/width)*6/height)*8+Math.floor((i%width)*8/width);
  if(++tiles[tile]>tileLimit)return false;
 }
 return true;
}
// Compensate exposure without suppressing changes with local structure.
function visualScore(old,pixels,width,mask,earlier,changedPixels){
 if(!old||old.length!==pixels.length)return 0;
 const n=pixels.length;let sx=0,sy=0,sxx=0,sxy=0,raw=0,used=0;
 for(let i=0;i<n;i++){if(mask?.[i])continue;used++;const x=old[i],y=pixels[i];sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;if(Math.abs(y-x)>25)raw++}
 if(!used)return 0;
 const variance=sxx/used-(sx/used)**2,gain=variance<4?1:Math.max(.5,Math.min(2,(sxy/used-sx*sy/used/used)/variance)),offset=Math.max(-60,Math.min(60,sy/used-gain*sx/used));
 if(Math.abs((sy-sx)/used)>=30||gain<.65||gain>1.5){
  if(matchesEarlier(earlier,pixels,mask,used)&&isUniformExposure(old,pixels,width,mask,variance,sx/used,sy/used,sxy/used,used))return 0;
  if(changedPixels)for(let i=0;i<n;i++)if(!mask?.[i]&&Math.abs(pixels[i]-old[i])>25)changedPixels[i]=1;
  return raw/n;
 }
 let changed=0;
 const height=Math.ceil(n/width),tiles=new Uint32Array(48);
 for(let start=0;start<n;start+=width){
  const end=Math.min(n,start+width),values=[],positions=[];
  for(let i=start;i<end;i++)if(!mask?.[i]){
   values.push(pixels[i]-(gain*old[i]+offset));
   positions.push(i-start);
  }
  if(!values.length)continue;
  const median=Math.max(-30,Math.min(30,[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]));
  const tileRow=Math.floor((start/width)*6/height)*8;
  for(let i=0;i<values.length;i++)if(Math.abs(values[i]-median)>25){
   changed++;
   if(changedPixels)changedPixels[start+positions[i]]=1;
   tiles[tileRow+Math.floor(positions[i]*8/width)]++;
  }
 }
 const global=changed/n;
 if(global<.002||global>=.012||height<6||width<8)return global;
 // Recover concentrated motion that is small relative to the whole image.
 const tilePixels=Math.ceil(width/8)*Math.ceil(height/6);
 const local=Math.max(...tiles)/tilePixels;
 return local>=.25?Math.max(global,Math.min(.04,local*.10)):global;
}

function measureMotionZones(old,current,layout,thresholds,mask,earlier){
 const changed=new Uint8Array(2304);
 visualScore(old,current,64,mask,earlier,changed);
 let weighted=0;
 for(let i=0;i<changed.length;i++)if(changed[i])weighted+=layout.weights[i];
 const global=weighted/(4*changed.length);
 let activity=0,event=0;
 for(const area of layout.areas){
  let count=0,visible=0;
  for(const i of area.cells)if(!mask?.[i]){visible++;count+=changed[i]}
  if(visible<12)continue;
  if(area.role==='event')event=Math.max(event,count/visible);
  else activity=Math.max(activity,count/visible);
 }
 // The existing clip state machine compares against one threshold. Map each score
 // to the same scale without applying the pixel weights a second time.
 const score=global<(thresholds.minGlobal||0)?global:Math.max(global,activity/thresholds.activity*thresholds.global,event/thresholds.event*thresholds.global);
 return {score,global,activity,event};
}

  const api={visualScore,measureMotionZones};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else globalThis.MotionVision=api;
}());
