const memberPortraits=new Map(),memberDetailsCache=new Map();
function memberPortraitSource(id,primary,localOnly=false){const key=id+':'+localOnly+':'+(primary.media_id||primary.id||primary.captured_at||'');if(!memberPortraits.has(key)){if(memberPortraits.size>=32)memberPortraits.clear();memberPortraits.set(key,api('member.thumbnail',{memberId:id,localOnly}).then(r=>'data:'+r.type+';base64,'+r.data).catch(e=>{memberPortraits.delete(key);throw e}))}return memberPortraits.get(key)}
function memberPortrait(image,id,primary){memberPortraitSource(id,primary).then(src=>image.src=src).catch(()=>{image.alt='形象原件暂不可用'})}
function manageObservedMember(person,dialog,action){
 const merge=action==='merge',family=action==='remove_family';
 const confirmation=modal(merge?'合并陌生档案':family?'删除家人':'删除陌生档案',{stack:true});
 const target=el('select');
 if(merge){
  const peers=Object.entries(state.data).filter(([key,p])=>/^people\/[^/]+\/profile$/.test(key)&&p&&
   !['removed','merged'].includes(p.status)&&p.kind===person.kind&&p.id!==person.id&&(p.status==='observed'||person.kind==='person')).map(([,p])=>p);
  if(!peers.length){confirmation.append(el('p','当前没有可合并的同类档案。','form-help'));return}
  const choices=el('option','请选择保留的档案');choices.value='';choices.disabled=true;choices.selected=true;target.append(choices);
  for(const [observed,name] of [[false,'已有家人'],[true,'陌生档案']]){
   const group=el('optgroup');group.label=window.interfaceLanguage.translate(name);
   for(const peer of peers.filter(p=>(p.status==='observed')===observed)){
    const option=el('option',peer.name);option.value=peer.id;option.dataset.action=observed?'merge':'merge_family';group.append(option);
   }
   if(group.children.length)target.append(group);
  }
  const label=el('label',undefined,'form-field');
  label.append(el('span','保留档案','form-label'),target);confirmation.append(label);
 }
 confirmation.append(el('p',merge?(window.MeshRules?.personAppearanceSupplementsEnabled()?'合入家人时，照片会放到补充档案，历史记录会保留。':'合并后保留原始照片和历史记录。'):family?
  '将从家庭成员中移除「'+person.name+'」。已记录的历史事件会保留。':
  '将移除「'+person.name+'」及其档案照片，已记录的历史事件会保留。','form-help'));
 const submit=btn(merge?'确认合并':'确认删除',async()=>{
  const selected=merge?target.selectedOptions[0]?.dataset.action:action;
  if(!selected)throw Error('请选择保留的档案');
  await api('member.observed.manage',{memberId:person.id,action:selected,...(merge?{target:target.value}:{confirm:true})});
  memberDetailsCache.delete(person.id);if(target.value)memberDetailsCache.delete(target.value);
  confirmation.remove();dialog.remove();await render({force:true});
 },merge?'primary':'danger');
 if(merge){submit.disabled=true;target.onchange=()=>{submit.disabled=!target.value}}
 confirmation.append(toolbar(btn('取消',()=>confirmation.remove()),submit));
}
async function showMemberAppearanceSupplements(pane,memberId,media,includeBody,onPromoted){
 const list=el('div',undefined,'member-appearance-samples'),status=el('p','正在读取补充档案…','muted');
 status.setAttribute('role','status');pane.append(status,list);
 try{
  const {items=[]}=includeBody?await api('member.appearance.supplement',{memberId}):{};
  const photos=[...items,...media.map(item=>({...item,pose:item.portrait_view,at:Date.parse(item.captured_at)}))]
   .sort((a,b)=>(b.at||0)-(a.at||0));
  if(!pane.isConnected)return;
  status.textContent=photos.length?'':'暂无补充照片。';
  for(const item of photos){
   const card=el('article',undefined,'member-photo-tile photo-ready'),figure=el('button',undefined,'member-photo-open'),photo=el('img');
   const pose={rear:'背影',side:'侧影',front:'正脸',three_quarter:'斜侧脸',rear_oblique:'后斜侧影'}[item.pose]||'补充照片';
   figure.type='button';figure.setAttribute('aria-label','查看'+pose);photo.alt=pose;watchMediaLoading(figure,photo);figure.append(photo);
   const request={memberId,pose:item.pose};
   const read=item.id?api('member.assets.thumbnail',{memberId,id:item.id}):api('member.appearance.supplement',{...request,at:item.at,action:'get'});
   read.then(asset=>{if(card.isConnected)photo.src='data:'+asset.type+';base64,'+asset.data}).catch(()=>{figure.removeAttribute('data-media-loading');photo.setAttribute('data-media-failed','');photo.alt=pose+'暂不可用'});
   figure.onclick=()=>{
    if(!photo.getAttribute('src'))return;
    const viewer=modal(pose,{stack:true}),large=el('img',undefined,'appearance-enlargement');large.src=photo.src;large.alt=pose;
    viewer.append(large,el('p',recordTimestamp(item.at),'muted'));
   };
   const footer=el('div',undefined,'photo-tile-footer');
   footer.append(el('strong',pose),el('small',item.at?recordTimestamp(item.at):'日期未记录'));
   if(item.primary)card.append(el('span','当前形象','photo-primary-badge'));
   if(item.pending)footer.append(el('small','待归档审核'));
   if(item.clothing)footer.append(el('small',item.clothing));
   const remove=btn('删除',()=>{
    const confirmation=modal('删除补充档案',{stack:true});
    confirmation.append(el('p','确定删除这张'+pose+'补充照片？'),toolbar(btn('取消',()=>confirmation.remove()),btn('确认删除',async()=>{
     if(item.id)await api('member.assets.update',{memberId,id:item.id,action:'media.remove'});
     else await api('member.appearance.supplement',{...request,at:item.at,action:'delete'});
     confirmation.remove();card.remove();
     if(!list.childElementCount)status.textContent='暂无补充照片。';
    },'danger')));
   });
   const promote=btn('转为正式照片',async()=>{
    promote.disabled=true;
    try{
     if(item.id)await api('member.assets.update',{memberId,id:item.id,action:'media.promote'});
     else await api('member.appearance.supplement',{...request,at:item.at,action:'promote'});
     await onPromoted();
    }finally{promote.disabled=false}
   });
   const actions=el('div',undefined,'photo-tile-actions');actions.append(promote,remove);footer.append(actions);
   card.append(figure,footer);list.append(card);
  }
 }catch(error){if(pane.isConnected)status.textContent=error.message}
}
async function memberAssetsPanel(memberId){
 const d=modal('成员资料');let infoCache=memberDetailsCache.get(memberId)||{member:state.data['people/'+memberId+'/profile']||{id:memberId,name:'成员资料'},voices:[],media:[]},loading=!memberDetailsCache.has(memberId);if(state.data['people/'+memberId+'/profile'])infoCache={...infoCache,member:state.data['people/'+memberId+'/profile']};let galleryObserver=null;let loadRevision=0,profileDirty=false,draft={...infoCache.member};let active='资料',appearanceTab='gallery',signature='',refreshing=false,audioDevice=state.id,videoDevice=state.id;const date=t=>t?new Date(t).toLocaleString(window.interfaceLanguage.language(),{hour12:false}):'录入时间未知',fingerprint=info=>JSON.stringify([info.member,info.voices,info.media]);
 function removeButton(label,action,id){const b=btn(label,async()=>{if(b.dataset.confirm!=='yes'){b.dataset.confirm='yes';b.textContent='再次点击确认移除';setTimeout(()=>{b.dataset.confirm='';b.textContent=label},10000);return}await api('member.assets.update',{memberId,id,action});await reload()});return b}
 async function paint(provided){galleryObserver?.disconnect();if(provided){infoCache=provided;memberDetailsCache.set(memberId,provided);if(!profileDirty)draft={...provided.member}}const info=infoCache,person=info.member;signature=fingerprint(info);d.replaceChildren();const heading=el('div',undefined,'dialog-heading');heading.append(el('h2',person.name),btn('×',()=>d.remove(),'drawer-close'));const tabs=el('div',undefined,'member-tabs'),pane=el('div',undefined,'member-tab-pane');for(const title of [...(person.kind==='pet'||person.status==='observed'?['资料','形象']:['资料','声纹','形象']),'详细档案','关联关系','相关事件']){const tab=btn(title,async()=>{active=title;await paint()},active===title?'selected':'');tab.setAttribute('aria-pressed',String(active===title));tabs.append(tab)}pane.oninput=()=>{if(active==='资料')profileDirty=true};d.append(heading,tabs,pane);if(active==='关联关系'){void entityRelationPanel(pane,{kind:'person',id:memberId,name:person.name});return}if(active==='详细档案'||active==='相关事件'){void showEntityRecords(pane,'person',memberId,person.name,active==='详细档案'?'profile':'events',person.merged_ids||[]);return}
 if(loading&&active!=='资料')pane.append(el('p','正在读取样本…','member-loading')); 
  function sourceChoice(kind,label,selected,onChange){const row=el('div',undefined,'member-capture-controls'),select=el('select'),items=flowInputDevices(state,kind).filter(t=>t.online!==false);for(const item of items){const o=el('option',(item.room||item.name||'家庭终端')+(item.self?' · 本机':''));o.value=item.id;select.append(o)}select.value=items.some(t=>t.id===selected)?selected:(items[0]?.id||'');onChange(select.value);select.onchange=()=>onChange(select.value);row.append(el('label',label),select);pane.append(row);return select}
  if(active==='资料'){
   d.classList.add('member-profile-dialog');const editor=el('div',undefined,'person-editor'),identity=el('aside',undefined,'person-identity'),portrait=el('div',undefined,'person-editor-portrait'),appearance=state.data['people/'+memberId+'/appearance'];
   if(appearance){const photo=el('img');photo.alt=person.name;memberPortrait(photo,memberId,appearance);portrait.append(photo)}else{const symbol=el('span');symbol.innerHTML=terminalIcon(person.kind==='pet'?'pet':'person');portrait.append(symbol)}
   const counts=el('div',undefined,'person-asset-counts'),known=memberSummaryCache[memberId]||(loading?null:{voices:info.voices.length,photos:info.media.filter(m=>m.type!=='video/mp4'&&!m.supplemental&&m.portrait_role!=='avatar').length,videos:info.media.filter(m=>m.type==='video/mp4').length});
   const canVoice=person.kind!=='pet'&&person.status!=='observed';
   paintMemberCounts(counts,known,(key)=>{active=key==='voices'?'声纹':'形象';appearanceTab='gallery';return paint()},canVoice);
   identity.append(portrait,el('small',person.status==='observed'?'未登记档案':person.kind==='pet'?'宠物伙伴':'家庭成员'),counts);
   const form=el('div',undefined,'person-profile-form'),name=field(form,'称呼',draft.name||person.name),description=el('label',undefined,'person-description'),details=el('textarea');name.maxLength=80;details.value=draft.details||'';details.placeholder='例如：家庭关系、偏好、爱好、健康情况和近期状态';details.setAttribute('aria-label','基本资料');description.append(el('span','基本资料','form-label'),details);form.append(description);if(person.status!=='observed')void paintCoreRelations(form,'person',memberId);
   if(person.kind!=='pet'&&person.status!=='observed'){
    const field=el('label',undefined,'person-description'),level=el('select'),status=el('small','','form-help');
    for(const [key,label] of [['necessary','仅必要'],['occasional','偶尔'],['frequent','经常']]){const option=el('option',label);option.value=key;level.append(option)}
    level.disabled=true;level.setAttribute('aria-label','主动关怀频率');
    field.append(el('span','主动关怀','form-label'),level,status);form.append(field);
    api('life.care.pending',{member_id:memberId}).then(({question})=>{
     if(!question||!field.isConnected)return;
     const panel=el('section',undefined,'life-event');
     panel.append(el('small','小云想确认'),el('p',question.text));
     const choices=[['是常走的','confirmed'],['只是偶尔','denied'],['跳过','dismissed']];
     panel.append(toolbar(...choices.map(([label,response])=>btn(label,async()=>{
      const r=await api('life.care.answer',{member_id:memberId,question_id:question.id,response});
      panel.remove();if(r.accepted&&response!=='dismissed')notify('已记录确认结果');
     }))));
     field.after(panel);
    }).catch(()=>{});
    level.addEventListener('input',e=>e.stopPropagation());
    api('life.care',{member_id:memberId}).then(r=>{level.value=r.level;level.disabled=false}).catch(e=>{status.textContent=e.message});
    level.onchange=async()=>{level.disabled=true;try{const r=await api('life.care',{member_id:memberId,level:level.value});level.value=r.level;status.textContent='已保存'}catch(e){status.textContent=e.message}finally{level.disabled=false}};
   }
   const actions=el('div',undefined,'person-editor-actions'),hint=el('small',profileDirty?'有未保存的修改':'资料会在家庭终端间同步','person-save-state');let save;
   const changed=()=>{draft={...draft,name:name.value,details:details.value};profileDirty=true;hint.textContent='有未保存的修改';save.disabled=false};name.oninput=changed;details.oninput=changed;
   save=btn(person.status==='observed'?'录入家人':'保存更改',async()=>{if(!name.value.trim())throw Error('请填写成员称呼');const value={memberId,name:name.value.trim(),kind:person.kind,details:details.value,promote:person.status==='observed'};if(value.promote&&/^陌生(?:人|宠物) (?:[0-9]+|[A-F0-9]{6})$/.test(value.name))throw Error('请先填写正式称呼');const saved=await api('member.create',value);profileDirty=false;draft=saved.member;infoCache={...infoCache,member:draft};state.data['people/'+memberId+'/profile']=draft;memberDetailsCache.set(memberId,infoCache);await paint();scheduleRefresh();notify('成员资料已保存')},'primary');save.disabled=!profileDirty;
   if(person.status==='observed'){actions.append(btn('合并档案',()=>manageObservedMember(person,d,'merge')),btn('删除档案',()=>manageObservedMember(person,d,'remove'),'danger'));hint.textContent='录入后保留照片和历史记录';}else if(person.kind==='person'){actions.append(btn('删除家人',()=>manageObservedMember(person,d,'remove_family'),'danger'));}actions.append(hint,save);form.onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();if(!save.disabled)save.click()}};editor.append(identity,form);pane.append(editor,actions);return
  }
  d.classList.remove('member-profile-dialog');
  if(active==='声纹'){sourceChoice('audio','录音来源',audioDevice,v=>audioDevice=v);pane.append(toolbar(btn('录入声纹',async()=>{if(!audioDevice)throw Error('没有在线收音设备');await memberVoiceCapture(memberId,audioDevice,reload)},'primary'),btn('停止收听',()=>api('member.assets.stop'))),el('h3','已录入 '+info.voices.length+' 段'));
   for(const sample of info.voices){const row=el('section',undefined,'asset-row');row.append(el('strong',date(sample.recorded_at)+(sample.enabled?'':' · 已停用')),el('p',sample.source_label||sample.input_device_id||'来源设备未知','muted'));if(sample.duration_ms)row.append(el('small',(sample.duration_ms/1000).toFixed(1)+' 秒'));const play=btn('收听原录音',()=>api('member.assets.play',{memberId,id:sample.id,kind:'voice'}));play.disabled=!sample.has_audio;if(sample.audio_note)row.append(el('small',sample.audio_note));row.append(toolbar(play,btn(sample.enabled?'停用':'启用',async()=>{await api('member.assets.update',{memberId,id:sample.id,action:'voice.enable',enabled:!sample.enabled});await reload()}),removeButton('移除','voice.remove',sample.id)));pane.append(row)}return}
  const formalMedia=info.media.filter(item=>!item.supplemental&&item.portrait_role!=='avatar');
  if(person.kind!=='pet'&&window.MeshRules?.personAppearanceSupplementsEnabled()){
   const switcher=el('div',undefined,'member-tabs member-appearance-tabs');
   switcher.setAttribute('aria-label','形象资料分类');
   for(const [key,label] of [['gallery','照片与视频'],['supplement','补充档案']]){
    const tab=btn(label,()=>{appearanceTab=key;return paint()},appearanceTab===key?'selected':'');
    tab.setAttribute('aria-pressed',String(appearanceTab===key));switcher.append(tab);
   }
   pane.append(switcher);
   if(appearanceTab==='supplement'){showMemberAppearanceSupplements(pane,memberId,info.media.filter(item=>item.supplemental),person.status!=='observed',async()=>{
    appearanceTab='gallery';delete memberSummaryCache[memberId];await reload();scheduleRefresh();notify('已移到照片与视频');
   });return}
  }
  sourceChoice('video','采集来源',videoDevice,v=>videoDevice=v);pane.append(toolbar(btn('拍摄照片',async()=>{if(!videoDevice)throw Error('没有在线摄像头');memberPhotoCapture(memberId,videoDevice,reload)},'primary'),btn('从本地选择照片',()=>memberPhotoImport(memberId,reload)),btn('录制视频',async()=>{if(!videoDevice)throw Error('没有在线摄像头');await api('member.enroll.media',{memberId,video:true,device:videoDevice});await reload()})),el('small',formalMedia.length+' 份形象资料','gallery-summary'));
  const gallery=el('div',undefined,'member-photo-wall'),queue=[];let fetching=0;pane.append(gallery);
  function pump(){while(fetching<2&&queue.length){const job=queue.shift();if(!job.tile.isConnected||active!=='形象')continue;fetching++;api('member.assets.thumbnail',{memberId,id:job.item.id}).then(asset=>{if(!job.tile.isConnected)return;job.image.src='data:'+asset.type+';base64,'+asset.data;job.image.onload=()=>job.tile.classList.add('photo-ready')}).catch(e=>{job.tile.classList.add('photo-error');job.image.parentElement?.removeAttribute('data-media-loading');job.image.setAttribute('data-media-failed','');job.image.alt=e.message}).finally(()=>{fetching--;pump()})}}
  async function zoom(item){const viewer=el('div',undefined,'member-media-viewer'),close=btn('×',()=>viewer.remove(),'media-viewer-close'),content=el('div',undefined,'media-viewer-content');close.setAttribute('aria-label','关闭大图');content.setAttribute('data-media-loading','');viewer.append(close,content);viewer.onclick=e=>{if(e.target===viewer)viewer.remove()};viewer.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();viewer.remove()}};d.append(viewer);close.focus();try{const asset=await api('member.assets.get',{memberId,id:item.id,kind:'media'});if(!viewer.isConnected)return;const media=el(item.type==='video/mp4'?'video':'img');watchMediaLoading(content,media);media.src='data:'+asset.type+';base64,'+asset.data;if(item.type==='video/mp4'){media.controls=true;media.autoplay=true}media.alt='形象原件';content.replaceChildren(media,el('small',date(item.captured_at)+' · '+(item.source_label||'来源未知')))}catch(e){content.removeAttribute('data-media-loading');content.replaceChildren(el('p',e.message))}}
  if(typeof IntersectionObserver!=='undefined')galleryObserver=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){galleryObserver.unobserve(entry.target);const job=entry.target._photoJob;if(job)queue.push(job)}pump()},{root:d,rootMargin:'180px'});
  for(const item of formalMedia){const tile=el('article',undefined,'member-photo-tile'),video=item.type==='video/mp4',visual=el('button',undefined,'member-photo-open');visual.setAttribute('aria-label',video?'播放形象视频':'放大照片');visual.onclick=()=>zoom(item);if(video){visual.innerHTML=terminalIcon('camera');visual.append(el('span','播放视频'));tile.classList.add('video-tile')}else{const image=el('img');image.alt='形象照片';image.decoding='async';watchMediaLoading(visual,image);visual.append(image);tile._photoJob={tile,item,image}}tile.append(visual);if(item.primary)tile.append(el('span','当前形象','photo-primary-badge'));
   const foot=el('div',undefined,'photo-tile-footer');const stamp=el('small',item.captured_at?new Date(item.captured_at).toLocaleDateString(window.interfaceLanguage.language()):'日期未记录');stamp.title=date(item.captured_at)+' · '+(item.source_label||item.input_device_id||'来源未知');foot.append(stamp);const actions=el('div',undefined,'photo-tile-actions');if(!item.primary)actions.append(btn('设为形象',async()=>{await api('member.assets.update',{memberId,id:item.id,action:'media.primary'});memberPortraits.clear();await reload();scheduleRefresh()}));actions.append(removeButton('移除','media.remove',item.id));foot.append(actions);tile.append(foot);gallery.append(tile);if(!video){if(galleryObserver)galleryObserver.observe(tile);else queue.push(tile._photoJob)}}pump();
  if(!formalMedia.length&&!loading)pane.append(el('p','还没有形象照片，拍一张即可开始。','muted'));

 }
 async function reload(){const revision=++loadRevision,info=await api('member.assets.list',{memberId});if(revision!==loadRevision)return;loading=false;if(d.isConnected){if(active==='资料'&&(profileDirty||d.contains(document.activeElement)&&document.activeElement.matches('input,textarea'))){infoCache=info;memberDetailsCache.set(memberId,info)}else await paint(info)}}
 await paint();reload().catch(e=>{loading=false;if(d.isConnected&&active!=='资料')d.append(el('p',e.message,'muted'))});const timer=setInterval(async()=>{if(!d.isConnected){galleryObserver?.disconnect();clearInterval(timer);return}if(refreshing||profileDirty&&active==='资料'||d.contains(document.activeElement)&&document.activeElement.matches('input,textarea,select'))return;refreshing=true;try{const info=await api('member.assets.list',{memberId});if(fingerprint(info)!==signature)await paint(info)}catch{}finally{refreshing=false}},5000);
}

