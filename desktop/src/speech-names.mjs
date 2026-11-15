import {readFileSync} from 'node:fs';

const han = /^[\u3400-\u9fff]{2,6}$/u;
const clause = /[，,。！？!?；;：:\s]/u;
const beforePerson = /(?:我是|我叫|这是|请问|告诉|提醒|通知|问问|帮我找|帮我叫|帮我问|找一下|叫一下|查一下|给|找|问|叫)$/u;
const afterPerson = /^(?:今天|昨天|明天|现在|刚才|最近|什么时候|几点|怎么|在哪|在家|在不在|有没有|是不是|说了|说过|回家|到家|出门|起床|睡觉|回来|放在|把|的(?:房间|资料|照片|声纹|提醒|任务))/u;

export class SpeechNames {
  constructor(readings) { this.readings = readings; }
  static load(file) {
    try { return new SpeechNames(JSON.parse(readFileSync(file, 'utf8'))); }
    catch { return new SpeechNames({}); }
  }
  sound(text) {
    if (!han.test(text)) return '';
    const syllables = [...text].map(char => this.readings[char]);
    return syllables.every(Boolean) ? syllables.join(' ') : '';
  }
  corrector(names, wakeKeyword, aliasesByName=[]) {
    const exact = new Set(names.filter(name => typeof name === 'string' && han.test(name)));
    const bySound = new Map();
    for (const name of exact) {
      const sound = this.sound(name);
      if (sound) bySound.set(sound, bySound.has(sound) ? null : name);
    }
    const knownAliases=new Map();
    for(const [name,aliases] of aliasesByName)if(exact.has(name))for(const alias of aliases){
      if(typeof alias!=='string'||!han.test(alias)||alias.length!==name.length||exact.has(alias))continue;
      knownAliases.set(alias,knownAliases.has(alias)&&knownAliases.get(alias)!==name?null:name);
    }
    const lengths = [...new Set([...exact].map(name => name.length))].sort((a,b) => b-a);
    return raw => {
      const aliases = /^(小芸|小昀|小雲|晓云|晓芸|晓昀|曉雲)(?=$|[，,。！？!?：:\s]|请|帮我|告诉我)|(小芸|小昀|小雲|晓云|晓芸|晓昀|曉雲)(?=[，,。！？!?\s]*$)/gu;
      const text = wakeKeyword !== '小云' || !raw ? raw : raw.replace(aliases, (word, first, last, at) =>
        !exact.has(word) && (first || (last && at>0 && clause.test(raw[at-1]))) ? wakeKeyword : word);
      if (!lengths.length || !text) return text;
      let corrected = '';
      for (let i = 0; i < text.length;) {
        const prefix = text.slice(Math.max(0, i - Math.max(8, wakeKeyword.length)), i);
        const explicit = beforePerson.test(prefix);
        const atClause = i === 0 || clause.test(text[i-1]) || (wakeKeyword && prefix.endsWith(wakeKeyword));
        if (explicit || atClause) {
          const existing = lengths.map(len => text.slice(i, i+len)).find(word => exact.has(word));
          if (existing) { corrected += existing; i += existing.length; continue; }
          const replacement = lengths.map(len=>{
            const word=text.slice(i,i+len),tail=text.slice(i+len);
            if(word.length!==len)return null;
            const personContext=explicit||afterPerson.test(tail);
            const isolated=atClause&&/^[，,。！？!?；;：:\s]*$/u.test(tail);
            const alias=personContext||isolated?knownAliases.get(word):null;
            const name=alias||(personContext?bySound.get(this.sound(word)):null);
            return name?{name,len}:null;
          }).find(Boolean);
          if (replacement) {
            corrected += replacement.name;
            i += replacement.len;
            continue;
          }
        }
        corrected += text[i++];
      }
      // Name correction must preserve the wake detector's literal matches.
      const wakePositions = value => value.split(wakeKeyword).map(part => part.length).join(',');
      if (corrected !== text && wakeKeyword && wakePositions(corrected) !== wakePositions(text)) return text;
      return corrected;
    };
  }
}
