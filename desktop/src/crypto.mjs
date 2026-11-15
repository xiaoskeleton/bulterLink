import {createHash,randomBytes,createCipheriv,createDecipheriv,timingSafeEqual} from 'node:crypto';
export class MeshCrypto {
 constructor(secret){if(typeof secret!=='string'||secret.length<32)throw Error('家庭密钥至少32字符');this.secret=secret;this.key=createHash('sha256').update(secret).digest();this.token=createHash('sha256').update('mesh-auth:'+secret).digest('hex');this.seen=new Set();this.controllers=new Set()}
 authenticated(header){const expected=Buffer.from('Bearer '+this.token),actual=Buffer.from(header||'');return actual.length===expected.length&&timingSafeEqual(expected,actual)}
 seal(value,path){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);cipher.setAAD(Buffer.from(path));return{sealed:Buffer.concat([iv,cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]).toString('base64')}}
 open(value,path,replay=false){const raw=Buffer.from(value?.sealed||'','base64');if(raw.length<28)throw Error('无效加密报文');const iv=raw.subarray(0,12),nonce=iv.toString('base64');if(replay&&this.seen.has(nonce))throw Error('重放请求');const d=createDecipheriv('aes-256-gcm',this.key,iv);d.setAAD(Buffer.from(path));d.setAuthTag(raw.subarray(-16));const decoded=JSON.parse(Buffer.concat([d.update(raw.subarray(12,-16)),d.final()]));if(replay){this.seen.add(nonce);if(this.seen.size>4096)this.seen.delete(this.seen.values().next().value)}return decoded}
 abortAll(){for(const c of this.controllers)c.abort();this.controllers.clear()}
 async call(url,path,body,timeout=15000){const controller=new AbortController();this.controllers.add(controller);try{const r=await fetch(url+path,{method:'POST',headers:{Authorization:'Bearer '+this.token,'Content-Type':'application/json'},body:JSON.stringify(this.seal(this.sender?{...body,_sender:this.sender}:body,path)),redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(timeout)])});if(!r.ok)throw Error('节点 HTTP '+r.status);const answer=this.open(await r.json(),path);if(answer.error)throw Error(answer.error);return answer}finally{this.controllers.delete(controller)}}

}
export const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
