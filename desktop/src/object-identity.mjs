const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function objectLabel(value){
 const label=normalize(value);
 if(/^(?:(?:浅|深)?(?:白|黑|红|黄|绿|蓝|紫|粉|橙|灰|透明)(?:色)?|带把手的|有把手的)*(?:杯子|水杯|饮水杯)$/.test(label))return '杯子';
 if(/^(?:智能|移动)?手机$/.test(label))return '手机';
 if(/^(?:手提|便携)?(?:笔记本|手提电脑|笔记本电脑)$/.test(label))return '笔记本电脑';
 if(/吊灯$/.test(label))return '吊灯';
 if(/^(?:天花板(?:上的)?|客厅|卧室|餐厅|书房)*(?:吸顶灯|顶灯)$/.test(label))return '吸顶灯';
 return label;
}
export const objectFamily=value=>/(?:杯子|水杯|茶杯|马克杯|玻璃杯|咖啡杯|保温杯)$/.test(objectLabel(value))?'杯类':objectLabel(value);
export function physicalPosition(value){
 const raw=typeof value==='string'?value.trim().slice(0,120):'';
 if(!raw||/^(?:未知|不明|无法确定|看不清|无|室内|房间内)[。！!]?$/u.test(raw))return '';
 const position=raw.replace(/^(?:在)?(?:画面|镜头|图像)(?:的)?(?:左|右|中|上|下|偏|侧|前|后|方|角|景|央|间|部|边|沿|远|近|端|距|[\s，、。的])*/u,'');
 return /[\p{L}]{2}/u.test(position)&&!/^(?:左|右|中|上|下|偏|侧|前|后|方|角|景|央|间|部|边|沿|远|近|端|在|内|外|[\s，。])+$/u.test(position)?raw:'';
}
export function positionKey(value){
 return normalize(physicalPosition(value)).replace(/^(?:位于|放在|搁在|挂在|安装在|在)/u,'').replace(/桌面上?/gu,'桌上').replace(/的/gu,'');
}
export const fixedObject=value=>['吊灯','吸顶灯'].includes(objectLabel(value));
function overlap(a,b){
 if(!Array.isArray(a)||!Array.isArray(b)||a.length!==4||b.length!==4)return 0;
 const area=x=>Math.max(0,x[2]-x[0])*Math.max(0,x[3]-x[1]);
 const intersect=area([Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])]);
 return intersect/(area(a)+area(b)-intersect)||0;
}
export function fixedObjectMatch(row,prior,{camera,pose,at,used}){
 if(!fixedObject(row.name))return null;
 const candidates=prior.filter(p=>p.camera===camera&&p.pose===pose&&p.at_ms<=at&&
  !used.has(p.archive_key)&&objectLabel(p.name)===objectLabel(row.name)&&overlap(p.box,row.bbox_2d)>=.65)
  .sort((a,b)=>overlap(b.box,row.bbox_2d)-overlap(a.box,row.bbox_2d)||a.at_ms-b.at_ms);
 return candidates[0]||null;
}
export function objectAnchors(rows,anchors,camera){
 const result=new Map();
 for(const [index,row] of rows.entries()){
  if(row.object_id&&rows.filter(x=>x.object_id===row.object_id).length!==1)continue;
  const matching=anchors.filter(a=>a.archive_key?.split('/')[2]===camera&&objectLabel(a.name)===objectLabel(row.name)&&
   (row.object_id?a.object_id===row.object_id:overlap(a.box,row.bbox_2d)>=.75&&
    rows.filter(x=>objectLabel(x.name)===objectLabel(row.name)&&overlap(a.box,x.bbox_2d)>=.75).length===1));
  if(matching.length!==1)continue;
  const anchor=matching[0];
  const direct=row.motion?.direct===true&&row.motion.single_item===true&&row.motion.confidence>=.9;
  if(direct||overlap(anchor.box,row.bbox_2d)>=.65)result.set(index,anchor);
 }
 return result;
}
