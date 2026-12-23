// Shared page setup: serves the protocol files from disk at a fake HTTPS origin,
// injects the simulated Android bridge and stores a fixed test room.
const path = require('node:path');
const pw = require('playwright');

const root = path.resolve(__dirname, '../..');
const origin = 'https://loraphone.invalid';
const sleep = ms => new Promise(done => setTimeout(done, ms));

// files: served path -> path relative to the repository root.
async function openPage(browser, { files = {}, entry, init } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', locale: 'es-AR', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on('pageerror', error => console.log('  pageerror:', error.message));
  await page.addInitScript({ path: path.join(__dirname, 'c3.js') });
  if (init) await page.addInitScript(init);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/blank') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>blank</title>' });
    const name = url.pathname.slice(1);
    const file = files[name] ? path.join(root, files[name]) : path.join(root, 'loraphone', name);
    return route.fulfill({ path: file }).catch(() => route.fulfill({ status: 404 }));
  });
  await page.goto(origin + '/blank');
  await page.evaluate(async () => {
    const { CryptoBox } = await import('/room.js');
    await (await CryptoBox.fromBytes(new Uint8Array(32).fill(7))).remember();
  });
  await page.goto(origin + entry);
  return { context, page };
}

// Same inbox and storage, new page: what an Android process restart looks like.
async function restart(page) {
  const inbox = await page.evaluate(() => window.c3.inbox);
  await page.addInitScript(frames => { window.c3.inbox = frames; window.c3.seq = frames.length; }, inbox);
  await page.reload();
}

async function runCases(cases, open) {
  const strict = process.argv.includes('--strict');
  const only = process.argv.find(arg => arg.startsWith('--only='))?.slice(7);
  const browser = await pw.chromium.launch({ channel: 'chrome' });
  let gaps = 0;
  for (const [name, run] of Object.entries(cases)) {
    if (only && !name.includes(only)) continue;
    const { context, page } = await open(browser);
    try {
      const { ok, ...detail } = await run(page);
      if (!ok) gaps++;
      console.log((ok ? 'PASS ' : 'GAP  ') + name);
      if (!ok || process.env.VERBOSE) console.log('     ' + JSON.stringify(detail));
    } catch (error) {
      gaps++;
      console.log('ERROR ' + name + ': ' + error.message.split('\n')[0]);
    } finally {
      await context.close();
    }
  }
  await browser.close();
  console.log(gaps + ' gap(s)');
  process.exit(strict && gaps ? 1 : 0);
}

module.exports = { openPage, restart, runCases, sleep };
