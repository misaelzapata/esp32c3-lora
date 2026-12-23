// Envelope = public version, 96-bit IV, AES-GCM ciphertext and 128-bit tag.
// V1 decrypts to the old UTF-8 bytes. V2 decrypts to a meshtastic.Data text message.
// The AES-GCM envelope and the frame transport are specific to LoRaPhone.
export const MAX_BYTES = 233;
const VERSION = 2;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const OFFSET = 1 + IV_BYTES;
const OVERHEAD = OFFSET + TAG_BYTES;
export const MIN_BOX = OVERHEAD + 1;
export const MAX_BOX = OVERHEAD + 5 + MAX_BYTES;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function size(text) {
  return encoder.encode(text).byteLength;
}

export function destination(side) {
  if (side === 'A') return 'B';
  if (side === 'B') return 'A';
  throw new TypeError('Placa desconocida.');
}

export function validText(text) {
  return typeof text === 'string' && text.trim().length > 0 && size(text) <= MAX_BYTES;
}

function context(from, version) {
  return Uint8Array.of(version, from.charCodeAt(0), destination(from).charCodeAt(0));
}

export function validBoxSize(version, length) {
  if (!Number.isInteger(length)) return false;
  if (version === 1) return length >= MIN_BOX && length <= OVERHEAD + 160;
  return version === VERSION && length >= OVERHEAD + 5 && length <= MAX_BOX;
}

export function boxLengthForText(text) {
  const bytes = size(text);
  return OVERHEAD + (bytes < 128 ? 4 : 5) + bytes;
}

// Canonical two-field subset of meshtastic.Data. Field 1 is TEXT_MESSAGE_APP (1)
// and field 2 is a length-delimited UTF-8 payload. The 233-byte limit ensures
// that the only possible second length octet is 01.
// https://github.com/meshtastic/protobufs/blob/master/meshtastic/mesh.proto
// https://github.com/meshtastic/protobufs/blob/master/meshtastic/portnums.proto
export function encodeText(text) {
  if (!validText(text)) throw new TypeError(`Ingresá un mensaje de hasta ${MAX_BYTES} bytes.`);
  const payload = encoder.encode(text);
  try {
    if (decoder.decode(payload) !== text) throw new TypeError('Texto UTF-8 inválido.');
    const n = payload.length;
    const header = n < 128 ? [0x08, 1, 0x12, n] : [0x08, 1, 0x12, (n & 127) | 128, 1];
    const data = new Uint8Array(header.length + n);
    data.set(header);
    data.set(payload, header.length);
    return data;
  } finally {
    payload.fill(0);
  }
}

export function decodeText(data) {
  if (!(data instanceof Uint8Array) || data.length < 5 || data[0] !== 8 || data[1] !== 1 || data[2] !== 0x12) {
    throw new TypeError('Formato de texto inválido.');
  }
  const extended = data[3] >= 128;
  const n = extended ? (data[3] & 127) | (data[4] << 7) : data[3];
  const offset = extended ? 5 : 4;
  if ((extended && data[4] !== 1) || n < 1 || n > MAX_BYTES || offset + n !== data.length) {
    throw new TypeError('Tamaño de texto inválido.');
  }
  const text = decoder.decode(data.subarray(offset));
  if (!validText(text)) throw new TypeError('Texto UTF-8 inválido.');
  return text;
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError('Formato inválido.');
  const raw = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (base64url(bytes) !== value) throw new TypeError('Formato inválido.');
  return bytes;
}

function checkBox(bytes) {
  if (!(bytes instanceof Uint8Array) || !validBoxSize(bytes[0], bytes.length)) {
    throw new TypeError('Formato de mensaje inválido.');
  }
}

export function encodeBox(bytes) {
  checkBox(bytes);
  return base64url(bytes);
}

export function decodeBox(value) {
  if (typeof value !== 'string' || value.length < Math.ceil(MIN_BOX * 4 / 3) ||
      value.length > Math.ceil(MAX_BOX * 4 / 3)) {
    throw new TypeError('Tamaño de mensaje inválido.');
  }
  const bytes = decode(value);
  checkBox(bytes);
  return bytes;
}

