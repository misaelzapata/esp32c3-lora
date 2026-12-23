// Optional browser integration test of the packaged APK. USB events are synthetic.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHmac, createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { extname, resolve } = require('node:path');
const { chromium } = require('playwright');

const apk = resolve(__dirname, '../../build/LoRaPhone-debug.apk');
const origin = 'https://appassets.androidplatform.net';
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png' };
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
  + "img-src 'self'; frame-src 'none'; form-action 'none'; connect-src 'none'; base-uri 'none'";
const queues = { A: [], B: [] };
const calls = [];
const failures = [];
const tx = 'TXFIXEND 32 cycles 532484 for 13312';
const end = 'LORAEND 8 2 2 0';
const sensor = { name: 'Prueba', kind: 2, role: 'view', pin: null, aux: null, root: 'ab'.repeat(32) };

// Test-only contact sensor. Direct radio times out, one repeater reaches it.
function sensorReply(frame) {
  const request = Buffer.from(frame, 'hex');
  const key = label => createHmac('sha256', Buffer.from(sensor.root, 'hex')).update('LPD1/' + label).digest();
  const requestIV = request.subarray(0, 12);
  const read = createDecipheriv('aes-256-gcm', key('command'), requestIV);
  read.setAAD(Buffer.from([78, 68, 1, 0]));
  read.setAuthTag(request.subarray(26));
  assert.deepEqual(Buffer.concat([read.update(request.subarray(12, 26)), read.final()]), Buffer.alloc(14));
  const status = Buffer.alloc(14);
  status[1] = sensor.kind;
  status[3] = 1; // Read-only
  status.writeInt32BE(1, 4); // Closed contact
  const iv = randomBytes(12);
  const write = createCipheriv('aes-256-gcm', key('reply'), iv);
  write.setAAD(Buffer.concat([Buffer.from([78, 68, 1, 1]), requestIV]));
  return 'NDR 1 ' + Buffer.concat([iv, write.update(status), write.final(), write.getAuthTag()]).toString('hex');
}

async function emit(page, ...events) {
  await page.evaluate(items => {
    for (const value of items) window.loraNativeEvent?.(typeof value === 'string' ? { line: value } : value);
  }, events);
}

// A powered receiver retains its queue even when the host closes USB.
async function host(page, side, raw) {
  const { id, op, line } = JSON.parse(raw);
  calls.push({ side, op, line });
  const ok = { id, ok: true };
  if (['open', 'resume', 'close'].includes(op)) return emit(page, ok);
  assert.equal(op, 'write');
  if (line === '\n') return emit(page, ok);
  if (line === 'LORA?\n') return emit(page, ok, 'LORA 1 SF6 812500 2441400 8');
  if (line === 'LORAINBOX?\n') return emit(page, ok, 'LORAINBOX 1');
  if (line === 'ND?\n') return emit(page, ok, 'ND 1 gateway');
  if (/^NDQ 0 [0-9a-f]{84}\n$/.test(line)) return emit(page, ok, 'NDTIMEOUT');
  if (/^NDQ 2 [0-9a-f]{84}\n$/.test(line)) return emit(page, ok, sensorReply(line.slice(6, -1)));
  const pull = /^LORAPULL ([0-9a-f]{8})\n$/.exec(line);
  if (pull) {
    const index = parseInt(pull[1], 16);
    const frame = queues[side][index];
    if (frame) return emit(page, ok, 'LORABUF ' + (index + 1).toString(16).padStart(8, '0') + ' ' + frame);
    await new Promise(resolve => setTimeout(resolve, 95));
    return emit(page, ok, 'LORANONE');
  }
  const ping = /^LORAPING ([0-9a-f]{16}) 0\n$/.exec(line);
  assert.ok(ping, 'unexpected command');
  queues[side === 'A' ? 'B' : 'A'].push(ping[1]);
  return emit(page, ok, tx, 'LORAREADY', 'LORADATA ' + ping[1], end);
}

function display(page, selector, text) {
  return page.locator(selector).filter({ hasText: text }).first().waitFor({ state: 'visible' });
}

