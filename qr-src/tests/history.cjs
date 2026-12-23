// node --test qr-src/tests/history.cjs. Fresh profiles and intercepted HTTPS
// pages only. Set HISTORY_APK to a trusted previous APK to run its room writer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium, webkit } = require('playwright');
const legacyWriter = process.env.HISTORY_APK &&
  execFileSync('unzip', ['-p', path.resolve(process.env.HISTORY_APK), 'assets/room.js']);

async function fixture(engine, t) {
  const origin = engine === chromium ? 'https://appassets.androidplatform.net' : 'https://loraphone.invalid';
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (legacyWriter && url.pathname === '/previous-room.js') {
      return route.fulfill({ body: legacyWriter, contentType: 'text/javascript' });
    }
    if (url.pathname === '/index.html') return route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><meta charset="utf-8"><script type="module">' +
      'import { CryptoBox, createCode } from "./room.js"; import { ChatHistory } from "./history.js";' +
      'Object.assign(window, { CryptoBox, createCode, ChatHistory });</script>' });
    if (!['/room.js', '/history.js'].includes(url.pathname)) return route.abort();
    return route.fulfill({ path: path.join(__dirname, '../../loraphone', url.pathname), contentType: 'text/javascript' });
  });
  await page.addInitScript(hasPreviousAPK => {
    window.keys = async action => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('loraphone:/', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('keys');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction('keys', 'readwrite');
          const result = action(tx.objectStore('keys'));
          tx.oncomplete = () => resolve(result.result);
          tx.onabort = () => reject(tx.error);
        });
      } finally { db.close(); }
    };
    window.legacy = async () => {
      const bytes = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
      if (hasPreviousAPK) {
        const previous = await import(new URL('./previous-room.js', location.href).href);
        const oldRoom = await previous.CryptoBox.fromBytes(bytes);
        if (!await oldRoom.remember()) throw Error('Could not save the old room');
        oldRoom.destroy();
        return;
      }
      const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
      const { fingerprint } = await CryptoBox.fromBytes(bytes);
      await keys(store => store.put({ key, fingerprint }, 'active'));
    };
    window.sample = i => ({
      id: 'msg-' + i, from: 'A', to: 'B', text: 'Conversación privada ' + i,
      createdAt: new Date(Date.UTC(2026, 1, 2, 0, 0, i)).toISOString(),
      status: 'sent', progress: 12, parts: 12,
    });
    window.rejected = async operation => {
      try { await operation; return false; } catch { return true; }
    };
  }, Boolean(legacyWriter));
  await page.goto(origin + '/index.html?usb=1');
  return page;
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' restores the old room after reload, both sides and only encrypted snapshots', async t => {
    const page = await fixture(engine, t);
    await page.evaluate(async () => {
      await legacy();
      const room = await CryptoBox.restore();
      const a = new ChatHistory(room, 'A'), b = new ChatHistory(room, 'B');
      const messages = Array.from({ length: 202 }, (_, i) => sample(i));
      Object.assign(messages.at(-1), { status: 'sending', progress: 3 });
      const received = { ...sample(1), status: 'delivered', receiptId: 'ac'.repeat(12) };
      await Promise.all([
        a.save({ messages, draft: ' \t\n ' }),
        b.save({ messages: [received], draft: 'Borrador oculto ' + '🛰'.repeat(80) }),
      ]);
      room.destroy();
    });
    await page.reload();
    const restored = await page.evaluate(async () => {
      const room = await CryptoBox.restore();
      const peer = await CryptoBox.fromBytes(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
      const radio = await peer.open('A', await room.seal('A', 'Prueba'));
      const a = await new ChatHistory(room, 'A').load(), b = await new ChatHistory(room, 'B').load();
      const rows = await keys(s => s.getAll());
      const stored = rows.filter(row => row.box);
      const raw = JSON.stringify([localStorage, sessionStorage, rows, await keys(s => s.getAllKeys())]) +
        stored.map(row => new TextDecoder().decode(row.box)).join();
      return {
        radio, count: a.messages.length, first: a.messages[0].id, last: a.messages.at(-1), draft: a.draft,
        received: b.messages[0].receiptId, bDraft: b.draft,
        private: !/Conversación|Borrador oculto|msg-|acacacac|LP1\./.test(raw),
        encrypted: rows.length === 3 && rows.find(row => row.key).key.extractable === false &&
          stored.length === 2 && stored.every(row => Object.keys(row).sort().join() === 'box,iv' &&
            row.iv.byteLength === 12 && row.box.byteLength > 16),
      };
    });
    assert.deepEqual(restored, {
      radio: 'Prueba', count: 200, first: 'msg-2',
      last: { id: 'msg-201', from: 'A', to: 'B', text: 'Conversación privada 201',
        status: 'failed', parts: 12, progress: 3, createdAt: '2026-02-02T00:03:21.000Z' },
      draft: ' \t\n ', received: 'ac'.repeat(12), bDraft: 'Borrador oculto ' + '🛰'.repeat(80),
      private: true, encrypted: true,
    });
  });

  test(engine.name() + ' isolates rooms, orders writes and forgets both sides without stale resurrection', async t => {
    const page = await fixture(engine, t);
    const result = await page.evaluate(async () => {
      const one = await CryptoBox.fromCode(await createCode());
      const two = await CryptoBox.fromCode(await createCode());
      await one.remember();
      const a = new ChatHistory(one, 'A'), b = new ChatHistory(one, 'B');
      const v = { messages: [sample(1)], draft: 'último' };
      const writes = [a.save({ messages: [], draft: 'anterior' }), a.clear(), a.save(v), b.save(v)];
      v.messages[0].text = v.draft = 'mutación posterior';
      await Promise.all(writes);
      const copy = await new ChatHistory(await CryptoBox.restore(), 'A').load();
      await two.remember();
      const other = new ChatHistory(two, 'A');
      const empty = await other.load();
      await other.save(v);
      const wrongRoom = await rejected(a.save(v)) && await rejected(CryptoBox.forget(one));
      await one.remember();
      const current = new ChatHistory(one, 'A');
      const same = await current.load();
      // Forgetting a room must either remove both sides and the key or keep all three.
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (id) {
        const req = remove.call(this, id);
        if (id === 'active') req.onsuccess = () => req.transaction.abort();
        return req;
      };
      const rolledBack = await rejected(CryptoBox.forget());
      IDBObjectStore.prototype.delete = remove;
      const active = await CryptoBox.restore();
      const kept = await Promise.all(['A', 'B'].map(async side => (await new ChatHistory(active, side).load()).draft));
      const pending = rejected(current.save(v));
      await CryptoBox.forget();
      await pending;
      const forgotten = await CryptoBox.restore();
      const remaining = await keys(s => s.getAllKeys());
      await one.remember();
      const stale = await rejected(current.save(v));
      const sides = await Promise.all(['A', 'B'].map(side => new ChatHistory(one, side).load()));
      await two.remember();
      const preserved = await new ChatHistory(two, 'A').load();
      return { copy: copy.messages[0].text, same: same.draft, empty, wrongRoom, rolledBack, kept, forgotten,
        remaining: remaining.length, stale, sides, preserved: preserved.draft };
    });
    const empty = { messages: [], draft: '' };
    assert.deepEqual(result, {
      copy: 'Conversación privada 1', same: 'último', empty, wrongRoom: true,
      rolledBack: true, kept: ['último', 'último'], forgotten: null,
      remaining: 1, stale: true, sides: [empty, empty], preserved: 'mutación posterior',
    });
  });

  test(engine.name() + ' rejects damaged records, unavailable storage, stale edits and failed commits', async t => {
    const page = await fixture(engine, t);
    const result = await page.evaluate(async () => {
      await legacy();
      const room = await CryptoBox.restore();
      const chat = new ChatHistory(room, 'A'), stale = new ChatHistory(room, 'A');
      const empty = { messages: [], draft: '' };
      await stale.load();
      await chat.save({ messages: [sample(7)], draft: 'conservar' });
      const duplicate = await rejected(stale.save(empty)) && await rejected(stale.clear());
      const malformed = await rejected(chat.save({ messages: [{ ...sample(1), receiptId: 'abc' }], draft: '' }));
      const saved = await keys(s => s.getAllKeys());
      const slot = saved.find(k => k !== 'active');
      const row = await keys(s => s.get(slot));
      await keys(s => s.put(row, slot.slice(0, -1) + 'B'));
      const b = new ChatHistory(room, 'B');
      const swapped = await rejected(b.load()) && await rejected(b.save(empty));
      await b.clear();
      const cleared = await b.load();

      // A successful put alone does not mean that the transaction committed.
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const req = put.apply(this, args);
        req.onsuccess = () => req.transaction.abort();
        return req;
      };
      const aborted = await rejected(chat.save(empty));
      IDBObjectStore.prototype.put = put;
      const previous = Object.getOwnPropertyDescriptor(window, 'indexedDB');
      Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
      const blocked = await rejected(chat.load()) && await rejected(chat.save(empty)) && await rejected(CryptoBox.forget());
      if (previous) Object.defineProperty(window, 'indexedDB', previous);
      else delete window.indexedDB;
      const preserved = (await chat.load()).draft;
      new Uint8Array(row.box)[0] ^= 1;
      await keys(s => s.put(row, slot));
      const corrupt = await rejected(chat.load()) && await rejected(chat.save(empty));
      const intact = (await keys(s => s.get(slot))).box.byteLength === row.box.byteLength;
      return { duplicate, malformed, swapped, cleared, aborted, blocked, preserved, corrupt, intact };
    });
    assert.deepEqual(result, {
      duplicate: true, malformed: true, swapped: true, cleared: { messages: [], draft: '' },
      aborted: true, blocked: true, preserved: 'conservar', corrupt: true, intact: true,
    });
  });
}
