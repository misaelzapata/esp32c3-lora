import { Bridge, Demo, destination, MAX_BYTES, modeFor, readOptions, size, validText, visibleTo } from './link.js';
import { setupOffline, setupRoom } from './setup.js';
import { boxLengthForText } from './room.js';
import { ChatHistory } from './history.js';
import { partsForSize } from './wire.js';

const byId = id => document.getElementById(id);
const set = (element, value) => {
  if (element.textContent !== value) element.textContent = value;
};
const url = new URL(location.href);
// The Devices page returns to ./index.html. Preserve an explicit USB choice on
// non-hosted sites without copying URL parameters or credentials to that page.
const returnKey = 'loraphone:' + new URL('./', url).pathname + ':return-usb';
try {
  if (sessionStorage.getItem(returnKey) === '1' && !url.search && !url.hash) url.searchParams.set('usb', '1');
  sessionStorage.removeItem(returnKey);
} catch { /* The native apps and GitHub Pages default to USB. */ }
const options = readOptions(url, () => sessionStorage, path => history.replaceState(null, '', path));
const demo = options.demo;
const native = Boolean(window.LoRaDroid || window.webkit?.messageHandlers?.LoRaNative);
const midi = !window.LoRaDroid && Boolean(window.webkit?.messageHandlers?.LoRaNative);
const cableGuide = midi
  ? 'Alimentá la C3 por separado. Conectá su adaptador LoRaPhone USB MIDI (ESP32-S3) al iPhone con un cable de datos.'
  : native
    ? 'Enchufá la C3 al teléfono con un cable USB de datos. Aceptá el permiso si Android te lo pide.'
    : 'Usá un cable USB de datos y elegí tu C3 al conectar.';
const direct = !demo && (native || modeFor(url) === 'direct');
const hosted = native || url.hostname.endsWith('.github.io');
const field = byId('draft');
const list = byId('messages');
const scroll = byId('scroller');
const dialog = byId('link-details');
const sideButtons = document.querySelectorAll('[data-side]');
const connectButtons = document.querySelectorAll('.connect-direct');
const navigation = document.querySelectorAll('a[href]');
const drafts = { A: '', B: '' };
const clock = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
const date = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });

const preference = name => 'loraphone:' + url.pathname.replace(/index\.html$/, '') + ':' + name;
function remembered(name) {
  try { return localStorage.getItem(preference(name)); } catch { return null; }
}
function remember(name, value) {
  try { localStorage.setItem(preference(name), value); } catch { /* Session only. */ }
}

let side = !demo && !url.searchParams.has('side') && remembered('side') === 'B' ? 'B' : options.side;
let room;
let transport = demo ? new Demo() : null;
let messages = [];
let state;
let error;
let warning = '';
let directSupported = false;
let linking = false;
let sending = false;
let polling = false;
let generation = 0;
let timer;
let lastPoll = 0;
let local = null;
let restoring = false;
let leaving = false;
let restoreWarning = '';
let session;
let suspended = false;
let resumeNeeded = false;
let checkTransfer = false;
let retryTimer;
const retryDelays = [1000, 2800, 6000];
const asleep = () => suspended || document.hidden;
const locked = () => linking || restoring || leaving;
const inProgress = () => sending || state?.busy || messages.some(m => m.status === 'sending');
const standby = () => direct && state?.connected && state.inbox === true;
const standbyCopy = 'Con la pantalla bloqueada, la C3 guarda mensajes por un tiempo si sigue recibiendo energía. Abrí la app para leerlos.';
const activeCopy = 'Mantené la app abierta y la pantalla encendida para recibir mensajes.';
const transferWarning = 'Se cortó la conexión durante el envío. Revisá el chat antes de volver a enviarlo.';

