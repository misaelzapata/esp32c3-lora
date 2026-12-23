// Both phones transmit at once, or another emitter jams the channel.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seeds, simulate} from './sim/world.mjs';
import {assertClean, assertSentArrived, text} from './sim/checks.mjs';

async function both(world, size, {inbox = true, offset = 0, receipts = false} = {}) {
  const a = world.phone('A', world.c3('c3-a', {inbox}), {receipts});
  const b = world.phone('B', world.c3('c3-b', {inbox}), {receipts});
  await a.connect();
  await b.connect();
  await world.until(() => !a.direct.backlog && !b.direct.backlog, 5000);
  await world.advance(offset);
  await Promise.all([world.settle(a.direct.send('A', text('A' + world.seed, size))), b.direct.send('B', text('B' + world.seed, size))]);
  assert(await world.until(() => a.idle() && b.idle(), 300000), 'jobs never finished');
  await world.advance(3000);
  assertClean(world, a, b);
  return {a, b};
}

test('short texts sent at the same moment both arrive once', async () => {
  for (const seed of seeds(8)) {
    await simulate({seed}, async world => {
      const {a, b} = await both(world, 10, {offset: seed * 7 % 50});
      assert.equal(a.outbound()[0].status, 'sent');
      assert.equal(b.outbound()[0].status, 'sent');
      assertSentArrived(world, a, b);
      assertSentArrived(world, b, a);
    });
  }
});

test('with receipts, long texts sent at the same moment both arrive once', async () => {
  for (const seed of seeds(4)) {
    await simulate({seed}, async world => {
      const {a, b} = await both(world, 233, {offset: seed * 7 % 50, receipts: true});
      assert.notEqual(a.outbound()[0].status, 'failed');
      assert.notEqual(b.outbound()[0].status, 'failed');
      assertSentArrived(world, a, b);
      assertSentArrived(world, b, a);
    });
  }
});

// Without receipts a phone does not pull its inbox while it sends its own
// text. Reassembly expiry runs on pull time, so in inbox mode it must outlast
// a whole local transfer.
test('without receipts, long texts sent at the same moment both arrive once', async () => {
  for (const seed of seeds(4)) {
    await simulate({seed}, async world => {
      const {a, b} = await both(world, 100, {offset: seed * 7 % 50});
      assertSentArrived(world, a, b);
      assertSentArrived(world, b, a);
    });
  }
});

// Without an inbox a phone only listens while it has nothing to send.
for (const receipts of [false, true]) test(`legacy firmware: simultaneous texts never report a lost text as sent (receipts ${receipts})`, async () => {
  for (const seed of seeds(6)) {
    await simulate({seed}, async world => {
      const {a, b} = await both(world, 40, {inbox: false, offset: seed * 7 % 50, receipts});
      assertSentArrived(world, a, b);
      assertSentArrived(world, b, a);
      assert(a.outbound()[0].status !== 'failed' || b.outbound()[0].status !== 'failed', 'one side must get through');
    });
  }
});

test('a reply started while the partner is mid-transfer does not lose the partner text', async () => {
  for (const seed of seeds(4)) {
    await simulate({seed}, async world => {
      const a = world.phone('A', world.c3('c3-a'));
      const b = world.phone('B', world.c3('c3-b'));
      await a.connect();
      await b.connect();
      await a.send(text('A' + seed, 233));
      assert(await world.until(() => b.direct.rx.parts.length > 0, 60000));
      await b.send(text('B' + seed, 233));
      assert(await world.until(() => a.idle() && b.idle(), 300000));
      await world.advance(3000);
      assertSentArrived(world, a, b);
      assertClean(world, a, b);
    });
  }
});

test('a burst of interference in the middle of a transfer is retried', async () => {
  for (const seed of seeds(6)) {
    await simulate({seed}, async world => {
      const a = world.phone('A', world.c3('c3-a'));
      const b = world.phone('B', world.c3('c3-b'));
      await a.connect();
      await b.connect();
      const shift = (seed % 8) * 37;
      world.air.jam(world.clock.now + 2000 + shift, world.clock.now + 2400 + shift);
      await a.send(text('a' + seed, 80));
      assert(await world.until(() => a.idle(), 120000));
      await world.advance(2000);
      const [message] = a.outbound();
      assert.equal(message.status, 'sent');
      assert(a.usb.writes.filter(line => line.startsWith('LORAPING')).length > message.parts, 'the burst must cost a retry');
      assertSentArrived(world, a, b);
      assertClean(world, a, b);
    });
  }
});
