// A stand-in for CryptoBox with the same envelope shape: version 2, a 12-byte
// IV, the canonical text payload and a 16-byte check. It only binds the room
// and the direction so that foreign or corrupted envelopes are rejected. It is
// not encryption: the tests exercise transport, not cryptography.
import {decodeText, destination, encodeText} from '../../../loraphone/room.js';

function check(key, from, iv, body) {
  let a = 0x811c9dc5, b = 0x01000193;
  const input = [...new TextEncoder().encode(key + from + destination(from)), ...iv, ...body];
  const out = new Uint8Array(16);
  for (let round = 0; round < 16; round++) {
    for (const n of input) {
      a = Math.imul(a ^ n ^ round, 0x01000193) >>> 0;
      b = Math.imul(b + a + n, 0x85ebca6b) >>> 0;
    }
    out[round] = (a ^ (b >>> 13)) & 0xff;
  }
  return out;
}

export class Room {
  constructor(key = 'test-room') {
    this.key = key;
    this.fingerprint = 'sim-' + key;
  }

  async seal(from, text) {
    const body = encodeText(text);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const box = new Uint8Array(1 + 12 + body.length + 16);
    box[0] = 2;
    box.set(iv, 1);
    box.set(body, 13);
    box.set(check(this.key, from, iv, body), 13 + body.length);
    return box;
  }

  async open(from, box) {
    if (!(box instanceof Uint8Array) || box[0] !== 2 || box.length < 34) throw new Error('auth');
    const iv = box.subarray(1, 13), body = box.subarray(13, box.length - 16);
    const expected = check(this.key, from, iv, body);
    if (expected.some((n, i) => n !== box[box.length - 16 + i])) throw new Error('auth');
    return decodeText(body);
  }
}
