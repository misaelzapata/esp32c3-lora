// Each telephone owns one C3. The firmware echoes a received fragment before
// the remote application can authenticate it, so an echo only means "sent".
import { destination, validText, MAX_BOX, MAX_BYTES } from './room.js';
import { encode, encodeReceipt, fromHex, hex, receiptMarkers, Receiver, ReceiptReceiver, partsForSize } from './wire.js';
import { Serial } from './serial.js';

const wait = ms => new Promise(done => setTimeout(done,ms));
const transmitted = /^TXFIXEND 32 cycles \d+ for 13312$/;
const closed = () => new Error('Conectá la C3 e intentá de nuevo.');
const identity = 'LORA 1 SF6 812500 2441400 8';
const buffered = /^LORABUF ([0-9a-f]{8}) ([0-9a-f]{16})$/;
const desync = () => Object.assign(new Error('La C3 perdió la sincronización del buzón.'),{code:'protocol'});

export async function exchange(port, packet = null, timeout = 400) {
  const outgoing = packet ? hex(packet) : null;
  await port.write(outgoing ? 'LORAPING ' + outgoing + ' 0' : 'LORAECHO ' + timeout + ' 0');
  if (outgoing && !transmitted.test(await port.read())) throw closed();
  if (await port.read() !== 'LORAREADY') throw closed();
  let line = await port.read(2300);
  const data = /^LORADATA ([0-9a-f]{16})$/i.exec(line);
  if (data) line = await port.read();
  const end = /^LORAEND \d+ \d+ (\d+) \d+$/.exec(line);
  if (!end) throw closed();
  if (!outgoing && data && !transmitted.test(await port.read())) throw closed();
  if (!data || Number(end[1]) < 2 || (outgoing && data[1].toLowerCase() !== outgoing)) return null;
  return fromHex(data[1]);
}

const RECEIPT = /^LPR1:([0-9a-f]{24})$/;
const CONTROL_QUEUE = 4;
const INBOX_CAPACITY = 512;
// A local 55-part send with retries can delay polling far beyond the 10 s
// foreground timeout. The C3 continues buffering radio frames in the meantime.
const INBOX_PART_TIMEOUT = 300000;
const RECEIVE_TURN = 2 + partsForSize(MAX_BOX);
// Give a partial text more chances to finish. Keep the initial probe short
// if the far end is absent, and never restart a whole message on a USB error.
function retryLimit(task) {
  if (task.index < task.prefix) return 2;
  if (!task.message) return 4;
  return task.message.progress ? 5 : 3;
}
const roomState = new WeakMap();
function stateFor(room,side) {
  if (!roomState.has(room)) roomState.set(room,{A:{},B:{}});
  return roomState.get(room)[side];
}
const keyFor = (kind,room,from) => 'loraphone:' + kind + ':' + room.fingerprint + ':' + from;
const validIds = entries => Array.isArray(entries) ? entries.slice(-256)
  .filter(id => typeof id === 'string' && /^[\da-f]{24}$/i.test(id)).map(id => id.toLowerCase()) : [];

function storedIds(key) {
  try { return validIds(JSON.parse(localStorage.getItem(key))); }
  catch { return []; }
}

function failure(cause) {
  const code = cause?.code;
  const message = cause?.message;
  return {
    code: Number.isInteger(code) || (typeof code === 'string' && /^[a-z0-9_-]{1,40}$/i.test(code)) ? code : 'usb',
    message: typeof message === 'string' && message.length <= 180 && !/[\x00-\x1f]|LP1\.|[\da-f]{16}/i.test(message)
      ? message : closed().message,
  };
}

export class Direct {
  static supported() { return Serial.supported(); }

  // Explicit transcript deletion must survive a replay from a powered C3.
  // Keep only the public IVs, never message bodies or a key.
  static rememberCleared(side,room,messages) {
    const from = destination(side);
    const key = keyFor('cleared',room,from);
    const ids = validIds(messages.filter(m => m.from === from).map(m => m.receiptId));
    if (!ids.length) return true;
    const state = stateFor(room,side);
    const prior = state.cleared ?? storedIds(key);
    state.cleared = [...new Set([...prior,...ids])].slice(-256);
    try { localStorage.setItem(key,JSON.stringify(state.cleared)); return true; }
    catch { return false; }
  }

