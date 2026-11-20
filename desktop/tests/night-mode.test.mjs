import test from 'node:test';
import assert from 'node:assert/strict';
import night from '../../app/src/main/assets/core/night-mode.js';
import {NightSignals} from '../src/night-signals.mjs';
const config={...night.defaults,enabled:true,idleSeconds:5};
const sample=(now,light=10,extra={})=>({cameras:[{id:'cam',at:now,light,motion:0,...extra}],audio:[]});
test('overnight timer overrides no standby only after idle and ends at the exclusive boundary',()=>{
 const c=new night.Controller(),now=100000;
 assert.equal(c.step(config,{},now,6000,23*60).screen,'black');
 assert.equal(c.step(config,{},now,6000,6*60).screen,'black');
 assert.equal(c.step(config,{},now,0,6*60).screen,'normal');
 assert.equal(c.step(config,{},now,6000,7*60).screen,'normal');
});
test('low light requires fresh unobstructed monitoring for the full duration and a bright recovery',()=>{
 const c=new night.Controller(),cfg={...config,entry:'light',darkSeconds:10};
 assert.equal(c.step(cfg,sample(100000),100000,6000,0).night,false);
 assert.equal(c.step(cfg,sample(109000,0,{uncertain:true}),109000,6000,0).night,false);
 assert.equal(c.step(cfg,sample(110000),110000,6000,0).night,false);
 assert.equal(c.step(cfg,sample(120000),120000,6000,0).night,true);
 assert.equal(c.step(cfg,{...sample(121000,90),self_illuminated:true},121000,6000,0).night,true);
 assert.equal(c.step(cfg,sample(130000,70),130000,6000,0).night,true);
 assert.equal(c.step(cfg,sample(140000,70),140000,6000,0).night,false);
 assert.equal(c.step(cfg,sample(10000),150000,6000,0).night,false);
});
test('screen lighting holds and expires, ignores playback sound and accepts confirmed approaches',()=>{
 const c=new night.Controller(),cfg={...config,lighting:true,lightMode:'sound',holdSeconds:5};
 assert.equal(c.step(cfg,{audio:[{at:100000,dbfs:-10,playback:true}]},100000,6000,0).screen,'black');
 assert.equal(c.step(cfg,{audio:[{at:101000,dbfs:-10}]},101000,6000,0).screen,'white');
 assert.equal(c.step(cfg,{},105000,6000,0).screen,'white');
 assert.equal(c.step(cfg,{},106001,6000,0).screen,'black');
 const passage={...cfg,lightMode:'passage'};
 assert.equal(c.step(passage,{approaches:[{at:107000,confidence:.89}]},107000,6000,0).screen,'black');
 assert.equal(c.step(passage,{approaches:[{at:108000,confidence:.95}]},108000,6000,0).screen,'white');
});
test('a fresh trigger boosts constant lighting to full brightness for ten seconds',()=>{
 const c=new night.Controller(),cfg={...config,lighting:true,constantLighting:true,lightMode:'passage',brightness:25};
 const approach=at=>({approaches:[{at,confidence:.95}]});
 assert.equal(c.step(cfg,{},100000,6000,0).brightness,.25);
 assert.equal(c.step(cfg,approach(101000),101000,6000,0).brightness,1);
 assert.equal(c.step(cfg,approach(109000),109000,6000,0).brightness,1);
 assert.equal(c.step(cfg,approach(109000),118999,6000,0).brightness,1);
 const expired=c.step(cfg,approach(109000),119000,6000,0);
 assert.equal(expired.screen,'white');
 assert.equal(expired.brightness,.25);
 const constantOnly={...config,lighting:true,lightMode:'constant',brightness:20};
 assert.equal(c.step(constantOnly,approach(120000),120000,6000,0).brightness,.2);
});
test('sound and passage can independently start and extend the same boost',()=>{
 const cfg={...config,lighting:true,lightMode:'passage',soundTrigger:true};
 const sound=at=>({audio:[{at,dbfs:-10}]});
 const motion=at=>sample(at,10,{motion:.1});
 for(const [start,extend] of [[sound,motion],[motion,sound]]){
  const c=new night.Controller();
  assert.equal(c.step(cfg,start(100000),100000,6000,0).brightness,1);
  assert.equal(c.step(cfg,extend(108000),108000,6000,0).brightness,1);
  assert.equal(c.step(cfg,{},117999,6000,0).brightness,1);
  assert.equal(c.step(cfg,{},118000,6000,0).screen,'black');
 }
 const c=new night.Controller();
 assert.equal(c.step({...cfg,soundTrigger:false},sound(100000),100000,6000,0).screen,'black');
 assert.equal(c.step({...cfg,lightMode:'sound'},motion(101000),101000,6000,0).screen,'black');
});
test('capture time rules work without night enabled, off wins overlaps and manual state returns',()=>{
 const rules=[{enabled:true,when:'time',target:'all',action:'on',start:'22:00',end:'07:00'},
 {enabled:true,when:'time',target:'audio',action:'off',start:'23:00',end:'06:00'},
 {enabled:true,when:'night',target:'video',action:'off'}];
 const cfg={...night.defaults,captureRules:rules},manual={audio:false,video:false};
 assert.deepEqual(night.capture(cfg,false,manual,23*60),{audio:false,video:true});
 assert.deepEqual(night.capture(cfg,true,manual,23*60),{audio:false,video:false});
 assert.deepEqual(night.capture(cfg,false,manual,12*60),manual);
 assert.throws(()=>night.validate({...cfg,captureRules:[{...rules[0],end:'99:00'}]}));
});
test('desktop captures provide bounded room telemetry without enabling desktop night display',()=>{
 const n={domain:{roomId:()=> 'study'}},s=new NightSignals(n);
 s.frame('camera',Buffer.alloc(1024,3),.1,100000);
 s.audio('microphone',Buffer.alloc(1024),100000,false);
 const view=s.snapshot();
 assert.equal(view.cameras[0].room_id,'study');
 assert.equal(view.cameras[0].uncertain,true);
 assert.equal(view.audio[0].dbfs,-120);
});
