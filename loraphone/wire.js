// Each C3 frame carries a big-endian 24-bit header and five payload bytes.
// A/B carry a 12-bit transfer ID and 8-bit index, C/D carry 10 bits each.
// E/F are optional application controls. Legacy text receivers ignore both.
// Envelope version and frame layout are independent. See tools/messages.py.
import { destination, MIN_BOX, MAX_BOX, validBoxSize } from './room.js';

const SHORT_MAX = 255;
export const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
export const fromHex = s => {
  if (!/^[a-f0-9]{16}$/i.test(s)) throw new TypeError('Trama incorrecta');
  return Uint8Array.from(s.match(/../g), pair => parseInt(pair, 16));
};

function crc16(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc << 1 ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return crc;
}

export function partsForSize(boxLength) {
  if (!Number.isInteger(boxLength) || boxLength < MIN_BOX || boxLength > MAX_BOX) {
    throw new TypeError('Tamaño de sobre inválido');
  }
  return Math.ceil((boxLength + (boxLength > SHORT_MAX ? 4 : 3)) / 5);
}

export function encode(from, box, number = crypto.getRandomValues(new Uint16Array(1))[0] & 4095) {
  destination(from);
  if (!(box instanceof Uint8Array) || !validBoxSize(box[0], box.length) ||
      !Number.isInteger(number) || number < 0 || number > 4095) throw new TypeError('Sobre inválido');
  const count = partsForSize(box.length);
  const extended = box.length > SHORT_MAX;
  const tag = (from === 'A' ? 0xa : 0xb) + (extended ? 2 : 0);
  const key = (tag << 20) | (extended ? (number & 1023) << 10 : number << 8);
  const offset = extended ? 4 : 3;
  const data = new Uint8Array(offset + box.length);
  const crc = crc16(box);
  if (extended) data[0] = box.length >> 8;
  data.set([box.length, crc >> 8, crc], offset - 3);
  data.set(box, offset);
  return Array.from({ length: count }, (_, index) => {
    const frame = new Uint8Array(8);
    const header = key | index;
    frame.set([header >> 16, header >> 8, header]);
    frame.set(data.subarray(5 * index, 5 * index + 5), 3);
    return frame;
  });
}

// Two opt-in markers copy the public IV that is already in the data envelope.
// Version 1 occupies the low nibble. Indices FE/FF can never be fragments of
// a short transfer. A marker alone cannot acknowledge or display anything.
export function receiptMarkers(from, iv) {
  destination(from);
  if (!(iv instanceof Uint8Array) || iv.length !== 12) throw new TypeError('IV inválido');
  return [0,6].map(start => Uint8Array.of(from === 'A' ? 0xe1 : 0xf1, iv[start],
    start ? 0xff : 0xfe, ...iv.subarray(start+1,start+6)));
}

export function encodeReceipt(from, box, number) {
  if (!(box instanceof Uint8Array) || box[0] !== 2 || box.length > SHORT_MAX) {
    throw new TypeError('Recibo inválido');
  }
  const frames = encode(from,box,number);
  for (const frame of frames) frame[0] |= 0x40; // A/B -> E/F
  return frames;
}

// One incomplete transfer at a time. The sender repeats a frame if its echo
// was missing or corrupt. Keep a failed CRC until a correction or a new start.
export class Receiver {
  constructor(side, now = Date.now, control = false, timeout = 10000) {
    this.from = destination(side);
    this.control = control;
    this.now = now;
    this.timeout = timeout;
    this.clear();
  }
  clear() {
    this.key = null;
    this.parts = [];
    this.until = 0;
  }
  add(frame) {
    if (!(frame instanceof Uint8Array) || frame.length !== 8) return null;
    const tag = frame[0] >> 4;
    const expected = (this.from === 'A' ? 0xa : 0xb) + (this.control ? 4 : 0);
    const extended = !this.control && tag === expected + 2;
    if (tag !== expected && !extended) return null;
    const offset = extended ? 4 : 3;
    const header = (frame[0] << 16) | (frame[1] << 8) | frame[2];
    const mask = extended ? 1023 : 255;
    const key = header & ~mask, index = header & mask;
    const now = this.now();
    if (now > this.until) this.clear();
    if (key === this.key && index < this.parts.length &&
        frame.every((n, i) => n === this.parts[index][i])) return null;
    if (index === 0) {
      const size = extended ? (frame[3] << 8) | frame[4] : frame[3];
      if (extended !== (size > SHORT_MAX) || !validBoxSize(frame[3 + offset], size) ||
          (this.control && frame[3 + offset] !== 2)) return null;
      if (key !== this.key || size !== this.size) this.clear();
      this.key = key;
      this.size = size;
      this.count = partsForSize(size);
    }
    if (key !== this.key || index > this.parts.length || index >= this.count) return null;
    this.parts[index] = Uint8Array.from(frame);
    this.until = now + this.timeout;
    if (this.parts.length !== this.count) return null;
    const data = new Uint8Array(5 * this.count);
    this.parts.forEach((part, i) => data.set(part.subarray(3), i * 5));
    const box = data.slice(offset, offset + this.size);
    const padding = data.subarray(offset + this.size);
    if (padding.some(Boolean) || crc16(box) !== ((data[offset - 2] << 8) | data[offset - 1])) return null;
    this.clear();
    return box;
  }
}

// Keep control reassembly independent of an unfinished text. A request applies
// to one envelope only, and both halves must match the direction of this link.
export class ReceiptReceiver {
  constructor(side, now = Date.now, timeout) {
    this.frames = new Receiver(side,now,true,timeout);
    this.now = now;
    this.clear();
  }
  get partial() {
    return Boolean(this.half || this.request || this.frames.key !== null);
  }
  clear() {
    this.frames.clear();
    this.half = this.request = null;
  }
  add(frame) {
    if (frame instanceof Uint8Array && frame.length === 8 &&
        frame[0] === (this.frames.from === 'A' ? 0xe1 : 0xf1) && frame[2] >= 0xfe) {
      const value = hex(Uint8Array.of(frame[1],...frame.subarray(3)));
      if (frame[2] === 0xfe) {
        this.half = value;
        this.halfUntil = this.now() + this.frames.timeout;
        this.request = null;
      } else if (this.half && this.now() <= this.halfUntil) {
        // Preserve the first half until take() so a retried second marker
        // can replace a damaged one. Only the authenticated IV can match.
        this.request = this.half + value;
      }
      return null;
    }
    return this.frames.add(frame);
  }
  take(nonce) {
    const match = this.request === nonce;
    this.request = this.half = null;
    return match;
  }
}
