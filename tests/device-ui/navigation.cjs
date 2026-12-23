// Playwright on localhost exercises the real service worker under a Pages-style scope.
// Only static UI assets are available. Both radio interfaces are simulated.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const playwright = require('playwright');
const engine = process.argv[2] || 'chromium';
const src = path.resolve(__dirname,'../../loraphone');
const out = path.resolve(__dirname,'../../build/device-ui');
const scope = '/esp32c3-lora/';
const shell = ['index.html','app.js','link.js','room.js','setup.js','history.js','qr.js','style.css','wire.js',
  'manifest.webmanifest','mark.svg','icon-192.png','icon-512.png','direct.js','serial.js','portable.js',
  'devices.html','devices.css','devices.js','device-api.js','device-crypto.js'];
const mime = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml',
  '.webmanifest':'application/manifest+json','.png':'image/png'};
const direct = 'export ' + class Direct {
  static supported() { return true; }
  async connect() { this.connected=true; }
  async close() { this.connected=false; }
  async snapshot() {
    return {connected:this.connected, busy:this.message?.status==='sending',messages:this.message?[this.message]:[]};
  }
  async send(from,text) {
    await new Promise(done=>window.finishPreparing=done);
    this.message={from,to:from==='A'?'B':'A',text,createdAt:new Date().toISOString(),status:'sending',id:1,parts:12,progress:0};
    window.finishSending=()=>{this.message.progress=12;this.message.status='delivered';};
    return {...this.message};
  }
}.toString();
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  const name=url.pathname.slice(scope.length);
  if(!url.pathname.startsWith(scope)||(!shell.includes(name)&&name!=='sw.js')||req.method!=='GET') {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200,{'Content-Type':mime[path.extname(name)],'Cache-Control':'no-store'});
  if (name==='direct.js') return res.end(direct);
  if (name==='device-api.js') return res.end(fs.readFileSync(path.join(__dirname,'fixture.mjs')));
  if (name==='device-crypto.js') return res.end('export {};');
  res.end(fs.readFileSync(path.join(src,name)));
});
const errors=[];
const ready = p=>p.waitForFunction(()=>document.querySelector('#open-room')?.disabled===false);
async function launch(browser,native=false) {
  const p=await browser.newPage({viewport:{width:390,height:850},locale:'es-AR'});
  p.setDefaultTimeout(6500);
  await p.addInitScript(native=>{
    window.fixture={native:native?'android':false};
    window.calls=[];
    if (native) window.LoRaDroid={};
  },native);
  p.on('pageerror',e=>errors.push(e.message));
  return p;
}

async function offline(browser,base) {
  const p=await launch(browser);
  const ctx=p.context();
  await p.goto(base+'devices.html?setup=1');
  await p.locator('#setup').waitFor();
  if(engine!=='chromium' && !await p.evaluate(()=>'serviceWorker' in navigator)) {
    console.log('SKIP service worker unavailable in this engine');
    return p.close();
  }
  await p.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  const status=await p.evaluate(async()=>{
    const worker=(await navigator.serviceWorker.ready).active;
    const port=new MessageChannel();
    const offline=await new Promise(resolve=>{
      port.port1.onmessage=e=>resolve(e.data.offline);
      worker.postMessage('check-offline',[port.port2]);
    });
    const cache=await caches.open((await caches.keys()).find(k=>k.startsWith('loraphone:')));
    return {offline,urls:(await cache.keys()).map(r=>r.url).sort()};
  });
  assert.equal(status.offline,true);
  assert.deepEqual(status.urls,shell.map(name=>base+name).sort());
  await ctx.setOffline(true);
  await p.reload();
  await p.locator('#setup').waitFor();
  await p.click('#dismiss');
  await p.click('#messages');
  await ready(p);
  await p.click('#devices-link');
  await p.locator('#first').waitFor();
  assert.equal(await p.isVisible('#setup'),false);
  const leaked=await p.evaluate(async()=>{
    const paths=['./flash.html','./flash-bundle.js','./firmware/esp_sdr.bin','./api/status',
      './devices.html?other=1','./devices.js?setup=1','./devices.html'];
    const tests=await Promise.all(paths.map(async url=>{
      const headers=url==='./devices.html'?{Authorization:'Bearer test'}:{};
      try{return (await fetch(url,{headers})).ok;}catch{return false;}
    }));
    return paths.filter((_,i)=>tests[i]);
  });
  assert.deepEqual(leaked,[]);
  await ctx.close();
  console.log('OK standalone worker, '+shell.length+' exact shell files, offline provisioning and chat, excluded requests');
}

