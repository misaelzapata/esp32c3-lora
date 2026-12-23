// Protocol worker for Expo. This runs at the exact Web Crypto origin used in
// the previous Android app. USB stays in UsbBridge, UI stays in React Native.
import { CryptoBox, createCode, validText } from './room.js';
import { ChatHistory } from './history.js';
import { Direct } from './direct.js';

const pref = name => 'loraphone:/:' + name;
function read(key) {
  try { return localStorage.getItem(pref(key)); } catch { return null; }
}
function write(key,value) {
  try { localStorage.setItem(pref(key),value); } catch { /* temporary */ }
}
const s = {
  ready:false, side:read('side') === 'B' ? 'B' : 'A', fingerprint:'', linked:false,
  connected:false, connecting:false, inbox:false, busy:false, receiving:false,
  messages:[], draft:'', editSeq:0, error:'', notice:'', storage:'loading', echo:false,
  rejected:0, inboxDropped:0, deviceLabel:'ESP32-C3', generatedCode:'', receiptBusy:false, roomError:''
};
let initialState = true;
function publish() {
  window.LoRaUI.state(JSON.stringify(initialState ? {...s,restart:true} : s));
  initialState = false;
}
let room, peer, archive, saved = false, sleeping = false, opening = false, sending = false;
let savePending = Promise.resolve(), retry, retries = 0, poll, version = 0;
let paused = read('paused') === '1', restoreOnResume = false;
let timer, received = [], echoId = 0;

function persist() {
  const target = archive;
  if (!target || s.storage !== 'saved') return savePending;
  // Snapshot without keeping a plaintext copy in browser storage.
  savePending = target.save({messages:s.messages,draft:s.draft}).catch(() => {
    if (target !== archive) return;
    s.storage = 'error';
    s.notice = 'No se pudo actualizar el historial local. Conservá el chat abierto.';
    publish();
  });
  return savePending;
}

async function load() {
  s.ready = false;
  s.linked = !!room;
  s.fingerprint = room?.fingerprint ?? '';
  s.storage = room ? 'loading' : 'temporary';
  s.messages = [];
  s.draft = s.notice = s.error = '';
  s.echo = false;
  s.rejected = 0;
  s.inboxDropped = 0;
  archive = null;
  if (room && saved) {
    try {
      const store = new ChatHistory(room,s.side);
      const data = await store.load();
      archive = store;
      s.messages = data.messages;
      s.draft = data.draft;
      s.storage = 'saved';
    } catch {
      s.storage = 'error';
      s.notice = 'No se pudo leer el historial cifrado. No se reemplazó la copia guardada.';
    }
  } else if (room) {
    s.storage = 'temporary';
    s.notice = 'El historial y la sala están solo en esta sesión.';
  }
  s.ready = true;
  publish();
}

function queueReply(m) {
  if (!s.echo || s.side !== 'B' || sleeping || m.text.startsWith('Eco B · ') || received.length >= 8) return;
  const sample = Array.from(m.text.trim().replace(/\s+/g,' ')).slice(0,36).join('');
  received.push('Eco B · ' + (++echoId) + ' · ' + sample);
  replyLater();
}

function replyLater() {
  clearTimeout(timer);
  if (!received.length || !s.echo || sleeping || !peer) return;
  timer = setTimeout(async () => {
    if (!s.echo || !peer || sleeping || !received.length) return;
    if (s.busy || s.receiptBusy || s.connecting || sending) return replyLater();
    await transmit(received.shift(), true);
    replyLater();
  },550);
}

function merge(snapshot,allowEcho) {
  let changed = false;
  const byId = new Map(s.messages.map(m => [m.id,m]));
  for (const raw of snapshot.messages) {
    const id = raw.from+'-'+(raw.receiptId || (version+'-'+raw.id));
    const last = byId.get(id);
    if (last && last.status === raw.status && last.progress === raw.progress) continue;
    const next = {...raw,id};
    if (!last || raw.status !== last.status) changed = true;
    if (!last && allowEcho && snapshot.receiptReady && raw.from !== s.side && raw.status === 'delivered') queueReply(raw);
    byId.set(id,next);
  }
  s.messages = [...byId.values()].slice(-200);
  s.inbox = snapshot.inbox;
  s.receiptBusy = !!snapshot.receiptBusy;
  s.busy = !!snapshot.busy || sending;
  s.receiving = !!snapshot.receiving;
  s.incomingProgress = snapshot.incomingProgress;
  s.incomingParts = snapshot.incomingParts;
  s.loadingInbox = !!snapshot.connected && snapshot.inbox && !snapshot.receiptReady;
  s.rejected = snapshot.rejected;
  if (snapshot.inboxDropped > 0) s.inboxDropped = snapshot.inboxDropped;
  if (changed) persist();
}

