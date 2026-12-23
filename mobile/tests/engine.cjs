// Test the actual Expo protocol worker against two in-memory Android USB peers.
// Uses a temporary test room. The diagnostics never log room keys or user messages.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {chromium} = require('playwright');
const root=path.resolve(__dirname,'../..');
const assets=process.env.LORAPHONE_TEST_ASSETS;
const url='https://appassets.androidplatform.net/index.html?usb=1';
const inbox={A:[],B:[]};
const errors=[];
let tx=0;
async function open(browser,side) {
  const page=await browser.newPage();
  page.setDefaultTimeout(16000);
  page.on('pageerror',e=>errors.push(e.message.slice(0,100)));
  await page.route('**/*', async route=>{
    const req=new URL(route.request().url());
    if(req.origin!==new URL(url).origin || !/^\/[a-z.-]+$/.test(req.pathname)) {
      errors.push('unexpected URL');return route.abort();
    }
    const file=req.pathname==='/index.html'?'engine.html':req.pathname.slice(1);
    const source=assets ? path.join(assets,file) : path.join(root,
      file.startsWith('engine.')?'mobile/native':'loraphone',file);
    return route.fulfill({path:source,headers:{'content-security-policy':"default-src 'none'; script-src 'self'; connect-src 'none'; base-uri 'none'"}});
  });
  await page.exposeFunction('exchangeWithBoard',async raw=>{
    const {op,line}=JSON.parse(raw);
    if(op!=='write') return [];
    const cmd=line.trim();
    if(!cmd) return [];
    if(cmd==='LORA?')return ['LORA 1 SF6 812500 2441400 8'];
    if(cmd==='LORAINBOX?')return ['LORAINBOX 1'];
    if(cmd.startsWith('LORAPULL ')) {
      const i=Number.parseInt(cmd.split(' ')[1],16);
      if (!inbox[side][i]) await new Promise(r=>setTimeout(r,45));
      return inbox[side][i]?['LORABUF '+(i+1).toString(16).padStart(8,'0')+' '+inbox[side][i]]:['LORANONE'];
    }
    if(cmd.startsWith('LORAPING ')) {
      const frame=cmd.split(' ')[1];
      assert.match(frame,/^[0-9a-f]{16}$/);
      inbox[side==='A'?'B':'A'].push(frame);
      tx++;
      return ['TXFIXEND 32 cycles 100 for 13312','LORAREADY','LORADATA '+frame,'LORAEND 3 2 2 0'];
    }
    throw Error('unexpected radio instruction');
  });
  await page.addInitScript(id=>{
    localStorage.setItem('loraphone:/:side',id);
    window.attached=true;
    window.activity={partial:false,confirming:false};
    window.LoRaUI={state:s=>{
      window.view=JSON.parse(s);
      if (view.receiving && view.incomingProgress > 0 && view.incomingParts > view.incomingProgress &&
          view.messages.length===0) window.activity.partial=true;
      if (view.receiptBusy) window.activity.confirming=true;
    },devices:()=>window.devicesOpened=true};
    window.LoRaDroid={postMessage:async raw=>{
      const send=window.loraNativeEvent;
      const {op,id}=JSON.parse(raw);
      if (!window.attached && op!=='close') return send({id,ok:false,code:'usb_no_device',error:'Sin placa.'});
      const lines=await window.exchangeWithBoard(raw);
      if(send!==window.loraNativeEvent) return;
      send({id,ok:true});
      for (const line of lines) send({line});
    }};
  },side);
  await page.goto(url);
  await page.waitForFunction(()=>window.view?.ready);
  return page;
}
const dispatch=(page,action,value='')=>page.evaluate(([op,v])=>window.command(op,v),[action,value]);
const state=page=>page.evaluate(()=>window.view);
const draft=(p,seq,value)=>dispatch(p,'draft',JSON.stringify({seq,text:value}));
const type=(p,seq,value)=>draft(p,seq,value).then(()=>dispatch(p,'send',value));
async function run() {
  const browser=await chromium.launch({channel:process.env.BENCH_BROWSER || 'chrome'});
  try{
    const [a,b]=await Promise.all([open(browser,'A'),open(browser,'B')]);
    await dispatch(a,'generate');
    const key=(await state(a)).generatedCode;
    assert(key&&key.length===56);
    for (const p of [a,b]) await dispatch(p,'join',key);
    assert((await state(a)).fingerprint===(await state(b)).fingerprint);
    assert.equal((await state(a)).storage,'saved');
    await Promise.all([dispatch(a,'connect'),dispatch(b,'connect')]);
    await type(a,1,'saludo');
    await b.waitForFunction(()=>view.messages.some(m=>m.text==='saludo'&&m.status==='delivered'));
    await a.waitForFunction(()=>view.messages[0]?.status==='delivered');
    assert.deepEqual(await b.evaluate(()=>window.activity),{partial:true,confirming:true});
    console.log('Incoming fragment progress and authenticated app receipt after board echoes');
    await dispatch(b,'echo','true');
    await type(a,2,'hola');
    await a.waitForFunction(()=>view.messages.some(m=>m.from==='B'&&m.text.startsWith('Eco B · ')));
    await b.waitForFunction(()=>view.messages.some(m=>m.from==='B'&&m.status==='delivered'));
    await b.waitForFunction(()=>!view.busy&&!view.receiptBusy);
    await a.waitForFunction(()=>!view.busy&&!view.receiptBusy);
    assert.equal((await state(a)).messages.length,3);
    await type(a,3,'corte de prueba');
    await a.waitForFunction(()=>view.messages.at(-1).status==='sending'&&view.messages.at(-1).progress>0);
    await a.evaluate(()=>{window.attached=false;window.loraNativeEvent({disconnected:true,code:'usb_detached',error:'Se desconectó la C3.'});});
    await a.waitForFunction(()=>!view.connected&&!view.connecting&&view.messages.at(-1).status==='failed');
    await draft(a,4,' guardado ');
    await dispatch(a,'suspend');
    const count=tx;
    await a.reload();
    await a.waitForFunction(()=>window.view?.ready&&view.connected);
    assert.equal((await state(a)).messages.length,4);
    assert.equal((await state(a)).messages.at(-1).status,'failed');
    assert((await state(a)).draft===' guardado ');
    await a.waitForTimeout(720);
    assert.equal(tx,count,'no automatic resend after USB loss');
    assert.equal((await state(a)).messages.length,4,'no duplicate inbox replay');
    await dispatch(a,'disconnect');
    await dispatch(a,'side','B');
    assert.equal((await state(a)).messages.length,0);
    await dispatch(a,'side','A');
    assert.equal((await state(a)).messages.length,4);
    assert((await state(a)).draft===' guardado ');
    await dispatch(a,'devices');
    assert(await a.evaluate(()=>devicesOpened));
    await dispatch(a,'resume');
    await dispatch(a,'clearHistory');
    await a.reload();
    await a.waitForFunction(()=>window.view?.ready);
    assert((await state(a)).linked);
    assert.equal((await state(a)).messages.length,0);
    await dispatch(a,'connect');
    await a.waitForFunction(()=>view.connected);
    await a.waitForTimeout(1100);
    assert.equal((await state(a)).messages.length,0,'a retained C3 inbox cannot undo an explicit clear');
    await dispatch(a,'disconnect');
    await dispatch(a,'forget');
    assert(!(await state(a)).linked);
    assert.deepEqual(errors,[]);
    console.log('Echo, encrypted transcript, USB loss, interruption, reload, sides, clear and forget passed');
  } catch(e) {
    console.error(e.message.slice(0,330),e.stack?.split('\n').slice(-3).join('\n'),errors);
    for(const c of browser.contexts())for(const p of c.pages()){
      const u=await state(p).catch(()=>null);
      if(u) console.error({side:u.side, ready:u.ready,linked:u.linked,usb:u.connected,busy:u.busy,states:u.messages?.map(m=>m.status),storage:u.storage,error:u.error});
    }
    process.exitCode=1;
  } finally {await browser.close();}
}
run();
