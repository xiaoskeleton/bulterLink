import {digest} from './crypto.mjs';
const dayMs=86400000;
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(id);
const localTime=at=>new Date(at+8*3600000);
const day=at=>localTime(at).toISOString().slice(0,10);
const midnight=date=>new Date(date+'T00:00:00+08:00').toISOString();
const arrivalResponses=new Map([['这条路线是常走的','confirmed'],['这条路线只是偶尔','denied']]);
const responses=new Map([['是','confirmed'],['是的','confirmed'],['对','confirmed'],['对的','confirmed'],['没错','confirmed'],['不是','denied'],['不对','denied'],['只是偶尔','denied'],['偶尔','denied']]);

export class RoutineCare{
 constructor(node,clock=Date.now){this.n=node;this.clock=clock}
 level(id){return this.n.store.value('people/'+id+'/care')?.level||'necessary'}
 profile(id){const p=validId(id)?this.n.store.value('people/'+id+'/profile'):null;return ['observed','merged','removed'].includes(p?.status)?null:p}
 observe(current,previous){
  const id=current.member_id,at=current.observed_ms,profile=this.profile(id);
  if(profile?.kind!=='person'||profile.name!==current.name||!previous.room_id||!current.room_id||at>this.clock()+60000||this.clock()-at>dayMs)return;
  const bucket=Math.floor(localTime(at).getUTCHours()/3),today=day(at);
  const key='life/routines/'+id+'/'+digest(previous.room_id+':'+bucket).slice(0,20);
  const cutoff=day(at-20*dayMs);
  const history=(this.n.store.value(key)?.days||[]).filter(x=>x.day>=cutoff&&x.day<=day(this.clock()+60000)).slice(-126);
  const todayRows=history.filter(x=>x.day===today);
  if(todayRows.length>=6||todayRows.some(x=>x.room_id===current.room_id))return;
  const priorByDayRoom=new Map(history.filter(x=>x.day<today).map(x=>[x.day+':'+x.room_id,x]));
  const synced=this.n.store.eventDb?.journeyHistory(id,midnight(cutoff),midnight(today))||[];
  for(const row of synced){
   const seenAt=Date.parse(row.at);
   if(!Number.isFinite(seenAt)||row.previous_room_id!==previous.room_id||!row.room_id||Math.floor(localTime(seenAt).getUTCHours()/3)!==bucket)continue;
   if(!row.evidence?.event_key||!row.first_evidence?.event_key)continue;
   const date=day(seenAt),key=date+':'+row.room_id;
   if(!priorByDayRoom.has(key))priorByDayRoom.set(key,{day:date,room_id:row.room_id,evidence:row.evidence,start_evidence:row.first_evidence});
  }
  const prior=[...priorByDayRoom.values()].sort((a,b)=>a.day.localeCompare(b.day));
  const distinctDays=new Set(prior.map(x=>x.day)).size;
  const counts=new Map();
  for(const x of prior){
   if(!counts.has(x.room_id))counts.set(x.room_id,new Set());
   counts.get(x.room_id).add(x.day);
  }
  const usual=[...counts].sort((a,b)=>b[1].size-a[1].size)[0];
  const other=prior.filter(x=>x.room_id===current.room_id&&x.day>=day(at-7*dayMs)).at(-1);
  this.n.store.put(key,{days:[...history,{day:today,room_id:current.room_id,evidence:current.evidence,start_evidence:previous.evidence}].slice(-126)});
  if(this.level(id)==='necessary'||!usual||usual[0]===current.room_id||usual[1].size<5||usual[1].size/distinctDays<.75||!other||counts.get(current.room_id).size/distinctDays>=.75)return;
  const pattern=digest(previous.room_id+':'+bucket+':'+current.room_id).slice(0,20);
  const feedback=this.n.store.value('life/care-feedback/'+id+'/'+pattern);
  if(feedback?.at&&this.clock()-feedback.at<30*dayMs)return;
  const pendingKey='life/care-question/'+id;
  const old=this.n.store.value(pendingKey);
  const now=this.clock();
  const cadence=(this.level(id)==='frequent'?1:3)*dayMs;
  if(old&&((old.status==='pending'&&old.expires_ms>now)||now-(old.asked_ms||old.created_ms)<cadence))return;
  if(!previous.room||!current.room)return;
  const text='最近有两天，我先在'+previous.room+'见到你，后来又在'+current.room+'见到你。你最近常这样走吗？';
  this.n.store.put(pendingKey,{id:digest(id+':'+key+':'+today+':'+current.room_id).slice(0,24),member_id:id,pattern,text,status:'pending',created_ms:now,expires_ms:now+3*dayMs,
   evidence:current.evidence,previous_evidence:other.evidence,route_start_evidence:previous.evidence,previous_route_start_evidence:other.start_evidence,from_room:previous.room,to_room:current.room});
 }
 pending(id){
  if(this.profile(id)?.kind!=='person'||this.level(id)==='necessary')return null;
  const row=this.n.store.value('life/care-question/'+id);
  return row?.status==='pending'&&row.expires_ms>this.clock()?row:null;
 }
 async claim(id,channel,session=''){
  const candidate=this.pending(id);
  if(!candidate)return null;
  const write=()=>{
   const row=this.pending(id);
   if(!row||row.id!==candidate.id)return null;
   const taken={...row,status:'asked',asked_ms:this.clock(),channel,session};
   this.n.store.put('life/care-question/'+id,taken);
   return taken;
  };
  if(!this.n.mesh?.joined)return write();
  if(this.n.mesh.live().length+1<Math.floor(this.n.mesh.members.size/2)+1)return null;
  let claimed=null;
  const receipt=await this.n.mesh.execute('care-question:'+candidate.id,{kind:'routine_care',question_id:candidate.id},()=>{
   claimed=write();
   return {claimed:!!claimed};
  });
  return receipt.deduplicated?null:claimed;
 }
 currentSpeaker(speaker){
  if(!Array.isArray(speaker?.utterances))return speaker;
  if(speaker.utterances.length!==1)return null;
  const utterance=speaker.utterances[0];
  if(utterance.overlap||utterance.speaker?.identity_basis?.includes('非重新确认身份'))return null;
  return utterance.speaker;
 }
 async speak(speaker,input,session='',arrival=false){
  speaker=this.currentSpeaker(speaker);
  const id=speaker?.member_id,profile=this.profile(id);
  if(profile?.kind!=='person'||speaker.name!==profile.name||speaker.utterances?.length>1||!this.pending(id))return null;
  if(!arrival&&!session)return null;
  const row=await this.claim(id,arrival?'arrival':'conversation',session);
  if(!row)return null;
  try{
   const job=await this.n.speech({text:(arrival?'欢迎回来。':'对了，')+row.text+(arrival?'想确认时，叫我一声，说这条路线是常走的，或者这条路线只是偶尔。':''),_conversation:session||undefined,_input_device:input,_reason:'根据同一成员在不同日期的机位观察，向本人确认路线变化',_task:{type:'care_question',id:row.id}});
   if(!job?.job_id)throw Error('关怀播报未入队');
   return job;
  }catch(error){
   const latest=this.n.store.value('life/care-question/'+id);
   if(latest?.id===row.id&&latest.status==='asked')this.n.store.put('life/care-question/'+id,{...row,status:'delivery_failed',session:''});
   throw error;
  }
 }
 answer(id,response,{question,session='',channel='screen'}={}){
  if(!this.profile(id))throw Error('找不到家庭成员');
  const key='life/care-question/'+id,row=this.n.store.value(key);
  if(!row||row.expires_ms<=this.clock()||!['pending','asked'].includes(row.status)||question&&row.id!==question)return{accepted:false};
  if(channel==='voice'&&(row.status!=='asked'||row.session!==session||!session||this.clock()-row.asked_ms>90000))return{accepted:false};
  if(channel==='arrival'&&(row.status!=='asked'||row.channel!=='arrival'||this.clock()-row.asked_ms>120000))return{accepted:false};
  if(channel==='screen'&&row.status==='asked')return{accepted:false};
  if(!['confirmed','denied','dismissed'].includes(response))throw Error('无效的确认选项');
  this.n.store.put(key,{...row,status:response,answered_ms:this.clock(),answered_via:channel});
  if(row.pattern)this.n.store.put('life/care-feedback/'+id+'/'+row.pattern,{status:response,at:this.clock()});
  if(response!=='dismissed')this.n.record('resident_note',{speaker:{member_id:id,name:this.profile(id).name},note:(channel!=='screen'?'本人语音确认：':'终端资料确认：')+'近期从'+row.from_room+'到'+row.to_room+(response==='confirmed'?'是常见路线。':'的观察不能归纳为近期常走路线。'),evidence:row.evidence,previous_evidence:row.previous_evidence,route_start_evidence:row.route_start_evidence,previous_route_start_evidence:row.previous_route_start_evidence});
  return{accepted:true};
 }
 voiceAnswer(speaker,text,session){
  text=speaker?.utterances?.[0]?.text||text;
  speaker=this.currentSpeaker(speaker);
  if(!speaker?.member_id||this.profile(speaker.member_id)?.name!==speaker.name)return false;
  let normalized=String(text).trim().replace(/[。！!，,？?、\s]/g,'');
  const voice=this.n.store.value('config/voice')||{};
  const keyword=voice.wakeKeyword||voice.assistantName||'小云';
  const addressed=normalized.startsWith(keyword)||normalized.endsWith(keyword);
  if(normalized.startsWith(keyword))normalized=normalized.slice(keyword.length);
  else if(normalized.endsWith(keyword))normalized=normalized.slice(0,-keyword.length);
  const arrival=arrivalResponses.get(normalized);
  if(addressed&&arrival&&this.answer(speaker.member_id,arrival,{channel:'arrival'}).accepted)return true;
  const response=responses.get(normalized)||arrival;
  return !!response&&this.answer(speaker.member_id,response,{session,channel:'voice'}).accepted;
 }
}
