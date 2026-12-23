// Independent wire client for the host firmware. Uses disposable keys and the
// platform crypto library, without importing the web app's protocol helpers.
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHmac, createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createInterface } = require('node:readline');

const child = spawn(process.argv[2], [], { stdio: ['pipe', 'pipe', 'inherit'] });
const exits = once(child, 'exit');
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const owner = randomBytes(32);
const [READ, ON, OFF, INVITE_VIEW, INVITE_CONTROL, REVOKE] = [0, 1, 2, 3, 4, 5];
const [OK, DENIED, STALE, HARDWARE, OCCUPIED, STORE, INVALID] = [0, 1, 2, 3, 4, 5, 6];
const hmac = (key, label, bytes = []) => createHmac('sha256', key).update(label).update(Buffer.from(bytes)).digest();
const hex = data => data.toString('hex');

async function serial(line, expected) {
  child.stdin.write(line + '\n');
  const { value, done } = await lines.next();
  assert(!done, 'Host unexpectedly closed stdout');
  if (expected !== undefined) assert.equal(value, expected);
  return value;
}
const test = line => serial('TEST ' + line, 'OK');

async function configure(kind = 1, pin = 3, aux = 1) {
  const pins = Buffer.from([kind, pin, aux]);
  const proof = hmac(owner, 'LPD1/setup', pins).subarray(0, 16);
  await serial('NDSET O ' + hex(pins) + ' ' + hex(owner), 'NDOK output ' + hex(proof));
  await serial('ND?', 'ND 1 output');
}

function request(key = owner, op = READ, previous, slot = 0) {
  const command = Buffer.alloc(14);
  command[0] = op;
  command[1] = slot;
  if (previous) previous.nonce.copy(command, 2);
  const nonce = randomBytes(12);
  const enc = createCipheriv('aes-256-gcm', hmac(key, 'LPD1/command'), nonce);
  enc.setAAD(Buffer.from([78, 68, 1, 0]));
  const box = Buffer.concat([nonce, enc.update(command), enc.final(), enc.getAuthTag()]);
  return { key, nonce, box, op, slot };
}

const query = (q, limit = 0) => serial('NDQ ' + limit + ' ' + hex(q.box));
async function timeout(q, limit = 0) {
  assert.equal(await query(q, limit), 'NDTIMEOUT');
}

async function answer(q, status = OK, hops = 0) {
  const line = await query(q, hops ? 2 : 0);
  assert.match(line, /^NDR [012] [0-9a-f]{84}$/);
  assert.equal(Number(line[4]), hops);
  const box = Buffer.from(line.slice(6), 'hex');
  const nonce = box.subarray(0, 12);
  const dec = createDecipheriv('aes-256-gcm', hmac(q.key, 'LPD1/reply'), nonce);
  dec.setAAD(Buffer.concat([Buffer.from([78, 68, 1, 1]), q.nonce]));
  dec.setAuthTag(box.subarray(-16));
  const plain = Buffer.concat([dec.update(box.subarray(12, -16)), dec.final()]);
  assert.equal(plain.length, 14);
  assert.equal(plain[0], status);
  assert.equal(plain[12], q.op);
  assert.equal(plain[13], q.slot);
  const values = [plain.readInt32BE(4), plain.readInt32BE(8)];
  if (status !== OK) assert.deepEqual(values, [0, 0]);
  return { nonce, box, values, kind: plain[1], grants: plain[2], role: plain[3] };
}

async function routes() {
  await timeout(request());
  await configure();
  await test('BOARD gateway');
  await serial('ND?', 'ND 1 gateway');
  for (const hops of [0, 1, 2]) {
    await test('HOPS ' + hops);
    const q = request();
    if (hops) await timeout(q); // retry the same sealed command through repeaters
    const read = await answer(q, OK, hops);
    assert.deepEqual(read.values, [0, 0]);
    assert.equal(read.role, 3);
    const write = await answer(request(owner, ON, read), OK, hops);
    assert.deepEqual(write.values, [1, 0]);
    const off = await answer(request(owner, OFF, write), OK, hops);
    assert.deepEqual(off.values, [0, 0]);
  }
  await test('HOPS 3');
  const noRoute = request();
  await timeout(noRoute);
  await timeout(noRoute, 2);
  await test('BOARD device');
  await serial('ND?', 'ND 1 output');
}

