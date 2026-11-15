export async function wikiShell(argv, route, staged) {
 if(!Array.isArray(argv)||argv.length<1||argv.length>5||argv.some(v=>typeof v!=='string')||argv.join('').length>12000)throw Error('Wiki 命令需要有效的 argv');
 const [command,a,b,c,d]=argv;
 if(command==='git'&&a==='resolve'&&argv.length===3&&staged)return route('wiki.git.resolve',JSON.parse(b));
 if(command==='git')return route('wiki.git.command',{argv:argv.slice(1)});
 const path=value=>{
  const name=String(value||'').replace(/^\/wiki\//,'').replace(/\/$/,'');
  if(!name||name.startsWith('/')||name.includes('\\')||name.includes(':')||name.split('/').some(x=>!x||x==='.'||x==='..'))throw Error('请使用 Wiki 内的相对路径');
  return name;
 };
 const read=name=>route('file.read',{path:path(name)});
 if(command==='pwd'&&argv.length===1)return {cwd:'/wiki'};
 if(command==='find'&&argv.length>=2&&argv.length<=3){
  const list=await route('file.list',{prefix:a==='/wiki'||a==='.'?'':path(a),limit:100});
  return {...list,files:(list.files||[]).filter(name=>String(name).includes(b||''))};
 }
 if(['head','tail','wc','stat','test'].includes(command)&&argv.length>=2&&argv.length<=3){
  const doc=await read(command==='test'&&a==='-e'?b:a),text=doc.text||'',lines=text?text.replace(/\n$/,'').split('\n'):[];
  const count=Math.max(1,Math.min(60,Number(b)||10));
  if(command==='test')return {exists:!!doc.exists};
  if(command==='stat'||command==='wc')return {path:doc.path,exists:doc.exists,clock:doc.clock,lines:lines.length,bytes:Buffer.byteLength(text)};
  return {path:doc.path,clock:doc.clock,text:(command==='head'?lines.slice(0,count):lines.slice(-count)).join('\n').slice(0,12000),truncated:lines.length>count};
 }
 if(command==='diff'&&argv.length===3){
  const [x,y]=await Promise.all([read(a),read(b)]),before=(x.text||'').split('\n'),after=(y.text||'').split('\n');
  let start=0,end=0;
  while(start<before.length&&start<after.length&&before[start]===after[start])start++;
  while(end<before.length-start&&end<after.length-start&&before[before.length-1-end]===after[after.length-1-end])end++;
  return {same:x.text===y.text,line:start+1,before:before.slice(start,before.length-end).slice(0,30).map(s=>s.slice(0,300)),after:after.slice(start,after.length-end).slice(0,30).map(s=>s.slice(0,300)),versions:[x.clock,y.clock]};
 }
 if(command==='ls'&&argv.length<=2)return route('file.list',{prefix:!a||a==='/wiki'||a==='/wiki/'?'':path(a),limit:100});
 if(command==='cat'&&argv.length===2){
  const result=await route('file.read',{path:path(a)}),text=result.text||'';
  return {...result,text:text.slice(0,12000),truncated:text.length>12000};
 }
 if(command==='grep'&&argv.length===3&&a&&a.length<=200){
  const result=await route('file.read',{path:path(b)});
  return {path:result.path,clock:result.clock,matches:(result.text||'').split('\n').map((line,i)=>[i+1,line]).filter(([,line])=>line.includes(a)).slice(0,30).map(([line,text])=>({line,text:text.slice(0,300)}))};
 }
 if(!staged)throw Error('当前工具仅可读取 Wiki');
 const target=path(command==='cp'?b:a);
 if(staged.size>=8&&!staged.has(target))throw Error('单批最多维护八份 Wiki 页面');
 let update;
 if(command==='cp'&&argv.length===3){const source=await read(a);if(!source.exists)throw Error('来源页面不存在');update={path:target,expected_clock:'',text:source.text}}
 else if(command==='create'&&argv.length===3)update={path:target,expected_clock:'',text:b};
 else if(command==='append'&&argv.length===4&&c.trim())update={path:target,expected_clock:b,append:c};
 else if(command==='replace'&&argv.length===5&&c&&c!==d)update={path:target,expected_clock:b,replacements:[{before:c,after:d}]};
 else throw Error('请核对 Wiki 命令和 argv');
 const previous=staged.get(target);
 if(previous&&JSON.stringify(previous)!==JSON.stringify(update))throw Error('该页面已有待提交动作，请在 finish_archive 中核对后统一提交');
 staged.set(target,update);
 return {staged:true,path:target,command,instruction:'完成时调用 finish_archive(no_changes=false)，程序统一提交'};
}