async function phone(browser, side) {
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/*', route => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (host !== origin || !/^\/[a-zA-Z0-9.-]+$/.test(pathname) || !mime[extname(pathname)]) {
      failures.push('request outside APK');
      return route.abort();
    }
    return route.fulfill({
      status: 200, contentType: mime[extname(pathname)],
      body: execFileSync('unzip', ['-p', apk, 'assets' + pathname]),
      headers: { 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' },
    });
  });
  await page.exposeFunction('testUsb', value => host(page, side, value).catch(error => {
    if (!page.isClosed()) failures.push(error.message);
  }));
  await page.addInitScript(() => { window.LoRaDroid = { postMessage: value => window.testUsb(value) }; });
  await page.goto(origin + '/index.html?usb=1');
  await display(page, '#start-room', 'Vincular sala');
  if (side === 'B') await page.locator('[data-side=B]').click();
  assert.equal(await page.locator('.prepare').count(), 0);
  assert.equal(await page.locator('#toggle-direct').isVisible(), false);
  return page;
}

async function send(page, text) {
  await page.locator('#draft').fill(text);
  await page.locator('#submit').click();
  await display(page, '.message.mine.sent', text);
  assert.ok(!JSON.stringify(calls).includes(text));
}

async function devices(browser) {
  const page = await phone(browser, 'A');
  const start = calls.length;
  const devicesLink = page.locator('a#devices-link[href="./devices.html"]');
  await devicesLink.click();
  await page.waitForURL(origin + '/devices.html');
  await display(page, '#connection-state', 'Conectá tu C3');
  assert.ok(await page.evaluate(() => Boolean(isSecureContext && crypto.subtle && indexedDB)));
  assert.equal(await page.locator('#provision').isVisible(), false);
  assert.equal(await page.locator('#install').getAttribute('href'), null);
  assert.equal(await page.locator('#storage-note').isVisible(), false);
  assert.equal(await page.locator('#device-list article').count(), 0);
  await page.locator('#import-code').click();
  await page.locator('#token').fill('invalid-test-code');
  await page.locator('#import').click();
  await page.locator('#panel-alert').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#token').inputValue(), '');
  await page.locator('#dismiss').click();
  const invitation = await page.evaluate(async record => {
    const { encodeAccess } = await import('./device-crypto.js');
    return encodeAccess(record);
  }, sensor);
  await page.locator('#import-code').click();
  await page.locator('#token').fill(invitation);
  await page.locator('#import').click();
  await display(page, '#device-list h2', sensor.name);
  assert.equal(await page.locator('#token').inputValue(), '');
  await page.locator('#messages').click();
  await page.waitForURL(origin + '/index.html');
  await display(page, '#start-room', 'Vincular sala');
  await devicesLink.click();
  await display(page, '#device-list h2', sensor.name);
  await display(page, '#device-list .kind', 'Solo lectura');
  const encrypted = await page.evaluate(async () => {
    const read = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await read(indexedDB.open('loraphone-devices'));
    try {
      const tx = db.transaction(['keys', 'devices']);
      const [key, rows] = await Promise.all([
        read(tx.objectStore('keys').get('local')),
        read(tx.objectStore('devices').getAll()),
      ]);
      return key.extractable === false && key.algorithm.name === 'AES-GCM' &&
        rows.length === 1 && Object.keys(rows[0]).sort().join(',') === 'box,id,iv' &&
        rows[0].iv.byteLength === 12 && rows[0].box.byteLength > 16;
    } finally { db.close(); }
  });
  assert.ok(encrypted, 'device access must be encrypted in IndexedDB');
  assert.equal(await page.locator('#device-list [data-act]').count(), 1);
  assert.equal(await page.locator('#device-list [data-act=read]').isDisabled(), true);
  assert.equal(calls.slice(start).filter(c => c.line === 'ND?\n').length, 0);
  await page.locator('#connect-gateway').click();
  await display(page, '#connection-state', 'Mando conectado');
  assert.equal(calls.slice(start).filter(c => c.line === 'ND?\n').length, 1);
  await page.locator('#device-list [data-act=read]').click();
  await display(page, '#device-list .response', 'Contacto activo');
  await display(page, '#device-list .response', '1 repetidor');
  const requests = calls.slice(start).filter(c => c.line?.startsWith('NDQ')).map(c => c.line);
  assert.equal(requests.length, 2);
  assert.match(requests[0], /^NDQ 0 [0-9a-f]{84}\n$/);
  assert.equal(requests[1], requests[0].replace('NDQ 0', 'NDQ 2'));
  const visible = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]));
  for (const secret of [invitation, sensor.root, 'invalid-test-code']) {
    assert.ok(!visible.includes(secret) && !JSON.stringify(calls).includes(secret));
  }
  await page.locator('#import-code').click();
  await page.locator('#token').fill(invitation);
  await page.evaluate(() => window.dispatchEvent(new Event('loraphone-suspend')));
  await page.locator('#device-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#token').inputValue(), '');
  await page.evaluate(() => window.dispatchEvent(new Event('loraphone-resume')));
  await display(page, '#connection-state', 'Conectá tu C3');
  await display(page, '#device-list h2', sensor.name);
  assert.equal(await page.locator('#device-list [data-act=read]').isDisabled(), true);
  assert.equal(calls.slice(start).filter(c => c.line?.startsWith('NDQ')).length, 2);
  await page.locator('#connect-gateway').click();
  await display(page, '#connection-state', 'Mando conectado');
  await page.locator('#connect-gateway').click();
  await display(page, '#connection-state', 'Conectá tu C3');
  await page.locator('#messages').click();
  await page.waitForURL(origin + '/index.html');
  await display(page, '#start-room', 'Vincular sala');
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE });
  try {
    const a = await phone(browser, 'A');
    const b = await phone(browser, 'B');
    await a.locator('#start-room').click();
    await a.locator('#generate').click();
    await a.locator('#new-code').waitFor();
    const key = await a.locator('#new-code').inputValue();
    await a.locator('#accept-code').click();
    await b.locator('#known-code').click();
    await b.locator('#room-input').fill(key);
    await b.locator('#join-form button').click();
    for (const page of [a, b]) {
      await page.locator('#empty .connect-direct').click();
      await display(page, '#status', 'Escuchando');
    }
    await a.locator('#draft').fill('😊'.repeat(58) + 'x');
    await display(a, '#bytes', '233 / 233');
    await display(a, '#hint', '55 partes');
    await a.locator('#draft').fill('😊'.repeat(58) + 'xx');
    assert.equal(await a.locator('#submit').isDisabled(), true);
    for (const [sender, receiver, text] of [[a, b, '¡Desde A!'], [b, a, '¿Me recibís?']]) {
      await send(sender, text);
      await display(receiver, '.message.delivered:not(.mine)', text);
    }
    await b.evaluate(() => window.dispatchEvent(new Event('loraphone-suspend')));
    await display(b, '#empty .connect-direct, #usb-control', 'Reconectar');
    assert.equal(calls.filter(c => c.op === 'close').length, 1);
    const pending = 'Mientras dormías';
    await send(a, pending);
    assert.equal(await b.locator('.message').count(), 2);
    await b.evaluate(() => {
      for (let i = 0; i < 2; i++) window.dispatchEvent(new Event('loraphone-resume'));
    });
    await display(b, '.message.delivered:not(.mine)', pending);
    assert.equal(calls.filter(c => c.op === 'resume').length, 1);
    assert.equal(await b.locator('.message').count(), 3);
    const saved = await b.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]));
    assert.ok(!saved.includes(key) && !saved.includes(pending) && !JSON.stringify(calls).includes(key));
    await emit(a, { disconnected: true });
    await display(a, '#usb-control', 'Reconectar');
    assert.equal(await a.locator('#submit').isDisabled(), true);
    await devices(browser);
    assert.deepEqual(failures, []);
    console.log('LoRaPhone APK passed. Simulated A ↔ B, byte limit, resume, devices, gateway and local navigation.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
