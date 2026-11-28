import assert from 'node:assert/strict';
import test from 'node:test';
import {MotionWindow,chooseWindowFrames,WINDOW_MAX} from '../src/motion-window.mjs';

const frame=(at,score,index=1)=>({id:'f'+at,original:'f'+at+'.jpg',at,score,signature:Array(2304).fill(index)});

test('windows wait for 30 seconds of observed quiet and preserve the three-second pre-roll',()=>{
 const window=new MotionWindow({id:'ordinary',seed:frame(10000,.1),local:true});
 assert.equal(window.start,7000);
 assert.equal(window.sample(frame(6999,.4)),false);
 assert.equal(window.sample(frame(7100,.3)),true);
 for(let at=11000;at<=39000;at+=1000)window.observe(at,0,.02);
 assert.equal(window.boundary(39000),null);
 window.observe(40000,0,.02);
 const result=window.result(window.boundary(40000));
 assert.equal(result.window.start_ms,7000);
 assert.equal(result.window.end_ms,40000);
 assert.equal(result.window.reason,'quiet');
});

test('disconnects close with an interrupted boundary and continuing activity rolls over at fifteen minutes',()=>{
 const offline=new MotionWindow({id:'offline',seed:frame(10000,.1),local:true});
 assert.deepEqual(offline.boundary(41000),{end:10000,reason:'no_feed'});
 const active=new MotionWindow({id:'active',seed:frame(10000,.1),local:true});
 for(let at=11000;at<active.start+WINDOW_MAX;at+=1000)active.observe(at,.08,.02);
 assert.equal(active.boundary(active.start+WINDOW_MAX-1),null);
 active.observe(active.start+WINDOW_MAX,.08,.02);
 assert.equal(active.boundary(active.start+WINDOW_MAX).reason,'duration');
 assert.deepEqual(MotionWindow.restore(active.snapshot()).snapshot(),active.snapshot());
});

test('a nine-part montage has no reserved endpoint and keeps one frame per occupied time range',()=>{
 const rows=[frame(0,0),frame(300,.7),frame(1100,.6),frame(1500,.1),frame(8800,.9),frame(9000,0)];
 assert.deepEqual(chooseWindowFrames(rows,0,9000).map(x=>x.at),[300,1100,8800]);
});