// A write can be in flight while the user edits the draft or the radio advances.
// Keep the latest complete snapshot for each side, never a queue of keystrokes.
async function commit(entry) {
  while (entry.next) {
    const value = entry.next;
    entry.next = null;
    const previous = entry.notice;
    try {
      await entry.history.save(value);
      entry.notice = '';
    } catch {
      entry.notice = 'No se guardaron los últimos cambios del chat. Conservá el borrador antes de salir.';
    }
    if (previous !== entry.notice && local && Object.values(local).includes(entry)) renderInput();
  }
  entry.pending = null;
}

function saveHistory() {
  const entry = local?.[side];
  if (!entry || restoring) return;
  entry.messages = messages;
  drafts[side] = field.value;
  if (!entry.history) return;
  entry.next = { messages, draft: field.value };
  entry.pending ??= commit(entry);
}

async function loadSide(key, id) {
  try {
    const history = new ChatHistory(key, id);
    const data = await history.load();
    return { history, messages: data.messages, draft: data.draft, notice: '' };
  } catch {
    // A missing, damaged or locked store must never be replaced with an empty snapshot.
    return { messages: [], draft: '', notice: 'No se pudo abrir el historial local. Los cambios de este chat solo durarán esta sesión.' };
  }
}

function modeLink(mode) {
  const params = new URLSearchParams({ side });
  if (mode) params.set(mode, '1');
  return '?' + params.toString();
}

function setSide(next) {
  if (sending || locked() || (direct && state?.connected)) return;
  drafts[side] = field.value;
  if (direct && side !== next) {
    cancelRetry();
    messages = local?.[next]?.messages ?? [];
    resumeNeeded = false;
    if (directSupported) error = null;
  }
  side = next;
  if (!demo) remember('side', side);
  field.value = drafts[side];
  const peer = destination(side);
  for (const button of sideButtons) button.setAttribute('aria-pressed', String(button.dataset.side === side));
  byId('destination').dataset.peer = peer;
  set(byId('destination'), peer);
  set(byId('recipient'), 'Placa ' + peer);
  set(byId('route-from'), side);
  set(byId('route-to'), peer);
  field.placeholder = 'Mensaje para ' + peer;
  byId('live-link').href = modeLink('');
  byId('try-demo').href = modeLink(direct && !hosted ? '' : 'demo');
  byId('toggle-demo').href = modeLink(demo ? '' : 'demo');
  byId('toggle-direct').href = modeLink(direct ? '' : 'usb');
  url.searchParams.set('side', side);
  history.replaceState(null, '', url.pathname + url.search);
  warning = '';
  resizeInput();
  render(true);
}

function linkStatus() {
  if (demo) return ['demo', 'Mensajes simulados'];
  if (restoring) return ['idle', 'Abriendo el historial…'];
  if (error) {
    if (error.code === 'auth') return ['error', 'Acceso pendiente'];
    return ['error', direct ? 'USB directo sin conexión' : 'Puente sin conexión'];
  }
  if (direct && !state?.connected) return ['idle', linking ? 'Conectando por USB…' : 'USB directo'];
  if (!state) return ['idle', 'Buscando el puente…'];
  if (!state.connected) return ['error', 'Falta conectar una placa'];
  if (direct && state.inbox && state.receipts && !state.receiptReady) return ['busy', 'Leyendo buzón…'];
  if (direct && state.receiving) return ['busy', 'Recibiendo ' + state.incomingProgress + '/' + state.incomingParts];
  if (direct && state.receiptBusy) return ['busy', 'Confirmando recepción…'];
  if (sending || state.busy) return ['busy', 'Radio ocupada'];
  if (standby()) return ['ok', 'Escuchando con la C3 ' + side];
  return ['ok', direct ? 'USB directo · C3 ' + side + ' conectada' : 'Dos placas conectadas'];
}

