// Run from repo root with Node 22+, Playwright and Chrome. Optional WebKit via 'webkit'.
// For accessibility checks, set DEVICE_UI_AXE to a local axe-core/axe.min.js file.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const pw = require('playwright');
const engine = process.argv[2] || 'chromium';
const src = path.resolve(__dirname,'../../loraphone');
const out = path.resolve(__dirname,'../../build/device-ui');
const origin = 'https://loraphone.invalid';
const errors=[];
const files = new Set(['devices.html','devices.css','devices.js','mark.svg']);
fs.mkdirSync(out,{recursive:true});
const calls = page=>page.evaluate(()=>window.calls);
const patch = (page,change)=>page.evaluate(p=>Object.assign(window.fixture,p),change);
const events = (page,...events)=>page.evaluate(names=>names.forEach(n=>window.dispatchEvent(new Event('loraphone-'+n))),events);
const shown = (page,sel,text)=>page.locator(sel).filter({hasText:text}).first().waitFor();
const snap = async (page,name)=> {
  if (process.env.DEVICE_UI_AXE && /^(empty-375|setup-mobile|desktop|mobile-timeout|manage|ios-dark|grant-unplugged|secret)$/.test(name)) {
    if (!await page.evaluate(()=>Boolean(window.axe))) {
      await page.addScriptTag({path:path.resolve(process.env.DEVICE_UI_AXE)});
    }
    const violations=await page.evaluate(async()=> (await window.axe.run()).violations.map(v=>[
      v.id,v.nodes.map(n=>[n.target,n.failureSummary])
    ]));
    if (violations.length) errors.push({name,violations});
  }
  await page.screenshot({path:path.join(out,engine+'-'+name+'.png')});
  const overflow=await page.evaluate(()=>[...document.querySelectorAll('body,main,.library,aside,.device,.response,dialog,#setup,button,select')].filter(x=>x.clientWidth && x.scrollWidth>x.clientWidth+1).map(x=>[x.tagName,x.id||x.className,x.scrollWidth,x.clientWidth]));
  assert.deepEqual(overflow,[],name+' overflows horizontally '+JSON.stringify(overflow));
};
async function setup(browser, options={}) {
  const viewport={width:options.width||390,height:options.height||844};
  const page=await browser.newPage({viewport,serviceWorkers:'block',locale:'es-AR',colorScheme:options.dark?'dark':'light'});
  page.setDefaultTimeout(3800);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(fixture=>{
    window.fixture=fixture;
    window.calls=[];
    if (fixture.native==='ios') window.webkit={messageHandlers:{LoRaNative:{}}};
    if (fixture.native==='android') window.LoRaDroid={};
  },options);
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()), name=url.pathname.slice(1);
    if (url.origin===origin && files.has(name)) return route.fulfill({path:path.join(src,name)});
    if (url.origin===origin && name==='device-api.js') return route.fulfill({
      contentType:'application/javascript',path:path.join(__dirname,'fixture.mjs')});
    if (url.origin===origin && name==='favicon.ico') return route.fulfill({status:204});
    errors.push('Unexpected resource '+name);
    return route.abort();
  });
  await page.goto(origin+'/devices.html'+(options.setup?'?setup=1':''));
  await page.waitForFunction(()=>!document.querySelector('#import-code').disabled);
  assert.deepEqual(await calls(page),[]);
  assert.equal(await page.locator('#messages').getAttribute('href'),'./index.html');
  return page;
}

