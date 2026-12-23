// USB loss with the C3 still powered (host stack, permission, app suspended)
// or unplugged (power gone, volatile inbox gone), followed by reconnection.
import {describe, test} from 'node:test';
import assert from 'node:assert/strict';
import {INBOX_CAPACITY} from './sim/c3.mjs';
import {simulate} from './sim/world.mjs';
import {assertClean, assertSent, assertSentArrived, finish, text} from './sim/checks.mjs';


const progressed = (phone, parts) => () => (phone.direct?.job?.message.progress ?? 0) >= parts;

for (const receipts of [false, true]) describe(`receipts ${receipts ? 'on' : 'off'}`, () => {
  for (const power of [false, true]) {
    test(`sender loses USB mid-text (${power ? 'unplugged' : 'board powered'}): failed, nothing partial, resend once`, () => simulate({seed: 21}, async world => {
      const {a, b} = await world.pair({receipts});
      await a.send(text('first', 200));
      assert(await world.until(progressed(a, 20), 60000));
      a.usb.cut({power});
      assert(await world.until(() => !a.connected, 5000));
      await a.disconnect();
      assert.equal(a.outbound()[0].status, 'failed');
      assert.equal(b.inbound().length, 0);
      a.usb.replug();
      await a.connect();
      await a.send(text('second', 200));
      assertSent(await finish(world, a));
      await world.until(() => b.inbound().length, 5000);
      assert.deepEqual(b.inbound().map(m => m.text.slice(0, 6)), ['second']);
      assertClean(world, a, b);
    }));
  }

  test('receiver loses USB with the board powered: the inbox keeps the text for the next connection', () => simulate({seed: 22}, async world => {
    const {a, b} = await world.pair({receipts});
    b.usb.cut();
    await world.until(() => !b.connected, 5000);
    await b.disconnect();
    await a.send(text('while-away', 150));
    assertSent(await finish(world, a), 'the powered C3 still echoes');
    await a.send(text('second', 20));
    assertSent(await finish(world, a));
    b.usb.replug();
    await b.connect();
    await world.until(() => b.inbound().length === 2, 10000);
    // A further reconnection reads the retained inbox again from the oldest frame.
    await b.disconnect();
    await b.connect();
    await world.advance(5000);
    assertClean(world, a, b);
    assertSentArrived(world, a, b);
  }));

  test('receiver unplugged: no echo, so the sender never reports sent; later texts arrive', () => simulate({seed: 23}, async world => {
    const {a, b} = await world.pair({receipts});
    b.usb.cut({power: true});
    await world.until(() => !b.connected, 5000);
    await b.disconnect();
    await a.send(text('lost', 40));
    assert.equal((await finish(world, a)).status, 'failed');
    b.usb.replug();
    await b.connect();
    await a.send(text('back', 40));
    assertSent(await finish(world, a));
    await world.until(() => b.inbound().length, 5000);
    assert.deepEqual(b.inbound().map(m => m.text.slice(0, 4)), ['back']);
    assertClean(world, a, b);
  }));

  test('receiver reconnects in the middle of a transfer and still shows it once', () => simulate({seed: 24}, async world => {
    const {a, b} = await world.pair({receipts});
    await a.send(text('across', 200));
    assert(await world.until(progressed(a, 15), 60000));
    b.usb.cut();
    await world.until(() => !b.connected, 5000);
    await b.disconnect();
    b.usb.replug();
    await b.connect();
    assertSent(await finish(world, a));
    await world.until(() => b.inbound().length, 10000);
    assertClean(world, a, b);
    assertSentArrived(world, a, b);
  }));

  // app.js and engine.js keep earlier connections' messages and pass their
  // receipt IDs as seenReceiptIds. A terminal can also reconnect in the
  // same session without history or a browser storage implementation.
  for (const history of [true, false]) {
    test(`reconnecting with browser storage disabled does not show a text twice (${history ? 'client history' : 'no client history'})`, () => simulate({seed: 25}, async world => {
      const {a, b} = await world.pair({receipts, history});
      world.storage.blocked.add(b.cacheKey);
      await b.disconnect();
      await b.connect();
      await a.send(text('once', 40));
      assertSent(await finish(world, a));
      await world.until(() => b.inbound().length, 5000);
      await b.disconnect();
      await b.connect();
      await world.advance(5000);
      assertClean(world, a, b);
    }));
  }

  test('a cut during the open handshake fails cleanly and the next connect works', () => simulate({seed: 26}, async world => {
    const a = world.phone('A', world.c3('c3-a'), {receipts});
    const b = world.phone('B', world.c3('c3-b'), {receipts});
    await b.connect();
    world.clock.after(100, () => a.usb.cut());
    await assert.rejects(a.connect());
    assert.equal(a.usb.link, null);
    a.usb.replug();
    await a.connect();
    await a.send(text('ok', 10));
    assertSent(await finish(world, a));
  }));

  test('the user closes the chat during a transfer: failed, not sent', () => simulate({seed: 27}, async world => {
    const {a, b} = await world.pair({receipts});
    await a.send(text('closing', 120));
    assert(await world.until(progressed(a, 5), 60000));
    await a.disconnect();
    assert.equal(a.outbound()[0].status, 'failed');
    assert.equal(a.c3.output, null);
    await a.connect();
    await a.send(text('reopened', 10));
    assertSent(await finish(world, a));
    await world.until(() => b.inbound().length, 5000);
    assert.deepEqual(b.inbound().map(m => m.text.slice(0, 8)), ['reopened']);
  }));

  test('an inbox overrun while the receiver is away drops only the overwritten text', () => simulate({seed: 28}, async world => {
    const {a, b} = await world.pair({receipts});
    await b.disconnect();
    b.usb.cut();
    let frames = 0;
    for (let i = 0; frames <= INBOX_CAPACITY + 20; i++) {
      await a.send(text(`t${i}`, 233));
      const message = await finish(world, a, 200000);
      assertSent(message);
      frames += message.parts;
    }
    assert(b.c3.written > INBOX_CAPACITY);
    b.usb.replug();
    await b.connect();
    await world.until(() => b.direct.backlog === 0 && b.inbound().length >= 9, 60000);
    await world.advance(3000);
    const shown = b.inbound().map(m => m.text.split('-')[0]);
    assert(!shown.includes('t0'), 'the first text lost its first fragments');
    assert.deepEqual(shown, a.outbound().slice(1).map(m => m.text.split('-')[0]));
    assertClean(world, a, b);
  }));

  test('the inbox cursor rolls over from ffffffff to 00000001', () => simulate({seed: 29}, async world => {
    const {a, b} = await world.pair({receipts, b: {written: 0xffffffff - 4}});
    await a.send(text('roll', 60));
    assertSent(await finish(world, a));
    await world.until(() => b.inbound().length, 5000);
    assert(b.usb.writes.includes('LORAPULL ffffffff'));
    assert(b.usb.writes.includes('LORAPULL 00000001'));
    assert.equal(b.direct.rejected, 0);
    assertSentArrived(world, a, b);
  }));
});
