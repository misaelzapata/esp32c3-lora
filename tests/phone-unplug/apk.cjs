// APK WebView chat (loraphone/index.html + app.js) under USB loss, with a
// simulated Android bridge. No board, port or network is used.
// Run: NODE_PATH=$(npm root -g) node tests/phone-unplug/apk.cjs [--strict] [--only=text]
// Each case checks the desired behaviour. "GAP" marks current behaviour that
// differs; --strict turns any GAP into a non-zero exit.
const { openPage, restart, runCases, sleep } = require('./harness.cjs');

async function open(browser) {
  const opened = await openPage(browser, { entry: '/index.html?side=A' });
  await connected(opened.page);
  return opened;
}

const ui = page => page.evaluate(() => ({
  status: document.getElementById('status').textContent,
  empty: document.getElementById('empty-copy').textContent,
  warning: document.getElementById('warning').hidden ? '' : document.getElementById('warning').textContent,
  texts: [...document.querySelectorAll('#messages .message .copy')].map(node => node.textContent),
  failed: document.querySelectorAll('#messages .message.failed').length,
  ever: [...window.c3.seen],
  open: window.c3.open,
}));
const connected = page => page.waitForFunction(() => /C3 A|Escuchando/.test(document.getElementById('status').textContent), null, { timeout: 8000 });
const cableBlamed = view => /cable/i.test(view.empty + ' ' + view.warning);

const cases = {
  async 'baseline: an incoming message is shown'(page) {
    await page.evaluate(() => window.c3.deliver('hola 1'));
    await sleep(1500);
    const view = await ui(page);
    return { ok: view.texts.includes('hola 1'), view };
  },

  async 'physical unplug keeps the chat and reconnects when the C3 returns'(page) {
    await page.evaluate(() => window.c3.deliver('antes del corte'));
    await sleep(1200);
    await page.evaluate(() => window.c3.unplug());
    await sleep(1500);
    const lost = await ui(page);
    // Grant kept, as with a USB device filter. Isolates the missing retry.
    await page.evaluate(() => window.c3.plug(true));
    await page.evaluate(() => window.c3.deliver('despues del corte'));
    await sleep(4000);
    const view = await ui(page);
    return { ok: lost.texts.includes('antes del corte') && view.open && view.texts.includes('despues del corte'), lost, view };
  },

  async 'one missing firmware reply does not end the session or blame the cable'(page) {
    await page.evaluate(() => { window.c3.mute = 1; });
    await sleep(4500);
    const view = await ui(page);
    return { ok: view.open && !cableBlamed(view), view };
  },

  async 'a stray firmware line does not end the session'(page) {
    await page.evaluate(() => window.c3.say('ERR args'));
    await sleep(2000);
    const view = await ui(page);
    return { ok: view.open && !cableBlamed(view), view };
  },

  async 'a USB write timeout keeps the session (port stays open)'(page) {
    await page.evaluate(() => { window.c3.writeTimeouts = 1; });
    await sleep(4000);
    const view = await ui(page);
    return { ok: view.open && await page.evaluate(() => window.c3.log.filter(op => op === 'close').length === 0), view };
  },

  async 'a message received while the app is in the background shows on resume'(page) {
    await page.evaluate(() => window.dispatchEvent(new Event('loraphone-suspend')));
    await sleep(500);
    const closed = await ui(page);
    await page.evaluate(() => window.c3.deliver('llego en segundo plano'));
    await page.evaluate(() => window.dispatchEvent(new Event('loraphone-resume')));
    await sleep(2500);
    const view = await ui(page);
    return { ok: !closed.open && view.texts.includes('llego en segundo plano'), closed, view };
  },

  async 'a backlog that fits the 512-frame C3 inbox reaches the screen in full'(page) {
    await page.evaluate(() => window.dispatchEvent(new Event('loraphone-suspend')));
    await sleep(500);
    const sent = await page.evaluate(async () => {
      let n = 0;
      while (window.c3.inbox.length < 490) await window.c3.deliver('cola ' + ++n);
      return n;
    });
    await page.evaluate(() => window.dispatchEvent(new Event('loraphone-resume')));
    await sleep(6000);
    const view = await ui(page);
    const missing = Array.from({ length: sent }, (_, i) => 'cola ' + (i + 1)).filter(text => !view.ever.includes(text));
    return { ok: !missing.length, sent, missing, visible: view.texts.length };
  },

  async 'an inbox overflow while away is reported, not silent'(page) {
    await page.evaluate(() => window.dispatchEvent(new Event('loraphone-suspend')));
    await sleep(500);
    // Ten 233-byte messages are 550 frames: more than the C3 retains.
    await page.evaluate(async () => { for (let i = 1; i <= 10; i++) await window.c3.deliver(String(i).padStart(2, '0') + 'x'.repeat(231)); });
    await page.evaluate(() => window.dispatchEvent(new Event('loraphone-resume')));
    await sleep(6000);
    const view = await ui(page);
    const reached = view.ever.filter(text => text.endsWith('xxx')).length;
    const told = await page.evaluate(() => document.body.innerText + JSON.stringify(window.ui?.last ?? {}));
    return { ok: reached === 10 || /perdi|perdió|no se recibi/i.test(told), reached };
  },

  async 'messages already shown survive an app restart'(page) {
    await page.evaluate(() => window.c3.deliver('mensaje viejo'));
    await sleep(1500);
    const before = await ui(page);
    await restart(page);
    await connected(page);
    await sleep(2000);
    const view = await ui(page);
    return { ok: before.texts.includes('mensaje viejo') && view.texts.includes('mensaje viejo'), before: before.texts, after: view.texts };
  },

  async 'unplug during a send leaves a recoverable failed message'(page) {
    await page.fill('#draft', 'envio cortado');
    await page.evaluate(() => {
      // Hold the radio so the unplug lands mid-transfer.
      window.c3.mute = 99;
      document.getElementById('submit').click();
    });
    await sleep(300);
    await page.evaluate(() => window.c3.unplug());
    await sleep(2000);
    const view = await ui(page);
    const restore = await page.locator('#messages .message.failed .restore').count();
    return { ok: view.failed === 1 && restore === 1, view };
  },
};

runCases(cases, open);