async function configure(browser) {
  const p=await setup(browser,{setup:true,board:'unconfigured'});
  await shown(p,'#dialog-title','Configurar por USB');
  await snap(p,'setup-mobile');
  assert.equal(await p.locator('#save').isDisabled(),true);
  assert.equal(await p.inputValue('#pin'),'3');
  assert.equal(await p.inputValue('#aux'),'1');
  assert.deepEqual(await p.locator('#pin option').allTextContents(),[0,1,3,4,5].map(n=>'GPIO '+n));
  await p.click('#setup-connect');
  await shown(p,'#setup-state','sin configurar');
  await p.check('#consent');
  await p.evaluate(()=>window.apiFixture.unplug());
  await shown(p,'#panel-alert','desconectó');
  assert.equal(await p.isChecked('#consent'),false);
  assert.equal(await p.locator('#save').isDisabled(),true);
  await p.click('#setup-connect');
  await p.fill('#name','Luz del patio');
  await p.check('#consent');
  await p.selectOption('#pin','0');
  assert.equal(await p.isChecked('#consent'),false);
  await p.selectOption('#aux','0');
  await shown(p,'#pin-detail','nivel bajo');
  await p.check('#consent');
  await p.click('#save');
  await shown(p,'#panel-alert','Mantené BOOT');
  assert.equal(await p.locator('#save').isDisabled(),true);
  assert.equal(await p.locator('#device-list article').count(),0);
  await patch(p,{boot:true});
  await p.check('#consent');
  await p.click('#save');
  await shown(p,'#saved-info','Luz del patio');
  assert.deepEqual((await calls(p)).at(-1),['configure',{board:'output',name:'Luz del patio',kind:1,pin:0,aux:0}]);
  assert.equal(await p.inputValue('#code'),'');
  await p.click('#saved-code');
  assert.equal(await p.inputValue('#code'),'TEST-OWNER-BACKUP');
  await snap(p,'secret');
  await p.click('#dismiss');
  assert.equal(await p.inputValue('#code'),'');
  assert.equal(await p.locator('[data-act=on]').isDisabled(),true);
  await p.click('#configure');
  await p.selectOption('#kind','2');
  assert.equal(await p.locator('#pin option').count(),8);
  await p.selectOption('#kind','3');
  assert.deepEqual(await p.locator('#pin option').allTextContents(),[0,1,3,4].map(n=>'GPIO '+n));
  assert.equal(await p.isVisible('#aux'),false);
  for(const kind of ['4','5','6']){
    await p.selectOption('#kind',kind);
    assert.equal(await p.inputValue('#pin'),'3');
    assert.equal(await p.inputValue('#aux'),'4');
    await p.selectOption('#pin','4');
    assert.notEqual(await p.inputValue('#aux'),'4');
  }
  await p.fill('#name','Luz ambiente');
  await p.selectOption('#aux','6');
  await p.check('#consent');
  await p.click('#save');
  await shown(p,'#saved-info','Luz ambiente');
  assert.deepEqual((await calls(p)).at(-1),['configure',{board:'output',name:'Luz ambiente',kind:6,pin:4,aux:6}]);
  await p.click('#dismiss');
  for(const board of ['forwarder','gateway']) {
    await p.click('#configure');
    await p.selectOption('#role',board);
    assert.equal(await p.isVisible('#output-fields'),false);
    await p.check('#consent');
    await p.click('#save');
    await shown(p,'#dialog-title','Configuración guardada');
    assert.deepEqual((await calls(p)).at(-1),['configure',{board}]);
    assert.equal(await p.isVisible('#saved-code'),false);
    await p.click('#dismiss');
  }
  await p.close();
  console.log('OK USB provisioning, role changes, pin constraints, hardware consent, privacy');
}

