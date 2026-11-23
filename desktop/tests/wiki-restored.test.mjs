import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {HomeNode} from '../src/node.mjs';

const project=path.resolve(import.meta.dirname,'../..');
const at='2026-11-17T10:30:00+08:00';
const make=t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'butlermesh-wiki-'));
 const node=new HomeNode({root,project,secret:'isolated-wiki-host-test-secret-0123456789'});
 node.running=true;
 t.after(async()=>{await node.close();fs.rmSync(root,{recursive:true,force:true})});
 return node;
};
const invoke=(node,op,argv,subject)=>node.command('wiki.'+op,{argv,subject});
const check=(node,...argv)=>invoke(node,'check',argv);
const write=(node,path,text,clock='',subject)=>invoke(node,'maintain',['write',path,clock,text],subject);

test('Git Wiki starts empty, bounds pages, and indexes every level in one commit',async t=>{
 const node=make(t),file='家庭/饮食/每周补充/周一.md';
 assert.deepEqual(await node.command('wiki.index'),{});
 assert.equal(fs.existsSync(node.wikiGit.root),false);
 const updated=await write(node,file,'# 周一\n\n午餐后补充一杯水。');
 assert.ok(updated.committed);
 const all=(await check(node,'find','/wiki','')).files;
 assert.deepEqual(all,['index.md','家庭/index.md','家庭/饮食/index.md','家庭/饮食/每周补充/index.md',file]);
 assert.match((await check(node,'cat','家庭/饮食/index.md')).text,/每周补充\]\(/);
 assert.equal((await check(node,'find','/wiki','周一')).files[0],file);
 assert.match((await check(node,'grep','补充',file)).matches[0].text,/一杯水/);
 const doc=await check(node,'cat',file);
 await assert.rejects(write(node,file,'陈旧覆盖'),/更新/);
 await assert.rejects(write(node,'家庭/41994.md','无意义'),/有意义/);
 await assert.rejects(write(node,'家庭/过长.md','字'.repeat(4001)),/4000/);
 assert.equal(node.wikiGit.heads().work,updated.local_commit);
 await write(node,file,'# 周一\n\n午餐后喝了一杯水。',doc.clock);
 assert.match((await check(node,'cat',file)).text,/喝了/);
});

test('scoped entity Wiki retains its directory and refreshes references by stable ID',async t=>{
 const node=make(t),subject={kind:'person',id:'member-1'},file='个体/人员/小明/运动计划.md';
 node.store.put('people/member-1/profile',{id:subject.id,name:'小明',kind:'person'});
 await write(node,file,'# 运动计划\n\n[小明](entity:person/member-1)；[同名小明](entity:person/member-10)。','',subject);
 const index=await node.command('wiki.index',{subject});
 assert.equal(index.root,'个体/人员/小明');
 assert.ok(index.files.includes(file));
 await assert.rejects(invoke(node,'check',['cat','家庭/记录.md'],subject),/对应的 Wiki/);
 await assert.rejects(write(node,'个体/人员/陌生人/运动.md','越界','',subject),/所属实体/);
 node.store.put('people/member-1/profile',{id:subject.id,name:'小明同学',kind:'person'});
 assert.equal((await node.command('wiki.index',{subject})).root,index.root);
 const refs=(await check(node,'refs','person',subject.id)).files;
 assert.ok(refs.includes(file));
 await invoke(node,'maintain',['refresh-links','person',subject.id]);
 assert.match((await check(node,'cat',file)).text,/\[小明同学\]\(entity:person\/member-1\).*\[同名小明\]/);
});

test('archive stages only scoped evidence, distinguishes observed, explicitly absent and unobserved, and commits once',async t=>{
 const node=make(t),file='家庭/照护/喂养补充.md';
 const visual=node.record('video_observation',{camera:'fixture',at,analysis:{caption:'观察到一次喂奶'}}).key;
 const reported=node.record('transcript',{at,text:'午饭后的这一次没有喂奶，晚上我没看到喂奶',speaker:{member_id:'parent'}}).key;
 const gap=node.record('video_error',{at,error:'监控中断'}).key;
 const batch={batch:'fixture-wiki-archive',sources:[visual,reported,gap].map((source_key,i)=>({id:'source-'+i,source_key})),
  profile_evidence:[]};
 const ctx={mode:'archive',archiveBatch:batch,wikiStaged:new Map()};
 const note=(source,status,other)=>({evidence:source,status,...other});
 const call=record=>node.agent.tool(ctx,'wiki_maintain',{argv:['note',file,'',JSON.stringify(record)]},'tool-note');
 await assert.rejects(call(note('events/not-in-batch','observed',{fact:'无证据'})),/范围/);
 await assert.rejects(call(note(gap,'confirmed_absent',{quote:'没有喂奶'})),/住户原话/);
 await assert.rejects(call(note(reported,'confirmed_absent',{quote:'喂过奶'})),/住户原话/);
 await assert.rejects(call(note(reported,'confirmed_absent',{quote:'没看到喂奶'})),/没有明确确认/);
 await call(note(visual,'observed',{fact:'看到一次喂奶'}));
 await call(note(gap,'unobserved',{reason:'interrupted'}));
 await call(note(reported,'confirmed_absent',{quote:'这一次没有喂奶'}));
 assert.equal((await check(node,'cat',file)).exists,false);
 assert.deepEqual(await node.agent.completeArchive(ctx,{no_changes:false}),{accepted:true});
 const saved=(await check(node,'cat',file)).text;
 assert.match(saved,/已观察 · 看到一次喂奶/);
 assert.match(saved,/未观察到，发生情况未知（监控中断）/);
 assert.match(saved,/住户明确确认未发生 · 这一次没有喂奶/);
 assert.equal((saved.match(/\[证据\]/g)||[]).length,3);
 const head=node.wikiGit.heads().work;
 node.wiki.commit([...ctx.wikiStaged.values()]);
 assert.equal(node.wikiGit.heads().work,head);
});