async function fingerprint(raw) {
  const digest = crypto.subtle ? new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
    : await (await import('./portable.js')).digest(raw);
  return Array.from(digest.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export async function createCode() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const check = (await fingerprint(raw)).slice(0, 8);
    return 'LP1.' + base64url(raw) + '.' + check;
  } finally {
    raw.fill(0);
  }
}

// Store only an unexportable Web Crypto handle and a short display fingerprint.
// An HTTP tab with no SubtleCrypto keeps its room in memory for this session only.
async function keyStore(mode, action) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('loraphone:' + new URL('./', location.href).pathname, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('keys', mode);
      const request = action(tx.objectStore('keys'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export class CryptoBox {
  #key;
  #raw;

  static async fromBytes(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw new TypeError('La clave debe tener 32 bytes.');
    const raw = new Uint8Array(bytes);
    try {
      const box = new CryptoBox();
      box.fingerprint = await fingerprint(raw);
      if (crypto.subtle) {
        box.#key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      } else {
        box.#raw = raw.slice();
      }
      return box;
    } finally {
      raw.fill(0);
    }
  }

  static async fromCode(value) {
    const parts = typeof value === 'string' && /^LP1\.([\w-]{43})\.([A-F0-9]{8})$/.exec(value.trim());
    if (!parts) throw new TypeError('Código inválido.');
    const raw = decode(parts[1]);
    try {
      const box = await this.fromBytes(raw);
      if (!box.fingerprint.startsWith(parts[2])) {
        box.destroy();
        throw new TypeError('Código inválido.');
      }
      return box;
    } finally {
      raw.fill(0);
    }
  }

  async remember() {
    if (!this.#key || !globalThis.indexedDB) return false;
    await keyStore('readwrite', store => store.put({ key: this.#key, fingerprint: this.fingerprint }, 'active'));
    return true;
  }

  static async restore() {
    if (!crypto.subtle || !globalThis.indexedDB) return null;
    const record = await keyStore('readonly', store => store.get('active'));
    if (!record || record.key?.algorithm?.name !== 'AES-GCM' || record.key.algorithm.length !== 256 ||
        record.key.extractable !== false || !/^[A-F0-9]{16}$/.test(record.fingerprint)) return null;
    const box = new CryptoBox();
    box.#key = record.key;
    box.fingerprint = record.fingerprint;
    return box;
  }

  static async forget() {
    if (crypto.subtle && globalThis.indexedDB) await keyStore('readwrite', store => store.delete('active'));
  }

  destroy() {
    this.#raw?.fill(0);
    this.#raw = this.#key = null;
  }

  async seal(from, text) {
    const aad = context(from, VERSION);
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const plain = encodeText(text);
    try {
      if (!this.#key && !this.#raw) throw new Error('Vinculá una sala.');
      const encrypted = this.#key
        ? new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, this.#key, plain))
        : await (await import('./portable.js')).seal(this.#raw, iv, aad, plain);
      if (encrypted.length !== plain.length + TAG_BYTES) throw new Error('No se pudo cifrar.');
      const result = new Uint8Array(OFFSET + encrypted.length);
      result[0] = VERSION;
      result.set(iv, 1);
      result.set(encrypted, OFFSET);
      return result;
    } finally {
      plain.fill(0);
    }
  }

  async open(from, bytes) {
    checkBox(bytes);
    if (!this.#key && !this.#raw) throw new Error('Vinculá una sala.');
    const iv = bytes.slice(1, OFFSET);
    const version = bytes[0];
    const aad = context(from, version);
    const encrypted = bytes.slice(OFFSET);
    const plain = this.#key
      ? new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, this.#key, encrypted))
      : await (await import('./portable.js')).open(this.#raw, iv, aad, encrypted);
    try {
      if (version === VERSION) return decodeText(plain);
      const text = decoder.decode(plain);
      if (!validText(text)) throw new Error('Texto UTF-8 inválido.');
      return text;
    } finally {
      plain.fill(0);
    }
  }
}
