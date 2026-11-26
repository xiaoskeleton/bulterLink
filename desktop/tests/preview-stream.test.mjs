import assert from 'node:assert/strict';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {MeshCrypto} from '../src/crypto.mjs';
import {readBody} from '../src/server.mjs';
import {meshPreviewPath,previewFrameContext,previewSource,serveMeshPreview,pipePreview} from '../src/preview-stream.mjs';

const secret='fixture-preview-encryption-key-do-not-use-in-production';
const camera='terminal-camera';
test('card scrolling keeps a preview open and the detail shares it until both viewers leave',async()=>{
 const script=readFileSync(new URL('../../app/src/main/assets/mesh-panel.js',import.meta.url),'utf8');
 const preview=script.slice(script.indexOf('const previewReaders='),script.indexOf('function terminalPreviewAvailable'));
 const calls=[],observed=new Set(),window={IntersectionObserver:true};
 let intersect,cleanup;
 class IntersectionObserver{
  constructor(callback){intersect=callback}
  observe(image){observed.add(image)}
  unobserve(image){observed.delete(image)}
 }
 class MutationObserver{
  constructor(callback){cleanup=callback}
  observe(){}
  disconnect(){cleanup=null}
 }
 const source='native-camera?device='+camera;
 const image=()=>({dataset:{previewStream:source},isConnected:true,dispatchEvent(){},
  removeAttribute(name){if(name==='src')delete this.src}});
 const {attachTerminalPreview,terminalCardPreviewObserver}=vm.runInNewContext(
  preview+'\n({attachTerminalPreview,terminalCardPreviewObserver})',{
   window,IntersectionObserver,MutationObserver,document:{body:{}},
   AbortController,Blob,URL,CustomEvent,atob,URLSearchParams,setTimeout,clearTimeout,
   requestAnimationFrame:callback=>queueMicrotask(callback),
   localHouseholdApi:async(operation,data)=>{calls.push({operation,...data})}
  });
 const card=image(),detail=image();
 terminalCardPreviewObserver.observe(card);
 intersect([{target:card,isIntersecting:false}]);
 assert.equal(calls.length,0);
 intersect([{target:card,isIntersecting:true}]);
 await Promise.resolve();
 assert.equal(observed.has(card),false);
 assert.deepEqual(calls.map(call=>call.operation),['preview.open']);
 window.nativeCameraFrame(calls[0].session,{jpeg:'/9j/2Q=='});
 const frame=card.src;
 intersect([{target:card,isIntersecting:false}]);
 assert.equal(card.src,frame);
 attachTerminalPreview(detail,source);
 assert.equal(detail.src,frame);
 assert.equal(calls.length,1);
 detail.isConnected=false;cleanup();
 assert.equal(calls.length,1);
 assert.equal(card.src,frame);
 card.isConnected=false;cleanup();
 assert.deepEqual(calls.map(call=>call.operation),['preview.open','preview.close']);
 assert.equal(cleanup,null);
});

function listen(handler){
 const listener=http.createServer(handler);
 return new Promise(resolve=>listener.listen(0,'127.0.0.1',()=>resolve({
  listener,url:'http://127.0.0.1:'+listener.address().port,
  close:()=>new Promise(done=>{listener.close(done);listener.closeAllConnections();})
 })));
}

test('LAN preview has one sealed request, produces successive frames, and closes when authority is lost',async()=>{
 const a=new MeshCrypto(secret),b=new MeshCrypto(secret);
 let removed=false, requests=0,seq=0;
 const owner={id:camera,crypto:a,running:true,mesh:{members:new Set(['viewer'])},
  membership:{removed:()=>removed},media:{preview:()=>({jpeg:'/9j/2Q==',captured_at:new Date(Date.now()+seq++).toISOString()})}};
 const endpoint=await listen((req,res)=>{requests++;return serveMeshPreview(owner,req,res,readBody)});
 try{
  const denied=await fetch(endpoint.url+meshPreviewPath,{method:'POST'});
  assert.equal(denied.status,401);
  const response=await fetch(endpoint.url+meshPreviewPath,{method:'POST',
   headers:{Authorization:'Bearer '+b.token,'Content-Type':'application/json'},
   body:JSON.stringify(b.seal({_sender:'viewer',source:camera},meshPreviewPath))});
  assert.match(response.headers.get('content-type'),/ndjson/);
  const decoder=new TextDecoder(),reader=response.body.getReader();
  const received=[];
  let pending='';
  while(received.length<3){
   const chunk=await reader.read();
   assert.equal(chunk.done,false);
   pending+=decoder.decode(chunk.value,{stream:true});
   let eol;
   while((eol=pending.indexOf('\n'))>=0){
    const packet=b.open(JSON.parse(pending.slice(0,eol)),previewFrameContext);
    received.push(packet);
    pending=pending.slice(eol+1);
   }
  }
  assert.equal(requests,2);
  assert.ok(Date.parse(received.at(-1).captured_at)>Date.parse(received[0].captured_at));
  removed=true;
  assert.equal((await reader.read()).done,true);
 }finally{await endpoint.close()}
});

test('desktop streaming converts known source frames to separate length-delimited bytes',async()=>{
 const frames={a:'/9j/2Q==',b:'/9j/4A=='};
 const live=new Map(Object.entries(frames).map(([id,jpeg])=>[id,{preview:()=>({jpeg,captured_at:new Date().toISOString()})}]));
 const node={id:'desktop',inputs:{source:id=>({id}),feeds:live,media:id=>live.get(id)},enrollment:{isInternetClient:()=>false}};
 const endpoint=await listen((req,res)=>pipePreview(res,previewSource(node,req.url.slice(1)),{format:'length'}));
 try{
  async function first(id){
   const res=await fetch(endpoint.url+'/'+id,{signal:AbortSignal.timeout(2000)});
   const reader=res.body.getReader();
   try{
    let bytes=Buffer.alloc(0);
    while(bytes.length<8){const {value,done}=await reader.read();assert.equal(done,false);bytes=Buffer.concat([bytes,value])}
    const len=bytes.readUInt32BE(0);
    return bytes.subarray(4,4+len).toString('base64');
   }finally{await reader.cancel()}
  }
  assert.deepEqual(await Promise.all([first('a'),first('b')]),[frames.a,frames.b]);
 }finally{await endpoint.close()}
});
