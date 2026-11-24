'use strict';
const get=id=>document.getElementById(id);
const status=text=>{get('status').textContent=text;};

async function request(path, data) {
  const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  if (response.ok) return response.headers.get('content-type').startsWith('image/')?response.blob():response.json();
  const body=await response.json();
  throw Object.assign(new Error(body.error),{status:response.status});
}

const api=(operation,data={})=>request('/api',{operation,...data});

function addButton(parent,label,work) {
  const button=document.createElement('button');
  button.textContent=label;
  button.type='button';
  button.onclick=async()=>{
    button.disabled=true;
    try {await work(button);} catch(error) {status(error.message);}
    finally {button.disabled=false;}
  };
  parent.append(button);
}

function card(row, detail) {
  const result=document.createElement('article'), title=document.createElement('strong'), note=document.createElement('small');
  title.textContent=row.name;
  note.textContent=[row.room,detail].filter(Boolean).join(' · ');
  result.append(title,note);
  return result;
}

const mediaUrls=new Set();
function resetMedia() {
  for (const url of mediaUrls) URL.revokeObjectURL(url);
  mediaUrls.clear();
}

function cameraCard(row) {
  const entry=card(row), media=document.createElement('div');
  media.className='media';
  let generation=0, snapshot;
  function clear() {
    if (snapshot) {URL.revokeObjectURL(snapshot);mediaUrls.delete(snapshot);snapshot=null;}
    media.replaceChildren();
  }
  addButton(entry,'查看当前画面',async()=>{
    const ticket=++generation;
    const image=await api('snapshot',{device:row.id});
    if (ticket!==generation || !entry.isConnected) return;
    clear();
    const picture=document.createElement('img');
    snapshot=URL.createObjectURL(image);
    mediaUrls.add(snapshot);
    picture.src=snapshot;picture.alt=row.name+'当前画面';
    media.append(picture);
  });
  addButton(entry,'最近录像',async()=>{
    const ticket=++generation;
    const {segments}=await api('recordings',{device:row.id});
    if (ticket!==generation || !entry.isConnected) return;
    clear();
    if (!segments.length) media.textContent='没有可播放的录像';
    for (const row of segments) addButton(media,new Date(row.start).toLocaleString('zh-CN'),async()=>{
      media.querySelector('video')?.remove();
      const video=document.createElement('video');
      video.controls=true;video.playsInline=true;video.preload='none';
      video.src='/recording?'+new URLSearchParams({owner:row.owner,file:row.file});
      video.addEventListener('error',()=>status('录像暂时无法播放'),{once:true});
      media.prepend(video);
      await video.play().catch(()=>{});
    });
  });
  entry.append(media);
  return entry;
}

async function overview() {
  const {home,devices,cameras}=await api('overview');
  document.querySelector('h1').textContent=home+' · 远程访问';
  get('connect').hidden=true;
  get('devices').hidden=devices.length===0;
  get('cameras').hidden=cameras.length===0;
  get('refresh').hidden=false;
  resetMedia();
  get('device-list').replaceChildren(...devices.map(row=>{
    const states={on:'已开启',off:'已关闭'};
    const entry=card(row,row.online?(Object.hasOwn(states,row.state)?states[row.state]:'在线'):'离线');
    if (row.toggle && row.online) addButton(entry,row.state==='on'?'关闭':'打开',async()=>{
      await api('power',{device:row.id,enabled:row.state!=='on'});
      await overview();
      status('操作已确认');
    });
    return entry;
  }));
  get('camera-list').replaceChildren(...cameras.map(cameraCard));
  status(devices.length || cameras.length?'':'家中暂时没有可用的设备');
}

let pairingTimer;
async function connect(name) {
  const result=name?await request('/connect',{name}):await request('/connect/status',{});
  clearTimeout(pairingTimer);
  if(result.status==='joined')return overview();
  const pending=result.status==='pending';
  get('connect').hidden=pending;
  get('devices').hidden=get('cameras').hidden=true;
  get('refresh').hidden=true;
  status(pending?'等待家人同意 · 核对码 '+result.code:
    result.status==='removed'?'此终端已从家庭移除，可以重新申请。':
    result.status==='rejected'?'申请已被拒绝。':
    result.status==='expired'?'申请已过期。':'请提交入网申请。');
  if(pending)pairingTimer=setTimeout(()=>connect().catch(handle),3000);
}

function handle(error) {
  if (error.status===401) get('connect').hidden=false;
  else get('refresh').hidden=false;
  status(error.message);
}

get('connect').onsubmit=event=>{
  event.preventDefault();
  connect(get('terminal-name').value.trim()).catch(handle);
};
get('refresh').onclick=()=>connect().catch(handle);
if(location.hash)history.replaceState(null,'',location.pathname);
connect().catch(handle);