const problem = e => {
  const code = e?.code;
  if (code === 'usb_permission_required' || code === 'usb_permission_revoked') return 'Android necesita autorizar el USB. Tocá Reconectar y aceptá el permiso.';
  if (code === 'usb_permission_denied') return 'Android no autorizó la C3. Tocá Reconectar para volver a pedir permiso.';
  if (code === 'usb_permission_timeout') return 'Venció el permiso pendiente. Tocá Reconectar para volver a intentarlo.';
  if (code === 'usb_no_device') return 'Android no detecta la C3. Conectala y tocá Reconectar.';
  if (code === 'usb_detached') return 'Se desconectó la C3. Podés seguir escribiendo y volver a conectarla.';
  if (code === 'timeout') return 'La C3 dejó de responder. Se conservó la conversación.';
  if (typeof e?.message === 'string' && e.message.length < 180 && !/^(TypeError|Error|undefined)/.test(e.message)) return e.message;
  return 'Se interrumpió la comunicación USB. Tocá Reconectar.';
};

async function refresh(node) {
  if (node !== peer || s.connecting) return;
  const status = await node.snapshot();
  if (node !== peer || s.connecting) return;
  merge(status,true);
  if (!status.connected) {
    const message = problem(status.error);
    await disconnect('lost',message,status.error?.code);
    return;
  }
  publish();
}

// Only try the silent native operation in the foreground. A missing board is
// expected between unplug and replug. Only a tap may request a fresh grant.
const canRetry = code => !/^usb_(permission_|multiple_devices|cancelled|invalid_request|firmware)/.test(code || '');
function attemptAgain(code) {
  clearTimeout(retry);
  retry = null;
  if (!canRetry(code) || paused || sleeping || !room || !s.ready || peer) return;
  const missing = code === 'usb_no_device' || code === 'usb_detached';
  if (!missing && retries >= 3) return;
  const delay = [1000,2100,3100][retries] ?? (retries < 8 ? 3000 : 10000);
  retry = setTimeout(() => { retry = null; retries++; connect(true); },delay);
}

async function disconnect(kind,reason='',code) {
  clearTimeout(retry);
  retry = null;
  clearTimeout(timer);
  clearInterval(poll);
  received = [];
  if (kind === 'manual') { paused = true; write('paused','1'); }
  const node = peer;
  if (kind === 'suspend' || kind === 'devices') restoreOnResume = !!node && !paused;
  if (kind !== 'suspend') s.echo = false;
  if (node) {
    peer = null;
    node.onChange = null;
    s.connecting = true;
    s.connected = false;
    publish();
    await node.close().catch(() => {});
    try { merge(await node.snapshot(),false); } catch { /* keep last visible data */ }
  }
  let interrupted = false;
  s.messages = s.messages.map(m => {
    if (m.status !== 'sending') return m;
    interrupted = true;
    return {...m,status:'failed'};
  });
  if (interrupted) s.notice = 'El envío quedó sin confirmar. Podés recuperar el texto y enviarlo de nuevo.';
  s.connected = s.busy = s.connecting = s.inbox = s.receiving = s.receiptBusy = s.loadingInbox = false;
  s.error = reason;
  if (node) await persist();
  publish();
  if (kind === 'lost') attemptAgain(code);
  if (kind === 'suspend' && !sleeping && restoreOnResume) { restoreOnResume = false; connect(true); }
}

async function connect(silent=false) {
  if (!room || !s.ready || peer || sleeping || s.connecting || opening || changing || (silent && paused)) return;
  clearTimeout(retry);
  retry = null;
  if (!silent) { paused = false; retries = 0; }
  const node = peer = new Direct(s.side,room);
  ++version;
  s.connecting = opening = true;
  if (!silent) s.error = '';
  publish();
  try {
    const seenReceiptIds = s.messages.filter(m=>m.from!==s.side && m.receiptId).map(m=>m.receiptId);
    await node.connect({silent,receipts:true,seenReceiptIds});
    if (peer !== node) return;
    const status = await node.snapshot();
    if (!status.connected) throw status.error;
    s.connected = true;
    s.error = '';
    s.connecting = false;
    retries = 0;
    write('paused','0');
    node.onChange = () => refresh(node);
    merge(status,false);
    // Fallback for USB detach and browser timer suspension.
    poll = setInterval(() => { if (peer === node && !node.connected) refresh(node); },1250);
    publish();
  } catch (e) {
    if (node !== peer) return;
    peer = null;
    await node.close().catch(() => {});
    s.connecting = s.connected = false;
    s.error = problem(e);
    publish();
    if (silent || e?.code === 'usb_no_device') attemptAgain(e?.code);
  } finally {
    opening = false;
    if (peer === node && sleeping) await disconnect('suspend');
  }
}

