import test from 'node:test';
import assert from 'node:assert/strict';
import { CryptoBox, createCode, decodeBox } from '../room.js';
import { encode, fromHex, hex, partsForSize, Receiver } from '../wire.js';

function fixture(n) {
  return Uint8Array.from({ length: n }, (_, i) => i === 0 ? 2 : i & 255);
}

test('short frames preserve the legacy header, including the original transfer ID', () => {
  const old = decodeBox('AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0e');
  const expected = 'b123001e2b640102 b123010304050607 b1230208090a0b0c b123030d0e0f1011 ' +
                   'b123041213141516 b123051718191a1b b123061c1d1e0000';
  assert.equal(encode('B', old, 0x123).map(hex).join(' '), expected);
  const rx = new Receiver('A');
  assert.deepEqual(expected.split(' ').map(word => rx.add(fromHex(word))).at(-1), old);
});

test('the header changes at 256 bytes and the extended ID uses ten bits', () => {
  for (const [n, count, first, last] of [
    [34, 8, 'afff0022dec30201', 'afff072021000000'],
    [255, 52, 'afff00ff096d0201', 'afff33fcfdfe0000'],
    [256, 52, 'cffc000100e2d902', 'cffc33fbfcfdfeff'],
    [267, 55, 'cffc00010b2d4b02', 'cffc360a00000000'],
  ]) {
    const data = fixture(n);
    const frames = encode('A', data, 4095);
    assert.equal(frames.length, count);
    assert.equal(hex(frames[0]), first);
    assert.equal(hex(frames.at(-1)), last);
    assert.equal(partsForSize(n), count);
    assert.equal(hex(encode('B', data, 4095)[0])[0], n > 255 ? 'd' : 'b');
    if (n > 255) assert.deepEqual(encode('A', data, 1023), frames);
  }
  for (const n of [29, 268, null, 34.5]) assert.throws(() => partsForSize(n), TypeError);
  for (const id of [-1, 4096, 0.5]) assert.throws(() => encode('A', fixture(40), id), TypeError);
});

test('all payload sizes reach the opposite endpoint despite repeated fragments and long total time', async () => {
  const room = await CryptoBox.fromCode(await createCode());
  let clock = 0;
  const a = new Receiver('A', () => clock), b = new Receiver('B', () => clock);
  for (let n = 1; n <= 233; n++) {
    const side = n % 2 ? 'A' : 'B', rx = side === 'A' ? b : a;
    const text = 'a'.repeat(n);
    const data = await room.seal(side, text);
    const frames = encode(side, data, n);
    for (const frame of frames.slice(0, -1)) {
      clock += 550;
      assert.equal(rx.add(frame), null);
      assert.equal(rx.add(frame), null);
    }
    const result = rx.add(frames.at(-1));
    assert.deepEqual(result, data);
    assert.equal(await room.open(side, result), text);
  }
});

test('reject corrupted, misordered, wrong-side, stale or non-canonical frames', () => {
  for (const size of [255, 267]) {
    const frames = encode('B', fixture(size), 0xabc);
    const wrong = new Receiver('B');
    assert.ok(frames.every(frame => wrong.add(frame) === null));
    for (const [i, pos] of [[0, 3], [0, 5], [0, size > 255 ? 7 : 6], [5, 0], [7, 2], [8, 5], [-1, 7]]) {
      const changed = frames.map(frame => frame.slice());
      changed.at(i)[pos] ^= 1;
      const rx = new Receiver('A');
      assert.ok(changed.every(frame => rx.add(frame) === null));
    }
    let clock = 0;
    const delayed = new Receiver('A', () => clock);
    assert.equal(delayed.add(frames[0]), null);
    clock += 10001;
    assert.ok(frames.slice(1).every(frame => delayed.add(frame) === null));
  }
});
