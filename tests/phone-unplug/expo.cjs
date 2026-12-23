// Expo protocol engine (mobile/native/engine.js, hidden WebView) under USB loss,
// with the same simulated Android bridge as apk.cjs. React Native is replaced by
// a LoRaUI stub that records every published state.
// Run: NODE_PATH=$(npm root -g) node tests/phone-unplug/expo.cjs [--strict] [--only=text]
const { openPage, restart, runCases, sleep } = require('./harness.cjs');

const files = { 'engine.html': 'mobile/native/engine.html', 'engine.js': 'mobile/native/engine.js' };
const stub = () => {
  window.ui = { last: null, ever: new Set(), errors: new Set() };
  window.LoRaUI = {
    state(json) {
      const state = window.ui.last = JSON.parse(json);
      for (const message of state.messages) window.ui.ever.add(message.text);
      if (state.error) window.ui.errors.add(state.error);
    },
    devices() {},
  };
};

async function open(browser) {
  const opened = await openPage(browser, { files, entry: '/engine.html', init: stub });
  await connected(opened.page);
  return opened;
}

const connected = page => page.waitForFunction(() => window.ui.last?.connected === true, null, { timeout: 8000 });
const view = page => page.evaluate(() => {
  const s = window.ui.last;
  return {
    connected: s.connected, error: s.error, notice: s.notice,
    texts: s.messages.map(m => m.text), failed: s.messages.filter(m => m.status === 'failed').map(m => m.text),
    ever: [...window.ui.ever], errors: [...window.ui.errors], open: window.c3.open,
  };
});
const command = (page, action, value = '') => page.evaluate(([a, v]) => window.command(a, v), [action, value]);

const cases = {
  async 'baseline: an incoming message is published'(page) {
    await page.evaluate(() => window.c3.deliver('hola 1'));
    await sleep(1500);
    const state = await view(page);
    return { ok: state.texts.includes('hola 1'), state };
  },

  async 'replug with the Android grant revoked asks for a tap'(page) {
    await page.evaluate(() => window.c3.unplug());
    await sleep(1500);
    await page.evaluate(() => window.c3.plug(false));
    await sleep(9000);
    const state = await view(page);
    // A silent resume cannot show the Android prompt: the UI must say a tap is needed.
    return { ok: state.connected || /autoriz|permiso|Reconectar/i.test(state.error), state };
  },

  async 'replug with the grant kept reconnects within the retry budget'(page) {
    await page.evaluate(() => window.c3.unplug());
    await sleep(1500);
    await page.evaluate(() => window.c3.plug(true));
    await page.evaluate(() => window.c3.deliver('despues del corte'));
    await sleep(9000);
    const state = await view(page);
    return { ok: state.connected && state.texts.includes('despues del corte'), state };
  },

  async 'replug after the retry budget is spent still reconnects'(page) {
    await page.evaluate(() => window.c3.unplug());
    await sleep(12000);
    await page.evaluate(() => window.c3.plug(true));
    await sleep(4000);
    const state = await view(page);
    return { ok: state.connected, state };
  },

  async 'the native attach event only resumes a previously authorized session'(page) {
    await page.evaluate(()=>{ window.c3.unplug(); window.c3.plug(false); });
    await page.waitForFunction(()=>!ui.last.connected && !ui.last.connecting);
    await command(page, 'attached');
    const refused = await view(page);
    if (refused.connected || !/autoriz|permiso/.test(refused.error)) return {ok:false,refused};
    await page.evaluate(()=>{ window.c3.permission = true; });
    await command(page, 'attached');
    await connected(page);
    await command(page, 'disconnect');
    await command(page, 'attached');
    await sleep(600);
    const state = await view(page);
    const requests = await page.evaluate(()=>window.c3.log.filter(op=>op === 'open').length);
    return {ok: !state.connected && !state.open && requests === 0, requests, state};
  },

  async 'one missing firmware reply recovers without blaming the cable'(page) {
    await page.evaluate(() => { window.c3.mute = 1; });
    await sleep(6000);
    const state = await view(page);
    return { ok: state.connected && !state.errors.some(e => /cable/i.test(e)), state };
  },

  async 'a stray firmware line recovers'(page) {
    await page.evaluate(() => window.c3.say('ERR args'));
    await sleep(4000);
    const state = await view(page);
    return { ok: state.connected, state };
  },

  async 'a USB write timeout keeps the session (port stays open)'(page) {
    await page.evaluate(() => { window.c3.writeTimeouts = 1; });
    await sleep(4000);
    const state = await view(page);
    return { ok: state.open && await page.evaluate(() => window.c3.log.filter(op => op === 'close').length === 0), state };
  },

  async 'a message received in the background shows on resume'(page) {
    await command(page, 'suspend');
    await sleep(500);
    const closed = await page.evaluate(() => window.c3.open);
    await page.evaluate(() => window.c3.deliver('llego en segundo plano'));
    await command(page, 'resume');
    await sleep(2500);
    const state = await view(page);
    return { ok: !closed && state.texts.includes('llego en segundo plano'), state };
  },

  async 'a backlog that fits the 512-frame C3 inbox reaches the screen in full'(page) {
    await command(page, 'suspend');
    await sleep(500);
    const sent = await page.evaluate(async () => {
      let n = 0;
      while (window.c3.inbox.length < 490) await window.c3.deliver('cola ' + ++n);
      return n;
    });
    await command(page, 'resume');
    await sleep(6000);
    const state = await view(page);
    const missing = Array.from({ length: sent }, (_, i) => 'cola ' + (i + 1)).filter(text => !state.ever.includes(text));
    return { ok: !missing.length, sent, missing, published: state.texts.length };
  },

  async 'an inbox overflow while away is reported, not silent'(page) {
    await command(page, 'suspend');
    await sleep(500);
    // Ten 233-byte messages are 550 frames: more than the C3 retains.
    await page.evaluate(async () => { for (let i = 1; i <= 10; i++) await window.c3.deliver(String(i).padStart(2, '0') + 'x'.repeat(231)); });
    await command(page, 'resume');
    await sleep(6000);
    const state = await view(page);
    const reached = state.ever.filter(text => text.endsWith('xxx')).length;
    // The native view renders this field as a dismissible warning. It has a
    // separate component test in mobile/tests/ChatScreen.test.mjs.
    const dropped = await page.evaluate(() => window.ui.last.inboxDropped);
    return { ok: reached === 9 && dropped === 38, reached, dropped };
  },

  async 'messages already shown survive an app restart'(page) {
    await page.evaluate(() => window.c3.deliver('mensaje viejo'));
    await sleep(1500);
    const before = (await view(page)).texts;
    await restart(page);
    await connected(page);
    await sleep(2000);
    const after = (await view(page)).texts;
    return { ok: before.includes('mensaje viejo') && after.includes('mensaje viejo'), before, after };
  },

  async 'unplug during a send leaves a recoverable failed message'(page) {
    await page.evaluate(() => { window.c3.mute = 99; });
    await command(page, 'send', 'envio cortado');
    await sleep(300);
    await page.evaluate(() => window.c3.unplug());
    await sleep(2500);
    const state = await view(page);
    return { ok: state.failed.includes('envio cortado'), state };
  },
};

runCases(cases, open);
