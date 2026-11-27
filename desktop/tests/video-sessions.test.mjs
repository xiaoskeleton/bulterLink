import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {VideoSessions} from '../src/video-sessions.mjs';
import {visionRequest} from '../src/model-policy.mjs';

const asset=name=>readFileSync(new URL('../../app/src/main/assets/'+name,import.meta.url),'utf8');
const endpoint='https://example.invalid/v1';
const model={model:'qwen3.8-omni-flash',inputs:['video','image']};
const at=1750000000000;
function clip(time=at,{camera='room-camera',event='watch-tv',pose=4,prompt='video-analysis-prompt.txt'}={}){
  const videoContext=JSON.stringify({camera,camera_revision:pose,time:new Date(time).toISOString(),
    ongoing_events:[{id:event,camera}],first_frame_objects:{nearby_catalog:[{id:'tv',name:'电视',position:'左墙'}]}});
  const media={kind:'video_clip',video:{data:'clip'},frames:[{jpeg:'current-frame'}],
    commonPrefix:rules.videoSharedPrefix(camera,'客厅'),videoContext,prompt:asset(prompt),structuredVideo:true};
  return [{...visionRequest({max_tokens:2200},media,model),model:model.model},{_media:media}];
}
const response=(id,cached=0)=>({id,model:model.model,status:'completed',
  output:[{type:'message',content:[{type:'output_text',text:'{"no_change":true}'}]}],
  usage:{input_tokens:11000,output_tokens:10,total_tokens:11010,input_tokens_details:{cached_tokens:cached}}});

test('stable text leads both video prompts while each output contract retains its required fields',()=>{
  const [main]=clip();
  const [routine]=clip(at+10000,{prompt:'video-routine-prompt.txt'});
  assert.equal(main.messages[0].content,routine.messages[0].content);
  assert(main.messages[0].content.length>1800);
  assert.match(main.messages[1].content[0].text,/"id":"tv"/);
  assert.doesNotMatch(main.messages[1].content[0].text,/camera_revision/);
  const schema=JSON.parse(main.messages[2].content.split('输出 Schema：\n')[1].split('\n本轮专用配置：')[0]);
  assert.equal(schema.$defs.event.properties.title.type,'string');
  assert.equal(schema.$defs.event.properties.review_interval_s.minimum,600);
});

test('a same-clip branch uploads only the association task and leaves the main head intact',()=>{
  const sessions=new VideoSessions();
  const [request,payload]=clip();
  const first=sessions.prepare(request,payload,endpoint,'fixture-a',15000,at);
  assert.equal(first.plan.body.input[0].role,'system');
  assert(first.plan.body.input[1].content.some(part=>part.type==='input_video'));
  sessions.finish(first,response('main-response'),'main-call',at+1000);
  const task={role:'user',content:'关联物品'};
  const branch={...request,messages:rules.videoAssociationMessages({request:first.plan.body},task)};
  assert.deepEqual(branch.messages.slice(0,2),request.messages.slice(0,2));
  const meta={_video_association_source:'main-call'};
  assert.equal(sessions.prepare(branch,meta,endpoint,'fixture-b',15000,at+1500),null);
  const association=sessions.prepare(branch,meta,endpoint,'fixture-a',15000,at+1500);
  assert.equal(association.plan.body.previous_response_id,'main-response');
  assert.deepEqual(association.plan.body.input,[task]);
  sessions.finish(association,response('association-response',0),'association-call',at+2000);
  assert.equal(sessions.prepare(branch,meta,endpoint,'fixture-a',15000,at+2500),null);
  const [next,metaNext]=clip(at+4000);
  const continued=sessions.prepare(next,metaNext,endpoint,'fixture-a',15000,at+4500);
  assert.equal(continued.plan.body.previous_response_id,'main-response');
  assert.equal(continued.plan.body.input[0].role,'user');
  assert.match(continued.plan.body.input[1].content,/沿用最近一次视频理解的输出约定/);
  assert.match(continued.plan.body.input[1].content,/只指最新片段/);
});

test('new events, new poses, expired sessions and excessive token estimates reset the session',()=>{
  const sessions=new VideoSessions();
  const [request,payload]=clip();
  const first=sessions.prepare(request,payload,endpoint,'fixture',15000,at);
  sessions.finish(first,response('main-response'),'main-call',at+1000);
  for(const [time,options,estimate] of [
    [at+5000,{event:'other'},15000],[at+5000,{pose:5},15000],
    [at+121001,{},15000],[at+5000,{camera:'elsewhere'},15000],[at+5000,{},65000]
  ]){
    const [next,meta]=clip(time,options);
    assert.equal(sessions.prepare(next,meta,endpoint,'fixture',estimate,time).plan.mode,'start');
  }
  const [next,meta]=clip(at+5000);
  const continued=sessions.prepare(next,meta,endpoint,'fixture',15000,at+5000);
  sessions.finish(continued,response('cold-response',0),'cold-call',at+6000);
  const [third,thirdMeta]=clip(at+8000);
  assert.equal(sessions.prepare(third,thirdMeta,endpoint,'fixture',15000,at+8000).plan.mode,'start');
});

test('invalid output is not a session parent, and a rejected endpoint fails open for ordinary video analysis',()=>{
  const sessions=new VideoSessions();
  const [request,payload]=clip();
  const attempt=sessions.prepare(request,payload,endpoint,'fixture',15000,at);
  sessions.finish(attempt,{...response('bad'),output:[]},'bad-call',at+1000);
  const [next,meta]=clip(at+5000);
  assert.equal(sessions.prepare(next,meta,endpoint,'fixture',15000,at+5000).plan.mode,'start');
  assert.equal(sessions.rejected(attempt,new Error('HTTP 429'),at+9999),false);
  assert.equal(sessions.rejected(attempt,new Error('HTTP 404'),at+9999),true);
  assert.equal(sessions.prepare(next,meta,endpoint,'fixture',15000,at+10000),null);
});