  static forgetRoom(room) {
    roomState.delete(room);
    for (const side of ['A','B']) for (const kind of ['seen','cleared']) {
      try { localStorage.removeItem(keyFor(kind,room,side)); } catch { /* Storage disabled. */ }
    }
  }

  constructor(side, room, port = new Serial(), {receipts=false, sleep=wait} = {}) {
    this.side = side;
    this.other = destination(side);
    this.room = room;
    this.port = port;
    this.sleep = sleep;
    this.receipts = receipts === true;
    this.rx = new Receiver(side);
    this.incomingUntil = 0;
    this.controlRx = new ReceiptReceiver(side);
    this.controls = [];
    this.pending = new Map();
    this.messages = [];
    this.nextId = 1;
    this.session = 0;
    this.connected = this.preparing = false;
    this.rejected = 0;
    this.onChange = null;
    this.error = null;
    this.inboxDropped = 0;
    this.cacheKey = keyFor('seen',room,this.other);
    this.seen = new Set(storedIds(this.cacheKey));
  }

  changed() {
    // A slow UI or rejected callback must not stall the single serial reader.
    try { this.onChange?.()?.catch?.(() => {}); } catch { /* Observer only. */ }
  }

  async connect({receipts=this.receipts,seenReceiptIds,...options} = {}) {
    if (this.run || this.opening || this.closing) throw closed();
    this.opening = true;
    this.error = null;
    const session = ++this.session;
    try {
      await this.port.open(options);
      if (session !== this.session) throw closed();
      this.cursor = '00000000';
      this.recoveredPull = false;
      await this.port.write('LORAINBOX?');
      // Some older serial-to-MIDI bridges suppress unknown firmware replies.
      const capability = await this.port.read(1100).catch(error => {
        if (error?.code && error.code !== 'timeout') throw error;
        return '';
      });
      if (session !== this.session) throw closed();
      if (capability === 'ERR node') throw new Error('Conectá una C3 de mando para usar el chat.');
      this.inbox = capability === 'LORAINBOX 1';
      this.receipts = receipts === true;
      const timeout = this.inbox ? INBOX_PART_TIMEOUT : undefined;
      this.rx = new Receiver(this.side,Date.now,false,timeout);
      this.controlRx = new ReceiptReceiver(this.side,Date.now,timeout);
      // An app can die between authentication and its encrypted history write.
      // In managed mode, trust only IDs the app restored and explicit erasures.
      this.historyManaged = Array.isArray(seenReceiptIds);
      const runtime = stateFor(this.room,this.side);
      const ids = this.historyManaged ? validIds(seenReceiptIds) : [...this.seen,...(runtime.recent ?? [])];
      const cleared = runtime.cleared ?? storedIds(keyFor('cleared',this.room,this.other));
      this.seen = new Set([...cleared,...ids].slice(-256));
      this.inboxDropped = 0;
      this.initialGap = 0;
      // USB reconnect starts at the oldest retained frame. Never radiate in
      // response to old requests, even with a fresh browser or disabled storage.
      this.backlog = this.inbox && this.receipts ? INBOX_CAPACITY : 0;
      this.connected = true;
      // Complete the first bounded read before reporting a successful open.
      // With an empty C3, the partner can now start a text immediately after
      // connect(). Retained data still drains without sending old receipts.
      if (this.backlog) {
        await this.pull();
        if (session !== this.session || !this.connected) throw closed();
      }
      this.run = this.loop();
      this.changed();
    } catch (error) {
      if (session === this.session) { this.error = failure(error); this.connected = false; }
      await this.port.close().catch(() => {});
      this.changed();
      throw error;
    } finally { this.opening = false; }
  }

