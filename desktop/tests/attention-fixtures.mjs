export const attentionPlan=()=>({localReminder:false,durationMinutes:10,intervalSeconds:3,frameCount:3,question:'观察关注目标的直接可见状态',unknownLabel:'遮挡',results:[
 {label:'正常',criterion:'目标清晰可见且未见所关注变化',confirmations:1,cooldownSeconds:30,steps:[]},
 {label:'异常',criterion:'直接看见用户要求关注的变化',confirmations:2,cooldownSeconds:30,steps:[{type:'record',text:'保存当前检查事实'},{type:'notify',text:'关注目标疑似出现变化，请查看。'}]},
 {label:'遮挡',criterion:'目标不可见或证据不足',confirmations:1,cooldownSeconds:60,steps:[{type:'record',text:'记录当前无法判断'}]}
]});
