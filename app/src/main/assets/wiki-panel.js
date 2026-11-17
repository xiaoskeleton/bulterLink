let wikiTabSequence=0;
function wikiProfileTabs(parent,subject,renderProfile){
 const {addTab,activate}=detailTabs(parent,{
  label:'档案类型',prefix:'wiki-profile-'+(++wikiTabSequence),className:'terminal-detail-tabs wiki-profile-tabs'
 });
 addTab('info','详细资料',renderProfile);
 addTab('wiki','Wiki',panel=>wikiDetailSection(panel,subject));
 activate(0);
}

function wikiIcon(name){
 const icon=el('span',undefined,'wiki-icon wiki-icon-'+name);
 icon.setAttribute('aria-hidden','true');
 return icon;
}

function wikiAction(name,label,act){
 const button=btn('',act,'wiki-icon-button');
 button.type='button';button.title=label;button.setAttribute('aria-label',label);
 button.append(wikiIcon(name));
 return button;
}

async function wikiDetailSection(parent,subject){
 const panel=el('section',undefined,'wiki-detail-panel');parent.append(panel);
 let root='',folder='',revision='',legacy=false,request=0,selected='';
 const route=(op,body={})=>api('wiki.'+op,{...body,subject});
 const inspect=(...argv)=>legacy?api('wiki.check',{argv}):route('check',{argv});
 const name=path=>path.replace(/\/$/,'').split('/').at(-1)?.replace(/\.md$/,'')||'Wiki';
 const section=el('div',undefined,'wiki-browser');
 const nav=el('div',undefined,'wiki-browser-toolbar');
 const locator=el('div',undefined,'wiki-location');
 const location=el('span',undefined,'wiki-crumb');
 const listing=el('div',undefined,'wiki-file-list');
 const sidebar=el('aside',undefined,'wiki-sidebar');
 const documentPane=el('section',undefined,'wiki-document');
 documentPane.setAttribute('aria-label','Wiki 正文');
 const query=el('input');query.type='search';query.placeholder='搜索文件或目录';query.setAttribute('aria-label','搜索 Wiki');
 const status=el('p','', 'muted wiki-status');status.setAttribute('role','status');
 const up=wikiAction('back','上一级',()=>browse(folder.split('/').slice(0,-1).join('/')));
 const create=wikiAction('file-new','新建文件',()=>edit(null));
 const newFolder=wikiAction('folder-new','新建目录',()=>folderForm());
 const actions=el('div',undefined,'wiki-actions');
 actions.append(create,newFolder);actions.setAttribute('aria-label','新建');
 const legacyButton=btn('旧资料',async()=>{
  legacy=!legacy;legacyButton.textContent=legacy?'返回家庭 Wiki':'旧资料';actions.hidden=legacy;
  await browse(legacy?'':root);
 },'wiki-mode');
 locator.append(up,location);
 nav.append(query,actions);
 if(subject.kind==='household')nav.append(legacyButton);
 sidebar.append(status,listing);
 const workspace=el('div',undefined,'wiki-workspace');workspace.append(sidebar,documentPane);
 section.append(locator,nav,workspace);

 function displayFiles(files){
  listing.replaceChildren();
  const sorted=[...files].sort((a,b)=>Number(b.endsWith('/'))-Number(a.endsWith('/')));
  for(const path of sorted){
   const directory=path.endsWith('/'),index=path.endsWith('/index.md')||path==='index.md';
   const item=el('div',undefined,'wiki-file-item');
   const row=btn('',()=>directory?browse(path.slice(0,-1)):open(path),'wiki-file-row');
   row.append(wikiIcon(directory?'folder':'file'),el('span',index?'目录索引':name(path)));
   row.title=path;row.dataset.wikiPath=path;
   if(path===selected)row.setAttribute('aria-current','true');
   item.append(row);
   if(!legacy&&!index){
    const at=revision;
    item.append(wikiAction('trash','删除 '+name(path),()=>remove(path,directory,at)));
   }
   listing.append(item);
  }
 }
 function showListing(result,path){
  revision=result.revision??'';
  const files=legacy&&!path?(result.files||[]).filter(file=>!['index.md','家庭/','个体/'].includes(file)):result.files||[];
  const relative=(legacy?path:path.slice(root.length).replace(/^\//,'')).split('/').join(' / ');
  location.textContent=[legacy?'旧资料':subject.kind==='household'?'家庭 Wiki':name(root),relative].filter(Boolean).join(' / ');
  up.hidden=legacy?!path:path===root;
  status.textContent=result.has_more?'结果较多，请缩小关键词':files.length?'':'暂无 Wiki 文件';
  displayFiles(files);
 }
 function emptyReader(){
  selected='';documentPane.replaceChildren(el('p','选择文件查看正文','muted wiki-reader-empty'));
 }
 async function browse(path){
  const current=++request;
  const result=await inspect('ls',path);
  if(current!==request||!panel.isConnected)return;
  folder=path;query.value='';emptyReader();
  showListing(result,path);
 }
 query.addEventListener('input',async()=>{
  const current=++request;
  try{
   const text=query.value.trim();
   const result=await (text?inspect('find',legacy?'':root,text):inspect('ls',folder));
   if(current!==request||!panel.isConnected)return;
   showListing(result,folder);
  }catch(error){if(current===request)status.textContent=error.message}
 });

 function folderForm(){
  const dialog=modal('新建 Wiki 目录',{stack:true});
  const input=field(dialog,'目录名称','');
  input.placeholder='例如：锻炼跟进';
  const at=revision,directory=folder;
  dialog.append(toolbar(btn('取消',()=>dialog.remove()),btn('创建目录',async()=>{
   const title=input.value.trim();
   if(!title||title.includes('/'))throw Error('请输入一级目录名称');
   const path=directory+'/'+title;
   await route('maintain',{argv:['mkdir',path,at]});
   dialog.remove();await browse(path);
  },'primary')));
  input.focus();
 }
 function remove(path,directory,at){
  const dialog=modal(directory?'删除目录':'删除文件',{stack:true});
  dialog.append(el('p',directory?'删除「'+name(path)+'」及其中的文件和子目录？':'删除「'+name(path)+'」？'));
  dialog.append(toolbar(btn('取消',()=>dialog.remove()),btn('确认删除',async()=>{
   await route('maintain',{argv:['remove',path,at]});
   dialog.remove();await browse(folder);
  },'danger')));
 }
 async function open(path){
  const result=await inspect('cat',path);
  if(!result.exists)throw Error('Wiki 文件不存在');
  if(!panel.isConnected)return;
  selected=path;
  for(const row of listing.querySelectorAll('[data-wiki-path]')){
   if(row.dataset.wikiPath===path)row.setAttribute('aria-current','true');
   else row.removeAttribute('aria-current');
  }
  const body=el('article',undefined,'wiki-markdown');
  const title=path.endsWith('/index.md')?'目录索引':name(path);
  let first=true;
  for(const line of result.text.split('\n')){
   if(!line.trim()||/^<!--|^归属：entity:/.test(line))continue;
   const duplicate=first&&line==='# '+title;
   first=false;
   if(duplicate)continue;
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
  const header=el('div',undefined,'wiki-reader-heading');
  header.append(el('span',title));
  documentPane.replaceChildren(header,body);
  if(result.truncated)documentPane.prepend(el('p','此旧文件仅显示前 4000 字。','muted'));
  if(!legacy&&!path.endsWith('/index.md')&&!result.truncated)header.append(btn('编辑文件',()=>edit(result)));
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
   feedback,toolbar(btn('取消',()=>doc?open(doc.path):emptyReader()),save));
  documentPane.replaceChildren(form);content.focus();
 }
 panel.append(el('p','正在读取 Wiki 索引…','muted'));
 const index=await route('index');
 if(!index.root)throw Error('家庭 Wiki 当前不可用');
 if(!panel.isConnected)return;
 root=index.root;folder=root;
 if(subject.kind==='household'){
  const whole=await api('wiki.index').catch(()=>({}));
  legacyButton.hidden=!whole.entries?.some(entry=>!['家庭/','个体/'].includes(entry));
 }
 panel.replaceChildren(section);emptyReader();showListing(index,root);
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
