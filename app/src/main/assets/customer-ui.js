function compactIntro(text){return String(text||'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/[#*]/g,'').split('\n').map(x=>x.trim()).filter(Boolean).slice(0,2).join(' · ').slice(0,95)}
async function customerOverview(main,s,devices){return terminalHome(main,s,devices)}

function conversationTurn(name,at,question,answer){
 const article=el('article',undefined,'conversation-turn'),meta=el('div',undefined,'record-conversation-meta');
 const badge=el('i');badge.innerHTML=terminalIcon('person');meta.append(badge,el('strong',name||'未知用户'),el('time',recordTimestamp(at)));
 const reply=el('p',answer,'assistant-bubble');article.append(meta,el('p',question,'user-bubble'),reply);return {article,reply};
}
function recordTimestamp(at){const date=new Date(at);return Number.isFinite(+date)?date.toLocaleString(window.interfaceLanguage.language(),{hour12:false,timeZone:'Asia/Shanghai'}):'时间未知'}
const textConversationTurns=new Map();
let textConversationMember='',textConversationDraft='';

function conversationReply(turn){
 const answer=[...(turn.receipts||[])].reverse().find(call=>call.tool==='speak'&&call.arguments?.kind!=='progress'&&!call.receipt?.error&&typeof call.arguments?.text==='string'&&call.arguments.text.trim());
 return turn.reply?.trim()||answer?.arguments.text||'';
}
function conversationStatus(turn){
 return turn.pending?(turn.progress?'处理中 · '+turn.progress:'处理中'):turn.error||conversationReply(turn)||(turn.ignored?'本轮已结束':'本轮尚无最终回复');
}
function appendConversationDetail(article,turn){
 const detail=el('details');
 detail.append(el('summary','查看处理过程'+(turn.elapsed_ms?' · '+(turn.elapsed_ms/1000).toFixed(1)+' 秒':'')),
  el('pre',JSON.stringify({timing:{elapsed_ms:turn.elapsed_ms,queued_ms:turn.queued_ms},receipts:turn.receipts},null,2)));
 article.append(detail);
}
function appendLocalConversation(list,turn){
 const {article,reply}=conversationTurn(turn.name,turn.at,turn.text,conversationStatus(turn));
 article.dataset.textRequestId=turn.id;
 reply.setAttribute('role','status');
 if(!turn.pending&&!turn.error)appendConversationDetail(article,turn);
 list.append(article);
}
function updateTextConversationProgress(event){
 const turn=textConversationTurns.get(event.request_id);
 if(!turn?.pending||!event.text)return;
 turn.progress=event.text;
 const article=document.querySelector('main .conversation-turn[data-text-request-id="'+turn.id+'"]');
 if(article)article.querySelector('.assistant-bubble').textContent=conversationStatus(turn);
}
function savedConversations(s,list){
 const turns=Object.entries(s.data).filter(([k,v])=>k.startsWith('dialogue/')&&v.mode!=='archive').slice(0,15).reverse();
 for(const [,turn] of turns){
  if(turn.text_request_id)textConversationTurns.delete(turn.text_request_id);
  const {article}=conversationTurn(turn.speaker?.name,turn.at,turn.user,conversationStatus(turn));
  appendConversationDetail(article,turn);list.append(article);
 }
 for(const turn of textConversationTurns.values())appendLocalConversation(list,turn);
}
function conversationPage(main,s){
 const shell=el('section',undefined,'records-workspace records-conversation'),list=el('div',undefined,'record-conversation-list'),composer=el('div',undefined,'conversation-composer'),input=el('textarea'),identity=el('select');
 list.dataset.scrollKey='conversation-messages';
 savedConversations(s,list);
 if(textConversationTurns.size)requestAnimationFrame(()=>{if(list.isConnected&&!list.scrollTop)list.scrollTop=list.scrollHeight});
 const unknown=el('option','未选择身份');unknown.value='';identity.append(unknown);
 const people=Object.entries(s.data||{}).filter(([key,p])=>/^people\/[^/]+\/profile$/.test(key)&&p?.kind!=='pet'&&p?.name&&!['observed','merged','removed'].includes(p.status));
 for(const [key,person] of people){
  const option=el('option',person.name);option.value=person.id||key.split('/')[1];identity.append(option);
 }
 identity.value=textConversationMember;
 if(identity.selectedIndex<0){textConversationMember='';identity.value=''}
 identity.onchange=()=>{textConversationMember=identity.value};
 identity.setAttribute('aria-label','发言身份');
 const identityField=el('label',undefined,'conversation-identity');
 identityField.append(el('span','发言身份'),identity);
 input.placeholder='和'+assistantName()+'说点什么…';input.setAttribute('aria-label','对话内容');
 input.setAttribute('enterkeyhint','send');
 input.value=textConversationDraft;
 input.oninput=()=>{textConversationDraft=input.value};
 let composing=false;
 input.addEventListener('compositionstart',()=>{composing=true});
 input.addEventListener('compositionend',()=>{composing=false});
 input.addEventListener('keydown',event=>{
  if(event.key!=='Enter'||event.shiftKey||event.isComposing||composing||event.keyCode===229)return;
  event.preventDefault();
  if(!event.repeat)send.click();
 });
 const send=el('button','发送','primary');send.type='button';
 send.onclick=async()=>{
  const text=input.value.trim();if(!text)return;
  const member_id=identity.value,name=identity.selectedOptions[0]?.textContent;
  input.value='';textConversationDraft='';
  const id=crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  const turn={id,name,at:Date.now(),text,pending:true};
  textConversationTurns.set(id,turn);
  list.querySelector('.record-empty')?.remove();appendLocalConversation(list,turn);list.scrollTop=list.scrollHeight;
  try{
   const result=await api('agent',{text,member_id,text_request_id:id});
   Object.assign(turn,{reply:result.reply,ignored:result.ignored,receipts:result.receipts,
    elapsed_ms:result.elapsed_ms,queued_ms:result.queued_ms});
  }catch(error){
   turn.error=error.message;
   if(member_id&&textConversationMember===member_id&&error.message==='所选成员已不存在或不能作为发言身份'){
    const selection=document.querySelector('main .conversation-identity select');
    if(selection?.value===member_id)selection.value='';
    textConversationMember='';scheduleRefresh();
   }
  }finally{
   turn.pending=false;
   const article=document.querySelector('main .conversation-turn[data-text-request-id="'+id+'"]');
   if(article){
    article.querySelector('.assistant-bubble').textContent=conversationStatus(turn);
    if(!turn.error)appendConversationDetail(article,turn);
   }
   const finished=[...textConversationTurns.values()].filter(item=>!item.pending);
   for(const old of finished.slice(0,Math.max(0,finished.length-15)))textConversationTurns.delete(old.id);
  }
 };
 composer.append(identityField,input,send);
 if(!list.childElementCount)list.append(el('p','暂无对话记录','record-empty'));
 shell.append(list,composer);main.append(shell);
}
