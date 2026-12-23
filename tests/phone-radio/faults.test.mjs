// Defined C3 and host failures. Any reply outside the contract ends the
// connection: the text in flight must end failed, never sent, and a new
// connection must work.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {simulate} from './sim/world.mjs';
import {Room} from './sim/room.mjs';
import {assertClean, assertSent, assertSentArrived, finish, text} from './sim/checks.mjs';

// app.js connects with receipts on.
const pair = world => world.pair({receipts: true});

async function recovers(world, a, b) {
  assert(await world.until(() => !a.direct.run, 10000) || !a.connected, 'the loop must stop');
  assert.equal(a.connected, false);
  assert.equal(a.usb.link, null, 'the port is closed after a failure');
  const snapshot = await a.direct.snapshot();
  assert.equal(snapshot.busy, false);
  assert.equal(snapshot.messages.at(-1).status, 'failed');
  assert(snapshot.error?.code, 'the failure is reported');
  a.usb.replug();
  await a.connect();
  await a.send(text('again', 30));
  assertSent(await finish(world, a));
  await world.until(() => b.inbound().some(m => m.text.startsWith('again')), 5000);
  assertClean(world, a, b);
  assertSentArrived(world, a, b);
}

const replies = [
  ['an error instead of the transmit report', /^LORAPING/, 'reply', 'ERR busy'],
  ['a transmit report with missing copies', /^LORAPING/, 'reply', 'TXFIXEND 31 cycles 532480 for 13312'],
  ['no answer at all', /^LORAPING/, 'hang'],
  ['a stray line before the real answer', /^LORAPING/, 'stray', 'LORANONE'],
  ['a line longer than the 96-byte filter', /^LORAPING/, 'reply', 'TXFIXEND ' + '9'.repeat(100)],
];

for (const [name, match, action, line] of replies) {
  test(`C3 sends ${name}: the text fails and a reconnect works`, () => simulate({seed: 11}, async world => {
    const {a, b} = await pair(world);
    a.c3.fail(match, action, line);
    await a.send(text('a1', 60));
    await recovers(world, a, b);
  }));
}

test('one unanswered pull is fenced and retried without dropping the connection', () => simulate({seed: 12}, async world => {
  const {a, b} = await pair(world);
  b.c3.fail(/^LORAPULL/, 'hang');
  await world.advance(5000);
  assert.equal(b.connected, true);
  await a.send(text('a1', 20));
  assertSent(await finish(world, a));
  await world.until(() => b.inbound().length === 1, 5000);
  assertSentArrived(world, a, b);
}));

test('a C3 that keeps ignoring pulls ends the connection instead of hanging', () => simulate({seed: 12}, async world => {
  const {b} = await pair(world);
  b.c3.fail(/^LORAPULL/, 'hang');
  b.c3.fail(/^LORAPULL/, 'hang');
  assert(await world.until(() => !b.connected, 10000), 'two pulls without an answer must end the connection');
  assert((await b.direct.snapshot()).error?.code);
  await b.connect();
  assert.equal(b.connected, true);
}));

test('a host write failure during a fragment fails the text', () => simulate({seed: 13}, async world => {
  const {a, b} = await pair(world);
  let pings = 0;
  a.usb.failWrite({test: line => line.startsWith('LORAPING') && ++pings === 4});
  await a.send(text('a1', 60));
  await recovers(world, a, b);
}));

test('a node C3 is refused for chat and the port is released', () => simulate({seed: 14}, async world => {
  const a = world.phone('A', world.c3('c3-a', {gateway: false}), {receipts: true});
  await assert.rejects(a.connect(), /C3 de mando/);
  assert.equal(a.usb.link, null);
}));

test('a board without the SF6 identity is refused', () => simulate({seed: 15}, async world => {
  const c3 = world.c3('c3-a');
  for (let i = 0; i < 3; i++) c3.fail(/^LORA\?$/, 'reply', 'LORA 1 SF5 812500 2441400 8');
  const a = world.phone('A', c3);
  await assert.rejects(a.connect(), /SF6/);
}));

test('a C3 of another room is heard and rejected without showing anything', () => simulate({seed: 16}, async world => {
  const {a, b} = await pair(world);
  await a.disconnect();
  a.usb.cut({power: true});
  const stranger = world.phone('A', world.c3('c3-x'), {room: new Room('other-room'), receipts: true});
  await stranger.connect();
  await stranger.send(text('foreign', 30));
  assertSent(await finish(world, stranger), 'any C3 in range echoes');
  await world.until(() => b.direct.rejected > 0, 5000);
  assert.equal(b.inbound().length, 0);
  assert.equal(b.direct.rejected, 1);
}));

// Every gateway C3 in inbox mode echoes every ping after the same guard time,
// so two of them in range answer in the same slots. The simulated channel has
// no capture effect, which makes this the pessimistic outcome.
test('a sender with two listening C3s in range still gets an echo', {
  todo: 'simultaneous echoes from two inbox C3s overlap in the air model',
}, () => simulate({seed: 17}, async world => {
  const {a, b} = await pair(world);
  const third = world.c3('c3-third');
  const owner = world.phone('B', third, {room: new Room('other-room'), receipts: true});
  await owner.connect();
  await a.send(text('a1', 30));
  assertSent(await finish(world, a));
  assertSentArrived(world, a, b);
}));