  async close() {
    if (this.closing) return this.closing;
    this.session++;
    const active = this.connected;
    this.connected = false;
    this.closing = (async () => {
      if (active && this.run) await this.port.write('').catch(() => {});
      await this.port.close().catch(() => {});
      await this.run;
      this.run = null;
      if (active && !this.opening) this.reset();
    })();
    try { await this.closing; }
    finally { this.closing = null; }
  }

  reset() {
    if (this.job) this.job.message.status = 'failed';
    this.job = null;
    this.connected = this.preparing = false;
    this.controls.length = 0;
    this.pending.clear();
    this.incomingUntil = 0;
    this.rx.clear();
    this.controlRx.clear();
  }

  async snapshot() {
    const receiving = this.connected && this.incomingUntil > Date.now() && this.rx.key !== null;
    return {
      receiving, incomingProgress:receiving ? this.rx.parts.length : 0, incomingParts:receiving ? this.rx.count : 0,
      boards: ['A','B'].map(id => ({id, connected: this.connected && id === this.side})),
      connected: this.connected, inbox: this.connected && this.inbox, busy: Boolean(this.preparing || this.job),
      receipts:this.receipts, receiptReady:this.connected && this.receipts && !this.backlog,
      receiptBusy:this.controls.length > 0, rejected:this.rejected, inboxDropped:this.inboxDropped,
      error:this.error && {...this.error}, messages: this.messages.map(message => ({...message})),
    };
  }

  record(from, text, status, parts, receiptId) {
    const message = {id: this.nextId++, from, to: destination(from), text, status, receiptId,
      createdAt: new Date().toISOString(), progress: status === 'delivered' ? parts : 0, parts};
    this.messages.push(message);
    if (this.messages.length > 50) this.pending.delete(this.messages.shift().receiptId);
    return message;
  }

  async send(from, text) {
    if (from !== this.side || !this.connected) throw closed();
    if (this.job || this.preparing) throw new Error('La radio está ocupada.');
    if (!validText(text)) throw new TypeError('Ingresá un mensaje de hasta ' + MAX_BYTES + ' bytes.');
    const session = this.session;
    this.preparing = true;
    try {
      const box = await this.room.seal(from,text);
      if (!this.connected || session !== this.session) throw closed();
      const iv = box.subarray(1,13);
      const data = encode(from,box);
      const markers = this.receipts ? receiptMarkers(from,iv) : [];
      const message = this.record(from,text,'sending',data.length,hex(iv));
      this.job = {frames:[...markers,...data], prefix:markers.length, index:0, attempts:0, message};
      return {...message};
    } finally {
      if (session === this.session) {
        this.preparing = false;
        this.changed();
      }
    }
  }

