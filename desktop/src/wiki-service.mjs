import rules from '../../app/src/main/assets/core/wiki-policy.js';

const indexName='/index.md';

export class WikiService {
 constructor(node){this.n=node;this.git=node.wikiGit}
 assertEnabled(){if(!this.git.enabled())throw Error('家庭 Wiki 已停用')}
 entity(kind,id){
  if(kind==='person')return this.n.store.value('people/'+id+'/profile')?.name;
  if(kind==='object')return this.n.timeline.sceneKnowledge.objectDetail(id,{summary:true})?.name;
  if(kind==='room')return this.n.domain.rooms().find(room=>room.id===id)?.name;
  if(kind==='device')return this.n.domain.inventory.find(device=>device.id===id||device.did===id)?.name||this.n.domain.terminalName(id);
 }
 files(){
  if(!this.git.hasContent())return [];
  this.git.init();
  return [...this.git.tree(this.git.heads().work).keys()];
 }
 subjectIndexes(files,kind){
  const base=rules.scopes[kind];
  return Object.fromEntries(files.filter(file=>file.startsWith(base+'/')&&file.endsWith(indexName)&&file.split('/').length===4)
   .map(file=>[file,this.git.read(file).text]));
 }
 scope(subject,files){
  const {kind,id}=subject;
  const name=this.entity(kind,id);
  if(kind!=='household'&&!name)throw Error('找不到 Wiki 所属实体');
  return rules.subjectRoot(kind,id,name,this.subjectIndexes(files,kind));
 }
 revision(){return this.git.initialized?this.git.heads().work:''}
 index(subject){
  if(!this.git.enabled())return {};
  const files=this.files();
  if(subject){const root=this.scope(subject,files);return {root,revision:this.revision(),...rules.search({command:'ls',path:root,query:''},files)}}
  if(!files.length)return {};
  const {files:entries,has_more}=rules.search({command:'ls',path:'',query:''},files);
  return {root:'/wiki',entries:entries.filter(name=>name!=='index.md').slice(0,12),has_more:has_more||entries.length>13};
 }
 check(argv,subject){
  this.assertEnabled();
  rules.parse(argv);
  if(argv[0]==='evidence'){
   const key=argv[1];
   const event=argv.length===2&&key?.startsWith('events/')&&key.length<=250?this.n.store.value(key):null;
   if(!event)throw Error('原始证据不可用');
   return rules.evidencePreview(event);
  }
  const files=this.files(),root=subject?this.scope(subject,files):'';
  if(argv[0]==='refs'){
   const ref=rules.token(argv[1],argv[2]);
   return {files:this.referenceFiles(files,ref).filter(name=>!root||name.startsWith(root+'/')).slice(0,80)};
  }
  const request=rules.readRequest(argv);
  if(root&&!request.path)request.path=root;
  if(root&&request.path!==root&&!request.path.startsWith(root+'/'))throw Error('只能查看当前详情对应的 Wiki');
  if(['ls','find'].includes(request.command))return {...rules.search(request,files),revision:this.revision()};
  const doc=files.includes(request.path)?this.git.read(request.path):{path:request.path,text:'',exists:false,clock:''};
  return rules.readResult(request,doc);
 }
 referenceFiles(files,ref){
  return this.git.referenceFiles(ref).filter(name=>files.includes(name));
 }
 noteEvidence(note,allowed){
  if(typeof note?.evidence!=='string'||!note.evidence.startsWith('events/')||note.evidence.length>250||
     allowed&&!allowed.includes(note.evidence))throw Error('证据需属于当前归档范围');
  const event=this.n.store.value(note.evidence);
  if(!event)throw Error('没有找到原始证据');
  const proof=rules.eventProof(event);
  const refs=note.references??[];
  if(!Array.isArray(refs)||refs.length>4)throw Error('每条记录最多四个实体引用');
  const links=refs.map(({kind,id})=>{
   const name=this.entity(kind,id);
   if(!name)throw Error('找不到引用实体');
   return rules.link(kind,id,name);
  });
  return {proof,links,subject:note.subject};
 }
 prepare(argv,{subject,allowed,staged}={}){
  this.assertEnabled();
  const args=rules.parse(argv),path=args[1];
  rules.validatePath(path);
  const payload=['note','summarize'].includes(args[0])?JSON.parse(args[3]):{};
  const notes=args[0]==='note'?[payload]:args[0]==='summarize'?payload.notes:[];
  if(!Array.isArray(notes)||notes.length>6)throw Error('小结最多使用六条短记录');
  const entries=notes.map(note=>this.noteEvidence(note,allowed));
  const scope=subject||payload.subject||{kind:'household'};
  const files=this.files();
  const root=this.scope(scope,files);
  if(!path.startsWith(root+'/'))throw Error('文件和 Wiki 所属实体不一致');
  const previous=staged?.get(path);
  const old=previous?{text:previous.text,clock:previous.expected_clock}:files.includes(path)?this.git.read(path):{text:'',clock:''};
  return {...rules.edit(args,old,entries.map(row=>row.proof),entries.map(row=>row.links),!!allowed),subject:scope};
 }
 commit(updates,change){
  this.assertEnabled();
  if(!updates.length&&!change)return {files:[]};
  if(updates.length>8)throw Error('每次最多维护八页 Wiki');
  const files=this.files(),subjects={};
  for(const kind of ['person','object'])for(const [file,text] of Object.entries(this.subjectIndexes(files,kind))){
   const ref=rules.references(text)[0];
   if(ref)subjects[file.slice(0,-indexName.length)]={...ref,name:this.entity(kind,ref.id)||ref.name};
  }
  for(const update of updates){
   rules.validatePath(update.path);rules.page(update.text);
   const root=this.scope(update.subject,files);
   if(!update.path.startsWith(root+'/'))throw Error('文件和 Wiki 所属实体不一致');
   if(update.subject.kind!=='household'){
    const {kind,id}=update.subject;
    if(subjects[root]&&subjects[root].id!==id)throw Error('同名实体需要可区分的目录名称');
    subjects[root]={kind,id,name:this.entity(kind,id)};
   }
  }
  if(change&&change.subject.kind!=='household'){
   const {kind,id}=change.subject;
   subjects[change.root]={kind,id,name:this.entity(kind,id)};
  }
  const removed=change?.removed??[];
  const names=[...new Set([...files,...updates.map(update=>update.path),...(change?.added?[change.added]:[])])].filter(path=>!removed.includes(path));
  return this.git.commitPages(updates,rules.indexUpdates(names,subjects),removed);
 }
 maintain(argv,subject){
  rules.parse(argv);
  if(['mkdir','remove'].includes(argv[0])){
   this.assertEnabled();
   const names=this.files(),target=subject??{kind:'household'},root=this.scope(target,names);
   return this.commit([],{...rules.structure(argv,root,names,this.revision()),root,subject:target});
  }
  if(argv[0]==='refresh-links'){
   this.assertEnabled();
   const [,kind,id]=argv,token=rules.token(kind,id),name=this.entity(kind,id),files=this.files();
   if(!name)throw Error('找不到引用实体');
   const root=subject?this.scope(subject,files):'';
   const updates=this.referenceFiles(files,token).filter(path=>!root||path.startsWith(root+'/')).flatMap(path=>{
    const doc=this.git.read(path),text=rules.updateRefs(doc.text,{[token]:name});
    return text===doc.text||doc.truncated?[]:[{path,text,expected_clock:doc.clock}];
   });
   return this.git.commitPages(updates,{});
  }
  return this.commit([this.prepare(argv,{subject})]);
 }
}
