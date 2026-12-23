// Each telephone owns one C3. The firmware echoes a received fragment before
// the remote application can authenticate it, so an echo only means "sent".
import { destination, validText, MAX_BYTES } from './room.js';
import { encode, fromHex, hex, Receiver, partsForSize } from './wire.js';
import { Serial } from './serial.js';

const wait = ms => new Promise(done => setTimeout(done,ms));
const transmitted = /^TXFIXEND 32 cycles \d+ for 13312$/;
const closed = () => new Error('Conectá la C3 e intentá de nuevo.');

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

export class Direct {
  static supported() { return Serial.supported(); }

  constructor(side, room, port = new Serial()) {
    this.side = side;
    this.other = destination(side);
    this.room = room;
    this.port = port;
    this.rx = new Receiver(side);
    this.messages = [];
    this.nextId = 1;
    this.connected = this.preparing = false;
    this.rejected = 0;
    this.cacheKey = 'loraphone:seen:' + room.fingerprint + ':' + this.other;
    this.seen = new Set();
    try {
      const history = JSON.parse(localStorage.getItem(this.cacheKey));
      if (Array.isArray(history)) this.seen = new Set(history.slice(-256).filter(s => /^[\da-f]{24}$/.test(s)));
    } catch { /* Storage disabled. Duplicate suppression lasts until disconnect. */ }
  }

  async connect(options) {
    if (this.run) throw closed();
    try {
      await this.port.open(options);
      this.cursor = '00000000';
      await this.port.write('LORAINBOX?');
      // Some older serial-to-MIDI bridges suppress unknown firmware replies.
      const capability = await this.port.read(1100).catch(() => '');
      if (capability === 'ERR node') throw new Error('Conectá una C3 de mando para usar el chat.');
      this.inbox = capability === 'LORAINBOX 1';
      this.connected = true;
      this.run = this.loop();
    } catch (error) {
      await this.port.close();
      throw error;
    }
  }

  async close() {
    this.connected = false;
    // Terminate any in-flight listen with the only supported cancel command.
    if (this.run) await this.port.write('').catch(() => {});
    await this.port.close();
    await this.run;
  }

  async snapshot() {
    return {
      boards: ['A','B'].map(id => ({id, connected: this.connected && id === this.side})),
      connected: this.connected, inbox: this.connected && this.inbox, busy: Boolean(this.preparing || this.job), rejected:this.rejected,
      messages: this.messages.map(message => ({...message})),
    };
  }

  record(from, text, status, parts) {
    const message = {id: this.nextId++, from, to: destination(from), text, status,
      createdAt: new Date().toISOString(), progress: status === 'delivered' ? parts : 0, parts};
    this.messages.push(message);
    if (this.messages.length > 50) this.messages.shift();
    return message;
  }

  async send(from, text) {
    if (from !== this.side || !this.connected) throw closed();
    if (this.job || this.preparing) throw new Error('La radio está ocupada.');
    if (!validText(text)) throw new TypeError('Ingresá un mensaje de hasta ' + MAX_BYTES + ' bytes.');
    this.preparing = true;
    try {
      const frames = encode(from, await this.room.seal(from, text));
      if (!this.connected) throw closed();
      const message = this.record(from, text, 'sending', frames.length);
      this.job = {frames, message, attempts:0};
      return {...message};
    } finally { this.preparing = false; }
  }

  async receive(frame) {
    if (!frame) return;
    const box = this.rx.add(frame);
    if (!box) return;
    const nonce = hex(box.subarray(1,13));
    if (this.seen.has(nonce)) return;
    let text;
    try { text = await this.room.open(this.other, box); }
    catch { this.rejected++; return; }
    if (!this.connected) return;
    this.seen.add(nonce);
    if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value);
    try { localStorage.setItem(this.cacheKey, JSON.stringify([...this.seen])); } catch { /* RAM only */ }
    this.record(this.other, text, 'delivered', partsForSize(box.length));
  }

  async pull() {
    await this.port.write('LORAPULL ' + this.cursor);
    const line = await this.port.read(2400);
    if (line === 'LORANONE') return;
    const item = /^LORABUF ([0-9a-f]{8}) ([0-9a-f]{16})$/.exec(line);
    if (!item || item[1] === this.cursor || item[1] === '00000000') throw closed();
    if (this.cursor !== '00000000' && parseInt(item[1],16) !== (this.cursor === 'ffffffff' ? 1 : parseInt(this.cursor,16)+1)) {
      this.rx.clear();
      this.rejected++;
    }
    this.cursor = item[1];
    await this.receive(fromHex(item[2]));
  }

  async loop() {
    try {
      while (this.connected) {
        const job = this.job;
        if (!job) {
          if (this.inbox) await this.pull();
          else await this.receive(await exchange(this.port));
          continue;
        }
        const {frames, message} = job;
        if (await exchange(this.port, frames[message.progress])) {
          job.attempts = 0;
          if (++message.progress === frames.length) {
            message.status = 'sent';
            this.job = null;
          }
          // The other C3 may still be transmitting the remaining echo copies.
          await wait(135);
        } else if (++job.attempts >= 3) {
          message.status = 'failed';
          this.job = null;
        } else if (this.connected) {
          const jitter = crypto.getRandomValues(new Uint8Array(1))[0];
          if (this.inbox) await wait(130 + jitter * 3);
          else await this.receive(await exchange(this.port, null, 130 + jitter * 3));
        }
      }
    } catch { /* Disconnect is visible in snapshot and stops all retries. */ }
    finally {
      if (this.job) this.job.message.status = 'failed';
      this.job = null;
      this.connected = false;
      this.rx.clear();
      await this.port.close().catch(() => {});
    }
  }
}
