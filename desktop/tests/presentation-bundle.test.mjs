import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,mkdtempSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import vm from 'node:vm';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {HomeNode} from '../src/node.mjs';
import {createServers} from '../src/server.mjs';

const project=resolve(import.meta.dirname,'../..');

test('desktop serves the bundled UI, installs a portable UI package, and rolls back with data intact',async()=>{
 const root=mkdtempSync(resolve(project,'desktop/data/tests/presentation-'));
 const file=join(root,'ui.json');
 execFileSync(process.execPath,[resolve(project,'desktop/package-presentation.mjs'),'revision-1',file]);
 const bundle=JSON.parse(readFileSync(file,'utf8'));
 const node=new HomeNode({project,root,secret:randomBytes(32).toString('hex'),meshPort:0});
 const reservation=createServer().listen(0,'127.0.0.1');
 await once(reservation,'listening');
 const uiPort=reservation.address().port;
 await new Promise((resolve,reject)=>reservation.close(error=>error?reject(error):resolve()));
 const servers=await createServers(node,{uiPort,meshPort:0,meshHost:'127.0.0.1'});
 try{
  const endpoint='http://127.0.0.1:'+servers.ui.address().port;
  const headers={};
  const landing=await fetch(endpoint,{headers}),html=await landing.text();
  const command=(operation,data)=>fetch(endpoint+'/ui/command',{method:'POST',headers:{...headers,Cookie:landing.headers.get('set-cookie').split(';')[0],'X-Home-CSRF':html.match(/name="desktop-csrf" content="([^"]+)"/)[1],'Content-Type':'application/json'},body:JSON.stringify({operation,data})});
  assert.deepEqual(await (await command('presentation.status')).json(),{version:'builtin'});
  node.store.setMeta('fixture',{kept:true});
  bundle.files['index.html']=Buffer.from(Buffer.from(bundle.files['index.html'],'base64').toString('utf8').replace('<main>','<main data-fixture="revision-1">')).toString('base64');
  assert.equal((await command('presentation.install',{...bundle,files:{...bundle.files,'../escape.js':'YQ=='}})).status,400);
  assert.equal((await command('presentation.install',{...bundle,files:{...bundle.files,'core/CON.js':'YQ=='}})).status,400);
  const missing={...bundle.files};delete missing['monitoring-ui.js'];
  assert.equal((await command('presentation.install',{...bundle,files:missing})).status,400);
  assert.deepEqual(await (await command('presentation.install',bundle)).json(),{version:'revision-1'});
  assert.match(await (await fetch(endpoint,{headers})).text(),/data-fixture="revision-1"/);
  assert.equal((await fetch(endpoint+'/core/night-mode.js',{headers})).status,200);
  assert.equal((await fetch(endpoint+'/desktop-bridge.js',{headers})).status,200);
  const recovery=await fetch(endpoint+'/presentation-recovery',{headers});
  const csrf=(await recovery.text()).match(/name="csrf" value="([^"]+)"/)[1];
  const restored=await fetch(endpoint+'/presentation-recovery',{method:'POST',redirect:'manual',headers:{...headers,Cookie:recovery.headers.get('set-cookie').split(';')[0]},body:new URLSearchParams({csrf})});
  assert.equal(restored.status,303);
  assert.deepEqual(await (await command('presentation.status')).json(),{version:'builtin'});
  assert.doesNotMatch(await (await fetch(endpoint,{headers})).text(),/data-fixture="revision-1"/);
  assert.deepEqual(node.store.meta('fixture'),{kept:true});
  assert.equal(existsSync(join(root,'escape.js')),false);
 }finally{await servers.close()}
});

test('confirmed people and pet names replace description labels in video summaries',()=>{
 const source=readFileSync(resolve(project,'app/src/main/assets/monitoring-ui.js'),'utf8');
 const context={};vm.createContext(context);vm.runInContext(source,context);
 const state={data:{'people/a/profile':{name:'肖瑞'},'people/b/profile':{name:'包子',kind:'pet'},'people/c/profile':{name:'陌生宠物 1',status:'observed'}}};
 const row={kind:'video_observation',analysis:{sightings:[{kind:'person',member_id:'a'},{kind:'pet',member_id:'b'}]},media:{member_reference_ids:['a','b','c']}};
 const title=text=>context.monitorObservationTitle(state,row,text);
 assert.equal(title('看到一名戴眼镜男子（肖瑞）坐下，棕色卷毛狗（包子）走过去'),'看到肖瑞坐下，包子走过去');
 assert.equal(title('没有看到戴眼镜男子（P1），疑似棕色卷毛狗（包子）在门口'),'没有看到肖瑞，疑似包子在门口');
 assert.equal(title('一只狗（P3）离开'),'一只狗（P3）离开');
});
