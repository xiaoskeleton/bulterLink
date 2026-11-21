import fs from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import rules from '../app/src/main/assets/core/mesh-rules.js';
const require=createRequire(import.meta.url);

export function previewRenderer(config){
 const browserPath=config.previewBrowser||(process.platform==='win32'
  ?['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file=>fs.existsSync(file))
  :['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium'].find(file=>fs.existsSync(file)));
 let playwright;
 try{playwright=require(config.playwrightModule||'./ui-lab/playwright-core')}catch{return null}
 return browserPath&&playwright?.chromium?{chromium:playwright.chromium,browserPath}:null;
}

export function unpackWebsite(bundle,workspace){
 if(!bundle?.files||!rules.presentationEntry(Buffer.from(bundle.files['index.html']||'','base64').toString(),Object.keys(bundle.files))||
   !Object.keys(bundle.files).every(name=>rules.presentationPath(name)))throw Error('目标网页包不可编辑');
 fs.mkdirSync(workspace,{recursive:true});
 for(const[name,data]of Object.entries(bundle.files)){
  const file=path.join(workspace,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,Buffer.from(data,'base64'));
 }
}

export function packWebsite(workspace,version){
 const files={};
 for(const dir of ['', 'art','core']){
  const folder=path.join(workspace,dir);
  if(!fs.existsSync(folder)||fs.lstatSync(folder).isSymbolicLink())continue;
  for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
   const key=dir?dir+'/'+entry.name:entry.name;
   if(entry.isFile()&&rules.presentationPath(key))files[key]=fs.readFileSync(path.join(folder,entry.name)).toString('base64');
  }
 }
 if(!rules.presentationManifest(1,version,Object.keys(files))||
    !rules.presentationEntry(Buffer.from(files['index.html'],'base64').toString(),Object.keys(files)))throw Error('改造后的网页入口或依赖无效');
 return {schema:1,version,files};
}

export async function renderWebsite(renderer,bundle,platform,view){
 const mobile=platform!=='desktop';
 const {files}=bundle;
 const headers={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; base-uri 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff'};
 const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml'};
 const server=createServer((request,response)=>{
  const name=(request.url||'').slice(1);
  if(request.method!=='GET'||!Object.hasOwn(files,name)){
   response.writeHead(404,headers).end();return;
  }
  response.writeHead(200,{...headers,'Content-Type':mime[path.extname(name)]||'application/octet-stream'});
  response.end(Buffer.from(files[name],'base64'));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const origin='http://127.0.0.1:'+server.address().port;
 let browser;
 try{
  browser=await renderer.chromium.launch({executablePath:renderer.browserPath});
  const page=await browser.newPage({viewport:mobile?{width:820,height:390}:{width:1280,height:800},hasTouch:mobile,reducedMotion:'reduce'});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const failures=[];
  page.on('pageerror',e=>failures.push(e.message));
  await page.addInitScript(({mobile,platform})=>{
   const room={id:'study',name:'书房'},fixture={id:'local',name:'测试终端',room_id:room.id,room:room.name,desktop:!mobile,
    resources:{platform:mobile?platform:'desktop'},running:true,data:{},terminals:[],peers:[],dashboard_layout:{rooms:{}}};
   const devices=[['light.desk','书房台灯','on'],['fan.purifier','空气净化器','off'],['media_player.study','投影仪','off'],['switch.plug','智能插座','on']]
    .map(([id,name,state])=>({id,name,state,room:room.name,room_id:room.id,source:'ha',attributes:{}}));
   let serial=0;const replies=new Map();
   window.Native={submit(operation){
    const id=String(++serial),data=operation==='state'?fixture:operation==='rooms.list'?{rooms:[room]}:operation==='devices'?{devices}:{};
    replies.set(id,JSON.stringify(data));return id;
   },result(id){const result=replies.get(id)||'';replies.delete(id);return result}};
  },{mobile,platform});
  await page.goto(origin+'/index.html',{waitUntil:'load',timeout:12000});
  await page.waitForFunction(()=>document.querySelector('main')?.dataset.page==='总览'&&typeof render==='function',null,{timeout:12000});
  if(view&&view!=='总览'){
   await page.evaluate(name=>terminalGo(name),view);
   await page.waitForFunction(name=>document.querySelector('main')?.dataset.page===name,view,{timeout:5000});
  }
  if(failures.length)throw Error('预览脚本错误：'+failures[0]);
  const dimensions=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  if(dimensions.scroll>dimensions.width+1)throw Error('网页整体出现横向溢出');
  const image=await page.screenshot({animations:'disabled'});
  return image.toString('base64');
 }finally{try{await browser?.close()}finally{server.close()}}
}
