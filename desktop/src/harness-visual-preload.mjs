import {registerHooks} from 'node:module';

const helper=JSON.stringify(new URL('./harness-visual-context.mjs',import.meta.url).href);

function replaceOnce(source,original,replacement){
 if(source.indexOf(original)<0||source.indexOf(original)!==source.lastIndexOf(original))
  throw Error('Unsupported DeepSeek Harness version for visual context');
 return source.replace(original,()=>replacement);
}

// ACP has no operation for replacing a historical multimodal block.
// Inject the owned reference snapshot at the model boundary, outside the durable transcript.
registerHooks({load(url,context,nextLoad){
 const normalized=url.toLowerCase();
 const agent=normalized.endsWith('/@deepseek-ai/dsh-agent-loop/lib/index.js');
 const compact=normalized.endsWith('/@deepseek-ai/dsh-compaction-basic/lib/index.js');
 const result=nextLoad(url,context);
 if(!agent&&!compact)return result;
 let source=typeof result.source==='string'?result.source:Buffer.from(result.source).toString('utf8');
 if(agent){
  source=replaceOnce(source,'const request = this.buildRequest(', 'const request = await this.buildRequest(');
  source=replaceOnce(source,'\n\tbuildRequest(config,', '\n\tasync buildRequest(config,');
  source=replaceOnce(source,'const boundaryMessages = session.deriveMessages();',
   'const boundaryMessages = await withVisualReferences(session.deriveMessages(), session.id, this.loopCtx.get("attachments"));');
  source='import {withVisualReferences} from '+helper+';\n'+source;
 }else{
  source=replaceOnce(source,'const messages = [...input.messages, deepFreeze({',
   'const messages = [...withoutLegacyReferences(input.messages), deepFreeze({');
  source='import {withoutLegacyReferences} from '+helper+';\n'+source;
 }
 return {...result,source};
}});
