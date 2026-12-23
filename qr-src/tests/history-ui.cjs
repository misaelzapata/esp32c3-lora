// Exercise the real chat, history, device navigation and receipt protocol with
// a synthetic USB host. No browser permissions, radios or live network requests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

function simulatedUSB(ios) {
  const radio = window.radio = { inbox: [], pings: [], calls: [], wrongBoard: false, hold: false, opened: false };
  const host = { postMessage(raw) {
    const { id, op, line } = JSON.parse(raw);
    const emit = window.loraNativeEvent;
    if (op === 'open' || op === 'resume') {
      radio.calls.push(op);
      if (op === 'resume' && radio.needsConsent) {
        return queueMicrotask(() => emit({ id, ok: false, code: 'usb_permission_required', error: 'Autorizá el acceso USB.' }));
      }
      radio.opened = true;
    }
    if (op === 'close') radio.opened = false;
    queueMicrotask(() => emit({ id, ok: true }));
    if (op !== 'write' || line === '\n') return;
    let replies;
    if (line === 'LORA?\n') replies = ['LORA 1 SF6 812500 2441400 8'];
    else if (line === 'LORAINBOX?\n') replies = [radio.wrongBoard ? 'ERR node' : 'LORAINBOX 1'];
    else if (/^LORAPULL [0-9a-f]{8}\n$/.test(line)) {
      const index = parseInt(line.split(' ')[1], 16);
      const frame = radio.inbox[index];
      replies = [frame ? 'LORABUF ' + (index + 1).toString(16).padStart(8, '0') + ' ' + frame : 'LORANONE'];
    } else if (/^LORAPING [0-9a-f]{16} 0\n$/.test(line)) {
      const frame = line.split(' ')[1];
      radio.pings.push(frame);
      if (radio.hold) return;
      replies = ['TXFIXEND 32 cycles 532484 for 13312', 'LORAREADY', 'LORADATA ' + frame, 'LORAEND 8 2 2 0'];
    } else throw new Error('Unexpected USB command');
    setTimeout(() => replies.forEach(line => emit({ line })), replies[0] === 'LORANONE' ? 20 : 1);
  } };
  if (ios) window.webkit = { messageHandlers: { LoRaNative: host } };
  else window.LoRaDroid = host;
  window.savedChat = async side => {
    const { CryptoBox } = await import(new URL('./room.js', location.href).href);
    const { ChatHistory } = await import(new URL('./history.js', location.href).href);
    return new ChatHistory(await CryptoBox.restore(), side).load();
  };
}

const waitText = (page, selector, text) => page.locator(selector).filter({ hasText: text }).first().waitFor();

// Evaluate and await each read explicitly. Some Playwright versions treat
// an async waitForFunction predicate as truthy before it resolves.
async function waitSaved(page, predicate) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate) === true) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.fail('The encrypted snapshot did not commit in time');
}

