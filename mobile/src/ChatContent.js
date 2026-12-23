// Plain-text messages share the same 233-byte UTF-8 limit as the C3 client.
// Count bytes without requiring a browser TextEncoder on Hermes.
export const BYTE_LIMIT = 233;

const width = code => code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;

export function draftInfo(text) {
  let bytes = 0;
  let malformed = false;
  for (const symbol of text) {
    const code = symbol.codePointAt(0);
    if (code >= 0xd800 && code <= 0xdfff) malformed = true;
    bytes += width(code);
  }
  const excess = Math.max(0, bytes - BYTE_LIMIT);
  return {bytes, excess, malformed, valid: !excess && !malformed && Boolean(text.trim())};
}

// A quote is ordinary, visible text on the wire. Keep its prefix short enough
// to leave space for a reply and never split a supplementary code point.
export function quotePrefix(message) {
  const source = message.text.trim().replace(/\s+/g, ' ');
  let used = 0;
  let excerpt = '';
  for (const symbol of source) {
    used += width(symbol.codePointAt(0));
    if (used > 60) {
      excerpt += '…';
      break;
    }
    excerpt += symbol;
  }
  return '> ' + message.from + ' · ' + excerpt + '\n';
}

const two = value => String(value).padStart(2, '0');
const dateKey = date => date.getFullYear() + '-' + date.getMonth() + '-' + date.getDate();
const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function clock(iso) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? two(date.getHours()) + ':' + two(date.getMinutes()) : '—';
}

export function calendar(iso, earlier, now = new Date()) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const key = dateKey(date);
  if (earlier && key === dateKey(new Date(earlier))) return '';
  if (key === dateKey(now)) return 'Hoy';
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (key === dateKey(yesterday)) return 'Ayer';
  return date.getDate() + ' ' + months[date.getMonth()] +
    (date.getFullYear() === now.getFullYear() ? '' : ' ' + date.getFullYear());
}

export function delivery(message) {
  if (message.status === 'sending') {
    const total = Number.isSafeInteger(message.parts) && message.parts > 0 ? message.parts : 0;
    const current = Number.isSafeInteger(message.progress) ? Math.max(0, Math.min(total, message.progress)) : 0;
    return {text: total ? 'Enviando ' + current + '/' + total : 'Enviando…', current, total};
  }
  if (message.status === 'delivered') return {text: 'Recibido por la app'};
  if (message.status === 'sent') return {text: 'Enviado por radio'};
  return {text: 'Sin confirmar'};
}

export function newIncoming(messages, lastId, peer) {
  if (lastId == null || !messages.length || messages[messages.length - 1].id === lastId) return 0;
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].id === lastId) return count;
    if (messages[i].from === peer) count++;
  }
  // A replaced history has no common anchor. Avoid inventing an unread count.
  return 0;
}

export function archiveLabel(storage) {
  switch (storage) {
    case 'saved': return 'Historial guardado en el teléfono';
    case 'temporary': return 'Historial temporal';
    case 'error': return 'No se pudo guardar el historial';
    default: return 'Cargando historial…';
  }
}