function renderLink() {
  const [status, label] = linkStatus();
  byId('status').dataset.state = status;
  set(byId('status'), label);
  const lost = !state?.connected || error;
  const toolbarUSB = direct && directSupported && room && (state?.connected || messages.length);
  byId('radio-tools').classList.toggle('usb-active', Boolean(toolbarUSB));
  const busy = locked() || inProgress();
  for (const link of navigation) {
    link.inert = busy;
    if (busy) link.setAttribute('aria-disabled', 'true');
    else link.removeAttribute('aria-disabled');
  }
  byId('standby-note').hidden = !direct || !state?.connected;
  set(byId('standby-note'), standby() ? standbyCopy : activeCopy);
  for (const badge of document.querySelectorAll('[data-board]')) {
    const id = badge.dataset.board;
    badge.parentElement.hidden = direct && side !== id;
    const ok = !error && (direct ? state?.connected : state?.boards.find(b => b.id === id)?.connected);
    badge.dataset.state = demo ? 'demo' : ok ? 'ok' : state || error ? 'error' : 'idle';
    set(badge, demo ? 'Simulada' : ok ? 'Conectada' : error ? 'Sin datos' : state || direct ? 'Sin USB' : 'Buscando');
  }
  for (const button of sideButtons) button.disabled = sending || locked() || Boolean(direct && state?.connected);
  for (const button of connectButtons) {
    const compact = button.id === 'usb-control';
    button.hidden = compact ? !toolbarUSB : !direct || !directSupported || !room ||
      Boolean(state?.connected && button.closest('#empty'));
    button.disabled = locked() || sending || Boolean(state?.busy);
    const action = state?.connected ? (compact ? 'Desconectar' : 'Desconectar C3') :
      compact ? 'Reconectar' : midi ? 'Conectar por USB MIDI' : 'Conectar C3 por USB';
    set(button, linking ? (state?.connected ? 'Cerrando…' : 'Conectando…') : action);
  }
  byId('open-room').disabled = room === undefined || sending || locked();
  byId('start-room').hidden = demo || room !== null || (direct && !directSupported) || Boolean(error);
  byId('known-code').hidden = byId('start-room').hidden;
  set(byId('room-label'), room ? 'Sala ' + room.fingerprint.slice(0, 4) : 'Vincular');
  byId('retry').hidden = direct || demo || !lost || error?.code === 'auth';
  byId('try-demo').hidden = demo || !lost || native;
  let title = 'Ya podés escribir';
  let copy = 'Tu mensaje va de la placa ' + side + ' a la ' + destination(side) + ' por LoRa.';
  if (error) {
    title = label;
    copy = error.message;
  } else if (!demo && (room === undefined || restoring)) {
    title = 'Preparando LoRaPhone…';
    copy = '';
  } else if (!demo && room === null) {
    title = 'Vinculá la sala';
    copy = 'Este teléfono usa la placa ' + side + '. Elegí ' + destination(side) + ' en el otro. Usá el mismo código en ambos para cifrar los mensajes.';
  } else if (state?.busy || sending) {
    title = 'Transmisión en curso';
    copy = 'Mientras la radio termina, podés preparar tu respuesta.';
  } else if (direct) {
    title = state?.connected ? 'Ya podés escribir' : linking ? 'Conectando tu C3…' : 'Conectá la placa ' + side;
    copy = state?.connected ? (standby() ? standbyCopy : activeCopy)
      : cableGuide + ' Podés enviar sin Wi-Fi ni datos móviles.';
  } else if (!state) {
    title = label;
    copy = 'Conectá ambas placas a la computadora.';
  } else if (lost) {
    title = 'Conectá las dos placas';
    copy = 'El puente necesita una ESP32-C3 por USB en cada extremo.';
  }
  set(byId('empty-title'), title);
  set(byId('empty-copy'), copy);
}

function estimate(parts) {
  // Approximate observed airtime, rounded up. Retries can add more time.
  return '≈ ' + (5 * Math.ceil((parts * 0.45 + 1) / 5)) + ' s';
}

