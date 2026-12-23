// Optional browser integration test of the packaged APK. USB events are synthetic.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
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
    assert.deepEqual(failures, []);
    console.log('LoRaPhone APK passed. Simulated USB, A ↔ B, byte limit, suspend/resume, deduplication and disconnect.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