async function toolbar(p,label) {
  for(const [width,height] of [[320,640],[365,750],[390,820],[441,800],[481,860],[786,720],[825,390],[1300,860]]) {
    await p.setViewportSize({width,height});
    await p.waitForFunction(()=>document.body.classList.contains('tight')===(innerHeight<436));
    const issues=await p.evaluate(()=>{
      const panel=document.querySelector('#radio-tools');
      const controls=[panel,...panel.children];
      const results=controls.filter(el=>el.clientWidth && (el.scrollWidth>el.clientWidth+1||el.getBoundingClientRect().right>innerWidth))
        .map(el=>[el.id||el.className,el.scrollWidth,el.clientWidth]);
      const link=document.querySelector('#devices-link');
      if(!link.offsetWidth||link.hasAttribute('target')||link.getAttribute('href')!=='./devices.html') results.push('link missing');
      return results;
    });
    if([320,390,786].includes(width)) await p.locator('#radio-tools').screenshot({path:path.join(out,engine+'-toolbar-'+label+'-'+width+'.png')});
    assert.deepEqual(issues,[],label+' '+width+' toolbar '+JSON.stringify(issues));
  }
}

async function links(browser,base,native) {
  const p=await launch(browser,native);
  const label=native?'native':'web';
  await p.goto(base+'index.html?usb=1');
  await ready(p);
  await toolbar(p,label);
  await p.click('#devices-link');
  await p.locator('#first').waitFor();
  assert.deepEqual(await p.evaluate(()=>window.calls),[]);
  assert.equal(await p.isVisible('#provision'),!native);
  await p.goto(base+'index.html?usb=1');
  await ready(p);
  await p.click('#start-room');
  await p.click('#generate');
  await p.click('#accept-code');
  await p.click('#empty .connect-direct');
  await p.locator('#usb-control').waitFor();
  await toolbar(p,label+'-connected');
  await p.fill('#draft','Mensaje de prueba');
  await p.click('#submit');
  await p.waitForFunction(()=>Boolean(window.finishPreparing));
  for(const phase of ['preparing','sending']) {
    assert.equal(await p.locator('#devices-link').getAttribute('aria-disabled'),'true');
    await p.evaluate(()=>document.querySelector('#devices-link').click());
    assert.equal(new URL(p.url()).pathname,scope+'index.html');
    if (phase==='preparing') {
      await p.evaluate(()=>window.finishPreparing());
      await p.waitForFunction(()=>Boolean(window.finishSending));
    } else await p.evaluate(()=>window.finishSending());
  }
  await p.waitForFunction(()=>!document.querySelector('#devices-link').inert);
  await p.click('#devices-link');
  await p.locator('#connect-gateway').waitFor();
  await p.context().close();
  console.log('OK '+label+' navigation without a room, eight viewport sizes, send lock and release');
}

async function run() {
  fs.mkdirSync(out,{recursive:true});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port+scope;
  const browser=await playwright[engine].launch(engine==='chromium'?{channel:'chrome'}:{});
  try {
    await offline(browser,base);
    await links(browser,base,false);
    await links(browser,base,true);
    assert.deepEqual(errors,[]);
  } catch(e){
    console.error(errors);
    for(const ctx of browser.contexts()) for(const p of ctx.pages()) {
      await p.screenshot({path:path.join(out,engine+'-navigation-failed.png')});
    }
    throw e;
  } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
