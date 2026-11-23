import test from 'node:test';import assert from 'node:assert/strict';
import {agentOutput} from '../src/agent-output.mjs';
test('actual mixed weather answer yields one reply and no JSON speech',()=>{
 const raw='明天南京晴到多云，气温7到18度。\n\n{"reply":"明天南京晴到多云，气温7到18度，早晚注意保暖。","ignored":false}';
 assert.deepEqual(agentOutput(raw),{reply:'明天南京晴到多云，气温7到18度，早晚注意保暖。',ignored:false});
 assert.equal(agentOutput('```json\n{"reply":"好的。"}\n```').reply,'好的。');
 assert.equal(agentOutput('前文。 {"reply":"他说\"好\"。"}'.replace('他说"好"','他说\\"好\\"')).reply,'他说"好"。');
 assert.deepEqual(agentOutput('不能播。 {"reply":"不应朗读","ignored":true}'),{reply:'',ignored:true});
 assert.equal(agentOutput('PM2.5 是3。').reply,'PM2.5 是3。');
 for(const bad of ['正文 {"reply":','<tool_call><function=search>天气</function></tool_call>','{"query":"天气"}','{"reply":{"query":"天气"}}','{"reply":"{\\"arguments\\":{}}"}'])assert.throws(()=>agentOutput(bad));
});
