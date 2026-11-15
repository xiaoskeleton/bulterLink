// All cached values are encoded snapshots: callers cannot mutate shared entries.
export class ReadCache {
 constructor({bytes=8*1024*1024,entries=256,maxEntry=128*1024}={}){this.budget=bytes;this.entries=entries;this.maxEntry=maxEntry;this.map=new Map();this.bytes=0;this.hits=0;this.misses=0}
 get(key){const item=this.map.get(key);if(!item){this.misses++;return}if(item.until<Date.now()){this.delete(key);this.misses++;return}this.map.delete(key);this.map.set(key,item);this.hits++;return JSON.parse(item.text)}
 set(key,value,ttl=30000){const text=JSON.stringify(value);if(text===undefined||Buffer.byteLength(text)>this.maxEntry)return;const bytes=Buffer.byteLength(text);this.delete(key);while(this.map.size>=this.entries||this.bytes+bytes>this.budget)this.delete(this.map.keys().next().value);this.map.set(key,{text,bytes,until:Date.now()+ttl});this.bytes+=bytes}
 delete(key){const old=this.map.get(key);if(old)this.bytes-=old.bytes;this.map.delete(key)}
 clear(){this.map.clear();this.bytes=0}
 status(){return{entries:this.map.size,bytes:this.bytes,budget:this.budget,hits:this.hits,misses:this.misses}}
}