const memberVoicePassages=[
 '今天阳光正好，我想打开窗户，让清新的空气走进家里。',
 '厨房里飘来饭菜的香味，一家人坐在一起聊聊今天的事。',
 '傍晚我喜欢散步，看看路边的树，听听风吹过树叶的声音。',
 '周末把房间收拾整齐，再泡一杯热茶，慢慢读一本喜欢的书。',
 '请记住我的声音，以后在家里说话时，希望你能认出我。'
];
function memberCaptureSource(parent,kind){const select=el('select'),items=flowInputDevices(state,kind).filter(t=>t.online!==false);select.setAttribute('aria-label',kind==='audio'?'录音设备':'摄像头');for(const item of items){const o=el('option',[item.room,item.name||'家庭终端'].filter(Boolean).join(' · ')+(item.self?' · 本机':''));o.value=item.id;select.append(o)}select.value=items.some(t=>t.id===state.id)?state.id:(items[0]?.id||'');parent.append(select);return select}
async function memberPhotoJpeg(image){
 const canvas=el('canvas'),scale=Math.min(1,1280/Math.max(image.naturalWidth,image.naturalHeight));
 canvas.width=Math.round(image.naturalWidth*scale);canvas.height=Math.round(image.naturalHeight*scale);
 if(!canvas.width||!canvas.height)throw Error('没有可保存的照片');
 const context=canvas.getContext('2d');
 context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
 context.drawImage(image,0,0,canvas.width,canvas.height);
 for(const quality of [.9,.76,.62]){
  const photo=canvas.toDataURL('image/jpeg',quality).split(',')[1];
  if(photo&&photo.length<790000)return photo;
 }
 throw Error('照片太大，请选择分辨率较低的照片');
}
function memberPhotoImport(memberId,onSaved){
 const dialog=modal('从本地选择照片',{stack:true});
 dialog.classList.add('member-capture-dialog','member-photo-dialog');
 const input=el('input'),image=el('img'),status=el('p','','muted');
 input.type='file';input.accept='image/*';input.setAttribute('aria-label','选择本地照片');
 image.className='member-capture-preview';image.alt='待录入的照片';image.hidden=true;
 const save=btn('保存照片',async()=>{
  save.disabled=true;
  try{
   await api('member.enroll.media',{memberId,photo:await memberPhotoJpeg(image)});
   dialog.remove();await onSaved();notify('形象照片已保存');
  }finally{save.disabled=false}
 },'primary');
 save.disabled=true;
 input.onchange=async()=>{
  const file=input.files?.[0];
  save.disabled=true;image.hidden=true;status.textContent='';
  if(!file)return;
  const url=URL.createObjectURL(file);
  try{
   image.src=url;await image.decode();
   if(input.files?.[0]!==file)return;
   image.hidden=false;save.disabled=false;
  }catch{if(input.files?.[0]===file)status.textContent='无法打开这张照片，请选择 JPG、PNG 或 WebP 图片'}
  finally{URL.revokeObjectURL(url)}
 };
 dialog.append(input,image,status,toolbar(btn('取消',()=>dialog.remove()),save));
}
function memberPhotoCapture(memberId,device,onSaved=()=>{}){
 const dialog=modal('拍摄形象',{stack:true}),image=el('img'),status=el('p','','muted');
 dialog.classList.add('member-capture-dialog','member-photo-dialog');
 image.className='member-capture-preview';image.alt='摄像头实时预览';
 const select=memberCaptureSource(dialog,'video');
 if(device&&[...select.options].some(option=>option.value===device))select.value=device;
 const sourceControls=el('div',undefined,'member-photo-source');
 sourceControls.append(select);dialog.append(sourceControls);
 const confirm=btn('确认并拍摄',async()=>{
  const camera=select.value;
  confirm.disabled=true;select.disabled=true;
  try{
   await api('member.enroll.media',{memberId,photo:await memberPhotoJpeg(image),capture_device:camera});
   dialog.remove();await onSaved();notify('形象照片已保存');
  }finally{confirm.disabled=!image.naturalWidth;select.disabled=false}
 },'primary');
 const enable=btn('开启视频监控',async()=>{
  const id=select.value;
  const result=await api('terminal.capture',{device:id,video:true});
  updateTerminalCapture(id,result.desired||{video:true},result.resources);
  if(select.value===id)connect();
 });
 function connect(){
  clearTerminalPreview(image);confirm.disabled=true;enable.hidden=true;
  sourceControls.querySelector('.terminal-camera-lens')?.remove();
  const terminal=(state.terminals||[]).find(t=>t.id===select.value);
  if(!terminal){status.textContent='没有在线摄像头';return}
  const lens=terminalCameraSelector(state,terminal,connect,true);
  if(lens)sourceControls.append(lens);
  if(!terminal.external&&!terminalCaptureState(state,terminal).video){
   status.textContent='所选终端的视频监控已关闭';enable.hidden=false;return;
  }
  const source=terminalPreviewSource(state,terminal);
  if(!source){status.textContent='机位暂未提供实时流，请检查来源终端';return}
  status.textContent='正在连接摄像头…';
  attachTerminalPreview(image,source);
 }
 image.addEventListener('previewstatus',event=>{
  if(event.detail==='实时画面')return;
  status.textContent=event.detail;confirm.disabled=true;
 });
 image.onload=()=>{
  if(!image.naturalWidth||select.disabled)return;
  status.textContent='';confirm.disabled=false;
 };
 select.onchange=connect;
 const footer=el('div',undefined,'member-photo-footer');
 status.setAttribute('role','status');
 footer.append(status,toolbar(btn('取消',()=>dialog.remove()),enable,confirm));
 dialog.append(image,footer);
 connect();
 return dialog;
}
async function memberVoiceCapture(memberId,device,onSaved=()=>{}){
 const d=modal('录制声纹',{stack:true});d.classList.add('member-capture-dialog','member-voice-dialog');const info=await api('member.assets.list',{memberId});if(!d.isConnected)return;
 const storageKey='xiaoyun.voice-passage.'+memberId,turn=Math.max(info.voices.length,Number(localStorage.getItem(storageKey))||0),passage=turn%memberVoicePassages.length;localStorage.setItem(storageKey,String(turn+1));
 const select=memberCaptureSource(d,'audio');if(device)select.value=device;const quote=el('blockquote',memberVoicePassages[passage],'member-reading-passage'),status=el('p','点击开始后，朗读下面这段话，约需 3–5 秒。','muted'),controls=el('div',undefined,'member-capture-actions'),indicator=el('div',undefined,'voice-recording-state'),dot=el('i',undefined,'voice-recording-dot'),indicatorCopy=el('div'),label=el('strong','正在录制'),hint=el('small','助手触发已暂停，请朗读下方文案'),elapsed=el('span','00:00','voice-recording-time');indicator.setAttribute('role','status');indicator.setAttribute('aria-live','polite');indicator.hidden=true;indicatorCopy.append(label,hint);indicator.append(dot,indicatorCopy,elapsed);
 let phase='idle',stopped=false,polling=false,target='',startedAt=0,lastPoll=0;const known=new Set(info.voices.map(v=>v.id));
 function paint(){const recording=phase==='recording',saving=phase==='finishing';d.classList.toggle('is-voice-recording',recording);indicator.hidden=!recording&&!saving;indicator.dataset.state=phase;label.textContent=saving?'正在保存声纹':'正在录制';hint.textContent=saving?'收音结束，正在处理本次录音':'助手触发已暂停，朗读后点击录制结束';start.textContent=recording?'录制结束':saving?'正在保存…':phase==='starting'?'正在开启麦克风…':'开始录制';start.classList.toggle('recording-stop',recording);start.disabled=phase==='starting'||saving;select.disabled=phase!=='idle'}
 async function stop(){if(stopped)return;stopped=true;clearInterval(timer);if(['starting','recording','finishing'].includes(phase))try{await api('member.enroll.voice',{memberId,device:target,cancel:true})}catch{}phase='idle'}
 async function checkSaved(){const current=await api('member.assets.list',{memberId});if(!d.isConnected||stopped)return false;if(!current.voices.some(v=>!known.has(v.id)&&v.input_device_id===target))return false;phase='done';await stop();d.remove();await onSaved();notify('声纹已录入，助手语音已恢复');return true}
 const start=btn('开始录制',async()=>{
  if(phase==='recording'){phase='finishing';paint();status.textContent='正在结束收音并保存声纹…';try{await api('member.enroll.voice',{memberId,device:target,finish:true});await checkSaved()}catch(e){if(stopped||!d.isConnected)return;phase='recording';paint();status.textContent=e.message;throw e}return}
  if(phase!=='idle')return;target=select.value;if(!target)throw Error('没有在线收音设备');phase='starting';paint();try{await api('member.enroll.voice',{memberId,device:target,prompt_id:passage,prompt_text:memberVoicePassages[passage]});if(stopped||!d.isConnected){await api('member.enroll.voice',{memberId,device:target,cancel:true});return}phase='recording';startedAt=Date.now();status.textContent='正在录制，请朗读文案；静音后也会自动保存。';paint()}catch(e){if(d.isConnected&&!stopped){phase='idle';paint();status.textContent=e.message}throw e}
 },'primary');const clickStart=start.onclick;start.onclick=async()=>{await clickStart();if(d.isConnected&&!stopped)paint()};controls.append(btn('取消',async()=>{await stop();d.remove()}),start);d.append(indicator,status,quote,controls);
 const timer=setInterval(async()=>{if(!d.isConnected){await stop();return}if(phase==='recording'){const seconds=Math.floor((Date.now()-startedAt)/1000);elapsed.textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')}
  if(!['recording','finishing'].includes(phase)||polling||Date.now()-lastPoll<1000)return;lastPoll=Date.now();if(Date.now()-startedAt>65000){await stop();status.textContent='录制已结束，未获得有效样本，请重新打开录制窗口再试。';indicator.hidden=true;start.disabled=true;return}polling=true;try{await checkSaved()}catch{status.textContent='正在等待录音结果…'}finally{polling=false}
 },250);return d
}
function memberAddWizard(){const d=modal('添加家庭成员');d.classList.add('member-add-wizard');let member=null,step=0;function paint(){d.replaceChildren();const progress=el('div',undefined,'member-wizard-progress');for(const [i,label]of ['基础资料','照片','声纹'].entries()){const item=el('span',(i+1)+' · '+label,i===step?'current':i<step?'complete':'');progress.append(item)}const heading=el('div',undefined,'dialog-heading');heading.append(el('h2','添加家庭成员'),btn('×',()=>d.remove(),'drawer-close'));d.append(heading,progress);if(step===0){const form=el('div',undefined,'member-wizard-form'),name=field(form,'称呼'),kind=el('select'),details=el('textarea');kind.setAttribute('aria-label','成员类型');for(const [value,label]of [['person','家人'],['pet','宠物']]){const o=el('option',label);o.value=value;kind.append(o)}details.setAttribute('aria-label','基础资料');details.placeholder='关系、喜好、习惯等，也可以以后补充';const typeField=el('label',undefined,'form-field'),detailsField=el('label',undefined,'form-field member-wide');typeField.append(el('span','成员类型','form-label'),kind);detailsField.append(el('span','基础资料','form-label'),details);form.append(typeField,detailsField);d.append(form,toolbar(btn('取消',()=>d.remove()),btn('保存并继续',async()=>{if(!name.value.trim())throw Error('请填写成员称呼');const r=await api('member.create',{name:name.value.trim(),kind:kind.value,details:details.value});member=r.member;if(!member?.id)throw Error('未返回成员资料');state.data['people/'+member.id+'/profile']=member;step=1;paint();scheduleRefresh()},'primary')));return}if(step===1){d.append(el('p','为'+member.name+'添加形象照片，便于管家识别。','muted'),toolbar(btn('暂时跳过',next),btn('从本地选择照片',()=>memberPhotoImport(member.id,next)),btn('预览摄像头并拍照',()=>memberPhotoCapture(member.id,null,next),'primary')));return}d.append(el('p','录入声纹后，管家可以识别'+member.name+'的声音。','muted'),toolbar(btn('暂时跳过',finish),btn('录制声纹',()=>memberVoiceCapture(member.id,null,finish),'primary')))}function next(){if(member.kind==='pet')return finish();step=2;paint()}function finish(){d.remove();memberDetailsCache.delete(member.id);scheduleRefresh();notify('成员已添加，资料会在家庭终端间同步')}paint();return d}
function applicationUpdateDialog(){const d=modal('应用更新'),status=el('p','正在读取更新状态…','muted'),install=btn('安装更新',async()=>{const r=await api('update.install');status.textContent=r.permission_required?'请允许安装更新，返回后再次点击安装。':r.system_confirmation?'请完成系统安装确认。':'安装已请求'},'primary'),check=btn('检查更新',async()=>{check.disabled=true;status.textContent='正在检查网内所有终端，下载最新可用版本…';try{const r=await api('update.check');status.textContent=r.ready?'新版 '+r.version+' 已下载并通过签名校验':r.state==='unavailable'?'暂未连接到可用的更新源':r.checking?'正在检查更新…':'已是最新版本';install.disabled=!r.ready}finally{check.disabled=false}});install.disabled=true;d.append(status,toolbar(check,install));async function refresh(){try{const s=await api('update.status');if(!d.isConnected)return;install.disabled=!s.ready;if(s.state==='downloading')status.textContent='正在下载 '+s.version+'：'+Math.round(s.received/s.bytes*100)+'%';else if(s.ready)status.textContent='当前 '+s.installed_version+' · 可安装 '+s.version;else if(s.state==='error')status.textContent=s.error;else if(s.state==='unavailable')status.textContent='暂未连接到可用的更新源';else if(s.state==='checking')status.textContent='正在检查家庭网络中的安装包…';else status.textContent='当前版本 '+s.installed_version+' · 每次入网和重连自动检查更新'}catch(e){status.textContent=e.message}}refresh();const timer=setInterval(()=>{if(!d.isConnected){clearInterval(timer);return}refresh()},1000);return d}

function presentationUpdateDialog(){
 const dialog=modal('网页更新');
 const status=el('p','正在读取网页版本…','muted');
 const file=el('input');
 file.type='file';file.accept='.json,application/json';file.setAttribute('aria-label','选择网页包');
 const reload=()=>{if(!window.PresentationHost?.nativeReload)location.reload()};
 const nativeChooser=typeof window.PresentationHost?.choose==='function';
 const install=btn(nativeChooser?'选择并应用网页包':'应用网页包',async()=>{
  if(nativeChooser){window.PresentationHost.choose();return}
  const selected=file.files?.[0];
  if(!selected||selected.size>6_000_000)throw Error('请选择有效的网页包文件');
  let bundle;
  try{bundle=JSON.parse(await selected.text())}catch{throw Error('网页包文件无法读取')}
  status.textContent='正在验证并保存网页包…';
  await api('presentation.install',bundle);
  reload();
 },'primary');
 install.disabled=!nativeChooser;file.hidden=nativeChooser;file.onchange=()=>install.disabled=!file.files?.length;
 const review=btn('查看待确认的网页预览',async()=>{const result=await api('presentation.development.pending');if(result.preview)showPresentationPreview(result.preview);else review.hidden=true});
 review.hidden=true;
 api('presentation.development.pending').then(result=>{review.hidden=!result.preview}).catch(()=>{});
 const rollback=btn('回退网页',async()=>{await api('presentation.rollback');reload()});
 rollback.disabled=true;
 dialog.append(status,el('p','只导入你信任的网页包。界面会重新加载。','muted'),file,toolbar(review,rollback,install));
 api('presentation.status').then(result=>{
  rollback.disabled=result.version==='builtin';
  rollback.textContent=result.previous&&result.previous!=='builtin'?'回退上一版':'恢复内置网页';
  status.textContent=result.version==='builtin'?'当前使用应用内置网页':'当前网页版本 '+result.version;
 }).catch(error=>status.textContent=error.message);
}
