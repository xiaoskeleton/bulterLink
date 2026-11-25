/* Interface language is local to the viewing terminal. Keep wire values and stored records intact. */
(function () {
 const storageKey='butlerlink.interface-language';
 const han=/\p{Script=Han}/u;
 const supported=value=>value==='zh-CN'||value==='en';
 function fromRegion(locale){
  try{
   const region=new Intl.Locale(locale).region;
   if(region)return region==='CN'?'zh-CN':'en';
  }catch{}
  return null;
 }
 function deviceLanguage(){
  const native=window.InterfaceLanguageHost;
  return fromRegion(native?native.locale():navigator.language);
 }
 function preference(){
  try{
   const saved=window.InterfaceLanguageHost?.get?.()||localStorage.getItem(storageKey);
   return supported(saved)?saved:null;
  }catch{return null}
 }
 const detected=deviceLanguage();
 let selected=preference();
 const catalog=window.interfaceEnglish||{};
 const originals=new WeakMap(), attributeSources=new WeakMap();
 const attributes=['aria-label','title','placeholder','alt'];
 const skip='[data-literal], [translate="no"], script, style, textarea, #subtitle, .camera-caption-live, .user-bubble, pre';
 const patterns=[
  [/^(\d+) 台输入设备$/, '$1 input devices'],
  [/^(\d+) 条待处理入网申请$/, '$1 pending join requests'],
  [/^等待家人同意 · 核对码 (.+)$/, 'Awaiting approval · Code $1'],
  [/^设备，(\d+) 条待处理入网申请$/, 'Devices, $1 pending join requests'],
  [/^已选用 (.+)$/, 'Selected $1'],
  [/^开始合成 · (.+)$/, 'Speech synthesis started · $1'],
  [/^核对码 (.+)$/, 'Verification code $1'],
  [/^第\s*(\d+)\s*页$/, 'Page $1']
 ];
 const language=()=>selected||detected||'en';
 function format(source){
  if(typeof source!=='string'||!han.test(source))return source;
  const trimmed=source.trim();
  if(Object.hasOwn(catalog,trimmed))return source.replace(trimmed,catalog[trimmed]);
  for(const [pattern,replacement] of patterns){
   if(pattern.test(trimmed))return source.replace(trimmed,trimmed.replace(pattern,replacement));
  }
  if(trimmed.includes(' · '))return source.split(' · ').map(format).join(' · ');
  if(trimmed.includes(' / '))return source.split(' / ').map(format).join(' / ');
  return source;
 }
 function translate(source){return language()==='en'?format(source):source}
 function updateText(node){
  const parent=node.parentElement;
  if(!parent||parent.closest(skip))return;
  const previous=originals.get(node), current=node.data;
  if(language()!=='en'&&!previous)return;
  const source=previous&&current===previous.display?previous.source:current;
  const display=translate(source);
  if(display!==current){
   if(parent.tagName==='OPTION'&&!parent.hasAttribute('value'))parent.value=parent.value;
   node.data=display;
  }
  if(display!==source)originals.set(node,{source,display});
  else originals.delete(node);
 }
 function updateAttribute(element,name){
  if(element.closest(skip))return;
  const current=element.getAttribute(name);
  let saved=attributeSources.get(element);
  if(current===null){saved?.delete(name);return}
  const previous=saved?.get(name);
  if(language()!=='en'&&!previous)return;
  const source=previous&&current===previous.display?previous.source:current;
  const display=translate(source);
  if(display!==current)element.setAttribute(name,display);
  if(display!==source){
   if(!saved){saved=new Map();attributeSources.set(element,saved)}
   saved.set(name,{source,display});
  }else saved?.delete(name);
 }
 function updateTree(root,restore=false){
  if(language()!=='en'&&!restore)return;
  if(root.nodeType===3){updateText(root);return}
  if(root.nodeType!==1||root.closest(skip))return;
  for(const name of attributes)updateAttribute(root,name);
  for(const child of root.childNodes)updateTree(child,restore);
 }
 function choose(value){
  if(!supported(value))return;
  selected=value;
  try{localStorage.setItem(storageKey,value)}catch{}
  window.InterfaceLanguageHost?.set?.(value);
  document.documentElement.lang=value;
  updateTree(document.body,true);
 }
 document.documentElement.lang=language();
 new MutationObserver(records=>{
  for(const record of records){
   if(record.type==='characterData')updateText(record.target);
   else if(record.type==='attributes')updateAttribute(record.target,record.attributeName);
   else for(const node of record.addedNodes)updateTree(node);
  }
 }).observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:attributes});
 window.interfaceLanguage={language,choose,translate,needsChoice:()=>!selected&&!detected};
})();
