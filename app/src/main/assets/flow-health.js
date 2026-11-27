function flowNodeHealth(s,id){
 const scene=id==='video'?'vision':id,quota=s?.resources?.model_limits?.[scene];if(quota?.tripped)return{status:'异常',error:true,detail:quota.trip?.reason||'模型限额已触发，需要手动重置'};
 const harness=activeHarnessRoute(s,id);
 if(harness)return {status:harness.status,error:harness.status==='异常',
  detail:harness.status==='异常'?'家庭 Harness 尚未准备好':'家庭 Harness'};
 const r=s?.resources||{};if(['deep','archive'].includes(id)&&typeof householdAgentRoute==='function'){const route=householdAgentRoute(s,id);if(route){const unavailable=!route.online&&!r.agent;return{status:unavailable?'失联':'正常',error:unavailable,detail:unavailable?'Agent执行终端离线，且本机没有备用模型':!route.online?'执行终端离线，使用本机家庭Agent环境':route.label}}}
 const status=({video:r.vision_status,task:r.agent_status,archive:r.agent_status,compression:r.agent_status,tts:r.tts_status,videoInput:r.video_enabled&&r.capture?.state==='异常'?'异常':'正常',asr:r.asr_status||r.model_stage,speaker:r.model_stage})[id]||'正常';
 const error=/异常|失联|失败|错误|error|offline/i.test(status);
 let detail='';
 if(error){const relevant=v=>id==='video'?['video_error','model_transport_error'].includes(v.kind)&&(v.kind==='video_error'||v.capability==='vision'):id==='tts'?v.kind==='tts_error':id==='asr'||id==='speaker'?['asr_error','model_error'].includes(v.kind):v.kind==='model_transport_error'&&v.capability==='model';
  detail=Object.values(s?.data||{}).filter(relevant).sort((a,b)=>(b.timestamp||b.at||'').localeCompare(a.timestamp||a.at||''))[0]?.error||status;
 }
 return {status,error,detail};
}
