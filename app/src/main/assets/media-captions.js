const liveCaptionSources=new Map();
const captionViewSignature=new WeakMap();

function captionStack(){
 const stack=el('div',undefined,'media-captions');
 stack.hidden=true;
 return stack;
}

function paintCaptionRows(stack,rows){
 const groups=new Map();
 for(const row of rows){
  if(!row.text)continue;
  const key=row.speaker_key||row.speaker||'unknown';
  const group=groups.get(key)||{speaker:row.speaker||'未知用户',text:[]};
  if(!group.text.includes(row.text))group.text.push(row.text);
  groups.set(key,group);
 }
 const signature=JSON.stringify([...groups]);
 if(captionViewSignature.get(stack)===signature)return;
 captionViewSignature.set(stack,signature);
 stack.hidden=!groups.size;
 stack.replaceChildren(...[...groups.values()].map(group=>{
  const line=el('div',undefined,'media-caption-line');
  line.append(el('strong',group.speaker),el('span',group.text.join(' ')));
  return line;
 }));
}

async function mediaCaptionRows(device,from,to,limit){
 const {records}=await api('events.query',{kind:'transcript',device,captions:true,local_only:true,
  from:new Date(from).toISOString(),to:new Date(to).toISOString(),limit});
 return (records||[]).map(row=>row.caption).filter(row=>row?.text&&Number.isFinite(row.start_ms)&&Number.isFinite(row.end_ms)&&row.end_ms>=row.start_ms)
  .sort((a,b)=>a.start_ms-b.start_ms||a.end_ms-b.end_ms);
}

function appendLiveCaptions(parent,device){
 if(!device)return;
 const stack=captionStack();
 stack.dataset.captionCamera=device;
 parent.append(stack);
}

setInterval(()=>{
 if(document.hidden)return;
 const stacks=[...document.querySelectorAll('[data-caption-camera]')].filter(stack=>stack.dataset.captionCamera&&!stack.closest('#standby[hidden]')&&stack.parentElement.getClientRects().length);
 const devices=new Set(stacks.map(stack=>stack.dataset.captionCamera));
 for(const id of liveCaptionSources.keys())if(!devices.has(id))liveCaptionSources.delete(id);
 const now=Date.now();
 for(const device of devices){
  let entry=liveCaptionSources.get(device);
  if(!entry){entry={at:0,rows:[]};liveCaptionSources.set(device,entry)}
  const paint=()=>{
   const recent=entry.rows.filter(row=>row.end_ms<=now+1000&&row.end_ms>=now-14000);
   const newest=recent.reduce((end,row)=>Math.max(end,row.end_ms),0);
   const lastTurn=recent.filter(row=>row.end_ms>=newest-4000);
   for(const stack of stacks)if(stack.dataset.captionCamera===device&&stack.isConnected)paintCaptionRows(stack,lastTurn);
  };
  paint();
  if(entry.busy||now-entry.at<1500)continue;
  entry.at=now;entry.busy=true;
  mediaCaptionRows(device,now-24000,now+1000,32).then(rows=>{entry.rows=rows;paint()})
   .catch(()=>{}).finally(()=>{entry.busy=false});
 }
},750);

function recordingCaptionPlayer(video,device,startMs){
 const player=el('div',undefined,'recording-caption-player');
 player.append(video);appendPlaybackCaptions(player,video,device,Number(startMs));
 return player;
}

function appendPlaybackCaptions(parent,video,device,startMs,after){
 if(!device||!Number.isFinite(startMs)||startMs<=0)return;
 const stack=captionStack();
 if(after)after.after(stack);else parent.append(stack);
 const bucketMs=30000;
 let bucket=-1,rows=[],sequence=0,retryAt=0;
 function paint(){
  const at=startMs+video.currentTime*1000;
  const expected=Math.floor(at/bucketMs);
  if(bucket!==expected&&Date.now()>=retryAt){
   bucket=expected;rows=[];
   const request=++sequence;
   mediaCaptionRows(device,expected*bucketMs,(expected+1)*bucketMs+30000,100).then(result=>{
    if(request!==sequence||!video.isConnected)return;
    rows=result;paint();
   }).catch(()=>{if(request===sequence){bucket=-1;retryAt=Date.now()+4000}});
  }
  paintCaptionRows(stack,rows.filter(row=>row.start_ms<=at&&at<row.end_ms));
 }
 for(const event of ['loadedmetadata','timeupdate','seeked','play'])video.addEventListener(event,paint);
}

