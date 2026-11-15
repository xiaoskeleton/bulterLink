export class ConversationContexts{
 constructor(){this.sessions=new Map()}
 read(id){return structuredClone((this.sessions.get(id)||[]).flat())}
 append(id,messages,start){if(!id)return;const turn=structuredClone(messages.slice(start));for(const m of turn)if(Array.isArray(m.content))m.content=m.content.map(p=>['image_url','video_url','input_audio'].includes(p.type)?{type:'text',text:'此前音视频证据保留在来源终端，需要时按设备与时间重新读取。'}:p);const turns=this.sessions.get(id)||[];turns.push(turn);while(turns.length>1&&(turns.length>6||JSON.stringify(turns).length>128000))turns.shift();if(JSON.stringify(turns).length>128000)turns.splice(0,turns.length,[{role:'user',content:'当前上下文超过缓存预算，完整输入与工具回执按conversation_id保存在事件数据库：'+id}]);this.sessions.delete(id);this.sessions.set(id,turns);while(this.sessions.size>16)this.sessions.delete(this.sessions.keys().next().value)}
}
