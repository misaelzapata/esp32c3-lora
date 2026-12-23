import { Bridge, Demo, destination, MAX_BYTES, modeFor, readOptions, size, validText, visibleTo } from './link.js';
import { setupOffline, setupRoom } from './setup.js';
import { boxLengthForText } from './room.js';
import { partsForSize } from './wire.js';

const byId = id => document.getElementById(id);
const set = (element, value) => {
  if (element.textContent !== value) element.textContent = value;
};
const url = new URL(location.href);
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
let earlier = [];
let session = 0;
let suspended = false;
let resumeNeeded = false;
let checkTransfer = false;
const asleep = () => suspended || document.hidden;
const inProgress = () => sending || state?.busy || messages.some(m => m.status === 'sending');
const standby = () => direct && state?.connected && state.inbox === true;
const standbyCopy = 'Con la pantalla bloqueada, la C3 guarda mensajes por un tiempo si sigue recibiendo energía. Abrí la app para leerlos.';
const activeCopy = 'Mantené la app abierta y la pantalla encendida para recibir mensajes.';
const transferWarning = 'Se cortó la conexión durante el envío. Revisá el chat antes de volver a enviarlo.';

function modeLink(mode) {
  const params = new URLSearchParams({ side });
  if (mode) params.set(mode, '1');
  return '?' + params.toString();
}

