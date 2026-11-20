(function(){
 var defaults={enabled:false,entry:'time',start:'22:00',end:'07:00',darkThreshold:25,darkSeconds:60,screenOff:true,idleSeconds:30,lighting:false,lightMode:'sound',brightness:35,holdSeconds:10,soundThreshold:-30,motionThreshold:.04,captureRules:[]};
 function number(v,min,max){return typeof v==='number'&&isFinite(v)&&v>=min&&v<=max;}
 function oneOf(values,value){return values.indexOf(value)>=0;}
 function validate(c){
  if(!c||typeof c!=='object'||Array.isArray(c))throw Error('夜间设置无效');
  var v={},k;Object.keys(defaults).forEach(function(key){v[key]=defaults[key];});Object.keys(c).forEach(function(key){v[key]=c[key];});
  if(!oneOf(['time','light'],v.entry)||!oneOf(['constant','sound','passage'],v.lightMode))throw Error('夜间模式选项无效');
  if(v.constantLighting===undefined)v.constantLighting=v.lightMode==='constant';
  if(v.soundTrigger===undefined)v.soundTrigger=v.lightMode==='sound';
  ['start','end'].forEach(function(key){if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v[key]))throw Error('请填写有效时间');});
  if(v.start===v.end)throw Error('夜间开始和结束时间不能相同');
  var limits=[['darkThreshold',1,90],['darkSeconds',10,1800],['idleSeconds',5,1800],['brightness',1,100],['holdSeconds',5,1800],['soundThreshold',-80,0],['motionThreshold',.001,1]];
  limits.forEach(function(row){if(!number(v[row[0]],row[1],row[2]))throw Error('夜间模式数值超出范围：'+row[0]);});
  ['enabled','screenOff','lighting','constantLighting','soundTrigger'].forEach(function(key){if(typeof v[key]!=='boolean')throw Error('夜间模式开关无效');});
  if(!Array.isArray(v.captureRules)||v.captureRules.length>24)throw Error('最多配置24条音视频时段');
  v.captureRules.forEach(function(r){
   if(!r||typeof r.enabled!=='boolean'||!oneOf(['time','night'],r.when)||!oneOf(['audio','video','all'],r.target)||!oneOf(['on','off'],r.action))throw Error('音视频时段无效');
   if(r.when==='time'&&(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(r.start)||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(r.end)||r.start===r.end))throw Error('音视频时间段无效');
  });
  return v;
 }
 function luminance(values){
  if(!values||!values.length)return null;
  var total=0,squares=0,dark=0;
  for(var i=0;i<values.length;i++){var v=Number(values[i])&255;total+=v;squares+=v*v;if(v<12)dark++;}
  var mean=total/values.length;
  return{light:mean/255*100,contrast:Math.sqrt(Math.max(0,squares/values.length-mean*mean)),dark_fraction:dark/values.length};
 }
 function timeWindow(start,end,minute){
  function parse(s){return Number(s.slice(0,2))*60+Number(s.slice(3));}
  var a=parse(start),b=parse(end);return a<b?minute>=a&&minute<b:minute>=a||minute<b;
 }
 function Controller(){this.darkSince=0;this.brightSince=0;this.byLight=false;this.until=0;this.lastNight=false;this.signature='';}
 Controller.prototype.step=function(raw,signals,now,idleMs,minute){
  var c=validate(raw),signature=JSON.stringify(c);
  if(this.signature!==signature){this.signature=signature;this.darkSince=0;this.brightSince=0;this.byLight=false;this.until=0;}
  var cameras=(signals.cameras||[]).filter(function(v){return v.monitoring!==false&&v.at<=now+2000&&now-v.at<6000;});
  var usable=cameras.filter(function(v){return !v.blocked&&!v.uncertain;});
  if(signals.self_illuminated){this.darkSince=0;this.brightSince=0;}
  else if(!usable.length){this.darkSince=0;this.brightSince=0;this.byLight=false;}
  else if(usable.some(function(v){return v.light>c.darkThreshold+8;})){
   this.darkSince=0;if(!this.brightSince)this.brightSince=now;
   if(now-this.brightSince>=Math.min(c.darkSeconds*1000,30000))this.byLight=false;
  }else if(usable.every(function(v){return v.light<=c.darkThreshold;})){
   this.brightSince=0;if(!this.darkSince)this.darkSince=now;
   if(now-this.darkSince>=c.darkSeconds*1000)this.byLight=true;
  }else{this.darkSince=0;this.brightSince=0;}
  var night=c.enabled&&(c.entry==='time'?timeWindow(c.start,c.end,minute):this.byLight);
  if(night!==this.lastNight){this.until=0;this.lastNight=night;}
  var triggers=[];
  if(night&&c.lighting&&c.soundTrigger)triggers=(signals.audio||[]).filter(function(v){
   return now-v.at<2500&&v.at<=now+2000&&!v.playback&&v.dbfs>=c.soundThreshold;
  });
  if(night&&c.lighting&&c.lightMode==='passage'){
   var movement=usable.filter(function(v){return v.motion>=c.motionThreshold;});
   var approach=(signals.approaches||[]).filter(function(v){return now-v.at<15000&&v.at<=now+2000&&v.confidence>=.9;});
   triggers=triggers.concat(movement,approach);
  }
  for(var i=0;i<triggers.length;i++)this.until=Math.max(this.until,Math.min(now,triggers[i].at)+c.holdSeconds*1000);
  var boosted=this.until>now,light=night&&c.lighting&&(c.constantLighting||boosted),idle=idleMs>=c.idleSeconds*1000;
  return{night:night,screen:night&&idle?(light?'white':c.screenOff?'black':'normal'):'normal',brightness:boosted?1:c.brightness/100,
   monitoring:cameras.length,usable:usable.length,dark_for_ms:this.darkSince?now-this.darkSince:0};
 };
 function capture(raw,night,manual,minute){
  var c=validate(raw),result={audio:!!manual.audio,video:!!manual.video};
  ['audio','video'].forEach(function(target){
   var matching=c.captureRules.filter(function(r){return r.enabled&&(r.target===target||r.target==='all')&&(r.when==='night'?night:timeWindow(r.start,r.end,minute));});
   if(matching.length)result[target]=!matching.some(function(r){return r.action==='off';});
  });
  return result;
 }
 var api={defaults:defaults,validate:validate,luminance:luminance,timeWindow:timeWindow,capture:capture,Controller:Controller};
 if(typeof module==='object'&&module.exports)module.exports=api;else this.NightMode=api;
}).call(this);
