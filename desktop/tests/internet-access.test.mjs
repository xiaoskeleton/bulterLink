import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {MeshCrypto,digest} from '../src/crypto.mjs';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import {householdClient,manageInternetAccess,selectInternetGateway,startInternetAccess} from '../src/internet-access.mjs';
import {readBody} from '../src/server.mjs';
import {LanEnrollment} from '../src/lan-enrollment.mjs';
import {Membership} from '../src/membership.mjs';

test('Internet access uses terminal admission and removal without joining the coordination mesh',async()=>{
  const values=new Map(),calls=[];
  const origin='http://10.99.0.1:18947';
  const node={id:'home',running:true,private:{internetAccess:{enabled:true,publicUrl:origin,virtualIP:'10.99.0.1',networkName:'fixture',networkSecret:'fixture-password',peers:['tcp://relay:1234']}},
    crypto:{secret:'test family encryption secret'},emit:()=>{},
    mesh:{leader:'home',joined:true,members:new Set(['home']),rememberMembers:()=>{},live:()=>[],withLease:async(_key,work)=>work()},
    store:{put:(key,value)=>{values.set(key,value);return {key,value}},value:(key,fallback)=>values.get(key)??fallback,
      op:key=>values.has(key)?{key,value:values.get(key)}:null,
      meta:()=>false,setMeta:()=>{},
      prefix:prefix=>Object.fromEntries([...values].filter(([key])=>key.startsWith(prefix))),
      statement:()=>({all:prefix=>[...values].filter(([key])=>key.startsWith(prefix)).map(([,value])=>({json:JSON.stringify({value})}))})},
    domain:{terminals:()=>[{id:'home',name:'书房终端',online:true,resources:{camera:true}}]},
    publisher:{serve:parameters=>parameters.offset===undefined?{package:'com.xiaoyun.mesh',version:355,sha256:'a'.repeat(64)}:
      {offset:parameters.offset,data:'YQ=='}},
    command:async(op,data)=>{
      calls.push(op);
      if(op==='devices')return {devices:[{id:'light.study',name:'书房灯',source:'ha',state:'on'}]};
      if(op==='camera.snapshot')return {jpeg:'aW1hZ2U='};
      if(op==='recordings.list')return {segments:[{file:'clip.mp4',owner_node_id:'home',complete:true,started_ms:10}]};
      if(op==='ha')assert.equal(data.path,'services/light/turn_off');
      return {};
    },
    resource:async(kind,{offset})=>{
      calls.push(kind);return {total:5,offset,data:Buffer.from('video'.slice(offset)).toString('base64')};
    }
  };
  node.membership=new Membership(node);
  node.enrollment=new LanEnrollment(node);
  values.set('recordings/index/home/clip.mp4',{complete:true});
  const gateway=await startInternetAccess({port:0,publicUrl:origin,currentNode:()=>node,readBody});
  const direct=http.createServer((req,res)=>householdClient(node,req,res,readBody));
  await new Promise(resolve=>direct.listen(0,'127.0.0.1',resolve));
  async function request(path,{method='POST',session,data={},headers={},lan=false,raw}={}) {
    const req=http.request({host:'127.0.0.1',port:(lan?direct:gateway.server).address().port,path,method,
      headers:{host:new URL(origin).host,origin,...(session?{cookie:session}:{}),...headers}});
    req.end(raw??(method==='POST'?JSON.stringify(data):undefined));
    const [res]=await once(req,'response'),chunks=[];
    for await(const chunk of res)chunks.push(chunk);
    return {status:res.statusCode,body:Buffer.concat(chunks).toString(),headers:res.headers};
  }
  try {
    assert.equal((await request('/api',{data:{operation:'overview'}})).status,401);
    assert.equal((await request('/',{method:'GET',headers:{host:'localhost'}})).status,403);
    assert.equal((await request('/',{method:'GET',headers:{host:'127.0.0.1:18968'}})).status,200);
    assert.equal((await request('/connect/status',{headers:{host:'127.0.0.1:18968'}})).status,403);
    const appOrigin={host:'127.0.0.1:18968',origin:'http://127.0.0.1:18968'};
    assert.equal((await request('/connect/status',{headers:appOrigin})).status,200);
    const data={name:'外出手机'};
    assert.equal((await request('/connect',{data,headers:{origin:'http://other'}})).status,403);
    const login=await request('/connect',{data});
    assert.equal(login.status,200);
    const session=login.headers['set-cookie'][0].split(';')[0];
    const [pending]=node.enrollment.pending();
    assert.equal(pending.code,JSON.parse(login.body).code);
    assert.equal(pending.access,'internet');
    assert.equal((await request('/api',{session,data:{operation:'overview'}})).status,401);
    await node.enrollment.decide({id:pending.id,decision:'approve'});
    assert.ok([...values.keys()].every(key=>!key.startsWith('mesh/invitations/')));
    const overview=await request('/api',{session,data:{operation:'overview'}});
    assert.equal(JSON.parse(overview.body).leader,'home');
    assert.deepEqual(calls,['devices']);
    const proof=session.split('=')[1];
    const clientPath='/household-client/v1',box=new MeshCrypto(digest('butlermesh-household-client-v1\nfixture\nfixture-password'));
    const packet=(operation,data={},credential=proof)=>({
      nonce:randomBytes(32).toString('hex'),at:Date.now(),proof:credential,platform:'android',operation,data
    });
    const exchange=async (packet,lan=false)=>{
      const response=await request(clientPath,{data:box.seal(packet,clientPath),headers:appOrigin,lan});
      assert.equal(response.status,200);
      const data=box.open(JSON.parse(response.body),clientPath+':reply');
      assert.equal(data.nonce,packet.nonce);
      return data;
    };
    assert.equal((await exchange(packet('connect.status',{},'f'.repeat(64)))).status,'unknown');
    assert.equal((await exchange(packet('connect.status'))).status,'joined');
    assert.equal((await exchange(packet('devices'))).devices[0].id,'light.study');
    assert.match((await exchange(packet('update.package',{},'f'.repeat(64)),true)).error,/审批/);
    const release=await exchange(packet('update.package'));
    assert.equal(release.version,355);
    assert.match((await exchange(packet('update.package',{offset:0}))).error,/分块/);
    const chunk=await exchange(packet('update.package',{offset:0,sha256:release.sha256}));
    assert.equal(chunk.data,'YQ==');
    assert.match((await exchange({...packet('update.package'),platform:'ios'})).error,/安卓/);
    const identity=node.enrollment.clientIdentity(proof);
    assert.equal(node.enrollment.internetTerminals()[0].connection_transport,'internet');
    assert.equal((await exchange(packet('connect.status'),true)).status,'joined');
    assert.equal(node.enrollment.internetTerminals()[0].connection_transport,'lan');
    await exchange(packet('connect.status',{capture_status:{capture_supported:true,camera:true,
      recording:true,capture_desired:{video:true},capture:{running:true},jpeg:'not-accepted'}}));
    const camera=node.enrollment.internetTerminals()[0].resources;
    assert.equal(camera.capture.running,true);
    assert.equal(camera.preview,false);
    assert.equal(camera.jpeg,undefined);
    const control=()=>exchange(packet('device.capture.poll',{capture_status:{capture_supported:true,camera:true,
      recording:true,capture_desired:{video:true},capture:{running:true}}}));
    assert.equal((await control()).preview,false);
    const requested=node.enrollment.captureClient(identity.id,{video:true});
    const {action}=await control();
    assert.deepEqual(action.change,{video:true});
    await exchange(packet('device.capture.poll',{ack:{id:action.id,ok:true}}));
    assert.equal((await requested).desired.video,true);
    assert.equal(node.enrollment.requestClientPreview(identity.id),null);
    assert.equal((await control()).preview,true);
    await exchange(packet('device.capture.poll',{frame:{jpeg:'/9j/2Q==',captured_at:new Date().toISOString()}}));
    assert.equal(node.enrollment.requestClientPreview(identity.id).jpeg,'/9j/2Q==');
    const uploadPath=clientPath+'/camera';
    const uploaded=await request(uploadPath,{raw:[
      box.seal({proof,at:Date.now()},uploadPath),
      box.seal({jpeg:'/9j/4A==',captured_at:new Date(Date.now()+100).toISOString()},uploadPath),
    ].map(x=>JSON.stringify(x)+'\n').join(''),headers:appOrigin});
    assert.equal(JSON.parse(uploaded.body).frames,1);
    assert.equal(node.enrollment.requestClientPreview(identity.id).jpeg,'/9j/4A==');
    assert.deepEqual(node.enrollment.clientIdentity(proof),identity);
    assert.equal((await exchange(packet('configure',{key:'standby',value:{mode:'black',seconds:90}}))).error,undefined);
    assert.match((await exchange(packet('private'))).error,/对应终端/);
    assert.match((await exchange(packet('ha',{path:'services/shell_command/run'}))).error,/家居操作/);
    const sent=box.seal(packet('connect.status'),clientPath);
    assert.equal((await request(clientPath,{data:sent,headers:appOrigin})).status,200);
    assert.equal((await request(clientPath,{data:sent,headers:appOrigin})).status,401);
    assert.equal((await request('/sync',{session})).status,404);
    assert.equal((await request('/lease',{session})).status,404);
    assert.equal((await request('/resource',{session})).status,404);
    assert.equal((await request('/api',{session,data:{operation:'snapshot',device:'home'}})).body,'image');
    const {segments}=JSON.parse((await request('/api',{session,data:{operation:'recordings',device:'home'}})).body);
    assert.equal(segments[0].owner,'home');
    const video=await request('/recording?owner=home&file=clip.mp4',{
      method:'GET',session,headers:{range:'bytes=2-3'}});
    assert.equal(video.status,206);
    assert.equal(video.body,'de');
    assert.equal((await request('/api',{session,data:{operation:'power',device:'light.study',enabled:false}})).status,200);
    const [{id:gatewayId}]=node.enrollment.internetTerminals();
    assert.deepEqual([...node.mesh.members],['home']);
    values.set('room-assignments/'+gatewayId,{room_id:'study'});
    values.set('rooms/study',{id:'study',name:'书房'});
    values.set('config/appearance',{palette:'forest'});
    values.set('config/pipeline',{stages:{vision:[]}});
    values.set('events/example',{kind:'voice'});
    const id='native-mobile';
    assert.match((await exchange(packet('connect.lan.invitation',{native_id:id}))).error,/局域网/);
    assert.match((await exchange(packet('connect.lan.invitation',{native_id:id},'f'.repeat(64)),true)).error,/审批/);
    const {invitation,room_assigned}=await exchange(packet('connect.lan.invitation',{native_id:id}),true);
    assert.equal(room_assigned,true);
    const grant=JSON.parse(invitation);
    assert.equal(grant.familyKey,node.crypto.secret);
    await assert.rejects(node.membership.join({id:'different-mobile',_sender:'different-mobile',token:grant.token}),/邀请已失效/);
    const joined=await node.membership.join({id,_sender:id,token:grant.token});
    assert.equal(joined.joined,true);
    assert.deepEqual(new Set(joined.setup_ops.map(op=>op.key)),new Set(['room-assignments/'+id,'rooms/study','config/appearance','config/pipeline']));
    assert.deepEqual((await node.membership.join({id,_sender:id,token:grant.token})).setup_ops,joined.setup_ops);
    assert.deepEqual(values.get('room-assignments/'+id),{room_id:'study'});
    assert.equal(node.enrollment.clientIdentity(proof).id,id);
    assert.deepEqual([...node.mesh.members],['home',id]);
    assert.equal((await exchange(packet('connect.status'))).status,'joined');
    assert.equal(node.enrollment.internetTerminals()[0].id,id);
    const originalLive=node.mesh.live;
    node.mesh.live=()=>[{id}];
    assert.equal(node.enrollment.isInternetClient(id),false);
    assert.equal(node.enrollment.internetTerminals().some(row=>row.id===id),false);
    node.mesh.live=originalLive;
    node.enrollment.clientPresence.get(id).seen=Date.now()-26000;
    assert.equal(node.enrollment.isInternetClient(id),false);
    assert.equal(node.enrollment.internetTerminals()[0].connection_transport,undefined);
    const {token}=node.membership.preview({device:id});
    await node.membership.remove({device:id,token,confirmed:true});
    assert.equal((await request('/api',{session,data:{operation:'overview'}})).status,401);
    assert.equal(JSON.parse((await request('/connect/status',{session})).body).status,'removed');
  } finally {await gateway.close();await new Promise(resolve=>direct.close(resolve));}
});