function setSide(next) {
  if (sending || linking || (direct && state?.connected)) return;
  drafts[side] = field.value;
  if (direct && side !== next) {
    messages = earlier = [];
    resumeNeeded = false;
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
  if (error) {
    if (error.code === 'auth') return ['error', 'Acceso pendiente'];
    return ['error', direct ? 'USB directo sin conexión' : 'Puente sin conexión'];
  }
  if (direct && !state?.connected) return ['idle', linking ? 'Conectando por USB…' : 'USB directo'];
  if (!state) return ['idle', 'Buscando el puente…'];
  if (!state.connected) return ['error', 'Falta conectar una placa'];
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
  const busy = linking || inProgress();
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
  for (const button of sideButtons) button.disabled = sending || linking || Boolean(direct && state?.connected);
  for (const button of connectButtons) {
    const compact = button.id === 'usb-control';
    button.hidden = compact ? !toolbarUSB : !direct || !directSupported || !room ||
      Boolean(state?.connected && button.closest('#empty'));
    button.disabled = linking || sending || Boolean(state?.busy);
    const action = state?.connected ? (compact ? 'Desconectar' : 'Desconectar C3') :
      compact ? 'Reconectar' : midi ? 'Conectar por USB MIDI' : 'Conectar C3 por USB';
    set(button, linking ? (state?.connected ? 'Cerrando…' : 'Conectando…') : action);
  }
  byId('open-room').disabled = room === undefined || sending || linking;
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
  } else if (!demo && room === undefined) {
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
  const waiting = state?.busy || sending || linking;
  set(byId('bytes'), bytes + ' / ' + MAX_BYTES + ' bytes');
  byId('composer').classList.toggle('invalid', invalid);
  field.setAttribute('aria-invalid', String(invalid));
  byId('submit').disabled = (!demo && !room) || !state?.connected || Boolean(error || waiting || invalid) || !validText(field.value);
  let hint = side + ' → ' + destination(side) + (demo ? ' · Simulación' : ' · LoRa');
  if (invalid) hint = 'Acortá el mensaje';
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
  const alert = warning || (error && list.childElementCount ? error.message : '') ||
    (state?.rejected ? 'Se omitieron mensajes que no se pudieron verificar. Revisá la huella de la sala.' : '');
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

// USB session ids restart on each open. Keep only the in-memory conversation for this side/room.
function localMessage(message) {
  return direct ? { ...message, id: session + '-' + message.id } : message;
}

function update(snapshot) {
  state = snapshot;
  messages = direct ? earlier.concat(snapshot.messages.map(localMessage)).slice(-50) : snapshot.messages;
  error = null;
}

async function poll() {
  if (polling || asleep() || sending || !transport || linking) return;
  polling = true;
  const current = generation;
  lastPoll = performance.now();
  try {
    const snapshot = await transport.snapshot();
    if (generation !== current) return;
    if (direct && !snapshot.connected) {
      const interrupted = inProgress() || checkTransfer;
      update(snapshot);
      await disconnectDirect('lost', interrupted);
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
    const message = localMessage(await transport.send(side, draft.trim()));
    messages = [...messages.filter(m => m.id !== message.id), message];
    state.busy = message.status === 'sending';
    if (field.value === draft) field.value = '';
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

async function disconnectDirect(reason, interrupted = false) {
  if (linking || !transport) return;
  if (reason === 'manual' && inProgress()) return;
  resumeNeeded = reason === 'suspend';
  if (native && reason === 'manual') remember('paused', '1');
  checkTransfer = false;
  linking = true;
  generation++;
  clearTimeout(timer);
  const previous = transport;
  transport = null;
  renderLink();
  renderInput();
  await previous.close().catch(() => {});
  // The radio can authenticate a message between the last UI poll and closing the USB link.
  // Preserve it here because the next connection will suppress its repeated nonce.
  try { update(await previous.snapshot()); } catch { /* Keep the last visible snapshot. */ }
  messages = messages.map(m => m.status === 'sending' ? { ...m, status: 'failed' } : m);
  earlier = messages;
  state = null;
  linking = false;
  warning = interrupted ? transferWarning : '';
  error = reason === 'lost' ? new Error('Revisá el cable y volvé a conectar la C3.') : null;
  render();
  if (resumeNeeded && !asleep()) reconnect();
}

async function connectDirect(silent = false) {
  if (!room || linking || sending || !directSupported || transport || asleep() || (silent && !native)) return;
  linking = true;
  resumeNeeded = false;
  generation++;
  error = null;
  renderLink();
  renderInput();
  try {
    transport = new DirectTransport(side, room);
    await transport.connect({ silent });
    const snapshot = await transport.snapshot();
    if (!snapshot.connected) throw new Error();
    session++;
    update(snapshot);
    if (native) remember('paused', '0');
    if (dialog.open) dialog.close();
    warning = '';
  } catch {
    await transport?.close().catch(() => {});
    transport = state = null;
    error = new Error(midi ? 'Revisá el cable y el adaptador LoRaPhone USB MIDI (ESP32-S3). Volvé a conectar la C3.' : silent
      ? 'Conectá la C3 por USB y tocá el botón para autorizarla.'
      : 'Revisá el cable de datos, elegí tu C3 y aceptá el permiso USB.');
  } finally {
    linking = false;
    render();
    if (native && asleep()) suspendDirect();
    else schedule();
  }
}

function suspendDirect() {
  clearTimeout(timer);
  if (!native || !direct || linking || !state?.connected) return;
  if (inProgress()) {
    checkTransfer = true;
    return;
  }
  disconnectDirect('suspend');
}

function reconnect() {
  if (asleep() || linking) return;
  if (native && direct && resumeNeeded && room && !transport) connectDirect(true);
  else schedule(0);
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
    if (linking || inProgress()) event.preventDefault();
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
    set(byId('detail-copy'), 'Elegí A en un teléfono y B en el otro. Para cambiar de placa o de sala, tocá Desconectar. Los tiempos son estimados y pueden aumentar con los reintentos.');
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
  field.addEventListener('input', () => { warning = ''; resizeInput(); renderInput(); });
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
  window.addEventListener('pageshow', event => { if (event.persisted) reconnect(); });
  window.addEventListener('pagehide', () => {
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

function changeRoom(next) {
  generation++;
  resumeNeeded = checkTransfer = false;
  room = next;
  messages = earlier = [];
  state = null;
  if (!direct || directSupported) error = null;
  if (!room) {
    drafts.A = drafts.B = field.value = '';
    resizeInput();
  }
  warning = '';
  transport = direct ? null : new Bridge(options.token, room);
  render(true);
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
  const stored = await setupRoom(changeRoom, () => !linking && !sending && !state?.busy && !(direct && state?.connected));
  changeRoom(stored);
  if (native && direct && stored && directSupported && remembered('paused') !== '1') {
    resumeNeeded = true;
    reconnect();
  }
}
start();
