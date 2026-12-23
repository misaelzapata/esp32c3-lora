import test from 'node:test';
import assert from 'node:assert/strict';
import { Bridge, Demo, destination, modeFor, readOptions, size, validText, visibleTo } from '../link.js';

import { CryptoBox, createCode, decodeBox, encodeBox } from '../room.js';

const room = await CryptoBox.fromCode(await createCode());
const message = {
  id: 1, from: 'A', to: 'B', text: 'Hola, ¿cómo va?', status: 'sending',
  createdAt: '2026-12-22T18:03:34.000Z', progress: 1, parts: 2,
};
const { text, ...metadata } = message;
const wire = { ...metadata, box: encodeBox(await room.seal('A', text)) };
const status = { version: 1, connected: true, busy: false, boards: [
  { id: 'A', connected: true }, { id: 'B', connected: true },
] };
const reply = (body, code = 200) => ({
  ok: code >= 200 && code < 300, status: code, json: async () => body,
});
const bridge = (report, messages) => new Bridge('', room, async path =>
  path === '/api/status' ? reply(report) : reply({ messages }));

test('UTF-8 accounts for accents and emoji, including the 233-byte boundary', () => {
  assert.equal(size('Ñá ☀️'), 11);
  for (const value of ['a'.repeat(233), 'ñ'.repeat(116) + 'a', '🛰'.repeat(58) + 'a']) {
    assert.equal(size(value), 233);
    assert.equal(validText(value), true);
    assert.equal(validText(value + 'a'), false);
  }
  assert.equal(validText(' \n  '), false);
  assert.equal(validText(''), false);
  assert.equal(validText(null), false);
});

test('A and B are opposite, unknown boards cannot send', async () => {
  assert.equal(destination('A'), 'B');
  assert.equal(destination('B'), 'A');
  assert.throws(() => destination('C'), TypeError);
  const client = new Bridge('', room, () => assert.fail('invalid input reached the network'));
  await assert.rejects(client.send('C', 'Hola'), TypeError);
  await assert.rejects(client.send('A', '🛰'.repeat(59)), TypeError);
  await assert.rejects(client.send('A', '\t'), TypeError);
});

test('fragment is removed and saved to tab storage, never copied into demo mode', () => {
  const tab = new Map();
  const stored = () => ({ getItem: key => tab.get(key), setItem: (key, val) => tab.set(key, val) });
  const replace = [];
  const read = suffix => readOptions(new URL('https://example.invalid/' + suffix), stored, path => replace.push(path));
  assert.deepEqual(read('?side=B#token=test%2Bkey'), { side: 'B', demo: false, token: 'test+key' });
  assert.deepEqual(read('?side=Z'), { side: 'A', demo: false, token: 'test+key' });
  assert.deepEqual(read('?demo=1#token=ignored'), { side: 'A', demo: true, token: '' });
  assert.deepEqual(read('?side=A'), { side: 'A', demo: false, token: 'test+key' });
  assert.deepEqual(replace, ['/?side=B', '/?demo=1']);
});

test('a browser with storage disabled can connect using the current fragment', () => {
  let path;
  const result = readOptions(new URL('https://example.invalid/#token=local'),
    () => { throw new Error(); }, value => { path = value; });
  assert.equal(result.token, 'local');
  assert.equal(path, '/');
});

test('only messages delivered to the selected board are visible on the receiving side', () => {
  const items = ['sending', 'failed', 'sent', 'delivered'].map((s, id) => ({ ...message, id, status: s }));
  assert.deepEqual(visibleTo(items, 'A'), items);
  assert.deepEqual(visibleTo(items, 'B'), [items.at(-1)]);
});

test('status refresh includes existing messages and uses the authorization header only', async () => {
  const calls = [];
  const client = new Bridge('test-key', room, async (path, options) => {
    calls.push(path);
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    if (path === '/api/status') return reply(status);
    if (path === '/api/messages?after=0') return reply({ messages: [wire] });
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body);
    assert.deepEqual(Object.keys(body).sort(), ['box', 'from']);
    assert.equal(body.from, 'A');
    assert.equal(await room.open('A', decodeBox(body.box)), text);
    assert.ok(!options.body.includes(text));
    return reply({ message: { ...metadata, id: 2, box: body.box } }, 202);
  });
  assert.equal((await client.snapshot()).busy, true);
  assert.deepEqual(await client.send('A', message.text), { ...message, id: 2 });
  assert.deepEqual(calls, ['/api/status', '/api/messages?after=0', '/api/messages']);
});

test('an absent board cannot be reported as ready, even with a stale connected flag', async () => {
  const boards = [status.boards[0], { id: 'B', connected: false }];
  const state = await bridge({ ...status, boards }, []).snapshot();
  assert.equal(state.connected, false);
  assert.deepEqual(state.boards, boards);
});

