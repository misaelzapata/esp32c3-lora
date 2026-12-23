// Each C3 frame carries a big-endian 24-bit header and five payload bytes.
// A/B carry a 12-bit transfer ID and 8-bit index, C/D carry 10 bits each.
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

// One incomplete transfer at a time. Exact repeats are allowed when an echo
// was lost. Nothing is shown in the conversation before GCM authentication.
export class Receiver {
  constructor(side, now = Date.now) {
    this.from = destination(side);
    this.now = now;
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
    const expected = this.from === 'A' ? 0xa : 0xb;
    if (tag !== expected && tag !== expected + 2) return null;
    const extended = tag >= 0xc;
    const offset = extended ? 4 : 3;
    const header = (frame[0] << 16) | (frame[1] << 8) | frame[2];
    const mask = extended ? 1023 : 255;
    const key = header & ~mask, index = header & mask;
    const now = this.now();
    if (now > this.until) this.clear();
    if (key === this.key && index < this.parts.length &&
        frame.every((n, i) => n === this.parts[index][i])) return null;
    if (index === 0) {
      this.clear();
      const size = extended ? (frame[3] << 8) | frame[4] : frame[3];
      if (extended !== (size > SHORT_MAX) || !validBoxSize(frame[3 + offset], size)) return null;
      this.key = key;
      this.size = size;
      this.count = partsForSize(size);
    }
    if (key !== this.key || index !== this.parts.length) return null;
    this.parts.push(Uint8Array.from(frame));
    this.until = now + 10000;
    if (this.parts.length !== this.count) return null;
    const data = new Uint8Array(5 * this.count);
    this.parts.forEach((part, i) => data.set(part.subarray(3), i * 5));
    const box = data.slice(offset, offset + this.size);
    const padding = data.subarray(offset + this.size);
    this.clear();
    if (padding.some(Boolean) || crc16(box) !== ((data[offset - 2] << 8) | data[offset - 1])) return null;
    return box;
  }
}