function renderInput() {
  const bytes = size(field.value);
  const invalid = bytes > MAX_BYTES;
  const waiting = state?.busy || sending || locked();
  if (direct) field.disabled = !room || restoring || leaving;
  set(byId('bytes'), bytes + ' / ' + MAX_BYTES + ' bytes');
  byId('composer').classList.toggle('invalid', invalid);
  field.setAttribute('aria-invalid', String(invalid));
  byId('submit').disabled = (!demo && !room) || !state?.connected || Boolean(error || waiting || invalid) || !validText(field.value);
  let hint = side + ' → ' + destination(side) + (demo ? ' · Simulación' : ' · LoRa');
  if (invalid) hint = 'Acortá el mensaje';
  else if (restoring) hint = 'Abriendo el historial…';
  else if (linking) hint = 'Preparando USB…';
  else if (waiting) {
    const active = messages.find(m => m.from === side && m.status === 'sending');
    hint = demo ? 'Simulando envío…' : active?.parts
      ? 'Enviando · ' + estimate(active.parts - (active.progress || 0))
      : 'Radio ocupada…';
  }
  else if (!demo && !room && !error) hint = 'Vinculá una sala para enviar';
  else if (!state?.connected || error) hint = 'Esperando conexión';
  else if (!demo && validText(field.value)) {
    const parts = partsForSize(boxLengthForText(field.value.trim()));
    hint = parts + ' partes · ' + estimate(parts);
  }
  set(byId('hint'), hint);
  const linkAlert = warning || (error && list.childElementCount ? error.message : '') ||
    (state?.rejected ? 'Se omitieron mensajes que no se pudieron verificar. Revisá la huella de la sala.' : '');
  const other = destination(side);
  const storageAlert = local?.[side]?.notice || restoreWarning ||
    (local?.[other]?.notice ? 'Hay un problema con el historial de la placa ' + other + '. Revisalo antes de salir.' : '');
  const inboxAlert = state?.inboxDropped > 0 ? 'Se perdieron partes del buzón. Pueden faltar mensajes.' : '';
  const alert = [linkAlert, inboxAlert, storageAlert].filter(Boolean).join(' ');
  byId('warning').hidden = !alert;
  set(byId('warning'), alert);
}

function renderMessage(m) {
  const box = byId('bubble').content.firstElementChild.cloneNode(true);
  const mine = m.from === side;
  box.dataset.id = m.id;
  box.className = 'message ' + m.status + (mine ? ' mine' : '');
  box.setAttribute('aria-label', 'Desde la placa ' + m.from);
  set(box.querySelector('.copy'), m.text);
  const time = box.querySelector('time');
  time.dateTime = m.createdAt;
  set(time, clock.format(new Date(m.createdAt)));
  if (mine) {
    let status = m.status === 'delivered' ? (demo ? 'Simulado' : 'Entregado') : 'Sin confirmar';
    if (m.status === 'sent') status = 'Enviado sin confirmar';
    if (direct && m.status === 'failed') status = 'Falló el envío · sin confirmar';
    if (m.status === 'sending') {
      status = demo ? 'Simulando' : 'Enviando';
      if (m.parts) {
        const track = box.querySelector('progress');
        track.max = m.parts;
        track.value = m.progress || 0;
        track.hidden = false;
        status += ' ' + track.value + '/' + m.parts;
      }
    }
    set(box.querySelector('.delivery'), status);
    if (m.status === 'failed') {
      const button = box.querySelector('.restore');
      button.hidden = false;
      button.addEventListener('click', () => {
        if (sending || field.value) {
          warning = 'Guardá o borrá tu borrador antes de volver a editar.';
        } else {
          field.value = m.text;
          warning = '';
          saveHistory();
          resizeInput();
          field.focus();
        }
        renderInput();
      });
    }
  }
  return box;
}

function atBottom() {
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 30;
}

function newest() {
  scroll.scrollTop = scroll.scrollHeight;
  byId('jump').hidden = true;
}