async function control(browser) {
  const p=await setup(browser,{width:1366,height:960,records:'all'});
  await snap(p,'unconnected');
  await p.click('#connect-gateway');
  await shown(p,'#connection-state','Mando conectado');
  assert.deepEqual(await calls(p),[['connect']]);
  const first=p.locator('#device-0');
  await first.locator('[data-act=read]').click();
  await shown(p,'#device-0 .response','Salida apagada');
  await patch(p,{wait:500,hops:1});
  await first.locator('[data-act=on]').click();
  await shown(p,'#device-0 .response','Esperando');
  assert.equal(await p.locator('#app').evaluate(n=>n.inert),true);
  assert.doesNotMatch(await first.textContent(),/Salida (encendida|apagada)/);
  await p.evaluate(()=>document.querySelector('#device-1 [data-act=read]').click());
  await shown(p,'#device-0 .response','Salida encendida');
  assert.equal((await calls(p)).filter(([type])=>type==='act').length,2);
  assert.match(await first.locator('.response').textContent(),/Última respuesta.*1 repetidor.*3,08 s/);
  const expected=['Contacto activo','4095','23,45 °C','−5','98,55 lx'];
  for(let i=1;i<6;i++) {
    await patch(p,{wait:10,hops:i%3});
    await p.click('#device-'+i+' [data-act=read]');
    if (i===4) await shown(p,'#device-4 .response',/[-−]5,25 °C/);
    else await shown(p,'#device-'+i+' .response',expected[i-1]);
  }
  await shown(p,'#device-2 .response','2 repetidores');
  await shown(p,'#device-3 .response','Directo');
  await p.evaluate(()=>window.scrollTo(0,0));
  await snap(p,'desktop');
  await patch(p,{fail:true});
  await first.locator('[data-act=off]').click();
  await shown(p,'#device-0 .response','Sin confirmar');
  assert.doesNotMatch(await first.textContent(),/Salida (encendida|apagada)/);
  await p.setViewportSize({width:320,height:670});
  await p.evaluate(()=>window.scrollTo(0,0));
  await snap(p,'mobile-timeout');
  await patch(p,{reverse:true});
  await first.locator('[data-act=read]').focus();
  await p.keyboard.press('Enter');
  await shown(p,'#device-5 .response','Sin confirmar');
  await shown(p,'#device-5 h2','Luz del patio');
  assert.equal(await p.locator('#device-5 [data-act=read]').evaluate(el=>document.activeElement===el),true);
  assert.doesNotMatch(await first.textContent(),/Sin confirmar/);
  await patch(p,{fail:false,malformed:true});
  await p.click('#device-5 [data-act=off]');
  await shown(p,'#device-0 .response','respuesta incompleta');
  assert.doesNotMatch(await first.textContent(),/Salida (encendida|apagada)/);
  await patch(p,{reverse:false,malformed:false,unplug:true});
  await p.click('#device-1 [data-act=read]');
  await shown(p,'#device-1 .response','Sin confirmar');
  assert.equal(await p.locator('#device-0 [data-act=on]').isDisabled(),true);
  await p.close();
  console.log('OK relay and sensor states, route, concurrent action guard, timeouts, reordering and malformed replies');
}

async function unplug(browser) {
  const p=await setup(browser,{native:'android',setup:true,records:'shared',width:320,height:690,unplug:true});
  assert.equal(await p.isVisible('#setup'),false);
  assert.equal(await p.isVisible('#provision'),false);
  await shown(p,'#connect-gateway','C3 por USB');
  await p.click('#connect-gateway');
  await p.click('.options');
  await p.click('#add-grant');
  await p.click('#grant-go');
  await shown(p,'#panel-alert','confirmación');
  assert.equal(await p.inputValue('#code'),'');
  assert.equal(await p.locator('#grants li').count(),2);
  assert.equal(await p.locator('#add-grant').isDisabled(),true);
  assert.equal(await p.locator('#refresh-grants').isDisabled(),true);
  await snap(p,'grant-unplugged');
  await p.click('#dismiss');
  await shown(p,'#connection-state','Conectá tu C3');
  await p.click('#connect-gateway');
  await p.evaluate(()=>window.apiFixture.unplug());
  await shown(p,'#connection-alert','desconectó');
  assert.equal(await p.locator('[data-act=on]').isDisabled(),true);
  await p.close();
  console.log('OK Android import and control only, lost USB during an invitation');
}

async function share(browser) {
  const p=await setup(browser,{records:'shared',width:390,height:800});
  await p.click('.options');
  assert.equal(await p.locator('#add-grant').isDisabled(),true);
  await p.click('#dismiss');
  await p.click('#connect-gateway');
  await p.click('.options');
  await snap(p,'manage');
  await p.click('#refresh-grants');
  await shown(p,'#panel-notice','confirmados');
  assert.equal(await p.locator('#panel-notice.wait').count(),0);
  await p.click('#add-grant');
  await p.fill('#guest','<b>Uno</b>');
  assert.equal(await p.inputValue('#permission'),'view');
  await p.selectOption('#permission','control');
  await p.click('#grant-go');
  await p.locator('#secret').waitFor();
  assert.equal(await p.inputValue('#code'),'TEST-INVITATION-2');
  assert.deepEqual((await calls(p)).at(-1),['grant','test0',{slot:2,role:'control',label:'<b>Uno</b>'}]);
  await p.keyboard.press('Escape');
  await p.locator('#device-dialog').waitFor({state:'hidden'});
  await p.click('.options');
  assert.equal(await p.locator('#grants b').count(),0);
  assert.equal(await p.inputValue('#code'),'');
  await p.getByRole('button',{name:'Ver código · Acceso 3'}).click();
  await shown(p,'#panel-alert','copia local');
  await p.click('#add-grant');
  await p.click('#grant-go');
  await p.locator('#secret').waitFor();
  await p.click('#dismiss');
  await p.click('.options');
  assert.equal(await p.locator('#add-grant').isDisabled(),true);
  await p.getByRole('button',{name:'Revocar · Ana'}).click();
  await patch(p,{fail:true});
  await p.click('#confirm-go');
  await shown(p,'#panel-alert','revocación');
  assert.equal(await p.locator('#grants li').count(),4);
  await patch(p,{fail:false});
  await p.click('#confirm-go');
  await shown(p,'#panel-notice','revocado');
  assert.equal(await p.locator('#panel-notice.wait').count(),0);
  assert.equal(await p.locator('#grants li').count(),3);
  await p.click('#remove');
  await p.click('#confirm-go');
  await shown(p,'#notice','Se quitó');
  assert.deepEqual((await calls(p)).at(-1),['remove','test0']);
  assert.equal(await p.locator('article').count(),0);
  await p.close();
  console.log('OK owner invitations, permission selection, four slots, revoke confirmation and local deletion');
}

