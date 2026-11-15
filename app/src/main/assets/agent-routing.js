function householdAgentRoute(){return null}
function householdAgentLabel(s,stage){return stage==='archive'?'每 '+(s?.data?.['config/archive']?.intervalMinutes||120)+' 分钟 · 夜间暂停':'文件 / 搜索 / 全网工具'}