test('task requests receive only a short Wiki index and cannot maintain it',async t=>{
 const node=make(t),calls=[];
 node.domain.devices=async()=>({devices:[]});
 node.models.run=async(kind,body)=>{
  const prompt=JSON.parse(body.request.messages.find(message=>message.role==='user').content);
  calls.push({prompt,tools:body.request.tools.map(tool=>tool.function.name)});
  return {choices:[{message:{content:'{"reply":"测试答复"}'}}]};
 };
 await node.agent.run({text:'看看家庭补充资料',text_input:true});
 assert.equal(calls[0].prompt.wiki_index,undefined);
 assert.ok(!calls[0].tools.includes('wiki_check'));
 await write(node,'家庭/补充.md','这段正文只在打开文件时读取。');
 await node.agent.run({text:'看看家庭补充资料',text_input:true});
 assert.deepEqual(calls[1].prompt.wiki_index,{available:true,count:1});
 assert.ok(!JSON.stringify(calls[1].prompt).includes('这段正文'));
 assert.ok(calls[1].tools.includes('wiki_check'));
 assert.ok(!calls[1].tools.includes('wiki_maintain'));
});

test('archive leaves source events pending when a resident edits the same file before commit',async t=>{
 const node=make(t),file='家庭/简短小结.md';
 await write(node,file,'原始备注');
 const current=await check(node,'cat',file);
 const evidence=node.record('video_error',{at,error:'监控中断'}).key;
 const batch={batch:'wiki-conflict',sources:[{id:'fixture-source',source_key:evidence}]};
 const ctx={mode:'archive',archiveBatch:batch,wikiStaged:new Map()};
 await node.agent.tool(ctx,'wiki_maintain',{argv:['note',file,current.clock,JSON.stringify({
  evidence,status:'unobserved',reason:'interrupted'
 })]},'fixture');
 await write(node,file,'住户已编辑',current.clock);
 await assert.rejects(node.agent.completeArchive(ctx,{no_changes:false}),/页面已更新/);
 assert.equal(node.store.value('runtime/archive-commit'),undefined);
 assert.equal(node.store.value('archive/processed/fixture-source'),undefined);
 assert.match((await check(node,'cat',file)).text,/住户已编辑/);
});

test('authenticated mesh Git peers can pull and expose the same Wiki revisions',async t=>{
 const leader=make(t),follower=make(t),file='家庭/跟进.md';
 await write(leader,file,'# 跟进\n\n简短的家庭记录。');
 for(const [from,to] of [[leader,follower],[follower,leader]]){
  from.mesh.members.add(to.id);
  from.mesh.peers.set(to.id,{id:to.id,seenAt:Date.now(),trusted:true,resources:{wiki_git:1,wiki_git_status:to.wikiGit.status()}});
  from.mesh.resource=async(id,kind,payload)=>to.resource(kind,payload,from.id);
  from.mesh.leader=leader.id;
  from.wikiWrites.ready=()=>true;
 }
 leader.mesh.withLease=async(key,update)=>update();
 await leader.wikiGit.tick();
 follower.mesh.peers.get(leader.id).resources.wiki_git_status=leader.wikiGit.status();
 await follower.wikiGit.tick();
 assert.equal((await check(follower,'cat',file)).text,(await check(leader,'cat',file)).text);
 assert.equal(follower.wikiGit.heads().work,leader.wikiGit.heads().work);
});

test('empty Wiki directories get an index and recursive removal checks the listed revision',async t=>{
 const node=make(t),subject={kind:'person',id:'fixture-structure'};
 node.store.put('people/fixture-structure/profile',{name:'目录测试',kind:'person'});
 const {root,revision}=await node.command('wiki.index',{subject});
 const folder=root+'/运动记录';
 await invoke(node,'maintain',['mkdir',folder,revision],subject);
 const listing=await invoke(node,'check',['ls',root],subject);
 assert.ok(listing.files.includes(folder+'/'));
 assert.ok((await check(node,'cat',folder+'/index.md')).exists);
 const file=folder+'/散步.md';
 await write(node,file,'短记录','',subject);
 await assert.rejects(invoke(node,'maintain',['remove',folder+'/',listing.revision],subject),/已更新/);
 const latest=await invoke(node,'check',['ls',root],subject);
 await invoke(node,'maintain',['remove',folder+'/',latest.revision],subject);
 assert.equal((await check(node,'cat',file)).exists,false);
 assert.ok(!(await invoke(node,'check',['ls',root],subject)).files.includes(folder+'/'));
 assert.ok(!(await check(node,'cat',root+'/index.md')).text.includes('运动记录'));
});
