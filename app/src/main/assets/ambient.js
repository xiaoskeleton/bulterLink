const faceActions=['calm','look-left','happy','curious','look-right','wink','squint','laugh','surprised','nod','sleepy','double-blink','scan','calm'];
let faceAction=0,faceNext=0,standbyMode='',standbyFrameBusy=false,standbyFrameAt=0;
standby=function(){
 const mode=cfg('standby').mode||'black';if(mode==='none')return;
 const panel=$('#standby');if(!panel.hidden&&standbyMode===mode)return;
 standbyMode=mode;panel.className='ambient '+mode;panel.replaceChildren();panel.dataset.mood='calm';
 if(mode==='eyes'){const face=el('div',undefined,'face-stage'),eyes=el('div',undefined,'eyes');eyes.append(el('i',undefined,'eye'),el('i',undefined,'eye'));face.append(eyes);panel.append(face);faceNext=Date.now()+3500}
 if(mode==='camera'){const picture=el('img');picture.id='standby-camera';picture.alt='';panel.append(picture);appendLiveCaptions(panel,state?.id);standbyFrameAt=0}
 if(mode==='scenery'){panel.innerHTML='<svg viewBox="0 0 1600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="ambient-sky" x2="0" y2="1"><stop stop-color="#1d304b"/><stop offset="1" stop-color="#d6a681"/></linearGradient><linearGradient id="ambient-water" x2="0" y2="1"><stop stop-color="#426776"/><stop offset="1" stop-color="#101f31"/></linearGradient></defs><path fill="url(#ambient-sky)" d="M0 0h1600v800H0z"/><circle cx="1180" cy="210" r="54" fill="#f8d9a9"/><path fill="#6d7e8e" d="m-100 640 350-360 290 220 310-290 290 300 310-230 250 430z"/><path fill="#354e65" d="m-100 680 390-290 340 260 310-300 300 250 300-200 250 360z"/><path fill="url(#ambient-water)" d="M0 650q400-60 800 0t800 0v150H0z"/><path class="water-shine" d="M700 720h420m-330 25h290m-200 25h150" stroke="#deb49144" stroke-width="3"/></svg>'}
 panel.hidden=false;panel.onclick=()=>{panel.hidden=true;lastTouch=Date.now()};
};
setInterval(async()=>{
 const panel=$('#standby');if(panel.hidden)return;
 if(standbyMode==='eyes'&&!['thinking','speaking','listening'].includes(document.body?.dataset?.voice)&&Date.now()>=faceNext){panel.dataset.mood=faceActions[faceAction++%faceActions.length];faceNext=Date.now()+4000+(faceAction%3)*1200}
 if(standbyMode==='camera'&&!standbyFrameBusy&&Date.now()-standbyFrameAt>2000){standbyFrameBusy=true;standbyFrameAt=Date.now();try{const r=await api('camera.preview');const img=$('#standby-camera');if(img&&!panel.hidden)img.src='data:image/jpeg;base64,'+r.jpeg}catch{}finally{standbyFrameBusy=false}}
},700);
const previousHomeEvent=window.homeEvent;
window.homeEvent=event=>{previousHomeEvent(event);if(event.type==='voice_stage'){document.body.dataset.voice=event.stage;$('#standby').dataset.mood=event.stage==='thinking'?'focused':event.stage==='speaking'?'laugh':'calm'}if(event.type==='listening'){document.body.dataset.voice=Number(event.until)>Date.now()?'listening':'idle';$('#standby').dataset.mood='curious'}};

let attentionAt=0,attentionBusy=false;
setInterval(async()=>{
 const panel=$('#standby');if(panel.hidden||!cfg('standby').wakeOnAttention||attentionBusy||Date.now()-attentionAt<8000||!state?.resources?.camera)return;
 attentionBusy=true;attentionAt=Date.now();try{const found=await api('attention.check');if(found.facing_terminal&&!panel.hidden){panel.hidden=true;lastTouch=Date.now()}}catch{}finally{attentionBusy=false}
},2000);
