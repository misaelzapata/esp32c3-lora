// Seeded randomness. Direct and wire.js draw transfer numbers and backoff
// jitter from crypto.getRandomValues, so the stub makes a seed replayable.

export function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function replaceRandomValues(random) {
  const fill = array => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
    return array;
  };
  Object.defineProperty(globalThis.crypto, 'getRandomValues', {value: fill, configurable: true, writable: true});
  return () => { delete globalThis.crypto.getRandomValues; };
}