test('mobile profile forwards only the household connection to the app loopback port',()=>{
  const rules=meshRules.mobileInternetConfiguration;
  const profile={address:'http://10.99.0.1:18947',peers:['tcp://relay.fixture:11010'],
    networkName:'test-net',networkSecret:'fixture-secret'};
  const config=rules(profile);
  assert.match(config,/bind_addr = "127\.0\.0\.1:18968"/);
  assert.match(config,/dst_addr = "10\.99\.0\.1:18947"/);
  assert.match(config,/^no_tun = true$/m);
  assert.match(config,/^dhcp = true$/m);
  assert.doesNotMatch(rules({...profile,virtualIP:'10.99.0.1'}),/^ipv4\s*=/m);
  assert.equal((config.match(/\[\[port_forward\]\]/g)||[]).length,1);
  assert.throws(()=>rules({...profile,address:'http://example.com:18947'}),/家庭接入地址/);
});

test('Internet access stays off with an incomplete configuration',async()=>{
  const node={private:{}};
  const gateway=manageInternetAccess(()=>node,readBody);
  try {
    assert.equal((await gateway.manage('internet.access.status',{})).enabled,false);
    await assert.rejects(gateway.manage('internet.access.enable',{enabled:true}),/虚拟 IPv4/);
    assert.equal((await gateway.manage('internet.access.status',{})).running,false);
    assert.equal(node.private.internetAccess,undefined);
  } finally {await gateway.close();}
});

