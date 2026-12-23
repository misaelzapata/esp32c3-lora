import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readQR, drawQR } from '../../loraphone/qr.js';
import { createCode, CryptoBox } from '../../loraphone/room.js';

// Keep generated test rooms in memory only.
function bitmap(text) {
  let data;
  const ctx = {
    fillRect(x, y, width, height) {
      if (!data) data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
      const color = this.fillStyle === '#fff' ? [255,255,255,255] : [7,46,36,255];
      for (let i = x; i < x + width; ++i) for (let j = y; j < y + height; ++j) {
        data.set(color, 4 * (i + j * canvas.width));
      }
    },
  };
  const canvas = {getContext() {return ctx;}};
  drawQR(canvas, text);
  return [data, canvas.width, canvas.height];
}
test('QR round trip uses the full room code and the original fingerprint', async () => {
  const code = await createCode();
  const decoded = readQR(...bitmap(code));
  assert.ok(decoded === code);
  const first = await CryptoBox.fromCode(code), second = await CryptoBox.fromCode(decoded);
  assert.equal(first.fingerprint, second.fingerprint);
  first.destroy();
  second.destroy();
});
test('a blank frame is not a result and an unrelated QR cannot link a room', async () => {
  assert.equal(readQR(new Uint8ClampedArray(320*320*4),320,320),'');
  const text = readQR(...bitmap('https://example.org/'));
  assert.equal(text,'https://example.org/');
  await assert.rejects(CryptoBox.fromCode(text));
});