async function transmit(text,automatic=false) {
  if (s.busy || sending || !peer || !s.connected || !validText(text)) return;
  const node = peer;
  const original = s.draft;
  const revision = s.editSeq;
  const clear = !automatic && original.trim() === text.trim();
  if (clear) s.draft = '';
  s.busy = sending = true;
  s.error = '';
  publish();
  try {
    await node.send(s.side,text.trim());
    if (peer !== node) return;
    merge(await node.snapshot(),false);
    persist();
  } catch (e) {
    if (clear && !s.draft && revision === s.editSeq) {
      s.draft = original;
      persist();
    }
    s.error = problem(e);
  } finally {
    sending = false;
    if (peer === node) await refresh(node);
    else s.busy = false;
    publish();
  }
}

let changing = false;
async function change(action,value) {
  if (changing || !s.ready || s.connecting || s.busy || sending) return;
  changing = true;
  try {
    s.roomError = '';
    if (action === 'side' && !peer && ['A','B'].includes(value) && value !== s.side) {
      clearTimeout(retry);
      retry = null;
      paused = true;
      write('paused','1');
      s.ready = false;
      await persist();
      s.side = value;
      write('side',value);
      await load();
    } else if (action === 'generate' && !room) {
      s.generatedCode = await createCode();
    } else if (action === 'cancelCode') {
      s.generatedCode = '';
    } else if (action === 'join' && !room) {
      const next = await CryptoBox.fromCode(value);
      saved = await next.remember().catch(()=>false);
      room = next;
      paused = true;
      write('paused','1');
      s.generatedCode = '';
      await load();
    } else if (action === 'forget' && room && !peer) {
      clearTimeout(retry);
      await savePending;
      if (saved) await CryptoBox.forget(room);
      Direct.forgetRoom(room);
      room.destroy();
      room = null;
      saved = false;
      paused = true;
      await load();
    } else if (action === 'clearHistory' && archive) {
      await disconnect('manual');
      await archive.clear();
      const remembered = Direct.rememberCleared(s.side,room,s.messages);
      s.messages = [];
      s.draft = '';
      s.inboxDropped = 0;
      s.notice = remembered ? 'Se borró el historial de este lado de la sala.' :
        'Se borró el historial local. La C3 puede volver a entregar mensajes de su buzón.';
      s.storage = 'saved';
    } else if (action === 'devices') {
      await disconnect('devices');
      window.LoRaUI.devices();
    }
  } catch {
    if (action === 'join') s.roomError = 'El código no corresponde a una sala de LoRaPhone. Probá con el QR de la sala.';
    else if (action === 'forget') s.roomError = 'No se pudo quitar la sala. No se borró la clave.';
    else s.error = 'No se pudo completar la acción. Intentá otra vez.';
  } finally {
    changing = false;
    publish();
  }
}

window.command = async (action,value='') => {
  if (action === 'status') return publish();
  if (action === 'attached') {
    if (paused || !s.ready || !room || peer || changing) return;
    retries = 0;
    if (sleeping) { restoreOnResume = true; return; }
    return connect(true);
  }
  if (action === 'suspend') {
    sleeping = true;
    clearTimeout(timer);
    if (retry && !paused) restoreOnResume = true;
    clearTimeout(retry);
    retry = null;
    received = [];
    if (s.ready && !s.connecting && peer) await disconnect('suspend');
    await savePending;
    return;
  }
  if (action === 'resume') {
    sleeping = false;
    if (restoreOnResume && !s.connecting) { restoreOnResume = false; await connect(true); }
    publish();
    return;
  }
  if (!s.ready) return;
  if (action === 'draft' || action === 'restore') {
    if (changing) return;
    if (action === 'draft') {
      const edit = JSON.parse(value);
      if (!Number.isInteger(edit.seq) || typeof edit.text !== 'string') return;
      s.editSeq = edit.seq;
      s.draft = edit.text;
    } else {
      s.draft = value;
      publish();
    }
    persist();
    return;
  }
  if (action === 'connect') return connect(false);
  if (action === 'disconnect' && !s.busy && !s.connecting) return disconnect('manual');
  if (action === 'send') return transmit(value);
  if (action === 'echo' && s.side === 'B' && peer && s.connected) {
    s.echo = value === 'true';
    received = [];
    publish();
    return;
  }
  return change(action,value);
};

async function start() {
  let unavailable = false;
  try { room = await CryptoBox.restore(); } catch { unavailable = true; }
  saved = !!room;
  await load();
  if (unavailable) {
    s.error = 'No se pudo leer la sala local. Volvé a abrir la app antes de vincular otra.';
    publish();
  }
  if (room && !paused) connect(true);
}
start();
