// Full UI → Web Serial streams → C firmware host → Web Crypto → UI.
// Run from the repository root with Node 22+, Playwright and Google Chrome.
'use strict';
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const {Firmware} = require('./transport.cjs');

const name = 'Luz de prueba 5847';
const guest = 'Invitado 9254';
const row = (page,label=name) => page.getByRole('article',{name:label,exact:true});
const shown = (page,selector,text) => page.locator(selector).filter({hasText:text}).waitFor();
const idle = page => page.waitForFunction(() => !document.querySelector('#app').inert);
let stage = 'Chrome startup';

async function dismiss(page) {
  await page.click('#dismiss');
  assert(!await page.inputValue('#code') && !await page.inputValue('#token'),'Credential left on screen');
}

async function gateway(host,page,hops) {
  await host.test('BOARD gateway');
  await host.test('HOPS ' + hops);
  await page.click('#connect-gateway');
  await shown(page,'#connection-state','Mando conectado');
}

async function disconnect(page) {
  await page.click('#connect-gateway');
  await shown(page,'#connection-state','Conectá tu C3');
}

async function save(page) {
  await page.check('#consent');
  await page.click('#save');
  await idle(page);
}

async function setup(host,page) {
  stage = 'USB roles';
  await page.click('#configure');
  await page.click('#setup-connect');
  await shown(page,'#setup-state','Mando y mensajes');
  for (const role of ['forwarder','gateway']) {
    await page.selectOption('#role',role);
    await save(page);
    await shown(page,'#dialog-title','Configuración guardada');
    assert(!await page.isVisible('#saved-code'));
    await dismiss(page);
    await page.click('#configure');
  }
  stage = 'BOOT denial and verified provisioning';
  await page.fill('#name',name);
  await page.selectOption('#kind','1');
  await page.selectOption('#pin','3');
  await page.selectOption('#aux','1');
  await host.test('BOOT 0');
  await save(page);
  await shown(page,'#panel-alert','BOOT');
  assert(await page.isDisabled('#save'));
  await host.storage(page,0);
  await host.test('BOOT 1');
  await save(page);
  await shown(page,'#saved-info',name);
  assert.deepEqual(host.roles,['F','G','O','O']);
  assert(!await page.inputValue('#code'));
  await page.click('#saved-code');
  await page.locator('#secret').waitFor();
  const backup = await page.inputValue('#code');
  host.checkCredential(backup,'owner',name);
  await host.storage(page,1);
  await dismiss(page);
  assert(await row(page).locator('[data-act=on]').isDisabled());
  await disconnect(page);
  stage = 'Persistent encrypted owner record';
  await page.reload();
  await shown(page,'article .kind','Propietario');
  await row(page).locator('.options').click();
  await page.click('#backup');
  await page.locator('#secret').waitFor();
  assert(await page.inputValue('#code') === backup,'Backup changed across reload');
  await dismiss(page);
  await host.storage(page,1);
  console.log('PASS USB roles, BOOT, setup proof, encrypted owner reload');
}

async function action(host,page,op,text,hops,label=name) {
  const first = host.queries.length;
  const device = row(page,label);
  await device.locator('[data-act='+op+']').click();
  await idle(page);
  const output = device.locator('.response');
  await output.filter({hasText:text}).waitFor();
  const actual = host.queries.slice(first);
  if (hops === null) {
    assert.deepEqual(actual,[{limit:0,result:null,retry:false},{limit:2,result:null,retry:true}]);
    assert(!/Salida (apagada|encendida)/.test(await output.textContent()));
    return;
  }
  const expected = {limit:0,result:hops ? null : 0,retry:false};
  const round = hops ? [expected,{limit:2,result:hops,retry:true}] : [expected];
  assert.deepEqual(actual,op === 'read' ? round : [...round,...round]);
  await output.filter({hasText:['Directo','1 repetidor','2 repetidores'][hops]}).waitFor();
}

async function share(host,owner) {
  stage = 'Two-hop control and fallback';
  await gateway(host,owner,2);
  await action(host,owner,'read','Salida apagada',2);
  await action(host,owner,'on','Salida encendida',2);
  stage = 'Control invitation';
  await row(owner).locator('.options').click();
  await owner.click('#add-grant');
  await owner.fill('#guest',guest);
  await owner.selectOption('#permission','control');
  await owner.click('#grant-go');
  await owner.locator('#secret').waitFor();
  const invitation = await owner.inputValue('#code');
  host.checkCredential(invitation,'control',name);
  await host.storage(owner,1);
  await dismiss(owner);
  await disconnect(owner);
  await owner.reload();
  await row(owner).locator('.options').click();
  await shown(owner,'#grants',guest);
  await owner.getByRole('button',{name:'Ver código · ' + guest}).click();
  await owner.locator('#secret').waitFor();
  assert(await owner.inputValue('#code') === invitation,'Invitation changed across reload');
  await dismiss(owner);
  console.log('PASS two-hop read and ON, exact sealed retries, invitation recovery');
  return invitation;
}

async function importGuest(host,page,invitation) {
  stage = 'Isolated guest import';
  await page.locator('#empty').waitFor();
  await host.storage(page,0);
  await page.click('#import-code');
  await page.fill('#token',invitation);
  await page.click('#import');
  await shown(page,'#notice','se agregó');
  assert(!await page.inputValue('#token'),'Invitation remained in form');
  await page.reload();
  await shown(page,'article .kind','Control');
  await host.storage(page,1);
  await row(page).locator('.options').click();
  assert(!await page.isVisible('#owner'));
  assert(!/GPIO/.test(await page.textContent('#device-summary')));
  await dismiss(page);
  stage = 'Guest control via one repeater';
  await gateway(host,page,1);
  await action(host,page,'read','Salida encendida',1);
  await action(host,page,'off','Salida apagada',1);
  await disconnect(page);
  console.log('PASS isolated guest import, private GPIO, one-hop read and OFF');
}

