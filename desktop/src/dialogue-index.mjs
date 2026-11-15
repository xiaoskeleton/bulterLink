import {speakers,personId,forPerson} from './conversation-people.mjs';
export class DialogueIndex{
 constructor(store){this.s=store;store.db.exec('CREATE TABLE IF NOT EXISTS dialogue_people(person TEXT,k TEXT,at TEXT,PRIMARY KEY(person,k));CREATE INDEX IF NOT EXISTS dialogue_people_time ON dialogue_people(person,at DESC,k)');this.ready=store.meta('dialogue-people-v1',false);if(!this.ready)this.rebuild('')}
 accept(o){if(!o.key.startsWith('dialogue/'))return;this.s.statement('DELETE FROM dialogue_people WHERE k=?').run(o.key);if(o.deleted)return;for(const p of speakers(o.value||{}))this.s.statement('INSERT OR REPLACE INTO dialogue_people VALUES(?,?,?)').run(personId(p),o.key,o.value.at||'')}
 rebuild(after){if(this.stopped)return;const rows=this.s.statement("SELECT json FROM kv INDEXED BY kv_key_live WHERE deleted=0 AND k>='dialogue/' AND k<'dialogue0' AND k>? ORDER BY k LIMIT 128").all(after);for(const r of rows)this.accept(JSON.parse(r.json));if(rows.length===128)this.timer=setImmediate(()=>this.rebuild(JSON.parse(rows.at(-1).json).key));else{this.ready=true;this.s.setMeta('dialogue-people-v1',true)}}
 query(person,from){return this.s.statement('SELECT v.json FROM dialogue_people p JOIN kv v ON v.k=p.k WHERE p.person=? AND p.at>=? AND v.deleted=0 ORDER BY p.at DESC,p.k DESC LIMIT 500').all(person,from).map(r=>forPerson(JSON.parse(r.json).value,person)).reverse()}
 close(){this.stopped=true;clearImmediate(this.timer)}
}