  async receive(frame) {
    if (!this.connected || !(frame instanceof Uint8Array) || frame.length !== 8) return;
    const control = (frame[0] >> 4) >= 0xe;
    if (control && (!this.receipts || this.backlog)) return;
    const previous = this.rx.parts.length;
    const key = this.rx.key;
    const box = (control ? this.controlRx : this.rx).add(frame);
    // Show only fragment counts until a whole envelope authenticates. A
    // stalled transfer may still recover from the inbox after the hint fades.
    if (!control && !this.backlog && (key !== this.rx.key || previous !== this.rx.parts.length)) {
      this.incomingUntil = this.rx.key !== null && this.rx.parts.length < this.rx.count ? Date.now()+2600 : 0;
      this.changed();
    }
    if (!box) return;
    const nonce = hex(box.subarray(1,13));
    const requested = !control && this.controlRx.take(nonce);
    if (control ? !this.pending.size : this.seen.has(nonce)) return;
    const session = this.session;
    let text;
    try { text = await this.room.open(this.other,box); }
    catch {
      if (this.connected && session === this.session) {
        this.rejected++;
        this.changed();
      }
      return;
    }
    if (!this.connected || session !== this.session) return;
    if (control) {
      const id = RECEIPT.exec(text)?.[1];
      const message = this.pending.get(id);
      if (message) {
        this.pending.delete(id);
        // The receiver may complete the text and authenticate it even if
        // the local board missed the echo of the last fragment.
        if (this.job?.message === message) this.job = null;
        message.progress = message.parts;
        message.status = 'delivered';
        this.changed();
      }
      return;
    }
    this.seen.add(nonce);
    if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value);
    if (!this.historyManaged) {
      // A CLI or a client with storage disabled can still reconnect while
      // retaining this room object. Forgetting the room discards these IDs.
      stateFor(this.room,this.side).recent = [...this.seen];
      try { localStorage.setItem(this.cacheKey, JSON.stringify([...this.seen])); } catch { /* RAM only */ }
    }
    this.record(this.other,text,'delivered',partsForSize(box.length),nonce);
    if (requested && this.receipts && !this.backlog && this.controls.length < CONTROL_QUEUE) {
      // Never acknowledge a receipt. Queue only a reference to a freshly
      // authenticated text. The serial loop owns both signing and transmission.
      this.controls.push({nonce,index:0,attempts:0,prefix:0});
    }
    this.changed();
  }

  async readPull() {
    const command = 'LORAPULL ' + this.cursor;
    let ignored = false;
    const read = async timeout => {
      const line = await this.port.read(timeout);
      if (line !== 'ERR args' || ignored) return line;
      ignored = true; // tolerate one stray diagnostic, never skip inbox data
      return this.port.read(timeout);
    };
    let wrote = false;
    try {
      await this.port.write(command);
      wrote = true;
      const line = await read(2400);
      this.recoveredPull = false;
      return line;
    } catch (error) {
      const expected = wrote ? 'timeout' : 'usb_write_timeout';
      if (!this.connected || error?.code !== expected || this.recoveredPull) throw error;
    }
    // USB replies are ordered. Fence off a late response before the next
    // command. A pull is idempotent at the same cursor, a transmission is not.
    this.recoveredPull = true;
    await this.port.write('LORA?');
    const late = await read(1300);
    if (late === identity) {
      if (!this.connected) throw closed();
      await this.port.write(command);
      return read(2400);
    }
    if ((late !== 'LORANONE' && !buffered.test(late)) || await read(1300) !== identity) throw desync();
    return late;
  }

  noteCursor(sequence,drained=false) {
    // A fresh connection replays the oldest retained frames. Remember the
    // highest cursor in RAM across a suspend, without counting that replay
    // as unread loss or persisting a cursor that might skip unsaved messages.
    const state = stateFor(this.room,this.side);
    if (drained || sequence > (state.read ?? 0)) state.read = sequence;
  }

  async pull() {
    const recovering = this.recoveredPull;
    const line = await this.readPull();
    if (!this.connected) return false;
    if (line === 'LORANONE') {
      this.noteCursor(parseInt(this.cursor,16),true);
      this.initialGap = 0;
      if (this.backlog) {
        this.backlog = 0;
        this.changed();
      }
      return false;
    }
    const item = buffered.exec(line);
    if (!item || item[1] === this.cursor || item[1] === '00000000') throw desync();
    const sequence = parseInt(item[1],16);
    const cursor = parseInt(this.cursor,16);
    if (!cursor) {
      const previous = stateFor(this.room,this.side).read;
      // A high first sequence alone is inconclusive. Confirm that a complete
      // ring follows and suppress warnings about history already consumed.
      const known = previous ?? (this.seen.size ? sequence : 0);
      this.initialGap = Math.max(0,sequence - known - 1);
      this.remaining = INBOX_CAPACITY;
    } else if (sequence !== (cursor === 0xffffffff ? 1 : cursor+1)) {
      if (recovering || this.recoveredPull || sequence < cursor) throw desync();
      this.rx.clear();
      this.controlRx.clear();
      this.incomingUntil = 0;
      this.rejected++;
      this.inboxDropped += sequence - cursor - 1;
      this.changed();
    }
    this.cursor = item[1];
    await this.receive(fromHex(item[2]));
    this.noteCursor(sequence);
    if (this.initialGap && --this.remaining === 0) {
      this.inboxDropped += this.initialGap;
      this.initialGap = 0;
      this.changed();
    }
    if (this.backlog && --this.backlog === 0) this.changed();
    return true;
  }

  async listen(timeout=400) {
    if (this.incomingUntil && this.incomingUntil <= Date.now()) {
      this.incomingUntil = 0;
      this.changed();
    }
    if (this.inbox) return this.pull();
    const frame = await exchange(this.port,null,timeout);
    await this.receive(frame);
    return Boolean(frame);
  }

  // Give a live sender one bounded turn to finish the current transfer. A
  // local text can already be queued. Stop yielding on the first quiet window.
  async receiveTurn(timeout) {
    const received = await this.listen(timeout);
    if (!received || !this.receipts || this.backlog) return received;
    for (let i=1; i<RECEIVE_TURN && this.connected && (this.rx.key !== null || this.controlRx.partial); i++) {
      if (!await this.listen()) break;
      if (!(i % 16)) await this.sleep(0);
    }
    return true;
  }

  finish(task,ok) {
    if (task.message) {
      task.message.status = ok ? 'sent' : 'failed';
      if (ok && this.receipts) this.pending.set(task.message.receiptId,task.message);
      this.job = null;
    } else this.controls.shift();
    this.changed();
  }

  async backoff(attempt) {
    const jitter = crypto.getRandomValues(new Uint8Array(1))[0];
    // Stagger the last retries on opposite sides after a simultaneous start.
    const delay = attempt === 1 ? 130 + jitter * 3 : (this.side === 'A' ? 140 : 550) + jitter;
    if (!this.inbox) return this.receiveTurn(delay);
    await this.sleep(delay);
    if (this.connected && this.receipts) await this.receiveTurn();
  }

  async loop() {
    let task = null, preferReceipt = true, listen = false, burst = 0;
    try {
      while (this.connected) {
        if (!task && !this.backlog && !listen) {
          task = this.controls.length && (!this.job || preferReceipt) ? this.controls[0] : this.job;
        }
        if (!task) {
          listen = false;
          const received = await this.receiveTurn();
          // A full mailbox can satisfy many reads synchronously. Yield to USB
          // cancellation, user input and status callbacks between short bursts.
          if (!received || ++burst >= 16) {
            burst = 0;
            await this.sleep(received ? 0 : 8);
          }
          continue;
        }
        if (!task.frames) {
          try {
            const box = await this.room.seal(this.side,'LPR1:' + task.nonce);
            if (!this.connected) break;
            task.frames = encodeReceipt(this.side,box);
          } catch {
            this.finish(task,false);
            task = null;
            continue;
          }
        }
        const echo = await exchange(this.port,task.frames[task.index]);
        if (!this.connected) break;
        const marker = task.index < task.prefix;
        if (!echo && this.receipts && task.message && task.index === task.frames.length-1) {
          this.pending.set(task.message.receiptId,task.message);
        }
        if (echo) {
          task.attempts = 0;
          task.index++;
          if (task.message && !marker) {
            task.message.progress++;
            if (task.index !== task.frames.length) this.changed();
          }
        } else if (++task.attempts < retryLimit(task)) {
          await this.backoff(task.attempts);
          if (task.message?.status === 'delivered') {
            task = null;
            preferReceipt = true;
            continue;
          }
          if (task.message && task.index <= task.prefix && this.controls.length) {
            task = null;
            preferReceipt = true;
          }
          continue;
        } else if (marker) {
          // A missing marker can only remove delivery confirmation. Send the
          // original text anyway, with its unchanged number of fragments.
          task.index = task.prefix;
          task.attempts = 0;
          continue;
        }
        if (!echo || task.index === task.frames.length) {
          preferReceipt = Boolean(task.message);
          this.finish(task,Boolean(echo));
          task = null;
          listen = this.receipts;
        }
        if (echo) await this.sleep(135); // let the remote C3 finish its echo copies
      }
    } catch (error) {
      if (this.connected) this.error = failure(error);
    } finally {
      const lost = this.connected;
      this.reset();
      this.changed();
      if (lost) await this.port.close().catch(() => {});
    }
  }
}