function renderHistory(force) {
  const follow = force || atBottom();
  const history = visibleTo(messages, side);
  byId('empty').hidden = history.length > 0;
  if (force) list.replaceChildren();
  const old = new Map(Array.from(list.children, child => [child.dataset.key, child]));
  const today = date.format(new Date());
  let previous = '';
  let index = 0;
  function keep(key, signature, make) {
    let element = old.get(key);
    if (!element || element.dataset.signature !== signature) {
      const fresh = make();
      fresh.dataset.key = key;
      fresh.dataset.signature = signature;
      if (element) element.replaceWith(fresh);
      element = fresh;
    }
    if (list.children[index] !== element) list.insertBefore(element, list.children[index] || null);
    old.delete(key);
    index++;
  }
  for (const m of history) {
    const day = date.format(new Date(m.createdAt));
    if (day !== previous) {
      keep('day' + m.id, day + today, () => {
        const tag = document.createElement('div');
        tag.className = 'day';
        set(tag, day === today ? 'Hoy' : day);
        return tag;
      });
      previous = day;
    }
    keep('m' + m.id, JSON.stringify([m.from, m.text, m.createdAt, m.status, m.progress, m.parts]), () => renderMessage(m));
  }
  for (const element of old.values()) element.remove();
  if (follow) newest();
  else byId('jump').hidden = atBottom();
}

function render(force = false) {
  renderLink();
  renderHistory(force);
  renderInput();
}

function resizeInput() {
  const follow = atBottom();
  field.style.height = '44px';
  field.style.height = field.scrollHeight + 'px';
  if (follow) newest();
}

function schedule(delay = 1000) {
  clearTimeout(timer);
  if (asleep() || error?.code === 'auth' || !transport) return;
  timer = setTimeout(poll, Math.max(delay, 650 - (performance.now() - lastPoll)));
}

// Direct keeps a short rolling window and restarts numeric IDs on every open.
// An authenticated envelope retains its nonce across USB reconnects and inbox replays.
function messageKey(message) {
  return message.receiptId ? message.from + '-' + message.receiptId : message.id;
}

function mergeDirect(incoming) {
  const byKey = new Map(messages.map(message => [messageKey(message), message]));
  let changed = false;
  for (const message of incoming) {
    const key = message.receiptId ? messageKey(message) : session + '-' + message.id;
    const previous = byKey.get(key);
    const { status, progress, parts } = message;
    if (previous) {
      if (previous.status === 'delivered' ||
          (previous.status === status && previous.progress === progress && previous.parts === parts)) continue;
      byKey.set(key, { ...previous, status, progress, parts });
    } else byKey.set(key, { ...message, id: key });
    changed = true;
  }
  if (changed) messages = [...byKey.values()].slice(-200);
  return changed;
}

function update(snapshot) {
  state = snapshot;
  if (!direct) messages = snapshot.messages;
  else if (mergeDirect(snapshot.messages)) saveHistory();
  error = null;
}

async function poll(notified = false) {
  if (polling || (!notified && asleep()) || sending || !transport || locked()) return;
  polling = true;
  const current = generation;
  lastPoll = performance.now();
  try {
    const snapshot = await transport.snapshot();
    if (generation !== current) return;
    if (direct && !snapshot.connected) {
      const interrupted = inProgress() || checkTransfer;
      update(snapshot);
      await disconnectDirect('lost', interrupted, snapshot.error);
      return;
    }
    update(snapshot);
    checkTransfer = false;
  } catch (cause) {
    if (generation !== current) return;
    if (direct) {
      await disconnectDirect('lost', inProgress() || checkTransfer);
      return;
    }
    error = cause;
    if (cause.code === 'auth') messages = [];
  } finally {
    polling = false;
    if (current === generation) render();
    if (notified && asleep()) suspendDirect();
    schedule(error ? 3000 : 1000);
  }
}

async function submit(event) {
  event.preventDefault();
  if (byId('submit').disabled || sending || (!demo && !room)) return;
  const draft = field.value;
  sending = true;
  generation++;
  warning = '';
  renderInput();
  renderLink();
  try {
    const message = await transport.send(side, draft.trim());
    if (direct) mergeDirect([message]);
    else messages = [...messages.filter(m => m.id !== message.id), message];
    state.busy = message.status === 'sending';
    if (field.value === draft) field.value = '';
    saveHistory();
    resizeInput();
  } catch (cause) {
    warning = cause.code && typeof cause.code === 'string' ? cause.message : 'Envío sin confirmar. Revisá la conexión.';
    if (cause.code === 'auth') {
      error = cause;
      messages = [];
    }
  } finally {
    sending = false;
    render();
    newest();
    if (native && direct && asleep()) suspendDirect();
    schedule(700);
  }
}

