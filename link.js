// The view depends on snapshot() and send(). A direct radio transport can implement the same pair.
import { MAX_BYTES, boxLengthForText, decodeBox, destination, encodeBox, validText } from './room.js';
import { partsForSize } from './wire.js';
export { MAX_BYTES, destination, size, validText } from './room.js';

export function visibleTo(messages, side) {
  return messages.filter(m => m.from === side || (m.to === side && m.status === 'delivered'));
}

export function modeFor(url) {
  if (url.searchParams.get('demo') === '1') return 'demo';
  if (url.searchParams.get('usb') === '1' || url.hostname.endsWith('.github.io')) return 'direct';
  return 'bridge';
}

// Credentials stay in this tab. Never include the fragment in a request or a share link.
export function readOptions(url, session, replace) {
  const demo = modeFor(url) === 'demo';
  const bridge = modeFor(url) === 'bridge';
  const side = url.searchParams.get('side') === 'B' ? 'B' : 'A';
  const fragment = new URLSearchParams(url.hash.slice(1));
  let token = '';
  if (fragment.has('token')) {
    if (bridge) token = fragment.get('token').trim();
    url.hash = '';
    replace(url.pathname + url.search);
    if (bridge) {
      try { session().setItem('loraphone.token', token); } catch { /* Private browsing may block storage. */ }
    }
  } else if (bridge) {
    try { token = session().getItem('loraphone.token') || ''; } catch { /* Memory only. */ }
  }
  return { side, demo, token };
}

export class LinkError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function malformed() {
  throw new LinkError('El puente devolvió datos inesperados.', 'invalid');
}

function parseMessage(m) {
  if (!m || !Number.isSafeInteger(m.id) || m.id <= 0 ||
      !['A', 'B'].includes(m.from) || m.to !== destination(m.from) ||
      'text' in m || typeof m.box !== 'string' || !['sending', 'delivered', 'failed'].includes(m.status) ||
      typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt))) malformed();
  if (m.parts !== undefined && (!Number.isSafeInteger(m.parts) || m.parts < 1)) malformed();
  if (m.progress !== undefined && (!Number.isSafeInteger(m.progress) || m.progress < 0 ||
      (m.parts !== undefined && m.progress > m.parts))) malformed();
  return m;
}

export class Bridge {
  constructor(token, room, request = globalThis.fetch.bind(globalThis)) {
    this.token = token;
    this.room = room;
    this.request = request;
    this.seen = new Map();
    this.previous = new Map();
  }

  async read(record) {
    const { id, from, to, box, status, createdAt, parts, progress } = parseMessage(record);
    // The same encrypted box may update its transfer status but cannot acquire another ID.
    if (this.seen.has(box) && this.seen.get(box) !== id) malformed();
    const previous = this.previous.get(id);
    if (previous && (previous.box !== box || previous.from !== from)) malformed();
    const text = previous?.text ?? await this.room.open(from, decodeBox(box));
    this.seen.set(box, id);
    return { id, from, to, text, status, createdAt, parts, progress };
  }

