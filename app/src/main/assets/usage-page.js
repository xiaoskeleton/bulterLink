const usageStages={
 comparison:'模型对比测试',task:'任务处理',fast:'快速处理（历史）',deep:'深度处理（历史）',archive:'资料归档',
 wiki_merge:'Wiki 合并',compression:'对话压缩',vision:'视频理解',tts:'语音合成',asr:'语音转写',search:'联网搜索',
 model:'文字模型（旧记录）',unknown:'未记录环节'
};
const usageDimensions=[['day','日期'],['model','模型'],['stage','处理环节'],['provider','终端']];
const usageFilters={from:'',to:'',model:'',stage:'',provider:''};
const usageStatsKeys=['calls','input','output','cached','total','measured'];
const usageNumber=n=>Number(n||0).toLocaleString(window.interfaceLanguage.language());
const usageCompact=n=>Intl.NumberFormat(window.interfaceLanguage.language(),{notation:'compact',maximumFractionDigits:1}).format(n||0);
let usageMetric='tokens',usageDimension='day';

function usageDay(delta=0){return new Date(Date.now()+8*3600000+delta*86400000).toISOString().slice(0,10)}
function usageSum(rows){
 const totals={calls:0,input:0,output:0,cached:0,total:0,measured:0,errors:0};
 for(const row of rows){
  for(const key of usageStatsKeys)totals[key]+=Number(row[key]||0);
  if(row.status==='error')totals.errors+=Number(row.calls||0);
 }
 return totals;
}
function usageGroups(rows,dimension,metric,from,to){
 const groups=new Map();
 for(const row of rows){
  const key=row[dimension]||'unknown';
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(row);
 }
 if(dimension==='day'){
  for(let day=Date.parse(from);day<=Date.parse(to);day+=86400000){
   const iso=new Date(day).toISOString().slice(0,10);
   if(!groups.has(iso))groups.set(iso,[]);
  }
 }
 return [...groups].map(([id,rows])=>({id,...usageSum(rows)})).sort(dimension==='day'?
  (a,b)=>a.id.localeCompare(b.id):(a,b)=>b[metric]-a[metric]||a.id.localeCompare(b.id));
}
function usageParts(row,metric){
 if(metric==='calls')return [['uncached',row.calls]];
 return [['uncached',Math.max(0,row.input-row.cached)],['cached',Math.min(row.input,row.cached)],['output',row.output],['unallocated',Math.max(0,row.total-row.input-row.output)]];
}
function usageSegments(row,metric,maximum){
 const bar=el('span',undefined,'usage-segments');
 const total=usageParts(row,metric).reduce((n,[,value])=>n+value,0);
 bar.style.setProperty('--usage-size',Math.min(100,100*total/maximum)+'%');
 for(const [part,value]of usageParts(row,metric))if(value){
  const segment=el('i',undefined,'usage-'+part);segment.style.flexGrow=value;bar.append(segment);
 }
 return bar;
}
function usageTooltip(label,row){
 return label+'\nToken '+usageNumber(row.total)+' · 输入 '+usageNumber(row.input)+' · 缓存 '+usageNumber(row.cached)+' · 输出 '+usageNumber(row.output)+'\n调用 '+usageNumber(row.calls)+' · 失败 '+usageNumber(row.errors);
}
function usageBars(groups,dimension,metric,label,choose){
 const key=metric==='calls'?'calls':'total';
 const max=Math.max(1,...groups.map(row=>Math.max(row[key],usageParts(row,metric).reduce((n,[,value])=>n+value,0))));
 const vertical=dimension==='day'&&groups.length<=21;
 const chart=el('div',undefined,vertical?'usage-trend':'usage-ranking');
 chart.setAttribute('role','group');chart.setAttribute('aria-label',vertical?'每日用量柱状图':'用量条形图');
 if(vertical)chart.style.setProperty('--usage-columns',groups.length);
 for(const row of groups){
  const name=label(row.id),bar=btn('',()=>choose(row.id),'usage-bar');
  const value=el('strong',vertical?usageCompact(row[key]):usageNumber(row[key]),'usage-bar-number');
  const track=el('span',undefined,'usage-track');
  track.append(usageSegments(row,metric,max));
  bar.append(el('span',vertical?row.id.slice(5).replace('-','/'):name,'usage-bar-label'),track,value);
  bar.title=usageTooltip(name,row);bar.setAttribute('aria-label',name+'，'+usageNumber(row[key])+(metric==='calls'?' 次调用':' Token'));
  chart.append(bar);
 }
 return chart;
}
async function usagePage(main,s){
 usageFilters.from||=usageDay(-1);
 usageFilters.to||=usageDay();
 const shell=el('section',undefined,'usage-workspace'),toolbar=el('div',undefined,'usage-toolbar');
 const period=el('div',undefined,'usage-periods'),filters=el('div',undefined,'usage-filters');
 const summary=el('div',undefined,'usage-summary'),chart=el('section',undefined,'usage-panel');
 const note=el('p','','usage-note muted');note.setAttribute('role','status');
 toolbar.append(period,filters);shell.append(toolbar,summary,chart,note);main.append(shell);
 const names=new Map((s.terminals||[]).map(t=>[t.id,t.name||t.id]));
 const label=(key,id)=>key==='provider'?(names.get(id)||s.data?.['terminal-labels/'+id]?.name||(id==='unknown'?'未记录终端':id)):
  key==='stage'?(usageStages[id]||id):key==='model'&&id==='unknown'?'未记录模型':id;
 let data,loading=false,lastRead=0,request=0;
 const presets=[['今天',0,0],['昨天',-1,-1],['近七天',-6,0]];
 const buttons=presets.map(([name,start,end])=>btn(name,()=>load(usageDay(start),usageDay(end)),'usage-tab'));
 const custom=btn('日期范围',()=>{
  const d=modal('统计日期'),start=field(d,'开始日期',usageFilters.from,'date'),end=field(d,'结束日期',usageFilters.to,'date');
  d.append(btn('应用',async()=>{await load(start.value,end.value);d.remove()},'primary'));
 },'usage-custom');
 const range=el('span','','usage-range muted');
 period.append(...buttons,custom,range);
 const selects={};
 for(const [key,text]of [['model','模型'],['stage','环节'],['provider','终端']]){
  const select=el('select');
  select.setAttribute('aria-label','筛选'+text);
  select.onchange=()=>{usageFilters[key]=select.value;paint()};
  selects[key]=select;filters.append(select);
 }
 const clear=btn('清除筛选',()=>{for(const key of Object.keys(selects)){usageFilters[key]='';selects[key].value=''}paint()},'usage-clear');
 filters.append(clear);
 const chartHead=el('div',undefined,'usage-panel-head'),dimensions=el('div',undefined,'usage-dimensions'),metrics=el('div',undefined,'usage-metrics');
 dimensions.setAttribute('role','group');dimensions.setAttribute('aria-label','图表分组');
 metrics.setAttribute('role','group');metrics.setAttribute('aria-label','用量指标');
 const dimensionButtons=usageDimensions.map(([id,text])=>btn(text,()=>{usageDimension=id;paint()},'usage-tab'));
 const metricButtons=[['tokens','Token'],['calls','调用']].map(([id,text])=>btn(text,()=>{usageMetric=id;paint()},'usage-tab'));
 dimensions.append(...dimensionButtons);metrics.append(...metricButtons);chartHead.append(dimensions,metrics);
 const graph=el('div',undefined,'usage-graph');
 chart.append(chartHead,graph);
 function syncFilters(rows){
  for(const [key,text]of [['model','全部模型'],['stage','全部环节'],['provider','全部终端']]){
   const select=selects[key],ids=[...new Set(rows.map(x=>x[key]).filter(Boolean))].sort((a,b)=>label(key,a).localeCompare(label(key,b),'zh-CN'));
   const signature=JSON.stringify(ids);
   if(select.dataset.options!==signature&&document.activeElement!==select){
    select.dataset.options=signature;
    select.replaceChildren();
    for(const [id,name]of [['',text],...ids.map(id=>[id,label(key,id)])]){
     const o=el('option',name);o.value=id;select.append(o);
    }
   }
   if(usageFilters[key]&&!ids.includes(usageFilters[key]))usageFilters[key]='';
   if(select.value!==usageFilters[key])select.value=usageFilters[key];
  }
 }
 function paint(){
  if(!data)return;
  const rows=data.rows||[],selected=rows.filter(row=>Object.keys(selects).every(key=>!usageFilters[key]||row[key]===usageFilters[key]));
  const total=usageSum(selected),metricsInfo=[
   ['总 Token',total.total,'输入 '+usageNumber(total.input)+' · 输出 '+usageNumber(total.output)],
   ['调用次数',total.calls,total.calls>total.measured?usageNumber(total.calls-total.measured)+' 次未记录 Token':''],
   ['失败次数',total.errors,total.calls&&total.errors?(total.errors/total.calls*100).toFixed(1)+'% 的调用':'']
  ];
  summary.replaceChildren(...metricsInfo.map(([title,value,hint])=>{
   const item=el('div',undefined,'usage-summary-item');item.append(el('span',title),el('strong',usageNumber(value)));
   if(hint)item.append(el('small',hint));return item;
  }));
  buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(usageFilters.from===usageDay(presets[i][1])&&usageFilters.to===usageDay(presets[i][2]))));
  range.textContent=usageFilters.from===usageFilters.to?usageFilters.from:usageFilters.from+' 至 '+usageFilters.to;
  clear.hidden=!Object.keys(selects).some(key=>usageFilters[key]);
  dimensionButtons.forEach((button,i)=>button.setAttribute('aria-pressed',String(usageDimension===usageDimensions[i][0])));
  metricButtons.forEach((button,i)=>button.setAttribute('aria-pressed',String(usageMetric===(i===0?'tokens':'calls'))));
  graph.replaceChildren();
  if(!selected.length)graph.append(el('p','这个范围内暂无调用记录。','usage-empty muted'));
  else{
   const key=usageMetric==='tokens'?'total':'calls',groups=usageGroups(selected,usageDimension,key,usageFilters.from,usageFilters.to);
   const choose=id=>{
    if(usageDimension==='day')return load(id,id);
    usageFilters[usageDimension]=id;selects[usageDimension].value=id;paint();
   };
   graph.append(usageBars(groups,usageDimension,usageMetric,id=>label(usageDimension,id),choose));
   if(usageMetric==='tokens'){
    const legend=el('div',undefined,'usage-legend');
    const parts=[['uncached',Math.max(0,total.input-total.cached),'未缓存输入'],['cached',Math.min(total.input,total.cached),'缓存输入'],['output',total.output,'输出']];
    if(total.total>total.input+total.output)parts.push(['unallocated',total.total-total.input-total.output,'未拆分']);
    for(const [key,value,title]of parts){
     const part=el('span');part.append(el('i',undefined,'usage-'+key),el('span',title),el('strong',usageNumber(value)));legend.append(part);
    }
    graph.append(legend);
   }
  }
  note.textContent=data.index_ready===false?'历史索引正在整理，数据会自动更新。':
   data.truncated?'结果已达统计上限，可缩小日期范围。':'北京时间 · 本机已同步的调用记录';
 }
 async function load(from,to,silent=false){
  if(!from||!to||from>to||Date.parse(to)-Date.parse(from)>92*86400000)throw Error('请选择有效日期，最多统计 93 天');
  const id=++request;
  loading=true;
  if(!silent)shell.setAttribute('aria-busy','true');
  try{
   const result=await api('usage.stats',{from,to});
   if(id!==request)return;
   usageFilters.from=from;usageFilters.to=to;lastRead=Date.now();
   if(!silent||JSON.stringify(result)!==JSON.stringify(data)){data=result;syncFilters(data.rows||[]);paint()}
  }finally{
   if(id===request){loading=false;lastRead=Date.now();shell.removeAttribute('aria-busy')}
  }
 }
 window.refreshUsageCharts=async()=>{
  if(!shell.isConnected||loading||Date.now()-lastRead<6000)return;
  await load(usageFilters.from,usageFilters.to,true);
 };
 await load(usageFilters.from,usageFilters.to);
}
