import {spawn} from 'node:child_process';
import fs from 'node:fs';
const OUT=process.argv[3], DUR=47, FPS=30, STEP=Number(process.argv[4]||1);
const only=process.argv[5]?process.argv[5].split(',').map(Number):null;
fs.mkdirSync(OUT,{recursive:true});
const edge=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--hide-scrollbars','--remote-debugging-port=9333','--window-size=1280,720','--user-data-dir='+OUT+'/_prof','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let tgt;for(let i=0;i<50;i++){try{const r=await fetch('http://127.0.0.1:9333/json');tgt=(await r.json()).find(x=>x.type==='page');if(tgt)break;}catch{}await sleep(200);}
const ws=new WebSocket(tgt.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let id=0;const pend={};ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pend[m.id]){pend[m.id](m.result);delete pend[m.id];}};
const send=(method,params={})=>new Promise(r=>{const i=++id;pend[i]=r;ws.send(JSON.stringify({id:i,method,params}));});
await send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
await send('Page.navigate',{url:'file:///'+process.argv[2].replace(/\\/g,'/')});
await sleep(1500);
const N=DUR*FPS;
for(let f=0;f<N;f++){
  if(only&&!only.includes(f))continue;
  if(!only&&f%STEP)continue;
  await send('Runtime.evaluate',{expression:`render(${f/FPS})`});
  const r=await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(`${OUT}/f${String(f).padStart(5,'0')}.png`,Buffer.from(r.data,'base64'));
}
ws.close();edge.kill();process.exit(0);
