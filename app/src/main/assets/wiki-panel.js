function wikiDetailSection(parent,subject){
 const details=el('details',undefined,'wiki-detail-section');
 const summary=el('summary',subject.kind==='household'?'家庭 Wiki':'个体 Wiki');
 const panel=el('div',undefined,'wiki-detail-panel');
 details.append(summary,panel);parent.append(details);
 let root='',folder='',loaded=false,legacy=false,searchRevision=0;
 const route=(op,body={})=>api('wiki.'+op,{...body,subject});
 const inspect=(...argv)=>legacy?api('wiki.check',{argv}):route('check',{argv});
 const name=path=>path.replace(/\/$/,'').split('/').at(-1)?.replace(/\.md$/,'')||'Wiki';
 const section=el('div',undefined,'wiki-browser');
 const nav=el('div',undefined,'wiki-browser-toolbar');
 const location=el('p','', 'muted');
 const listing=el('div',undefined,'wiki-file-list');
 const documentPane=el('section',undefined,'wiki-document');
 const query=el('input');query.type='search';query.placeholder='搜索文件或目录';query.setAttribute('aria-label','搜索 Wiki');
 const status=el('p','', 'muted');status.setAttribute('role','status');
 const up=btn('上一级',()=>browse(folder.split('/').slice(0,-1).join('/')));
 const create=btn('新建文件',()=>edit(null),'primary');
 nav.append(up,query,create);
 const legacyButton=btn('旧资料',async()=>{
  legacy=!legacy;legacyButton.textContent=legacy?'返回家庭 Wiki':'旧资料';create.hidden=legacy;
  await browse(legacy?'':root);
 });
 if(subject.kind==='household')nav.append(legacyButton);
 if(subject.kind!=='household')nav.append(btn('更新引用名称',async()=>{
  const result=await api('wiki.maintain',{argv:['refresh-links',subject.kind,subject.id]});
  notify(result.files?.length?'已更新 '+result.files.length+' 份文件的引用名称':'引用名称已是最新');
 }));
 section.append(nav,location,status,listing,documentPane);

 function displayFiles(files){
  listing.replaceChildren();
  for(const path of files){
   const directory=path.endsWith('/');
   const row=btn(directory?name(path)+' /':path.endsWith('/index.md')?'目录索引':name(path),
    ()=>directory?browse(path.slice(0,-1)):open(path),'wiki-file-row');
   row.title=path;listing.append(row);
  }
 }
 async function browse(path){
  const revision=++searchRevision;folder=path;query.value='';documentPane.replaceChildren();
  const result=await inspect('ls',path);
  if(revision!==searchRevision||!details.isConnected)return;
  const files=legacy&&!folder?(result.files||[]).filter(file=>!['index.md','家庭/','个体/'].includes(file)):result.files||[];
  location.textContent=folder||'旧资料';up.hidden=legacy?!folder:folder===root;
  status.textContent=files.length?'':'暂无 Wiki 文件';
  displayFiles(files);
 }
 query.addEventListener('input',async()=>{
  const revision=++searchRevision;
  try{
   const text=query.value.trim();
   const result=await (text?inspect('find',legacy?'':root,text):inspect('ls',folder));
   if(revision!==searchRevision||!details.isConnected)return;
   displayFiles(result.files||[]);
   status.textContent=result.has_more?'结果较多，请缩小关键词':result.files?.length?'':'没有匹配的文件';
  }catch(error){if(revision===searchRevision)status.textContent=error.message}
 });

 async function open(path){
  const result=await inspect('cat',path);
  if(!result.exists)throw Error('Wiki 文件不存在');
  if(!details.isConnected)return;
  const body=el('article',undefined,'wiki-markdown');
  for(const line of result.text.split('\n')){
   if(/^<!--|^归属：entity:/.test(line))continue;
   const heading=/^#{1,3} /.test(line);
   const row=el(heading?'h4':'p');
   const text=heading?line.replace(/^#+ /,''):line.replace(/^[-*] /,'• ');
   let cursor=0;
   for(const match of text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)){
    row.append(text.slice(cursor,match.index));
    const [full,label,target]=match;
    if(target.startsWith('entity:')){
     const cut=target.indexOf('/'),kind=target.slice(7,cut),id=decodeURIComponent(target.slice(cut+1));
     row.append(btn(label,()=>openWikiEntity(kind,id,label),'wiki-document-link'));
    }else if(target.startsWith('event:')){
     const key=decodeURIComponent(target.slice(6));
     row.append(btn(label,async()=>{
      const event=await inspect('evidence',key);
      const dialog=modal('Wiki 原始证据',{stack:true});
      if(event.at)dialog.append(el('time',recordTimestamp(event.at)));
      if(event.text)dialog.append(el('p',event.text));
      if(event.camera&&event.at)dialog.append(inlineEventRecording({...event,input_device:event.camera,evidence:{event_key:key}}));
     },'wiki-document-link'));
    }else if(/\.md$/.test(target)&&!target.includes(':')&&!target.startsWith('/')){
     const base=path.slice(0,path.lastIndexOf('/'));
     row.append(btn(label,()=>open(base+'/'+target.split('/').map(decodeURIComponent).join('/')),'wiki-document-link'));
    }else row.append(full);
    cursor=match.index+full.length;
   }
   row.append(text.slice(cursor));body.append(row);
  }
  documentPane.replaceChildren(body);
  if(result.truncated)documentPane.prepend(el('p','此旧文件仅显示前 4000 字。','muted'));
  if(!legacy&&!path.endsWith('/index.md')&&!result.truncated)documentPane.prepend(toolbar(btn('编辑文件',()=>edit(result))));
 }
 function edit(doc){
  const form=el('div',undefined,'wiki-editor');
  const pathInput=doc?null:field(form,'文件名或相对路径','');
  if(pathInput)pathInput.placeholder='例如：饮食/本周补充.md';
  const content=el('textarea');content.rows=8;content.maxLength=4000;content.value=doc?.text||'';
  content.setAttribute('aria-label','Wiki 正文');content.placeholder='写下简短事实和来源';
  const feedback=el('p','', 'muted');feedback.setAttribute('role','status');
  const save=btn('保存 Wiki',async()=>{
   let path=doc?.path;
   if(!path){
    const relative=pathInput.value.trim();
    if(!relative)throw Error('请输入有意义的文件名');
    path=folder+'/'+relative+(relative.endsWith('.md')?'':'.md');
   }
   try{
    await route('maintain',{argv:['write',path,doc?.clock||'',content.value]});
    await browse(path.slice(0,path.lastIndexOf('/')));
    await open(path);
    notify('Wiki 已保存');
   }catch(error){feedback.textContent=error.message}
  },'primary');
  form.append(content,el('small','每页最多 4000 字、60 行。记录观察事实和来源，标明未覆盖的时段。','muted'),
   feedback,toolbar(btn('取消',()=>doc?open(doc.path):documentPane.replaceChildren()),save));
  documentPane.replaceChildren(form);content.focus();
 }
 details.addEventListener('toggle',async()=>{
  if(!details.open||loaded)return;
  loaded=true;panel.replaceChildren(el('p','正在读取 Wiki 索引…','muted'));
  try{
   const index=await route('index');
   if(!index.root)throw Error('家庭 Wiki 当前不可用');
   root=index.root;folder=root;
   if(subject.kind==='household'){
    const whole=await api('wiki.index').catch(()=>({}));
    legacyButton.hidden=!whole.entries?.some(entry=>!['家庭/','个体/'].includes(entry));
   }
   panel.replaceChildren(section);up.hidden=true;location.textContent=root;
   displayFiles(index.files||[]);status.textContent=index.files?.length?'':'暂无 Wiki 文件';
  }catch(error){loaded=false;panel.replaceChildren(el('p',error.message,'muted'))}
 });
 return details;
}

async function openWikiEntity(kind,id,label){
 if(kind==='person')return memberAssetsPanel(id);
 if(kind==='room')return roomAssignments(id);
 if(kind==='object'){
  const object=await api('life.object.detail',{id});
  return showObjectDetails(state,{...object,id,name:object.name||label},object.description||'',async()=>{});
 }
 const {devices}=await api('devices');
 const device=devices?.find(item=>item.id===id||item.did===id);
 if(!device)throw Error('设备资料暂不可查看');
 return deviceDetails(device);
}
