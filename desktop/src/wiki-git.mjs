import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import rules from '../../app/src/main/assets/core/wiki-policy.js';

const work='refs/heads/mesh-work', main='refs/heads/household';
const oid=/^[a-f0-9]{40}$/, maxBundle=4*1024*1024;
export class WikiPageChanged extends Error {}
const identity={GIT_AUTHOR_NAME:'Xiaoyun Wiki',GIT_AUTHOR_EMAIL:'wiki@xiaoyun.local',GIT_COMMITTER_NAME:'Xiaoyun Wiki',GIT_COMMITTER_EMAIL:'wiki@xiaoyun.local'};
function validName(name){
 return typeof name==='string'&&name.endsWith('.md')&&Buffer.byteLength(name)<720&&name.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!s.startsWith('.')&&!/[\\:\x00-\x1f<>|"*?]/.test(s))&&!/^(raw|archive-input)\//.test(name);
}
export class WikiGit{
 constructor(node){this.n=node;this.root=path.join(node.root,'wiki-git');this.busy=false;this.conflicts=[];this.index=null;}
 enabled(){return this.n.store.value('config/wiki',{}).gitEnabled!==false}
 legacyEnabled(){return this.n.store.value('config/wiki',{}).gitEnabled===true}
 hasContent(){return existsSync(path.join(this.root,'.git'))||this.n.store.fileList('',false,{limit:1,legacy:true}).files.length>0}
 command(args,{input,allowFailure=false,fixed=false}={}){
  const time=fixed?{GIT_AUTHOR_DATE:'2000-01-01T00:00:00Z',GIT_COMMITTER_DATE:'2000-01-01T00:00:00Z'}:{};
  const env={...process.env,...identity,...time,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_TERMINAL_PROMPT:'0'};
  for(const k of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_CONFIG_COUNT','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES'])delete env[k];
  const result=spawnSync('git',['-c','core.autocrlf=false','-c','core.quotePath=false','-c','core.hooksPath=NUL','-C',this.root,...args],{env,input,maxBuffer:8*1024*1024,windowsHide:true,timeout:12000});
  if(result.status!==0&&!allowFailure)throw Error('Wiki Git '+args[0]+' 失败：'+String(result.stderr||result.error||'').slice(0,250));
  return result;
 }
 out(args,opts){return this.command(args,opts).stdout.toString('utf8').trim()}
 ref(name){if(/^refs\/[A-Za-z0-9_/-]+$/.test(name)){const file=path.join(this.root,'.git',name);if(existsSync(file)){const r=readFileSync(file,'utf8').trim();if(oid.test(r))return r}}const r=this.out(['rev-parse','--verify',name],{allowFailure:true});return oid.test(r)?r:''}
 init(){
  if(this.initialized)return;
  mkdirSync(this.root,{recursive:true});
  if(!existsSync(path.join(this.root,'.git')))this.command(['init','-b','mesh-work']);
  let base=this.ref(work);
  if(!base){
   const tree=this.out(['mktree'],{input:''});
   base=this.out(['commit-tree',tree,'-m','Xiaoyun Wiki root v1'],{fixed:true});
   this.command(['update-ref',work,base]);this.command(['update-ref',main,base]);
  }
  const marker=path.join(this.root,'.git','xiaoyun-migrated');
  if(!existsSync(marker)){
   const paths=this.n.store.fileList('',false,{limit:5000,legacy:true}).files;
   const staged=[];for(const name of paths.filter(validName)){
    const text=this.n.store.value('wiki/'+name);
    if(typeof text==='string'){this.writeWorking(name,text,false);staged.push(name)}
   }
   for(let i=0;i<staged.length;i+=40)this.command(['add','--',...staged.slice(i,i+40)]);
   this.commit('Import existing household Wiki',true);
   writeFileSync(marker,'1\n');
  }
  this.initialized=true;
 }
 writeWorking(name,text,stage=true){
  if(!validName(name))throw Error('无效的 Wiki 文档路径');
  const file=path.join(this.root,...name.split('/'));mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,text,'utf8');
  if(stage)this.command(['add','--',name]);
 }
 commit(message,fixed=false){
  const head=this.ref(work),tree=this.out(['write-tree']);
  if(this.out(['rev-parse',head+'^{tree}'])===tree)return head;
  this.tree(tree);
  const next=this.out(['commit-tree',tree,'-p',head,'-m',message],{fixed});
  this.command(['update-ref',work,next,head]);this.index=null;return next;
 }
 tree(commit){
  if(this.index?.commit===commit)return this.index.files;
  const buf=this.command(['ls-tree','-rz','--full-tree',commit]).stdout;
  const files=new Map();
  for(const line of buf.toString('utf8').split('\0')){
   const tab=line.indexOf('\t');if(tab<0)continue;
   const [mode,type,hash]=line.slice(0,tab).split(' '),name=line.slice(tab+1);
   if(mode!=='100644'||type!=='blob'||!validName(name))throw Error('Git 仓库包含非普通 Wiki 文档');
   files.set(name,hash);
  }
  this.index={commit,files};return files;
 }
 read(name){
  this.init();name=this.n.store.canonicalWikiPath(name);
  if(!validName(name))throw Error('无效的 Wiki 文档路径');
  const hash=this.tree(this.ref(work)).get(name);
  const raw=hash?this.command(['cat-file','blob',hash]).stdout.toString('utf8'):'';
  return {path:name,exists:!!hash,text:raw.slice(0,60000),clock:hash||'',truncated:raw.length>60000};
 }
 list(b={}){
  this.init();const prefix=b.prefix?this.n.store.canonicalWikiPath(b.prefix):'',limit=Math.min(5000,Math.max(1,Number(b.limit)||1000));
  const names=[...this.tree(this.ref(work)).keys()].filter(n=>n.startsWith(prefix)&&n>(b.after||'')).sort().slice(0,limit+1);
  return {files:names.slice(0,limit),has_more:names.length>limit,next_after:names.slice(0,limit).at(-1)||'',prefix};
 }
 write(b){
  this.init();const old=this.read(b.path);
  if(rules.managed(old.path))throw Error('请通过 Wiki 维护接口编辑补充资料');
  if(b.expected_clock!==undefined&&b.expected_clock!==old.clock)throw Error('资料已更新，不能覆盖新版本');
  if(typeof b.text!=='string'||b.text.length>60000)throw Error('Wiki 正文超过限制');
  if(!old.exists||old.text!==b.text){this.writeWorking(old.path,b.text);this.commit('Update '+old.path)}
  return {path:old.path,clock:this.tree(this.ref(work)).get(old.path),committed:true,local_commit:this.ref(work),queued_for_merge:this.ref(work)!==this.ref(main)};
 }
 commitPages(updates,indexes,removed=[]){
  this.init();
  const head=this.ref(work), current=this.tree(head), files=new Map(current);
  const pages=new Map();
  for(const update of updates){
   if(!validName(update.path))throw Error('无效的 Wiki 文档路径');
   const doc=this.read(update.path);
   if(doc.text===update.text)continue;
   if(doc.clock!==update.expected_clock||doc.truncated)throw new WikiPageChanged('页面已更新，请先重新查看：'+update.path);
   pages.set(update.path,update.text);
  }
  for(const [name,text] of Object.entries(indexes)){
   const doc=this.read(name);
   const merged=rules.mergeIndex(doc.text,text);
   if(!doc.truncated&&merged!==doc.text)pages.set(name,merged);
  }
  for(const name of removed)files.delete(name);
  if(pages.size||removed.length){
   for(const [name,text] of pages)files.set(name,this.out(['hash-object','-w','--stdin'],{input:text}));
   const tree=this.writeTree(files);
   const next=this.out(['commit-tree',tree,'-p',head,'-m','Maintain household Wiki']);
   this.checkout(next);
  }
  return {committed:true,local_commit:this.ref(work),files:updates.map(update=>update.path),removed};
 }
 referenceFiles(token){
  if(!this.hasContent())return [];
  this.init();
  const result=this.command(['grep','-z','-l','-F','-e','('+token+')',this.ref(work),'--'],{allowFailure:true});
  if(result.status!==0&&result.status!==1)throw Error('Wiki 引用查找失败');
  return result.stdout.toString('utf8').split('\0').filter(Boolean).map(line=>line.slice(line.indexOf(':')+1));
 }
 heads(){return {work:this.ref(work),main:this.ref(main)}}
 bundle(b){
  this.init();const heads=this.heads();
  if(heads.work===b.work&&heads.main===b.main)return {heads};
  const args=[work,main],known=[b.work,b.main].filter(x=>oid.test(x||'')&&this.ref(x)===x);
  const file=path.join(this.root,'.git','mesh-'+randomUUID()+'.bundle');
  try{
   let result=this.command(['bundle','create','--version=2',file,...args,...known.map(x=>'^'+x)],{allowFailure:true});
   if(result.status!==0)result=this.command(['bundle','create','--version=2',file,...args]);
   const bytes=readFileSync(file);if(bytes.length>maxBundle)throw Error('Wiki Git 同步包超过预算');
   return {heads,bundle:bytes.toString('base64')};
  }finally{if(existsSync(file))unlinkSync(file)}
 }
 peerRefs(id){
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw Error('终端 ID 无效');
  return {work:'refs/remotes/mesh/'+id+'/work',main:'refs/remotes/mesh/'+id+'/main'};
 }
 ingest(id,b){
  if(!b.bundle)return;
  const refs=this.peerRefs(id),bytes=Buffer.from(b.bundle,'base64');
  if(!bytes.length||bytes.length>maxBundle)throw Error('Wiki Git 同步包无效');
  const file=path.join(this.root,'.git','mesh-'+randomUUID()+'.bundle');
  try{
   writeFileSync(file,bytes);
   const listed=this.out(['bundle','list-heads',file]).split('\n');
   const mapped=[];
   for(const [name,from] of [['work',work],['main',main]]){
    if(listed.some(line=>line===b.heads?.[name]+' '+from))mapped.push('+'+from+':'+refs[name]);
   }
   if(!mapped.length)throw Error('Wiki Git 同步包缺少匹配引用');
   this.command(['fetch','--no-tags','--no-write-fetch-head',file,...mapped]);
  }finally{if(existsSync(file))unlinkSync(file)}
 }
 combine(left,right,id){
  if(!right||left===right||this.command(['merge-base','--is-ancestor',right,left],{allowFailure:true}).status===0)return left;
  if(this.command(['merge-base','--is-ancestor',left,right],{allowFailure:true}).status===0){this.tree(right);return right}
  const r=this.command(['merge-tree','--write-tree','--name-only',left,right],{allowFailure:true});
  const lines=r.stdout.toString('utf8').trim().split('\n');
  if(r.status===1){const {base,paths}=this.conflictPlan(left,right);this.conflicts.push({device:id,ours:left,theirs:right,base,paths});return left}
  if(r.status!==0||!oid.test(lines[0]))throw Error('Wiki Git 三方合并失败');
  return this.out(['commit-tree',lines[0],'-p',left,'-p',right,'-m','Merge household Wiki']);
 }
 checkout(next){
  if(this.ref(work)===next)return;
  this.tree(next);
  if(this.out(['status','--porcelain']))throw Error('Wiki 工作区有未提交的编辑');
  this.command(['reset','--hard',next]);this.index=null;
 }
 async tick(){
  if(!this.enabled()||!this.n.running||this.busy)return;
  const peers=this.n.mesh.live().filter(p=>p.resources?.wiki_git===1);
  if(!this.hasContent()&&!peers.some(p=>p.resources?.wiki_git_status?.work||p.resources?.wiki_git_status?.heads?.work))return;
  this.busy=true;
  try{
   this.init();
   await Promise.allSettled(peers.map(async p=>{
    const refs=this.peerRefs(p.id);
    const bundle=await this.n.mesh.resource(p.id,'wiki.git.bundle',{work:this.ref(refs.work),main:this.ref(refs.main)},6000);
    if(this.n.running)this.ingest(p.id,bundle);
   }));
   if(!this.n.running)return;
   this.conflicts=[];
   const leader=this.n.mesh.leader;
   if(leader!==this.n.id){
    if(peers.some(p=>p.id===leader)){
     const incoming=this.ref(this.peerRefs(leader).main),local=this.ref(main);
     if(incoming&&incoming!==local&&this.command(['merge-base','--is-ancestor',local,incoming],{allowFailure:true}).status===0){this.tree(incoming);this.command(['update-ref',main,incoming,local])}
     this.checkout(this.combine(this.ref(work),incoming,leader));
    }
    return;
   }
   if(!this.n.wikiWrites.ready())return;
   const other=peers.flatMap(p=>Object.values(this.peerRefs(p.id)).reverse().map(ref=>[p.id,this.ref(ref)])).filter(([,hash])=>hash);
   if(this.ref(main)===this.ref(work)&&!other.some(([,hash])=>this.command(['merge-base','--is-ancestor',hash,this.ref(main)],{allowFailure:true}).status!==0))return;
   await this.n.mesh.withLease('wiki-git-publish',async()=>{
    if(this.n.mesh.leader!==this.n.id||!this.n.wikiWrites.ready())return;
    let next=this.combine(this.ref(main),this.ref(work),this.n.id);
    for(const [id,head] of other)next=this.combine(next,head,id);
    this.tree(next);this.command(['update-ref',main,next]);
    this.checkout(this.combine(this.ref(work),next,this.n.id));
   });
  }finally{this.busy=false}
 }
 conflictPlan(ours,theirs){
  const base=this.out(['merge-base',ours,theirs]),previous=this.tree(base),left=this.tree(ours),right=this.tree(theirs),merged=new Map(),paths=[];
  for(const name of new Set([...previous.keys(),...left.keys(),...right.keys()])){
   const old=previous.get(name),a=left.get(name),b=right.get(name);
   const hash=a===b||b===old?a:a===old?b:undefined;
   if(a!==b&&a!==old&&b!==old)paths.push(name);
   else if(hash)merged.set(name,hash);
  }
  return {base,merged,paths:paths.sort()};
 }
 writeTree(files){
  const root=new Map();
  for(const [name,hash] of files){
   const parts=name.split('/'),file=parts.pop();let dir=root;
   for(const part of parts){if(!dir.has(part))dir.set(part,new Map());dir=dir.get(part);if(!(dir instanceof Map))throw Error('Wiki 路径同时是文件和目录')}
   if(dir.get(file) instanceof Map)throw Error('Wiki 路径同时是文件和目录');
   dir.set(file,hash);
  }
  const write=dir=>this.out(['mktree','-z'],{input:[...dir].map(([name,value])=>value instanceof Map?'040000 tree '+write(value)+'\t'+name+'\0':'100644 blob '+value+'\t'+name+'\0').join('')});
  return write(root);
 }
 async resolve(b){
  if(!this.n.running||this.n.mesh.leader!==this.n.id||!this.n.wikiWrites.ready())throw Error('请等待稳定的主设备');
  if(!oid.test(b.ours||'')||!oid.test(b.theirs||'')||!this.conflicts.some(x=>x.ours===b.ours&&x.theirs===b.theirs))throw Error('冲突状态已更新，请重新查询');
  if(!Array.isArray(b.pages)||b.pages.length>80)throw Error('提交的冲突页面无效');
  return this.n.mesh.withLease('wiki-git-publish',async()=>{
   if(this.n.mesh.leader!==this.n.id||!this.n.wikiWrites.ready()||this.ref(main)!==b.ours)throw Error('家庭主分支已变化，请重新查询冲突');
   const plan=this.conflictPlan(b.ours,b.theirs),resolutions=new Map(b.pages.map(p=>[p.path,p]));
   if(plan.paths.length!==b.pages.length||plan.paths.some(name=>!resolutions.has(name)))throw Error('请一次确认每个冲突页面的最终内容');
   for(const name of plan.paths){
    const page=resolutions.get(name);
    if(page.deleted===true)continue;
    if(typeof page.text!=='string'||page.text.length>60000)throw Error('冲突页面正文无效');
    plan.merged.set(name,this.out(['hash-object','-w','--stdin'],{input:page.text}));
   }
   const tree=this.writeTree(plan.merged),next=this.out(['commit-tree',tree,'-p',b.ours,'-p',b.theirs,'-m','Resolve household Wiki conflict']);
   this.tree(next);this.command(['update-ref',main,next,b.ours]);this.checkout(this.combine(this.ref(work),next,this.n.id));
   this.conflicts=this.conflicts.filter(x=>x.ours!==b.ours||x.theirs!==b.theirs);
   return {committed:true,main:next};
  });
 }
 inspect(argv){
  this.init();const [cmd,base]=argv;
  if(cmd==='show'&&argv.length===3){
   const name=argv[2];if(!oid.test(base)||!validName(name))throw Error('Git show 需要提交 ID 和 Wiki 文档路径');
   const hash=this.tree(base).get(name),text=hash?this.command(['cat-file','blob',hash]).stdout.toString('utf8'):'';
   return {exists:!!hash,text:text.slice(0,12000),truncated:text.length>12000};
  }
  if(cmd==='status'&&argv.length===1)return this.status();
  if(cmd==='log'&&argv.length===1)return {text:this.out(['log','--format=%h %s','-n','20',work])};
  if(cmd==='diff'&&argv.length<=2){
   if(base&&!oid.test(base))throw Error('Git diff 需要本地提交 ID');
   const from=base||this.ref(main);
   return {text:this.out(['diff','--no-ext-diff','--no-textconv',from,this.ref(work),'--']).slice(0,12000)};
  }
  throw Error('Git 命令支持 status、log、diff');
 }
 status(){return {enabled:this.enabled(),...(this.initialized?this.heads():{}),conflicts:this.conflicts};}
}