async function sensors() {
  const fixtures = [
    [1, 3, 0, 0, 0], [1, 5, 1, 0, 0], [2, 10, 0, 1, 0], [2, 6, 1, 1, 0],
    [3, 4, 0, 2345, 0], [4, 3, 4, 2356, 5725], [5, 7, 10, -625, 8025], [6, 0, 1, 123417, 0],
  ];
  for (const [kind, pin, aux, a, b] of fixtures) {
    await configure(kind, pin, aux);
    const reading = await answer(request());
    assert.deepEqual(reading.values, [a, b]);
    assert.equal(reading.kind, kind);
    if (kind === 1) {
      const on = await answer(request(owner, ON, reading));
      assert.deepEqual(on.values, [1, 0]);
      assert.deepEqual((await answer(request(owner, OFF, on))).values, [0, 0]);
    } else {
      await answer(request(owner, ON, reading), INVALID);
      await answer(request(owner, INVITE_CONTROL, await answer(request()), 1), INVALID);
      assert.equal((await answer(request())).grants, 0);
    }
    await test('IO 0');
    await answer(request(), HARDWARE);
    await test('IO 1');
    assert.deepEqual((await answer(request())).values, [a, b]);
  }
}

async function lifecycle() {
  await configure();
  await answer(request(owner, ON), STALE);
  const read = await answer(request());
  const q = request(owner, ON, read);
  const on = await answer(q);
  assert.deepEqual(on.values, [1, 0]);
  await test('TIME 5000');
  const retry = await answer(q);
  assert.deepEqual(retry.box, on.box);
  await test('TIME 45000');
  await answer(q, STALE);
  const latest = await answer(request());
  assert.deepEqual(latest.values, [1, 0]);
  await test('TIME 90000');
  await answer(request(owner, OFF, latest), STALE);
  const beforeReboot = await answer(request());
  assert.deepEqual(beforeReboot.values, [1, 0]);
  await test('REBOOT');
  await answer(request(owner, ON, beforeReboot), STALE);
  const afterReboot = await answer(request());
  assert.deepEqual(afterReboot.values, [0, 0]);
  await test('IO 0');
  await answer(request(owner, ON, afterReboot), HARDWARE);
  await test('IO 1');
  assert.deepEqual((await answer(request())).values, [0, 0]);
}

async function grants() {
  await configure();
  const first = request(owner, INVITE_VIEW, await answer(request()), 1);
  const view = hmac(owner, 'LPD1/grant', [1, 1, ...first.nonce]);
  const added = await answer(first);
  assert.equal(added.grants, 1);
  const occupied = await answer(request(owner, INVITE_CONTROL, added, 1), OCCUPIED);
  const second = request(owner, INVITE_CONTROL, occupied, 2);
  const control = hmac(owner, 'LPD1/grant', [2, 2, ...second.nonce]);
  assert.equal((await answer(second)).grants, 9);
  await test('REBOOT');
  const reading = await answer(request(view));
  assert.equal(reading.grants, 0);
  assert.equal(reading.role, 1);
  await answer(request(view, ON, reading), DENIED);
  const other = await answer(request(control));
  assert.equal(other.role, 2);
  assert.equal(other.grants, 0);
  const on = await answer(request(control, ON, other));
  assert.deepEqual(on.values, [1, 0]);
  await answer(request(control, REVOKE, on, 1), DENIED);
  const current = await answer(request());
  assert.equal(current.grants, 9);
  await test('SAVE 0');
  const failed = await answer(request(owner, REVOKE, current, 2), STORE);
  assert.equal(failed.grants, 9);
  await test('SAVE 1');
  assert.equal((await answer(request(control))).role, 2);
  const removed = await answer(request(owner, REVOKE, failed, 2));
  assert.equal(removed.grants, 1);
  await timeout(request(control));
  await test('REBOOT');
  await timeout(request(control));
  assert.equal((await answer(request(view))).role, 1);
}

async function errors() {
  await configure();
  const read = await answer(request());
  await timeout(request(randomBytes(32)));
  const damaged = request(owner, ON, read);
  damaged.box[damaged.box.length - 1] ^= 1;
  await timeout(damaged);
  // An unauthenticated request must not consume the pending challenge.
  const valid = await answer(request(owner, ON, read));
  assert.deepEqual(valid.values, [1, 0]);
  for (const [op, slot] of [[READ, 1], [ON, 1], [OFF, 1], [INVITE_VIEW, 0], [REVOKE, 5], [99, 0]]) {
    await answer(request(owner, op, undefined, slot), INVALID);
  }
  assert.deepEqual((await answer(request())).values, [1, 0]);
  await test('SAVE 0');
  await serial('NDSET F', 'ERR save');
  await serial('ND?', 'ND 1 output');
  assert.deepEqual((await answer(request())).values, [0, 0]);
  await test('REBOOT');
  await serial('ND?', 'ND 1 output');
  assert.deepEqual((await answer(request())).values, [0, 0]);
  await test('SAVE 1');
  await serial('NDSET G', 'NDOK gateway');
  await test('REBOOT');
  await timeout(request());
}

(async function run() {
  try {
    await ({ routes, sensors, lifecycle, grants, errors })[process.argv[3]]();
  } finally {
    child.stdin.end();
    assert.deepEqual(await exits, [0, null]);
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
