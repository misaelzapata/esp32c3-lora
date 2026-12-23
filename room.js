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

// Keep the original APK's database, version, object store and 'active' key.
// This lets forgetting a room remove the key and both encrypted histories atomically.
const historySlot = (fingerprint, side) => 'LoRaPhone/history/v1/' + fingerprint + '/' + side;

async function keyStore(mode, action, slot) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('loraphone:' + new URL('./', location.href).pathname, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onerror = () => reject(req.error);
    req.onblocked = () => {
      req.onsuccess = () => req.result.close();
      reject(new Error('La base de datos de LoRaPhone está ocupada.'));
    };
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('keys', mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
      const store = tx.objectStore('keys');
      const active = store.get('active');
      const row = slot === undefined ? null : store.get(slot);
      let result, failure;
      // IDB requests run in order. Compare and update synchronously in the last
      // success handler, then wait for the entire transaction to commit.
      (row || active).onsuccess = () => {
        try { result = action(store, active.result, row?.result); }
        catch (error) { failure = error; tx.abort(); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || tx.error || new Error('Se canceló el guardado local.'));
    });
  } finally {
    db.close();
  }
}

export class CryptoBox {
  #key;
  #raw;
  #session;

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
    const fingerprint = this.fingerprint;
    this.#session = await keyStore('readwrite', (store, active) => {
      if (!this.#key) throw new Error('Vinculá una sala.');
      const session = active?.fingerprint === fingerprint ? active.session ?? null
        : base64url(crypto.getRandomValues(new Uint8Array(16)));
      store.put({ key: this.#key, fingerprint, session }, 'active');
      return session;
    });
    return true;
  }

  static async restore() {
    if (!crypto.subtle || !globalThis.indexedDB) return null;
    const record = await keyStore('readonly', (_, active) => active);
    if (!record || record.key?.algorithm?.name !== 'AES-GCM' || record.key.algorithm.length !== 256 ||
        record.key.extractable !== false || !/^[A-F0-9]{16}$/.test(record.fingerprint)) return null;
    const box = new CryptoBox();
    box.#key = record.key;
    box.fingerprint = record.fingerprint;
    box.#session = record.session ?? null; // A pre-history APK stored no session marker.
    return box;
  }

  static async forget(expected) {
    if (!globalThis.indexedDB) throw new Error('No se puede acceder a la sala guardada.');
    await keyStore('readwrite', (store, active) => {
      if (!active) return;
      if (expected && (active.fingerprint !== expected.fingerprint || (active.session ?? null) !== expected.#session)) {
        throw new Error('Cambió la sala vinculada. Volvé a abrir el chat.');
      }
      for (const side of ['A', 'B']) store.delete(historySlot(active.fingerprint, side));
      store.delete('active');
    });
  }

  // The AES key never leaves CryptoBox. The local context binds the format,
  // room and side and is disjoint from the three-byte radio context.
  historyStore(side) {
    destination(side);
    const fingerprint = this.fingerprint;
    const session = this.#session;
    const slot = historySlot(fingerprint, side);
    const additionalData = encoder.encode(slot);
    const params = iv => ({ name: 'AES-GCM', iv, additionalData, tagLength: 128 });
    const check = () => {
      if (!this.#key || session === undefined || this.#session !== session ||
          !globalThis.crypto?.subtle || !globalThis.indexedDB) {
        throw new Error('No se puede usar el historial local de esta sala.');
      }
    };
    const access = (mode, action) => {
      check();
      return keyStore(mode, (store, active, row) => {
        check();
        if (active?.fingerprint !== fingerprint || (active.session ?? null) !== session) {
          throw new Error('Cambió la sala vinculada. Volvé a abrir el chat.');
        }
        return action(store, row);
      }, slot);
    };
    const revision = row => {
      if (row === undefined) return null;
      if (!(row?.iv instanceof Uint8Array) || row.iv.length !== IV_BYTES ||
          !(row.box instanceof ArrayBuffer) || row.box.byteLength < TAG_BYTES) {
        throw new Error('El historial local está dañado.');
      }
      return base64url(row.iv);
    };
    const unchanged = (row, expected) => {
      // Every write has a fresh IV, so it also identifies a stale tab.
      if (revision(row) !== expected) throw new Error('El historial cambió. Volvé a abrir el chat.');
    };
    return {
      read: async () => {
        const row = await access('readonly', (_, row) => row);
        const version = revision(row);
        if (version === null) return null;
        const bytes = new Uint8Array(await crypto.subtle.decrypt(params(row.iv), this.#key, row.box));
        try {
          check();
          return { version, data: JSON.parse(decoder.decode(bytes)) };
        } finally { bytes.fill(0); }
      },
      write: async (expected, data) => {
        check();
        const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
        const bytes = encoder.encode(JSON.stringify(data));
        let box;
        try { box = await crypto.subtle.encrypt(params(iv), this.#key, bytes); }
        finally { bytes.fill(0); }
        return access('readwrite', (store, row) => {
          unchanged(row, expected);
          store.put({ iv, box }, slot);
          return base64url(iv);
        });
      },
      clear: expected => access('readwrite', (store, row) => {
        if (expected !== undefined) unchanged(row, expected);
        store.delete(slot);
      }),
    };
  }

  destroy() {
    this.#raw?.fill(0);
    this.#raw = this.#key = null;
    this.#session = undefined;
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