function cancelRetry() {
  clearTimeout(retryTimer);
  retryTimer = null;
}

// Only the native host can resume a previously granted device without a chooser.
// Reopen the port after a transient loss. Never retry a text or request permission.
function retryConnection(issue, attempt = 0) {
  cancelRetry();
  if (!native || !direct || asleep() || attempt >= retryDelays.length ||
      !/^usb_(detached|no_device|not_connected|io_error|request_timeout|write_timeout)$/.test(issue?.code)) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (dialog.open || byId('room-dialog').open || remembered('paused') === '1') return;
    connectDirect(true, attempt + 1);
  }, retryDelays[attempt]);
}

async function disconnectDirect(reason, interrupted = false, issue) {
  if (linking || !transport) return;
  if (reason === 'manual' && inProgress()) return;
  cancelRetry();
  resumeNeeded = reason === 'suspend';
  if (native && reason === 'manual') remember('paused', '1');
  checkTransfer = false;
  linking = true;
  generation++;
  clearTimeout(timer);
  const previous = transport;
  transport = null;
  previous.onChange = null;
  renderLink();
  renderInput();
  await previous.close().catch(() => {});
  // The radio can authenticate a message between the last UI poll and closing the USB link.
  // Preserve it here because the next connection will suppress its repeated nonce.
  try {
    const snapshot = await previous.snapshot();
    issue ||= snapshot.error;
    update(snapshot);
  } catch { /* Keep the last visible snapshot. */ }
  if (messages.some(m => m.status === 'sending')) {
    messages = messages.map(m => m.status === 'sending' ? { ...m, status: 'failed' } : m);
    saveHistory();
  }
  state = null;
  linking = false;
  warning = interrupted ? [issue?.message, transferWarning].filter(Boolean).join(' ') : '';
  error = reason === 'lost' ? new Error(issue?.message || 'Revisá el cable y volvé a conectar la C3.') : null;
  render();
  if (reason === 'lost') retryConnection(issue);
  if (resumeNeeded && !asleep()) reconnect();
}

async function connectDirect(silent = false, attempt = 0) {
  if (!room || !local || locked() || sending || !directSupported || transport || asleep() || (silent && !native)) return;
  cancelRetry();
  linking = true;
  resumeNeeded = false;
  generation++;
  error = null;
  warning = '';
  renderLink();
  renderInput();
  try {
    const link = transport = new DirectTransport(side, room);
    link.onChange = () => { if (link === transport) return poll(true); };
    const seenReceiptIds = messages.filter(m => m.from !== side && m.receiptId).map(m => m.receiptId);
    await link.connect({ silent, receipts: true, seenReceiptIds });
    const snapshot = await transport.snapshot();
    if (!snapshot.connected) throw new Error();
    session = Date.now().toString(36);
    update(snapshot);
    if (native) remember('paused', '0');
    if (dialog.open) dialog.close();
    warning = '';
  } catch {
    const issue = (await transport?.snapshot().catch(() => null))?.error;
    await transport?.close().catch(() => {});
    transport = state = null;
    error = new Error(issue?.message || (midi ? 'Revisá el cable y el adaptador LoRaPhone USB MIDI (ESP32-S3). Volvé a conectar la C3.' : silent
      ? 'Conectá la C3 por USB y tocá el botón para autorizarla.'
      : 'Revisá el cable de datos, elegí tu C3 y aceptá el permiso USB.'));
    if (attempt) retryConnection(issue, attempt);
  } finally {
    linking = false;
    render();
    if (native && asleep()) suspendDirect();
    else schedule();
  }
}