test('the bridge cannot turn a malformed response into delivery', async () => {
  for (const report of [null, {}, { ...status, version: 2 }, { ...status, boards: [] }]) {
    await assert.rejects(bridge(report, []).snapshot(), { code: 'invalid' });
  }
  for (const update of [{ id: -1 }, { progress: 3 }, { parts: 0 }, { from: 'B' },
    { createdAt: 'not a time' }, { status: 'yes' }, { text: null }]) {
    const state = await bridge(status, [{ ...wire, ...update }]).snapshot();
    assert.equal(state.rejected, 1);
    assert.deepEqual(state.messages, []);
  }
  assert.equal((await bridge(status, [wire, wire]).snapshot()).rejected, 1);
  const wrongReply = new Bridge('', room, async () => reply({ message }, 202));
  await assert.rejects(wrongReply.send('A', 'Otra cosa'), { code: 'invalid' });
});

test('network failures and rejected POSTs never trigger a second attempt', async () => {
  for (const [statusCode, code] of [[401, 'auth'], [403, 'auth'], [409, 'busy'], [429, 'busy'], [500, 'unavailable'], [0, 'offline']]) {
    let attempts = 0;
    const client = new Bridge('', room, async (_, options) => {
      attempts++;
      assert.equal(options.headers.Authorization, undefined);
      if (!statusCode) throw new Error('network lost');
      return reply({ error: 'test' }, statusCode);
    });
    await assert.rejects(client.send('A', 'Hola'), { code });
    assert.equal(attempts, 1);
  }
});

test('demo progression is deterministic, isolated from the radio and fresh on reload', async () => {
  let now = Date.parse(message.createdAt);
  const demo = new Demo(() => now);
  const original = (await demo.snapshot()).messages;
  const pending = await demo.send('B', 'Hola');
  assert.equal(pending.status, 'sending');
  await assert.rejects(demo.send('A', 'Hola'), { code: 'busy' });
  now += 400;
  const state = await demo.snapshot();
  assert.equal(state.busy, true);
  assert.equal(state.messages.at(-1).progress, 1);
  assert.equal(visibleTo(state.messages, 'A').length, original.length);
  assert.equal(pending.parts, 8);
  now += 400 * (pending.parts - 1);
  const done = await demo.snapshot();
  assert.equal(done.busy, false);
  assert.equal(done.messages.at(-1).status, 'delivered');
  assert.equal(visibleTo(done.messages, 'A').length, original.length + 1);
  assert.equal((await new Demo().snapshot()).messages.length, original.length);
});

test('Pages loads the direct client, localhost and LAN use the bridge, demo wins', () => {
  const mode = s => modeFor(new URL(s));
  assert.equal(mode('https://project.github.io/esp32c3-lora/?side=B'), 'direct');
  assert.equal(mode('https://project.github.io/esp32c3-lora/?demo=1'), 'demo');
  assert.equal(mode('http://127.0.0.1:7380/?side=A'), 'bridge');
  assert.equal(mode('http://192.168.0.25:7380/'), 'bridge');
  assert.equal(mode('http://localhost:7380/?usb=1'), 'direct');
  assert.equal(mode('http://localhost:7380/?usb=1&demo=1'), 'demo');
});

test('without a room the bridge cannot send or access the message history', async () => {
  const calls = [];
  const client = new Bridge('', null, async path => { calls.push(path); return reply(status); });
  await client.snapshot();
  await assert.rejects(client.send('A', 'Texto'), { code: 'room' });
  assert.deepEqual(calls, ['/api/status']);
});

test('replayed, unencrypted and wrong-room entries are filtered without hiding progress', async () => {
  const other = await CryptoBox.fromCode(await createCode());
  const records = [wire, { ...wire, id: 2 }, { ...message, id: 3 }, { ...wire, id: 4, box: 'bad' },
    { ...wire, id: 5, box: encodeBox(await other.seal('A', text)) }];
  const client = bridge(status, records);
  const initial = await client.snapshot();
  assert.deepEqual(initial.messages, [message]);
  assert.equal(initial.rejected, 4);
  records[0] = { ...wire, status: 'delivered', progress: 2 };
  const updated = await client.snapshot();
  assert.deepEqual(updated.messages, [{ ...message, status: 'delivered', progress: 2 }]);
  records.shift();
  assert.deepEqual((await client.snapshot()).messages, []);
});

test('demo and bridge account for 55 frames at the full text limit', async () => {
  const long = 'ñ'.repeat(116) + '!';
  const demo = new Demo();
  assert.equal((await demo.send('A', long)).parts, 55);
  const client = new Bridge('', room, async (_, options) => {
    const data = JSON.parse(options.body);
    assert.equal(data.box.length, 356);
    assert.equal(decodeBox(data.box)[0], 2);
    assert.ok(options.body.length < 2048);
    return reply({ message: { ...metadata, parts: 55, box: data.box } }, 202);
  });
  const result = await client.send('A', long);
  assert.equal(result.text, long);
  assert.equal(result.parts, 55);
});