async function revoke(host,owner,visitor) {
  stage = 'NVS reboot and revocation failure';
  await host.test('REBOOT');
  await gateway(host,owner,0);
  await row(owner).locator('.options').click();
  await owner.click('#refresh-grants');
  await shown(owner,'#panel-notice','confirmados');
  await owner.getByRole('button',{name:'Revocar · ' + guest}).click();
  await host.test('SAVE 0');
  await owner.click('#confirm-go');
  await shown(owner,'#panel-alert','guardar');
  assert.equal(await owner.locator('#grants li').count(),1);
  stage = 'Confirmed revocation';
  await host.test('SAVE 1');
  await owner.click('#confirm-go');
  await shown(owner,'#panel-notice','revocado');
  assert.equal(await owner.locator('#grants li').count(),0);
  await dismiss(owner);
  await disconnect(owner);
  await host.test('REBOOT');
  stage = 'Revoked guest has no response';
  await gateway(host,visitor,1);
  await action(host,visitor,'on','Sin confirmar',null);
  await disconnect(visitor);
  await gateway(host,owner,0);
  await action(host,owner,'read','Salida apagada',0);
  await host.storage(owner,1);
  await host.storage(visitor,1);
  console.log('PASS failed save, revocation across reboot, no guest command after revocation');
}

async function readOnly(host,owner,visitor) {
  stage = 'Reuse a revoked slot for read-only access';
  await row(owner).locator('.options').click();
  await owner.click('#add-grant');
  assert.equal(await owner.inputValue('#permission'),'view');
  await owner.click('#grant-go');
  await owner.locator('#secret').waitFor();
  const view = await owner.inputValue('#code');
  host.checkCredential(view,'view',name);
  await dismiss(owner);
  await disconnect(owner);
  await gateway(host,visitor,0);
  // A new occupant in the same slot must not restore the former permission.
  await action(host,visitor,'on','Sin confirmar',null);
  await row(visitor).locator('.options').click();
  await visitor.click('#remove');
  await visitor.click('#confirm-go');
  await visitor.locator('#empty').waitFor();
  await host.storage(visitor,0);
  await visitor.click('#import-code');
  await visitor.fill('#token',view);
  await visitor.click('#import');
  await shown(visitor,'article .kind','Solo lectura');
  assert.equal(await row(visitor).locator('[data-act=on],[data-act=off]').count(),0);
  await action(host,visitor,'read','Salida apagada',0);
  await disconnect(visitor);
  await host.storage(visitor,1);
  await gateway(host,owner,0);
  console.log('PASS slot reuse, local removal, new read-only permission');
}

async function sensors(host,page) {
  const samples = [[2,/Contacto activo/],[3,/2[.]?345 \/ 4095/],
    [4,/23,56 °C.*57,25 % HR/],[5,/[-−]6,25 °C.*80,25 % HR/],[6,/1[.]?234,17 lx/]];
  for (const [kind,text] of samples) {
    stage = 'Sensor type ' + kind;
    const label = 'Sensor de prueba 983' + kind;
    host.privateText(label);
    await page.click('#configure');
    await page.fill('#name',label);
    await page.selectOption('#kind',String(kind));
    await save(page);
    await shown(page,'#saved-info',label);
    await dismiss(page);
    await disconnect(page);
    await gateway(host,page,0);
    await action(host,page,'read',text,0,label);
    if (kind === 4) {
      await host.test('IO 0');
      await row(page,label).locator('[data-act=read]').click();
      await row(page,label).locator('.response.unconfirmed').filter({hasText:'sin lectura'}).waitFor();
      assert(!text.test(await row(page,label).textContent()),'Stale sensor reading after a failed read');
      await host.test('IO 1');
    }
  }
  await disconnect(page);
  await page.reload();
  await page.locator('#import-code:enabled').waitFor();
  await host.storage(page,6);
  console.log('PASS contact, ADC1, SHT31, AHT20, BH1750 and sensor failure');
}

async function main() {
  const browser = await chromium.launch({channel:'chrome',args:[
    '--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND',
  ]});
  let host;
  try {
    stage = 'Firmware host build';
    host = new Firmware();
    host.privateText(name,guest);
    stage = 'Loopback production page';
    const owner = await host.page(browser);
    await setup(host,owner);
    const invitation = await share(host,owner);
    const visitor = await host.page(browser,true);
    await importGuest(host,visitor,invitation);
    await revoke(host,owner,visitor);
    await readOnly(host,owner,visitor);
    await sensors(host,owner);
    stage = 'Transport privacy';
    host.verify();
    console.log('PASS Chrome ' + browser.version() + ', storage and request checks, ' +
      host.queries.length + ' serial radio requests');
  } finally {
    try { await browser.close(); }
    finally { await host?.close(); }
  }
}

main().catch(error => {
  // Never include access codes, provisioning lines or radio packets in logs.
  const safe = String(error.message).replace(/LPD1\.[\w.-]+|[0-9a-f]{32,}/gi,'[redacted]');
  console.error('FAIL ' + stage + '\n' + safe);
  process.exitCode = 1;
});