function suspendDirect() {
  clearTimeout(timer);
  if (retryTimer) {
    cancelRetry();
    resumeNeeded = true;
  }
  if (!native || !direct || linking || !state?.connected) return;
  if (inProgress()) {
    checkTransfer = true;
    return;
  }
  disconnectDirect('suspend');
}

function reconnect() {
  if (asleep() || locked()) return;
  if (native && direct && resumeNeeded && room && !transport) connectDirect(true);
  else schedule(0);
}

async function leaveChat(link) {
  const entries = Object.values(local);
  const notified = entries.some(entry => entry.notice);
  leaving = true;
  renderLink();
  renderInput();
  try {
    await disconnectDirect('navigate');
    await Promise.all(entries.map(entry => entry.pending));
  } finally {
    leaving = false;
    render();
  }
  // A write failed just as the user was leaving. Show the warning first.
  if (!notified && entries.some(entry => entry.notice)) {
    warning = 'Revisá el borrador antes de salir. Volvé a tocar el enlace para continuar.';
    renderInput();
    return;
  }
  // Use the original local link so the iOS navigation delegate can load it.
  link.click();
}

function setup() {
  byId('demo-bar').hidden = !demo;
  byId('radio-tools').hidden = demo;
  byId('install').hidden = demo || native;
  if (native) {
    for (const link of document.querySelectorAll('.prepare')) link.hidden = true;
    set(byId('offline'), 'Sin Wi-Fi');
  }
  byId('http-note').hidden = demo || direct || window.isSecureContext;
  byId('offline').addEventListener('click', () => dialog.showModal());
  const guardLink = event => {
    if (locked() || inProgress()) {
      event.preventDefault();
      return;
    }
    if (!direct || event.type !== 'click' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return;
    cancelRetry();
    if (local && (transport || Object.values(local).some(entry => entry.pending))) {
      event.preventDefault();
      leaveChat(event.currentTarget);
    } else if (!hosted && event.currentTarget.id === 'devices-link') {
      try { sessionStorage.setItem(returnKey, '1'); } catch { /* No session storage. */ }
    }
  };
  for (const link of navigation) {
    link.addEventListener('click', guardLink);
    link.addEventListener('auxclick', guardLink);
  }
  if (demo) {
    set(byId('devices-heading'), 'Placas de ejemplo');
    set(byId('toggle-demo'), 'Salir de la demo');
    set(byId('detail-copy'), 'Probá los dos lados del chat. Cambiá de placa para responderte. Todos los mensajes de este modo son simulados.');
    set(byId('privacy'), 'La demo se borra al cerrar o recargar la página.');
  } else if (direct) {
    set(byId('choose'), 'Tu placa');
    set(byId('devices-heading'), midi ? 'USB MIDI' : 'USB directo');
    set(byId('toggle-direct'), 'Usar puente USB');
    byId('toggle-direct').hidden = hosted;
    if (!hosted) set(byId('try-demo'), 'Usar puente USB');
    set(byId('detail-copy'), 'Elegí A en un teléfono y B en el otro. Para cambiar de placa o de sala, tocá Desconectar. Enviado sin confirmar indica un eco de radio. Entregado requiere una confirmación cifrada del otro chat.');
    set(byId('privacy'), native
      ? cableGuide + ' Prepará las placas una vez desde la web de LoRaPhone.'
      : 'El estado USB corresponde sólo a tu placa. Si tu navegador no permite USB, usá el enlace del puente de la computadora.');
  } else {
    set(byId('detail-copy'), 'El teléfono se comunica con el puente por la red local. El puente usa USB para hablar con las placas. Los mensajes viajan entre ellas por LoRa.');
    set(byId('privacy'), 'Entregado significa que la otra placa recibió el mensaje cifrado. El puente comparte el historial cifrado con quienes tienen acceso.');
  }
  byId('open-details').addEventListener('click', () => dialog.showModal());
  byId('close-details').addEventListener('click', () => dialog.close());
  byId('retry').addEventListener('click', () => { dialog.close(); schedule(0); });
  for (const button of connectButtons) button.addEventListener('click', () => {
    if (state?.connected) disconnectDirect('manual');
    else connectDirect();
  });
  for (const button of sideButtons) button.addEventListener('click', () => setSide(button.dataset.side));
  byId('composer').addEventListener('submit', submit);
  field.addEventListener('input', () => { warning = ''; saveHistory(); resizeInput(); renderInput(); });
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) submit(event);
  });
  byId('jump').addEventListener('click', newest);
  scroll.addEventListener('scroll', () => { byId('jump').hidden = atBottom() || !list.childElementCount; });
  document.addEventListener('visibilitychange', () => document.hidden ? suspendDirect() : reconnect());
  if (native && direct) {
    window.addEventListener('loraphone-suspend', () => { suspended = true; suspendDirect(); });
    window.addEventListener('loraphone-resume', () => { suspended = false; reconnect(); });
  }
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    if (direct && local && !Object.values(local).some(entry => entry.notice)) location.reload();
    else reconnect();
  });
  window.addEventListener('pagehide', () => {
    cancelRetry();
    if (direct && !inProgress()) disconnectDirect('navigate');
  });
  window.addEventListener('online', () => schedule(0));
  field.addEventListener('focus', () => document.body.classList.add('editing'));
  field.addEventListener('blur', () => document.body.classList.remove('editing'));
  const viewport = window.visualViewport;
  if (viewport) {
    const resize = () => {
      if (viewport.scale !== 1) return;
      const follow = atBottom();
      document.body.classList.toggle('tight', viewport.height < 436);
      document.body.style.setProperty('--screen', viewport.height + 'px');
      document.body.style.setProperty('--top', viewport.offsetTop + 'px');
      if (follow) newest();
    };
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    resize();
  }
  setSide(side);
}

