export const personId=s=>s?.member_id||s?.memory_person_id||s?.conversation_voice_id||s?.voice_session_id||'';
export const voices=r=>r.utterances||r.speaker?.utterances||[];
export const speakers=r=>[...new Map((voices(r).length?voices(r).map(u=>u.speaker):[r.speaker]).filter(s=>personId(s)).map(s=>[personId(s),s])).values()];
export function forPerson(record,id){const out=structuredClone(record);if(voices(record).length){out.utterances=voices(record).filter(u=>personId(u.speaker)===id);out.user=out.utterances.map(u=>u.text).join('\n');out.reply_scope='本轮多人会话的共享管家答复，不代表此人说过其他人的话'}return out}
export function introduced(messages){const ids=new Set();for(const m of messages)try{for(const [id,h] of Object.entries(JSON.parse(m.content).participant_histories||{}))if(h.index_ready!==false)ids.add(id)}catch{}return ids}

export function actor(s,assistant){if(s?.background_task)return{name:assistant,background_task:true};if(!s?.utterances?.length)return s;const people=speakers({speaker:s});return people.length===1?people[0]:{name:"多人会话（操作人未明确）",group_input:true}}