  async call(path, data) {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), data ? 10000 : 4500);
    const headers = { Accept: 'application/json' };
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (data) headers['Content-Type'] = 'application/json';
    try {
      const response = await this.request(path, {
        method: data ? 'POST' : 'GET',
        headers,
        body: data ? JSON.stringify(data) : undefined,
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: abort.signal,
      });
      if ([401, 403].includes(response.status)) {
        throw new LinkError('Abrí el enlace completo que muestra el puente.', 'auth');
      }
      if (response.status === 409 || response.status === 429) {
        throw new LinkError('La radio está ocupada. Intentá en unos segundos.', 'busy');
      }
      if (!response.ok) {
        throw new LinkError(data ? 'El puente no aceptó el mensaje.' : 'El puente no está disponible.', 'unavailable');
      }
      return await response.json();
    } catch (error) {
      if (error instanceof LinkError) throw error;
      // A dropped reply after POST cannot show whether the radio already sent the message.
      throw new LinkError(data ? 'Envío sin confirmar. Revisá el chat antes de repetirlo.'
        : 'No se pudo contactar al puente USB.', 'offline');
    } finally {
      clearTimeout(timeout);
    }
  }

  async snapshot() {
    // Re-read the short local log. A queued ID can change from sending to delivered or failed.
    const [status, history] = await Promise.all([
      this.call('/api/status'),
      this.room ? this.call('/api/messages?after=0') : { messages: [] },
    ]);
    if (status?.version !== 1 || typeof status.connected !== 'boolean' ||
        typeof status.busy !== 'boolean' || !Array.isArray(status.boards) ||
        !Array.isArray(history?.messages)) malformed();
    const boards = ['A', 'B'].map(id => {
      const board = status.boards.find(b => b?.id === id);
      if (typeof board?.connected !== 'boolean') malformed();
      return { id, connected: board.connected };
    });
    const messages = [];
    const next = new Map();
    let rejected = 0;
    // A different room may share the bridge. Never show unverified text or its sender metadata.
    for (const record of history.messages) {
      try {
        if (next.has(record?.id)) malformed();
        const m = await this.read(record);
        next.set(m.id, { box: record.box, from: m.from, text: m.text });
        messages.push(m);
      } catch {
        rejected++;
      }
    }
    this.previous = next;
    messages.sort((a, b) => a.id - b.id);
    return {
      boards, messages, rejected,
      connected: status.connected && boards.every(board => board.connected),
      busy: status.busy || messages.some(m => m.status === 'sending'),
    };
  }

  async send(from, text) {
    destination(from);
    if (!validText(text)) throw new TypeError(`Ingresá un mensaje de hasta ${MAX_BYTES} bytes.`);
    if (!this.room) throw new LinkError('Vinculá una sala para enviar.', 'room');
    const box = encodeBox(await this.room.seal(from, text));
    const result = await this.call('/api/messages', { from, box });
    if (result?.message?.from !== from || result.message.box !== box) malformed();
    return this.read(result.message);
  }
}

// Explicit offline sandbox. No USB, no fetch, no saved history and no automated replies.
export class Demo {
  constructor(clock = Date.now) {
    this.clock = clock;
    this.messages = [
      ['A', '¿Me recibís desde ahí?'],
      ['B', '¡Sí! Estoy al otro lado del río.'],
      ['A', 'Buenísimo. ¿Probamos un poco más lejos?'],
      ['B', 'Dale, te aviso cuando llegue al puente.'],
    ].map(([from, text], index) => ({
      id: index + 1, from, to: destination(from), text, status: 'delivered',
      createdAt: new Date(clock() - (5 - index) * 60000).toISOString(),
    }));
  }

  async snapshot() {
    for (const m of this.messages) {
      if (m.status !== 'sending') continue;
      const elapsed = Math.max(0, this.clock() - Date.parse(m.createdAt));
      m.progress = Math.min(m.parts, Math.floor(elapsed / 400));
      if (m.progress === m.parts) m.status = 'delivered';
    }
    return {
      boards: ['A', 'B'].map(id => ({ id, connected: true })),
      messages: this.messages.map(m => ({ ...m })),
      busy: this.messages.some(m => m.status === 'sending'),
      connected: true,
    };
  }

  async send(from, text) {
    if (!validText(text)) throw new TypeError(`Ingresá un mensaje de hasta ${MAX_BYTES} bytes.`);
    if (this.messages.some(m => m.status === 'sending')) throw new LinkError('Simulación ocupada.', 'busy');
    const message = {
      id: this.messages.length + 1, from, to: destination(from), text,
      status: 'sending', createdAt: new Date(this.clock()).toISOString(),
      progress: 0, parts: partsForSize(boxLengthForText(text)),
    };
    this.messages.push(message);
    return { ...message };
  }
}