async function changeRoom(next) {
  cancelRetry();
  const current = ++generation;
  resumeNeeded = checkTransfer = false;
  room = next;
  messages = [];
  local = null;
  restoring = direct && Boolean(room);
  state = null;
  if (!direct || directSupported) error = null;
  if (direct || !room) {
    drafts.A = drafts.B = field.value = '';
    resizeInput();
  }
  if (room) restoreWarning = '';
  warning = '';
  transport = direct ? null : new Bridge(options.token, room);
  render(true);
  if (restoring) {
    // Both sides are loaded before enabling USB or typing. A side switch then
    // stays synchronous even if the other side has a write in flight.
    const [A, B] = await Promise.all([loadSide(next, 'A'), loadSide(next, 'B')]);
    if (current !== generation) return;
    local = { A, B };
    drafts.A = A.draft;
    drafts.B = B.draft;
    field.value = drafts[side];
    messages = local[side].messages;
    restoring = false;
    resizeInput();
    render(true);
  }
  schedule(0);
}

let DirectTransport;
async function start() {
  setup();
  if (demo) {
    poll();
    if (!native) setupOffline(false, false);
    return;
  }
  if (direct) {
    try {
      const { Direct } = await import('./direct.js');
      DirectTransport = Direct;
      directSupported = Direct.supported();
      if (!directSupported) throw new Error();
    } catch {
      error = new Error(native ? 'La app no pudo iniciar la conexión USB directa.'
        : 'Necesitás HTTPS y un navegador con Web Serial o WebUSB. También podés usar el puente desde la red local.');
    }
  }
  if (!native) setupOffline(direct, directSupported);
  const stored = await setupRoom(changeRoom, () => !locked() && !sending && !state?.busy && !(direct && state?.connected), {
    direct, onRestoreError: () => { restoreWarning = 'No se pudo abrir la sala guardada. Revisá el almacenamiento de este dispositivo.'; },
    onForget: key => DirectTransport?.forgetRoom?.(key),
  });
  await changeRoom(stored);
  if (native && direct && stored && directSupported && remembered('paused') !== '1') {
    resumeNeeded = true;
    reconnect();
  }
}
start();
