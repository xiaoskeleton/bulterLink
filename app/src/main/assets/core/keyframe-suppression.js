// Whole-home coordinator intake. Each camera maintains its own short-lived motion history.
const WIDTH=64, PIXELS=WIDTH*36, TILE_COUNT=48;
const halfLife=(elapsed,interval)=>2**(-elapsed/interval);
const tileIndex=Array.from({length:PIXELS},(_,pixel)=>Math.floor(pixel/384)*8+Math.floor(pixel%WIDTH/8));

class KeyframeSuppression {
 constructor(visualScore){
  this.visualScore=visualScore;
  this.cameras=new Map();
 }

 inspect(camera,{at,pose,signature,before,threshold=.02,priority=false}){
  let state=this.cameras.get(camera);
  const newPose=!state||state.pose!==pose;
  if(newPose){
   state={pose,at,reference:null,earlier:null,level:1,penalties:new Float64Array(TILE_COUNT)};
   this.cameras.set(camera,state);
  }else if(at<=state.at){
   return {keep:priority};
  }
  const elapsed=at-state.at;
  const reference=before||state.reference;
  const earlier=state.earlier;
  state.at=at;
  state.earlier=state.reference;
  state.reference=signature;
  state.level=1+(state.level-1)*halfLife(elapsed,75000);
  for(let i=0;i<TILE_COUNT;i++)state.penalties[i]*=halfLife(elapsed,100000);
  if(priority)return {keep:true};
  if(newPose||!reference||elapsed>=30000)return {keep:true,state,tiles:null};
  const changedPixels=new Uint8Array(PIXELS);
  const score=this.visualScore(reference,signature,WIDTH,undefined,earlier,changedPixels);
  const tiles=new Uint16Array(TILE_COUNT);
  let changed=0,weighted=0;
  for(let i=0;i<PIXELS;i++)if(changedPixels[i]){
   const tile=tileIndex[i];
   tiles[tile]++;
   changed++;
   weighted+=1-state.penalties[tile];
  }
  const adjusted=score*(changed?weighted/changed:1);
  return {keep:adjusted>=threshold*1.5*state.level,state,tiles:changed<=PIXELS*.45?tiles:null};
 }

 holdUntil(camera,end){
  const state=this.cameras.get(camera);
  if(state)state.at=Math.max(state.at,end);
 }

 accept({state,tiles}){
  if(!state)return;
  state.level=Math.min(3,state.level*1.25);
  if(tiles)for(let i=0;i<TILE_COUNT;i++)if(tiles[i]>=5)
   state.penalties[i]=Math.min(.65,1-(1-state.penalties[i])*.65);
 }
}

if(typeof module==='object'&&module.exports)module.exports={KeyframeSuppression};
else globalThis.ButlerKeyframeSuppression={KeyframeSuppression};
