// Pure Wiki rules shared by the Git hosts. File I/O and entity lookup live in the hosts.
(function () {
  var maxPage = 4000, maxLines = 60, maxChildren = 24;
  var scopes = { person: '个体/人员', object: '个体/物品', household: '家庭' };
  var open = '<!-- butlermesh:children -->', close = '<!-- /butlermesh:children -->';
  var linkPattern = /\[([^\]\n]+)\]\(entity:(person|object|room|device)\/([^\s)]+)\)/g;
  function requireThat(ok, message) { if (!ok) throw Error(message); }
  function namePart(part) {
    return typeof part === 'string' && part.length > 0 && part.length <= 45 && part === part.trim() &&
      !/^[. _-]|[. ]$|[\\/:<>|"*?#%\[\]\x00-\x1f]/.test(part) &&
      !/^(?:\d+|[0-9a-f]{12,}|(?:id|uuid|random)[-_].+)$/i.test(part) &&
      !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part) &&
      !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(part);
  }
  function managed(path) {
    return typeof path === 'string' && (path.startsWith('家庭/') || /^个体\/(人员|物品)\//.test(path));
  }
  function validatePath(path) {
    requireThat(managed(path) && path.endsWith('.md') && path.length <= 200, 'Wiki 路径需位于 家庭/、个体/人员/ 或 个体/物品/');
    var parts = path.slice(0, -3).split('/');
    requireThat(parts.length <= 7 && parts.every(namePart) &&
      (!path.startsWith('个体/') || parts.length >= 4) && parts[parts.length - 1].toLowerCase() !== 'index',
      '文件和目录应使用有意义的名称；index.md 由系统维护');
  }
  function readable(path) {
    return typeof path === 'string' && path.length <= 240 &&
      (path === '' || path.split('/').every(function (part) {
        return !!part && !part.startsWith('.') && !/[\\:\x00-\x1f]/.test(part);
      }));
  }
  function page(text) {
    var trimmed=typeof text==='string'?text.trimEnd():'';
    requireThat(trimmed.trim() && trimmed.length <= maxPage &&
      trimmed.split('\n').length <= maxLines && !/data:(image|audio|video)\/|\x00/i.test(trimmed),
      'Wiki 每页最多 4000 字、60 行；请按主题或周期拆分，只保留短记录和证据链接');
    return trimmed+(trimmed.length<maxPage?'\n':'');
  }
  function token(kind, id) {
    requireThat(['person','object','room','device'].indexOf(kind) >= 0 && typeof id === 'string' &&
      id.length > 0 && id.length <= 240 && !/\s|[\x00-\x1f]/.test(id), '实体引用无效');
    return 'entity:' + kind + '/' + encodeURIComponent(id).replace(/'/g,'%27').replace(/\(/g,'%28').replace(/\)/g,'%29');
  }
  function label(name) { return String(name).replace(/[\[\]\n]/g, ' ').trim().slice(0, 100); }
  function link(kind, id, name) { return '[' + label(name) + '](' + token(kind, id) + ')'; }
  function subjectRoot(kind, id, name, indexes) {
    requireThat(Object.prototype.hasOwnProperty.call(scopes, kind), 'Wiki 范围无效');
    if (kind === 'household') return '家庭';
    var ref = token(kind, id);
    var same = Object.keys(indexes).find(function (path) { return indexes[path].split('\n').indexOf('归属：' + ref) >= 0; });
    if (same) return same.slice(0, -9);
    requireThat(typeof name === 'string' && name.trim(), '找不到 Wiki 所属实体');
    var piece = name.replace(/[\\/:<>|"*?#%\[\]\x00-\x1f]/g, '·').trim().slice(0, 45);
    requireThat(namePart(piece), '请给此实体设置有意义的名称');
    var root = scopes[kind] + '/' + piece;
    requireThat(!Object.prototype.hasOwnProperty.call(indexes, root + '/index.md'), '同名实体已有 Wiki，请为实体设置可区分的名称');
    return root;
  }
  function references(text) {
    var result = [];
    String(text).replace(linkPattern,function (_,name,kind,encoded) {
      try { result.push({kind:kind,id:decodeURIComponent(encoded),name:name}); } catch (_) {}
      return _;
    });
    return result;
  }
  function updateRefs(text, names) {
    return text.replace(linkPattern,function (match,oldName,kind,encoded) {
      var key = 'entity:' + kind + '/' + encoded;
      return Object.prototype.hasOwnProperty.call(names,key) ? '[' + label(names[key]) + '](' + key + ')' : match;
    });
  }
  function parse(argv) {
    requireThat(Array.isArray(argv) && argv.length > 0 && argv.length <= 5 &&
      argv.every(function (v) { return typeof v === 'string'; }) && argv.join('').length <= 14000, 'Wiki 命令参数无效');
    return argv;
  }
  function readRequest(argv) {
    var args = parse(argv), command = args[0], path = args[1] || '';
    if (['ls','find','cat','stat','grep'].indexOf(command) < 0) throw Error('检查命令支持 ls、find、cat、stat、grep、refs');
    path = command === 'grep' ? args[2] : path;
    path = String(path || '').replace(/^\/wiki(?:\/|$)/, '').replace(/\/$/, '');
    if (path === '.') path = '';
    requireThat(readable(path), '请使用 Wiki 内的相对路径');
    requireThat((command === 'ls' && args.length <= 2) || (command === 'find' && args.length <= 3) ||
      ((command === 'cat' || command === 'stat') && args.length === 2 && path.endsWith('.md')) ||
      (command === 'grep' && args.length === 3 && path.endsWith('.md') && args[1].length > 0 && args[1].length <= 100),
    'Wiki 检查参数无效');
    return {command:command,path:path,query:command==='grep'?args[1]:args[2]||''};
  }
  function search(request,names) {
    var prefix=request.path?request.path+'/':'', children=[];
    var matches=names.filter(function (name) {
      return (!prefix || name.startsWith(prefix)) && name.toLowerCase().includes(request.query.toLowerCase());
    }).sort();
    if(request.command==='ls'){
      matches.forEach(function (name) {
        var relative=name.slice(prefix.length), first=relative.split('/')[0];
        var child=prefix+first+(relative.includes('/')?'/':'');
        if(children.indexOf(child)<0)children.push(child);
      });
    }else children=matches;
    return {files:children.slice(0,80),has_more:children.length>80};
  }
  function readResult(request,doc) {
    if(request.command==='stat')return {path:request.path,exists:doc.exists,clock:doc.clock,lines:doc.text?doc.text.split('\n').length:0};
    if(request.command==='grep'){
      var matches=[];
      doc.text.split('\n').forEach(function (text,i) {
        if(matches.length<24&&text.includes(request.query))matches.push({line:i+1,text:text.slice(0,260)});
      });
      return {path:request.path,clock:doc.clock,matches:matches};
    }
    return {path:doc.path,exists:doc.exists,clock:doc.clock,text:doc.text.slice(0,maxPage),
      truncated:!!doc.truncated||doc.text.length>maxPage};
  }
  function evidencePreview(event) {
    var analysis=event.analysis||{};
    return {at:event.at||event.timestamp,kind:event.kind,camera:event.camera||event.source_device_id,
      text:String(event.text||event.caption||analysis.caption||event.error||'').slice(0,500)};
  }
  function eventProof(event) {
    var analysis=event.analysis||{}, motion=event.motion||{};
    var coverage=[];
    if(event.coverage_gap==='out_of_frame'||event.visibility==='left_view'||motion.state==='left_view')coverage.push('out_of_frame');
    if(event.coverage_gap==='occluded'||event.visibility==='occluded'||analysis.lens_obstruction&&analysis.lens_obstruction.coverage>=.5)
      coverage.push('occluded');
    var captureError=['video_error','ios_video_error'].includes(event.kind)&&
      /采集中断|监控中断|摄像头断开|camera (disconnected|offline)|capture interrupted/i.test(String(event.error||''));
    if(event.coverage_gap==='interrupted'||captureError||['camera_disconnected','capture_interrupted'].includes(event.kind))
      coverage.push('interrupted');
    return {at:event.at||event.timestamp,
      visual:['video_observation','life_activity','object_interaction','camera_inventory'].includes(event.kind)&&
        !analysis.invalid_frame&&!(analysis.lens_obstruction&&analysis.lens_obstruction.coverage>=.5),
      resident_text:event.kind==='transcript'&&event.speaker&&event.speaker.member_id&&!event.overlap?event.text:undefined,coverage:coverage};
  }
  function factLine(note, proof, links) {
    var states = { observed:'已观察', reported:'住户明确报告', confirmed_absent:'住户明确确认未发生', unobserved:'未观察到，发生情况未知' };
    var reasons = { out_of_frame:'出画面', occluded:'被遮挡', interrupted:'监控中断', unknown:'覆盖情况无法确定' };
    requireThat(note && Object.prototype.hasOwnProperty.call(states,note.status) && proof &&
      typeof proof.at==='string' && /^\d{4}-\d{2}-\d{2}T/.test(proof.at), '记录需要可核实的来源、时间及观察状态');
    var report = note.status==='reported'||note.status==='confirmed_absent';
    if(report)requireThat(typeof note.quote==='string'&&note.quote.trim().length>=2&&note.quote.length<=160&&
      typeof proof.resident_text==='string'&&proof.resident_text.includes(note.quote), '住户报告和明确未发生必须附可在原文核对的住户原话');
    if(note.status==='confirmed_absent'){
      var doubtful=/没看到|没拍到|没观测到|未看到|未拍到|未观察到|没有记录|没有不|不确定|可能|好像|应该|没说|没听|猜|估计|似乎|推测|觉得|推断|not sure|didn't see|maybe/i;
      var explicit=proof.resident_text.split(/[，。！？；,;.!?\n]/).some(function(clause){
        return clause.includes(note.quote)&&!doubtful.test(clause);
      });
      requireThat(explicit&&/没有|没|未|跳过|did not|didn't|was not|wasn't/i.test(note.quote),
        '原话没有明确确认未发生；画面缺失或表述不确定时使用 unobserved');
    }
    if(note.status==='observed')requireThat(proof.visual===true, '已观察需要直接的观察记录；住户陈述使用 reported');
    if(note.status==='unobserved')requireThat(Object.prototype.hasOwnProperty.call(reasons,note.reason), '未观察到需要说明证据缺口');
    var reason=proof.coverage.includes(note.reason)?note.reason:'unknown';
    var fact = label(note.status==='unobserved'?'':report?note.quote:note.fact||'');
    requireThat((note.status==='unobserved'||fact)&&(!note.fact||String(note.fact).length<=120), '每条仅写简短事实');
    return '- '+proof.at+' · '+states[note.status]+(note.status==='unobserved'?'（'+reasons[reason]+'）':'')+
      (fact?' · '+fact:'')+(links.length?' · '+links.join('、'):'')+' · [证据](event:'+encodeURIComponent(note.evidence)+')';
  }
  function edit(argv,old,proof,links,archive) {
    var args=parse(argv),command=args[0],path=args[1];
    validatePath(path);
    requireThat(!archive||command==='note'||command==='summarize', '归档写入只接受带来源的事实记录');
    var expected=args[2],text=old.text||'';
    requireThat(expected===old.clock,'页面已更新，请先重新查看');
    if(command==='write'&&args.length===4)text=args[3];
    else if((command==='note'||command==='summarize')&&args.length===4){
      var payload=JSON.parse(args[3]), notes=command==='note'?[payload]:payload.notes;
      requireThat(Array.isArray(notes)&&notes.length>0&&notes.length<=6,'小结需提供一至六条有来源的短记录');
      var next=notes.map(function(note,i){return factLine(note,proof[i],links[i]);}).filter(function(line,i,all){
        return all.indexOf(line)===i&&!text.split('\n').includes(line);
      });
      var heading=command==='summarize'?label(payload.heading||''):'';
      requireThat(command!=='summarize'||heading.length>0&&heading.length<=60,'小结需要简短标题');
      if(next.length)text=(text?text.trimEnd():'# '+path.split('/').pop().slice(0,-3))+'\n\n'+
        (heading?'## '+heading+'\n':'')+next.join('\n');
    }else throw Error('维护命令支持 write、note 或 summarize');
    return {path:path,expected_clock:expected,text:page(text)};
  }
  function structure(argv, root, names, revision) {
    var args=parse(argv), command=args[0], target=args[1]||'';
    requireThat(args.length===3 && args[2]===revision,'Wiki 目录已更新，请重新打开后再操作');
    requireThat(target.startsWith(root+'/'),'只能维护当前 Wiki 下的文件和目录');
    var folder=target.endsWith('/'), dir=folder?target.slice(0,-1):target;
    if (command==='mkdir'||folder) validatePath(dir+'/目录说明.md');
    else validatePath(target);
    if (command==='mkdir') {
      requireThat(!folder&&!names.some(function(path){return path.startsWith(dir+'/');}),'目录已存在');
      return {added:dir+'/index.md',removed:[]};
    }
    requireThat(command==='remove','目录维护命令无效');
    var removed=names.filter(function(path){return folder?path.startsWith(target):path===target;});
    requireThat(removed.length>0,'文件或目录已经不存在');
    return {removed:removed};
  }
  function indexUpdates(names, subjects) {
    var documents=names.filter(function (path) { return managed(path) || path==='家庭/index.md' || /^个体(?:\/(人员|物品))?\/index\.md$/.test(path); });
    var children=Object.create(null), result={};
    documents.sort().forEach(function(path){
      var parts=path.split('/');
      if(parts[parts.length-1]==='index.md'){
        parts.pop();
        var key=parts.join('/');
        if(!children[key])children[key]=[];
      }
      for(var i=0;i<parts.length;i++){
        var dir=parts.slice(0,i).join('/'), item=parts[i]+(i<parts.length-1||path.endsWith('/index.md')?'/index.md':'');
        if(!children[dir])children[dir]=[];
        var folded=item.toLowerCase();
        requireThat(!children[dir].some(function(old){return old!==item&&old.toLowerCase()===folded;}),
          '目录或文件名不能仅用大小写区分');
        if(children[dir].indexOf(item)<0)children[dir].push(item);
      }
    });
    Object.keys(children).forEach(function(dir){
      var items=children[dir], root=dir?dir+'/':'';
      requireThat(items.length<=maxChildren,'目录 '+(dir||'/wiki')+' 超过 24 个子项，请按主题或周期分层');
      var subject=subjects[dir], title=dir?dir.split('/').pop():'家庭 Wiki';
      var intro=dir==='家庭'?'整个家庭的补充记录。':dir==='个体'?'按人员和物品查看补充记录。':'以下索引列出本目录的资料。';
      var identity=subject?'\n\n归属：'+token(subject.kind,subject.id)+'\n'+link(subject.kind,subject.id,subject.name):'';
      result[root+'index.md']='# '+title+'\n\n'+intro+identity+'\n\n'+open+'\n'+items.map(function(item){
        return '- ['+item.replace(/\/index\.md$|\.md$/,'')+']('+item.split('/').map(encodeURIComponent).join('/')+')';
      }).join('\n')+'\n'+close+'\n';
    });
    return result;
  }
  function mergeIndex(old, generated) {
    if (!old || old.includes(open)) return generated;
    return old.trimEnd() + '\n\n' + generated.slice(generated.indexOf(open));
  }
  var rules={scopes:scopes,managed:managed,validatePath:validatePath,subjectRoot:subjectRoot,page:page,token:token,
    parse:parse,readRequest:readRequest,search:search,readResult:readResult,edit:edit,eventProof:eventProof,evidencePreview:evidencePreview,indexUpdates:indexUpdates,structure:structure,mergeIndex:mergeIndex,link:link,references:references,updateRefs:updateRefs,open:open,close:close};
  if(typeof module==='object'&&module.exports) module.exports=rules;
  else globalThis.WikiPolicy=rules;
}());