async function guest(browser) {
  const p=await setup(browser,{native:'ios',setup:true,session:true,records:'guests',dark:true,width:320,height:700});
  assert.equal(await p.isVisible('#setup'),false);
  assert.equal(await p.isVisible('#provision'),false);
  await shown(p,'#connect-gateway','USB MIDI');
  await shown(p,'#storage-note','temporal');
  await p.click('#connect-gateway');
  assert.equal(await p.locator('[data-act=on]').count(),0);
  await p.locator('.options').first().click();
  assert.equal(await p.isVisible('#owner'),false);
  await p.click('#dismiss');
  await p.click('#import-code');
  await p.fill('#token','  ');
  await p.click('#import');
  assert.equal(await p.locator('#token').evaluate(el=>el.validity.customError),true);
  await p.fill('#token','incorrect');
  await p.click('#import');
  await shown(p,'#panel-alert','no es válido');
  assert.equal(await p.inputValue('#token'),'');
  await patch(p,{guestName:'123456789012345678901234567890123456'});
  await p.fill('#token','shared-guest');
  await p.click('#import');
  await shown(p,'#notice','se agregó');
  assert.equal(await p.inputValue('#token'),'');
  assert.equal(await p.locator('[data-act=on]').count(),1);
  await snap(p,'ios-dark');
  await patch(p,{wait:300});
  await p.locator('[data-act=on]').click();
  await events(p,'suspend','suspend','resume','resume');
  await p.waitForTimeout(470);
  assert.equal(await p.locator('[data-act=on]').isDisabled(),true);
  assert.doesNotMatch(await p.locator('#device-list').textContent(),/Salida encendida/);
  assert.equal((await calls(p)).filter(([v])=>v==='act').length,1);
  await p.close();
  console.log('OK native lifecycle, no USB configuration, guest permissions, password cleanup, stale reply');
}

async function sizes(browser) {
  for(const [width,height] of [[320,605],[375,805],[476,895],[785,420],[1366,900]]) {
    const p=await setup(browser,{width,height});
    await snap(p,'empty-'+width);
    assert.equal(await p.locator('#install').getAttribute('href'),'./flash.html?next=devices');
    await p.click('#first');
    await p.selectOption('#kind','4');
    await snap(p,'setup-'+width);
    await p.close();
  }
  const p=await setup(browser,{unsupported:true});
  await shown(p,'#connection-state','USB no disponible');
  assert.equal(await p.locator('#connect-gateway').isDisabled(),true);
  await p.close();
  console.log('OK five viewport sizes, launcher URL, unsupported USB');
}

async function run() {
  const browser=await pw[engine].launch(engine==='chromium'?{channel:'chrome'}:{});
  try {
    await sizes(browser);
    await configure(browser);
    await control(browser);
    await share(browser);
    await unplug(browser);
    await guest(browser);
    assert.deepEqual(errors,[]);
  } catch (e) {
    for(const ctx of browser.contexts()) for(const p of ctx.pages()) {
      await p.screenshot({path:path.join(out,engine+'-failed.png')});
    }
    console.error(errors);
    throw e;
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
