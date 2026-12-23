// Optional application receipts: delivered must mean the other phone showed it.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seeds, simulate} from './sim/world.mjs';
import {assertClean, assertSentArrived, finish, text} from './sim/checks.mjs';

// Receipts per phone. Waits until both have read their inbox backlog.
async function pair(world, {a: receiptsA = true, b: receiptsB = true} = {}) {
  const a = world.phone('A', world.c3('c3-a'), {receipts: receiptsA});
  const b = world.phone('B', world.c3('c3-b'), {receipts: receiptsB});
  await a.connect();
  await b.connect();
  await world.until(() => !a.direct.backlog && !b.direct.backlog, 5000);
  return {a, b};
}

const controlFrom = (world, c3, since) => world.air.log.filter(train =>
  train.node === c3 && train.sync === 'ping' && train.start >= since && (train.data[0] >> 4) >= 0xe);

function assertDeliveredShown(world, sender, receiver) {
  const shown = new Set(receiver.inbound().map(m => m.text));
  for (const m of sender.outbound()) {
    if (m.status === 'delivered') assert(shown.has(m.text), `delivered but not shown: ${m.text}\n${world.recent()}`);
  }
}

test('a receipt turns a sent text into delivered', () => simulate({seed: 31}, async world => {
  const {a, b} = await pair(world);
  await a.send(text('a1', 50));
  await finish(world, a);
  assert(await world.until(() => a.outbound()[0].status === 'delivered', 20000), a.outbound()[0].status);
  assertDeliveredShown(world, a, b);
  assertClean(world, a, b);
}));

// The receiver must finish its initial empty inbox read before telling the
// caller it can request receipts. A first message can start immediately.
test('a text that arrives right after the receiver connects still gets a receipt', () => simulate({seed: 31}, async world => {
  const a = world.phone('A', world.c3('c3-a'), {receipts: true});
  const b = world.phone('B', world.c3('c3-b'), {receipts: true});
  await a.connect();
  await b.connect();
  await a.send(text('a1', 50));
  await finish(world, a);
  assert(await world.until(() => a.outbound()[0].status === 'delivered', 20000), a.outbound()[0].status);
}));

test('a receiver without receipts shows the text and the sender stays at sent', () => simulate({seed: 32}, async world => {
  const {a, b} = await pair(world, {b: false});
  await a.send(text('a1', 50));
  assert.equal((await finish(world, a)).status, 'sent');
  await world.advance(8000);
  assert.equal(a.outbound()[0].status, 'sent');
  assert.equal(b.inbound().length, 1);
  assert.equal(controlFrom(world, b.c3, 0).length, 0);
}));

test('lossy channel: delivered always means shown, and nothing is duplicated', async t => {
  const totals = {delivered: 0, sent: 0, failed: 0};
  for (const seed of seeds(5)) {
    await simulate({seed, loss: 0.1}, async world => {
      const {a, b} = await pair(world);
      for (let i = 0; i < 4; i++) {
        const phone = i % 2 ? b : a;
        await phone.send(text(`${phone.side}${seed}-${i}`, 30 + 40 * i));
        await finish(world, phone);
        // A receipt is a 13-fragment transfer of its own.
        await world.until(() => phone.outbound().at(-1).status !== 'sent', 15000);
      }
      assertClean(world, a, b);
      for (const [sender, receiver] of [[a, b], [b, a]]) {
        assertDeliveredShown(world, sender, receiver);
        assertSentArrived(world, sender, receiver);
        for (const m of sender.outbound()) totals[m.status] = (totals[m.status] ?? 0) + 1;
      }
    });
  }
  t.diagnostic('10% train loss with receipts: ' + JSON.stringify(totals));
});

test('after a reconnection the backlog is read without radiating receipts for old texts', () => simulate({seed: 33}, async world => {
  const {a, b} = await pair(world);
  await b.disconnect();
  b.usb.cut();
  await a.send(text('old', 40));
  assert.equal((await finish(world, a)).status, 'sent');
  const since = world.clock.now;
  b.usb.replug();
  await b.connect();
  await world.until(() => b.inbound().length === 1 && b.direct.backlog === 0, 10000);
  await world.advance(5000);
  assert.equal(controlFrom(world, b.c3, since).length, 0);
  assert.equal(a.outbound()[0].status, 'sent');
  await a.send(text('new', 40));
  await finish(world, a);
  assert(await world.until(() => a.outbound()[1].status === 'delivered', 20000), a.outbound()[1].status);
  assertClean(world, a, b);
}));

test('a powered phone inbox and a foreground terminal can exchange one test reply and both receipts', async () => {
  for (const seed of seeds(8)) {
    await simulate({seed}, async world => {
      const {a, b} = await world.pair({receipts:true, a:{inbox:true}, b:{inbox:false}});
      await world.advance(seed % 20 * 69);
      await a.send('hello');
      assert(await world.until(() => b.inbound().length === 1,60000));
      await world.advance(650);
      assert(await world.until(() => b.direct.controls.length === 0 && b.idle(),60000));
      await b.send('Echo · ' + b.inbound()[0].text);
      assert(await world.until(() => a.inbound().length === 1 && b.outbound()[0].status === 'delivered',60000));
      assert.equal(a.outbound()[0].status,'delivered');
      assert.deepEqual(a.inbound().map(m => m.text),['Echo · hello']);
      assert.deepEqual(b.inbound().map(m => m.text),['hello']);
      assertClean(world,a,b);
    });
  }
});