test('saving Internet access persists the switch and parameters together and reveals the key only explicitly',async()=>{
  const storePath=fileURLToPath(new URL('../data/tests/internet-settings-',import.meta.url));
  const root=mkdtempSync(storePath), node={root,private:{},running:false};
  const gateway=manageInternetAccess(()=>node,readBody);
  const manage=(operation,data={})=>gateway.manage('internet.access.'+operation,data);
  const config={enabled:true,networkName:'home-fixture',networkSecret:'fixture-secret',
    peers:'tcp://relay.fixture:1000',virtualIP:'10.99.0.1',port:18947};
  try {
    const status=await manage('configure',config);
    assert.equal(status.enabled,true);
    assert.equal(status.hasSecret,true);
    assert.equal(status.networkSecret,undefined);
    assert.equal((await manage('secret')).networkSecret,config.networkSecret);
    const file=path.join(root,'private.json');
    const saved=JSON.parse(readFileSync(file,'utf8')).internetAccess;
    assert.equal(saved.enabled,true);
    assert.equal(saved.virtualIP,config.virtualIP);
    await assert.rejects(manage('configure',{...config,enabled:false,virtualIP:'invalid'}),/虚拟 IPv4/);
    assert.equal((await manage('status')).enabled,true);
    await manage('configure',{...config,enabled:false,networkSecret:''});
    assert.equal((await manage('status')).enabled,false);
    assert.equal((await manage('secret')).networkSecret,config.networkSecret);
  } finally {
    await gateway.close();
    rmSync(root,{recursive:true,force:true});
  }
});

test('Mesh members prefer a configured leader and agree on a single fallback',()=>{
  const config={enabled:true,virtualIP:'10.99.0.1',networkName:'test',networkSecret:'test-credentials',peers:['tcp://relay:1000']};
  const desktop=(id,score,leader,peers)=>({id,displayName:()=>id,private:{internetAccess:config},
    mesh:{leader,capacity:()=>({score}),live:()=>peers}});
  const peer=(id,score,eligible)=>({id,resources:{capacity:{score},internet_access_candidate:eligible}});
  assert.equal(selectInternetGateway(desktop('windows',100,'mac',[peer('mac',50,true)])).id,'mac');
  assert.equal(selectInternetGateway(desktop('mac',50,'mac',[peer('windows',100,true)])).id,'mac');
  assert.equal(selectInternetGateway(desktop('windows',100,'phone',[peer('mac',50,true),peer('phone',500,false)])).id,'windows');
  assert.equal(selectInternetGateway(desktop('mac',50,'phone',[peer('windows',100,true),peer('phone',500,false)])).id,'windows');
});