test('a self-hosted browser returns from Devices to USB and keeps demo and bridge separate', async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  const origin = 'https://local.invalid';
  const problems = [];
  const requests = new Set();
  page.on('pageerror', e => problems.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && /^\/[\w-]+\.(?:js|html|css|svg|png|webmanifest)$/.test(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '../../loraphone', url.pathname) });
    }
    if (url.origin === origin && ['/api/status', '/api/messages'].includes(url.pathname) &&
        route.request().method() === 'GET' && route.request().headers().authorization === 'Bearer fixture') {
      requests.add(url.pathname);
      const boards = ['A', 'B'].map(id => ({ id, connected: true }));
      return route.fulfill({ json: url.pathname === '/api/status'
        ? { version: 1, connected: true, busy: false, boards } : { messages: [] } });
    }
    problems.push('Unexpected network request');
    return route.abort();
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serial', { value: { requestPort() { throw Error('Unexpected chooser'); } } });
  });
  const index = origin + '/index.html';
  await page.goto(index + '?usb=1&side=B');
  await page.click('#start-room');
  await page.click('#generate');
  await page.click('#accept-code');
  await page.fill('#draft', 'Borrador de USB');
  await page.click('#devices-link');
  await page.click('a#messages');
  await page.waitForFunction(() => document.querySelector('#draft').value === 'Borrador de USB');
  assert.equal(new URL(page.url()).searchParams.get('usb'), '1');
  assert.equal(new URL(page.url()).searchParams.get('side'), 'B');
  await page.goto(index + '?demo=1');
  await waitText(page, '#status', 'Mensajes simulados');
  assert.equal(await page.inputValue('#draft'), '');
  assert.equal(await page.locator('.message').count(), 4);
  await page.fill('#draft', 'Borrador de demo');
  assert.equal(requests.size, 0);
  await page.goto(index + '#token=fixture');
  await waitText(page, '#status', 'Dos placas conectadas');
  assert.equal(new URL(page.url()).hash, '');
  assert.deepEqual([...requests].sort(), ['/api/messages', '/api/status']);
  assert.equal(await page.inputValue('#draft'), '');
  assert.equal(await page.locator('.message').count(), 0);
  await page.fill('#draft', 'Borrador del puente');
  await page.goto(index + '?usb=1');
  await page.waitForFunction(() => document.querySelector('#draft').value === 'Borrador de USB');
  assert.deepEqual(problems, []);
});

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' USB chat survives navigation, replays, loss of storage and an interrupted send', async t => {
    const ios = engine === webkit;
    const browser = await engine.launch(ios ? {} : { channel: 'chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const origin = ios ? 'https://loraphone.invalid' : 'https://appassets.androidplatform.net';
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || !/^\/[\w-]+\.(?:js|html|css|svg|png|webmanifest)$/.test(url.pathname)) {
        errors.push('Unexpected resource request');
        return route.abort();
      }
      return route.fulfill({ path: path.join(__dirname, '../../loraphone', url.pathname) });
    });
    await page.addInitScript(simulatedUSB, ios);
    await page.goto(origin + '/index.html?usb=1');
    await page.click('#start-room');
    await page.click('#generate');
    await page.click('#accept-code');
    await page.click('#empty .connect-direct');
    await waitText(page, '#status', 'Escuchando');
    await page.fill('#draft', 'Salida privada');
    await page.click('#submit');
    await waitText(page, '.message.mine.sent', 'Enviado sin confirmar');
    await waitSaved(page, async () => (await savedChat('A')).messages[0]?.status === 'sent');

    // A genuine room-bound acknowledgement follows the radio echoes.
    const incoming = await page.evaluate(async () => {
      const { encode, encodeReceipt, hex } = await import(new URL('./wire.js', location.href).href);
      const { CryptoBox } = await import(new URL('./room.js', location.href).href);
      const room = await CryptoBox.restore();
      const [first] = (await savedChat('A')).messages;
      const ack = await room.seal('B', 'LPR1:' + first.receiptId);
      const text = encode('B', await room.seal('B', 'Entrada privada')).map(hex);
      radio.inbox.push(...encodeReceipt('B', ack).map(hex), ...text);
      return text;
    });
    await waitText(page, '.message.mine.delivered', 'Entregado');
    await waitText(page, '.message.delivered:not(.mine)', 'Entrada privada');
    const draft = '  Borrador A\n  ';
    await page.fill('#draft', draft);
    await page.click('#devices-link');
    await page.waitForURL(origin + '/devices.html');
    await page.click('a#messages');
    await waitText(page, '#status', 'Escuchando');
    assert.equal(await page.inputValue('#draft'), draft);
    assert.equal(await page.locator('.message').count(), 2);
    await waitText(page, '.message.mine.delivered', 'Entregado');

    // Only a durable history entry can suppress an incoming message. Simulate a
    // previous build recording a nonce but exiting before persisting the text.
    const savedTooEarly = await page.evaluate(async () => {
      const { encode, hex } = await import(new URL('./wire.js', location.href).href);
      const { CryptoBox } = await import(new URL('./room.js', location.href).href);
      const room = await CryptoBox.restore();
      const pending = await room.seal('B', 'Recuperado del buzón');
      const key = 'loraphone:seen:' + room.fingerprint + ':B';
      localStorage.setItem(key, JSON.stringify([hex(pending.subarray(1, 13))]));
      return encode('B', pending).map(hex);
    });
    await page.reload();
    await waitText(page, '#status', 'Escuchando');
    await page.evaluate(frames => radio.inbox.push(...frames), [...incoming, ...savedTooEarly]);
    await waitText(page, '.message.delivered:not(.mine)', 'Recuperado del buzón');
    await waitSaved(page, async () => (await savedChat('A')).messages.length === 3);
    assert.equal(await page.locator('.message').count(), 3);
    await page.evaluate(() => {
      radio.needsConsent = true;
      window.loraNativeEvent({ disconnected: true, code: 'usb_detached', error: 'Se desconectó la C3.' });
    });
    await waitText(page, '#warning', 'Autorizá el acceso USB.');
    assert.deepEqual(await page.evaluate(() => radio.calls), ['resume', 'resume']);
    assert.equal(await page.inputValue('#draft'), draft);
    await page.click('#usb-control');
    await waitText(page, '#status', 'Escuchando');
    assert.deepEqual(await page.evaluate(() => radio.calls), ['resume', 'resume', 'open']);
    await page.click('#usb-control');
    await waitText(page, '#usb-control', 'Reconectar');
    assert.equal(await page.locator('.message').count(), 3);
    await page.click('[data-side=B]');
    assert.equal(await page.locator('.message').count(), 0);
    assert.equal(await page.inputValue('#draft'), '');
    await page.fill('#draft', '  ');
    await page.click('[data-side=A]');
    assert.equal(await page.inputValue('#draft'), draft);
    await waitSaved(page, async () => (await savedChat('B')).draft === '  ');

    await page.evaluate(() => { radio.wrongBoard = true; });
    await page.click('#usb-control');
    await waitText(page, '#warning', 'C3 de mando');
    await page.evaluate(() => { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); });
    await page.fill('#draft', 'Solo en memoria');
    await waitText(page, '#warning', 'No se guardaron');
    await page.reload();
    await waitText(page, '#usb-control', 'Reconectar');
    assert.equal(await page.inputValue('#draft'), draft);

    await page.click('#usb-control');
    await waitText(page, '#status', 'Escuchando');
    await page.evaluate(() => { radio.hold = true; });
    await page.fill('#draft', 'Envío interrumpido');
    await page.click('#submit');
    await waitText(page, '.message.mine.sending', 'Envío interrumpido');
    await waitSaved(page, async () => (await savedChat('A')).messages.at(-1)?.status === 'failed');
    await page.reload();
    await waitText(page, '#status', 'Escuchando');
    await waitText(page, '.message.mine.failed', 'Envío interrumpido');
    assert.equal(await page.inputValue('#draft'), '');
    assert.equal(await page.evaluate(() => radio.pings.length), 0);
    await page.click('.message.mine.failed .restore');
    assert.equal(await page.inputValue('#draft'), 'Envío interrumpido');
    assert.equal(await page.evaluate(() => radio.pings.length), 0);
    await page.click('#usb-control');
    await waitText(page, '#usb-control', 'Reconectar');
    await page.click('#open-room');
    await page.click('#forget');
    await page.click('#confirm-forget');
    await page.waitForSelector('#start-room');
    assert.equal(await page.locator('.message').count(), 0);
    assert.equal(await page.inputValue('#draft'), '');
    assert.equal(await page.evaluate(async () =>
      (await import(new URL('./room.js', location.href).href)).CryptoBox.restore()), null);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(name => name.startsWith('loraphone:seen:'))), false);
    assert.deepEqual(errors, []);
  });
}
