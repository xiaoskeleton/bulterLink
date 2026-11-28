import {setImmediate as yieldTurn} from 'node:timers/promises';

const activityId="COALESCE(NULLIF(json_extract(payload,'$.activity_id'),''),k)";
const activePrefix='life/active/';
const currentPrefix='life/event-current/';
const endedPrefix='life/event-ended/';

export async function closeOpenHouseholdEvents(store,now=Date.now()){
 const cutoff=new Date(now).toISOString();
 const open=store.statement(`WITH latest AS (
  SELECT k,${activityId} AS activity_id,json_extract(payload,'$.phase') AS phase,
   ROW_NUMBER() OVER (PARTITION BY ${activityId} ORDER BY at DESC,k DESC) AS position
  FROM family_events WHERE kind='life_activity' AND at<=?
 ) SELECT k,activity_id,phase FROM latest WHERE position=1`).all(cutoff);
 const visible=new Map(open.map(row=>[row.activity_id,row]));
 const candidates=new Map(open.filter(row=>['start','update','context'].includes(row.phase)).map(row=>[row.activity_id,{key:row.k}]));
 const pointers=store.statement(`SELECT k,json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND
  ((k>=? AND k<?) OR (k>=? AND k<?)) ORDER BY k`).all(currentPrefix,'life/event-current0',activePrefix,'life/active0');
 const legacy=[];
 for(const item of pointers){
  const row=JSON.parse(item.json).value;
  if(!row?.id||!Number.isFinite(row.observed_ms)||row.observed_ms>now)continue;
  if(item.k.startsWith(activePrefix)){
   if(row.state!=='active')continue;
   legacy.push({key:item.k,row});
  }else if(store.value(endedPrefix+row.id))continue;
  if(['end','instant'].includes(visible.get(row.id)?.phase))continue;
  const known=candidates.get(row.id);
  if(!known||!known.key&&row.observed_ms>known.row.observed_ms)candidates.set(row.id,{row});
 }
 let closed=0;
 for(const [id,source] of candidates){
  if(!/^[a-f0-9]{32}$/.test(id))continue;
  const row=source.key?store.value(source.key):source.row;
  if(!row)continue;
  const endedAt=Math.min(now,Math.max(Number(row.started_ms)||0,Number(row.observed_ms)||Date.parse(row.at)));
  if(!Number.isFinite(endedAt)||endedAt<=0)continue;
  const at=new Date(endedAt).toISOString();
  const key='events/household-lifecycle/'+id+'/'+at+'-manual-close';
  if(!store.value(key)){
   store.put(key,{...row,kind:'life_activity',id,phase:'end',state:'ended',at,
    observed_ms:endedAt,ended_ms:endedAt,closure_reason:'manual',closed_at:cutoff});
   closed++;
  }
  if(!store.value(endedPrefix+id))store.put(endedPrefix+id,{observed_ms:endedAt,evidence:row.evidence,
   closure_reason:'manual',closed_at:cutoff});
  if(closed%25===0)await yieldTurn();
 }
 for(const [index,{key,row}] of legacy.entries()){
  const current=store.value(key);
  if(current?.id!==row.id||current.state!=='active')continue;
  store.put(key,{...current,state:'ended',ended_ms:current.observed_ms,closure_reason:'manual',closed_at:cutoff});
  if(index%25===24)await yieldTurn();
 }
 return {closed,legacy_retired:legacy.length,cutoff};
}
