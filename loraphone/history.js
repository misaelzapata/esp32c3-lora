// One encrypted snapshot per room and USB side. A draft may still be incomplete,
// over the radio limit, or entirely whitespace, so keep it exactly as typed.
import { destination, validText } from './room.js';

const limit = 200;
const statuses = new Set(['sending', 'sent', 'failed', 'delivered']);
const invalid = () => new TypeError('Formato de historial de chat inválido.');

function snapshot(data, restoring = false) {
  if (!Array.isArray(data?.messages) || typeof data.draft !== 'string') throw invalid();
  const messages = data.messages.slice(-limit).map(message => {
    const { id, createdAt, text, from, to, status, progress, parts, receiptId } = message ?? {};
    if (typeof id !== 'string' || !id || !validText(text) || destination(from) !== to ||
        typeof createdAt !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(createdAt) ||
        !Number.isFinite(Date.parse(createdAt)) || !statuses.has(status) ||
        !Number.isSafeInteger(parts) || parts < 1 || !Number.isSafeInteger(progress) ||
        progress < 0 || progress > parts) throw invalid();
    const item = { id, createdAt, text, from, to, status, progress, parts };
    if (receiptId !== undefined) {
      if (typeof receiptId !== 'string' || !/^[\da-f]{24}$/i.test(receiptId)) throw invalid();
      item.receiptId = receiptId;
    }
    // A snapshot cannot establish that the interrupted radio operation completed.
    if (restoring && status === 'sending') item.status = 'failed';
    return item;
  });
  return { messages, draft: data.draft };
}

export class ChatHistory {
  #store;
  #pending = Promise.resolve();
  #version;
  #readFailed = false;

  constructor(room, side) {
    this.#store = room.historyStore(side);
  }

  // Preserve invocation order across asynchronous encryption, including clear.
  #enqueue(action) {
    const result = this.#pending.then(action);
    this.#pending = result.catch(() => {});
    return result;
  }

  async load() {
    return this.#enqueue(async () => {
      this.#readFailed = true;
      const row = await this.#store.read();
      const data = row ? snapshot(row.data, true) : { messages: [], draft: '' };
      this.#version = row?.version ?? null;
      this.#readFailed = false;
      return data;
    });
  }

  async save(data) {
    // Copy before yielding. The transport can mutate progress on the next tick.
    const value = snapshot(data);
    return this.#enqueue(async () => {
      if (this.#readFailed) throw new Error('Volvé a cargar el historial antes de guardar.');
      this.#version = await this.#store.write(this.#version ?? null, value);
    });
  }

  async clear() {
    return this.#enqueue(async () => {
      // Explicit clear can recover a corrupt entry even when load failed.
      await this.#store.clear(this.#readFailed ? undefined : this.#version);
      this.#version = null;
      this.#readFailed = false;
    });
  }
}
