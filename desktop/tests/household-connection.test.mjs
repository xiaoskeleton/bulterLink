import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {test} from 'node:test';

const script=readFileSync(new URL('../../app/src/main/assets/household-connection.js',import.meta.url),'utf8');

function fixture() {
  let discover=[], mode='internet', ready=true, poll, statusPrompt, local={onboarding:{required:true}};
  const calls=[], localCalls=[], replies=new Map();
  const native={
    request(op){
      return JSON.stringify(op==='status'?{address:'home',hasSecret:true}:op==='secret'?{networkSecret:'secret'}:
        op==='remembered'?{approved:true}:op==='lan'?{addresses:discover}:{});
    },
    submit(raw){
      const input=JSON.parse(raw), id=String(calls.push(input));
      if(input.operation?.startsWith('device.capture.')){
       replies.set(id,JSON.stringify(input.operation.endsWith('preview')?{jpeg:'test-frame'}:
        {capture_supported:true,capture_desired:{video:input.data?.video===true}}));
       return id;
      }
      const reachable=input.address?mode==='lan':ready;
      replies.set(id,JSON.stringify(!reachable?{transport_error:true}:input.operation==='connect.status'?
        {status:'joined'}:input.operation==='devices'?{devices:[{id:'desktop',terminal:{self:true}},{id:'fixture',terminal:{self:false}}]}:{id:'fixture',running:true}));
      return id;
    },
    result(id){const value=replies.get(id);replies.delete(id);return value}
  };
  function element(){
    return {append(){},setAttribute(){},remove(){statusPrompt=null},addEventListener(){},showModal(){statusPrompt=this}};
  }
  const window={InternetClientHost:native};
  vm.runInNewContext(script,{
    window,document:{querySelector:id=>id==='#household-connecting'?statusPrompt:null,
      createElement:element,body:{append(){}},addEventListener(){}},
    el:element,btn:(label,click)=>{if(label==='取消')native.cancel=click;return element()},
    localHouseholdApi:async(operation,data)=>{
      localCalls.push({operation,data});
      return operation==='network.environment.confirm'?{ok:true}:local;
    },
    MeshRules:{mobileInternetConfiguration:()=>'fixture'},
    setInterval:callback=>{poll=callback},setTimeout(){},clearTimeout(){},
    sleep:ms=>new Promise(resolve=>setTimeout(resolve,Math.min(ms,5))),
    render(){},console
  });
  return {client:window.householdConnection,native,calls,localCalls,poll:()=>poll(),
    route(value){mode=value;discover=value==='lan'?['http://192.168.1.3:18890']:[]},
    available(value){ready=value},
    local(next){local=next}};
}

test('a returning local family exposes its paused network and confirms on the phone',async()=>{
  const f=fixture();
  const network={phase:'confirm',revision:4,current:{subnet:'192.168.1.0/24'}};
  f.local({id:'fixture',running:false,network_environment:network});
  await f.client.call('state',{});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await f.client.call('state',{})).connection_transport,'internet');
  f.route('lan');
  await f.poll();
  assert.deepEqual((await f.client.call('state',{})).network_environment,network);
  await f.client.call('network.environment.confirm',{decision:'change',revision:4});
  assert.equal(f.localCalls.at(-1).operation,'network.environment.confirm');
  assert.ok(!f.calls.some(call=>call.operation==='network.environment.confirm'));
  f.local({id:'fixture',running:true,peers:[{trusted:true}]});
  assert.equal((await f.client.call('state',{})).connection_transport,undefined);
});

test('saved family opens in the normal state and takes a validated LAN route without reapproval',async()=>{
  const f=fixture();
  await f.client.call('state',{});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await f.client.call('state',{})).connection_transport,'internet');
  f.route('lan');
  await f.poll();
  assert.equal((await f.client.call('state',{})).connection_transport,'lan');
  assert.ok(!f.calls.some(call=>call.operation==='connect.apply'));
  f.route('internet');
  await f.poll();
  assert.equal((await f.client.call('state',{})).connection_transport,'internet');
});

test('cancel restores network change confirmation for this revision',async()=>{
  const f=fixture();
  f.available(false);
  f.local({network_environment:{revision:3,phase:'change'}});
  await f.client.call('state',{});
  await new Promise(resolve=>setTimeout(resolve,5));
  f.native.cancel();
  await new Promise(resolve=>setTimeout(resolve,15));
  const requests=f.calls.length;
  assert.equal((await f.client.call('state',{})).network_environment.revision,3);
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(f.calls.length,requests);
});

test('the current phone opens and reads its camera locally over an internet connection',async()=>{
  const f=fixture();
  await f.client.call('state',{});
  await new Promise(resolve=>setTimeout(resolve,20));
  const state=await f.client.call('state',{});
  assert.equal(state.resources.capture_supported,true);
  assert.equal((await f.client.call('terminal.capture',{device:state.id,video:true})).desired.video,true);
  assert.equal((await f.client.call('camera.preview',{device:state.id})).jpeg,'test-frame');
  assert.equal(f.calls.find(call=>call.operation==='device.capture.set').data.video,true);
  assert.equal(f.calls.some(call=>call.operation==='terminal.capture'),false);
  await f.client.call('camera.preview',{device:'another-camera'});
  assert.equal(f.calls.at(-1).operation,'camera.preview');
});
test('an approved installation awaits its saved family before returning startup state',async()=>{
  const f=fixture();
  const connected=await f.client.call('state',{});
  assert.equal(connected.connection_transport,'internet');
  assert.equal(connected.onboarding,undefined);

  const offline=fixture();
  offline.available(false);
  const failed=await offline.client.call('state',{});
  assert.equal(failed.onboarding,undefined);
  assert.equal(failed.network_environment.phase,'saved_connection');
});

test('gateway devices are never mistaken for the phone camera',async()=>{
  const f=fixture();
  const state=await f.client.call('state',{});
  const {devices}=await f.client.call('devices',{});
  assert.equal(devices[0].terminal.self,false);
  assert.equal(devices[1].terminal.self,true);
  const assets=readFileSync(new URL('../../app/src/main/assets/mesh-panel.js',import.meta.url),'utf8');
  const fn=assets.slice(assets.indexOf('function terminalPreviewSource'),assets.indexOf('const previewReaders'));
  const source=vm.runInNewContext(fn+'\nterminalPreviewSource',{
    URLSearchParams,window:{InternetClientHost:{}},terminalCaptureState:()=>({})
  });
  assert.equal(source(state,{id:'desktop',self:true}),'/camera-stream?device=desktop&gateway=1');
  assert.equal(source(state,{id:state.id,self:false}),'/camera-stream?device=fixture&self=1');
});
