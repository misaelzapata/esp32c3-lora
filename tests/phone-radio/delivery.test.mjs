// Direct delivery over a clean or lossy channel, with and without an inbox.
import {describe, test} from 'node:test';
import assert from 'node:assert/strict';
import {MAX_BYTES} from '../../loraphone/room.js';
import {seeds, simulate} from './sim/world.mjs';
import {assertClean, assertSent, assertSentArrived, finish, text} from './sim/checks.mjs';

for (const receipts of [false, true]) describe(`receipts ${receipts ? 'on' : 'off'}`, () => {
  test('inbox firmware delivers short and longest texts both ways exactly once', () => simulate({seed: 1}, async world => {
    const {a, b} = await world.pair({receipts});
    assert.equal(a.direct.inbox, true);
    for (const [phone, label, size] of [[a, 'a1', 6], [b, 'b1', MAX_BYTES], [a, 'a2', MAX_BYTES], [b, 'b2', 1]]) {
      await phone.send(text(label, size));
      assertSent(await finish(world, phone));
    }
    await world.until(() => a.inbound().length === 2 && b.inbound().length === 2, 5000);
    assertClean(world, a, b);
    assertSentArrived(world, a, b);
    assertSentArrived(world, b, a);
    assert.equal(b.direct.rejected + a.direct.rejected, 0);
    for (const phone of [a, b]) {
      assert(phone.usb.writes.every(line => !line.startsWith('LORAECHO')), 'inbox mode must not foreground-listen');
    }
  }));

  for (const [name, inboxA, inboxB] of [['both legacy', false, false], ['legacy receiver', true, false], ['legacy sender', false, true]]) {
    test(`firmware without an inbox still delivers (${name})`, () => simulate({seed: 2}, async world => {
      const {a, b} = await world.pair({receipts, a: {inbox: inboxA}, b: {inbox: inboxB}});
      assert.equal(a.direct.inbox, inboxA);
      assert.equal(b.direct.inbox, inboxB);
      await a.send(text('a1', 40));
      assertSent(await finish(world, a));
      await b.send(text('b1', 120));
      assertSent(await finish(world, b));
      await world.until(() => a.inbound().length && b.inbound().length, 5000);
      assertClean(world, a, b);
      assertSentArrived(world, a, b);
      assertSentArrived(world, b, a);
    }));
  }

  test('a lossy channel never fabricates, duplicates, reorders or reports a lost text as sent', async t => {
    const totals = {};
    for (const seed of seeds(6)) {
      await simulate({seed, loss: 0.15}, async world => {
        const {a, b} = await world.pair({receipts});
        for (let i = 0; i < 6; i++) {
          const phone = i % 2 ? b : a;
          await phone.send(text(`${phone.side}${seed}-${i}`, 20 + 37 * i));
          await finish(world, phone);
        }
        await world.advance(3000);
        assertClean(world, a, b);
        assertSentArrived(world, a, b);
        assertSentArrived(world, b, a);
        for (const [sender, receiver] of [[a, b], [b, a]]) {
          const shown = new Set(receiver.inbound().map(m => m.text));
          for (const m of sender.outbound()) {
            const key = m.status + (m.status === 'failed' && shown.has(m.text) ? ' but shown' : '');
            totals[key] = (totals[key] ?? 0) + 1;
          }
        }
      });
    }
    // Exhausting the retry budget for a missing fragment fails the whole text.
    t.diagnostic('15% train loss: ' + JSON.stringify(totals));
    assert(totals.sent || totals.delivered);
  });

  // The receiving C3 decodes fragment 2 wrongly once, stores it and echoes it.
  // The sender sees the mismatched echo and resends the correct fragment.
  test('a fragment resent after a corrupted echo replaces the corrupted copy', async () => {
    for (const seed of seeds(4)) {
      let pings = 0;
      const corrupt = ({train, to}) => train.sync === 'ping' && to.name === 'c3-b' && (train.data[0] >> 4) < 0xe && ++pings === 2;
      await simulate({seed, corrupt}, async world => {
        const {a, b} = await world.pair({receipts});
        await a.send(text('a' + seed, 12));
        assertSent(await finish(world, a));
        await world.until(() => b.inbound().length, 5000);
        assert.equal(b.c3.written, a.outbound()[0].parts + (receipts ? 2 : 0) + 1, 'the corrupted copy reached the inbox');
        assertSentArrived(world, a, b);
        assertClean(world, a, b);
      });
    }
  });
});