function terminalCanTranscribe(device){
 const r=device.resources||device.terminal?.resources||{};
 return device.audio_input===true||r.audio_input===true||(!device.external&&r.microphone_active===true)||
  (cfg('inputs').sources||[]).some(source=>source.id===device.id&&!!source.audioUrl);
}

function terminalTranscriptHistory(device,name){
 renderTerminalTranscriptHistory(modal('文字转录 · '+name,{stack:true}),device);
}

function renderTerminalTranscriptHistory(dialog,device){
 dialog.classList.add('terminal-transcript-history');
 const filters=el('form',undefined,'transcript-history-filters'),from=el('input'),to=el('input'),speaker=el('select');
 from.type=to.type='datetime-local';
 const members=Object.entries(state.data||{}).filter(([key,value])=>/^people\/[^/]+\/profile$/.test(key)&&value?.name&&!value.deleted);
 const options=[['','全部说话人'],['__unknown__','未知用户'],...members.map(([key,value])=>[key.split('/')[1],value.name])];
 for(const [value,label] of options){const option=el('option',label);option.value=value;speaker.append(option)}
 const submit=el('button','筛选','primary');submit.type='submit';
 for(const [label,control] of [['开始时间',from],['结束时间',to],['说话人',speaker]]){
  const field=el('label',label,'transcript-filter-field');field.append(control);filters.append(field);
 }
 filters.append(submit);
 const list=el('div',undefined,'transcript-history-list'),status=el('p','','muted'),next=scrollMore(()=>load(false));
 status.setAttribute('role','status');next.hidden=true;dialog.append(filters,status,list,next);
 let revision=0,cursor='',query={};
 async function load(reset){
  const rev=++revision;
  if(reset){
   list.replaceChildren();cursor='';next.hidden=true;
   const lower=from.value?new Date(from.value):null,upper=to.value?new Date(to.value):null;
   if(lower&&upper&&lower>upper){status.textContent='结束时间须晚于开始时间。';return}
   query={kind:'transcript',device,captions:true,local_only:true,limit:25};
   if(lower)query.from=lower.toISOString();
   else query.from='1970-01-01T00:00:00.000Z';
   if(upper)query.to=new Date(upper.getTime()+59999).toISOString();
   if(speaker.value)query.speaker=speaker.value;
  }
  status.textContent='正在读取…';
  try{
   const result=await api('events.query',{...query,before:cursor});
   if(rev!==revision||!dialog.isConnected)return;
   for(const row of result.records||[]){
    const line=el('div',undefined,'transcript-history-row'),caption=row.caption||{};
    const start=caption.start_ms||Date.parse(row.at);
    const time=el('time',new Date(start).toLocaleString(window.interfaceLanguage.language(),{hour12:false}));
    time.dateTime=new Date(start).toISOString();
    if(caption.end_ms>start)time.append(el('small',new Date(caption.end_ms).toLocaleTimeString(window.interfaceLanguage.language(),{hour12:false})+' 结束'));
    line.append(time,el('strong',caption.speaker||row.person||'未知用户'),el('span',caption.text||row.text));
    list.append(line);
   }
   cursor=result.before||'';next.hidden=!(result.has_more&&cursor);
   status.textContent=list.childElementCount?'':result.index_ready===false?'转录索引正在更新，请稍后再筛选。':'该时段没有符合条件的转录记录。';
  }catch(error){if(rev===revision&&dialog.isConnected)status.textContent=error.message}
 }
 filters.onsubmit=event=>{event.preventDefault();load(true)};
 speaker.onchange=()=>load(true);
 load(true);
}
