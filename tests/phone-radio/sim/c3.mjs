// A gateway C3 running the LoRaPhone SF6 firmware, reduced to the serial
// contract of firmware/src/lora_peer.h and peer_inbox.h. One task owns the
// radio. Foreground commands stop on any host byte and consume it. Background
// reception yields to a pending command and leaves it in the queue.
import {COPIES, PACKET_MS, SYNC} from './air.mjs';

export const IDENTITY = 'LORA 1 SF6 812500 2441400 8';
export const INBOX_CAPACITY = 512;
export const INBOX_WAIT_MS = 400;
export const PING_ANSWER_MS = 600;
export const ECHO_GUARD_MS = COPIES * PACKET_MS + 30;
const UINT32 = 0xffffffff;
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const bytesOf = text => Uint8Array.from(text.match(/../g), pair => parseInt(pair, 16));

export class C3 {
  // inbox: firmware with LORAINBOX/LORAPULL. gateway: control board, not a node.
  // written: starting inbox sequence, to exercise cursor rollover.
  constructor(world, name, {inbox = true, gateway = true, written = 0} = {}) {
    this.world = world;
    this.clock = world.clock;
    this.air = world.air;
    this.name = name;
    this.supportsInbox = inbox;
    this.gateway = gateway;
    this.initialWritten = written;
    this.faults = [];
    this.received = [];
    this.output = null;
    this.generation = 0;
    this.powerOn();
  }

  powerOn() {
    const generation = ++this.generation;
    this.powered = true;
    this.enabled = false;
    this.ring = new Map();
    this.written = this.initialWritten;
    this.input = [];
    this.operation = null;
    this.main(generation);
  }

  powerOff() {
    this.powered = false;
    this.generation++;
    this.operation?.stop();
    this.input.length = 0;
    this.wake?.();
  }

  attach(output) { this.output = output; }
  detach(output) { if (this.output === output) this.output = null; }

  // A line from the USB host.
  deliver(line) {
    if (!this.powered) return;
    this.received.push(line);
    if (this.operation?.foreground) {
      this.operation.stop();
      return;
    }
    this.input.push(line);
    if (this.operation?.yields) this.operation.stop();
    this.wake?.();
  }

  // Inject a scripted fault on the next command that matches.
  fail(match, action, line) {
    this.faults.push({match, action, line});
  }

  reply(generation, line) {
    if (generation === this.generation) this.output?.(line);
  }

  async perform(generation, handle, mode = {}) {
    if (generation !== this.generation) {
      handle.stop();
      return null;
    }
    const operation = {stop: handle.stop, ...mode};
    this.operation = operation;
    try { return await handle.result; }
    finally { if (this.operation === operation) this.operation = null; }
  }

  // A wait that reports whether it was interrupted.
  pause(ms) {
    let finish;
    const result = new Promise(done => { finish = done; });
    const cancel = this.clock.after(ms, () => finish(false));
    return {result, stop: () => { cancel(); finish(true); }};
  }

  async main(generation) {
    while (generation === this.generation) {
      if (this.input.length) await this.command(generation, this.input.shift());
      else if (this.enabled) await this.idle(generation);
      else {
        await new Promise(done => { this.wake = done; });
        this.wake = null;
      }
    }
  }

  async command(generation, line) {
    const index = this.faults.findIndex(fault => fault.match.test(line));
    if (index >= 0) {
      const [fault] = this.faults.splice(index, 1);
      // reply: answer with fault.line only. hang: answer nothing.
      // stray: emit fault.line, then run the command normally.
      if (fault.action !== 'hang') this.reply(generation, fault.line);
      if (fault.action !== 'stray') return;
    }
    if (line === '') return;
    if (line === 'LORA?') return this.reply(generation, IDENTITY);
    if (line === 'LORAINBOX?') {
      if (!this.supportsInbox) return;
      if (!this.gateway) return this.reply(generation, 'ERR node');
      this.enabled = true;
      return this.reply(generation, 'LORAINBOX 1');
    }
    let match;
    if ((match = /^LORAPULL ([0-9a-f]{8})$/.exec(line)) && this.supportsInbox) {
      if (!this.enabled) return this.reply(generation, 'ERR args');
      return this.pull(generation, parseInt(match[1], 16));
    }
    if ((match = /^LORAPING ([0-9a-f]{16}) 0$/i.exec(line))) return this.ping(generation, bytesOf(match[1]));
    if ((match = /^LORAECHO (\d{1,5}) 0$/.exec(line))) return this.echo(generation, Number(match[1]));
    return this.reply(generation, 'ERR args');
  }

  async ping(generation, data) {
    const sent = await this.perform(generation, this.air.transmit(this, SYNC.ping, data), {foreground: true});
    this.reply(generation, `TXFIXEND ${sent} cycles 532480 for 13312`);
    if (sent === COPIES) await this.listen(generation, SYNC.echo, PING_ANSWER_MS);
  }

  async echo(generation, timeout) {
    const data = await this.listen(generation, SYNC.ping, timeout);
    if (!data) return;
    if (await this.perform(generation, this.pause(ECHO_GUARD_MS), {foreground: true})) {
      return this.reply(generation, 'ERR stopped');
    }
    const sent = await this.perform(generation, this.air.transmit(this, SYNC.echo, data), {foreground: true});
    this.reply(generation, `TXFIXEND ${sent} cycles 532480 for 13312`);
  }

  async listen(generation, sync, timeout) {
    this.reply(generation, 'LORAREADY');
    const start = this.clock.now;
    const data = await this.perform(generation, this.air.listen(this, sync, timeout), {foreground: true});
    const searched = Math.max(1, Math.round((this.clock.now - start) / 2));
    if (data) this.reply(generation, 'LORADATA ' + hex(data));
    this.reply(generation, `LORAEND ${searched} ${data ? 2 : 0} ${data ? 2 : 0} 0`);
    return data;
  }

  // lora_peer_idle(): silent capture, then append and echo without yielding.
  async idle(generation) {
    if (!this.enabled || this.input.length) return;
    const data = await this.perform(generation, this.air.listen(this, SYNC.ping, INBOX_WAIT_MS), {yields: true});
    if (!data || generation !== this.generation) return;
    this.ring.set(this.written % INBOX_CAPACITY, data);
    this.written++;
    await this.perform(generation, this.pause(ECHO_GUARD_MS));
    await this.perform(generation, this.air.transmit(this, SYNC.echo, data));
  }

  // inbox_after(): zero selects the oldest retained frame.
  after(cursor) {
    const last = this.written;
    if (last <= this.initialWritten) return null;
    const oldest = Math.max(this.initialWritten + 1, last > INBOX_CAPACITY ? last - INBOX_CAPACITY + 1 : 1);
    let next = oldest;
    if (cursor) {
      const epoch = Math.floor((last - 1) / UINT32) * UINT32;
      let read = epoch + cursor;
      if (read > last && epoch) read -= UINT32;
      if (read >= last) return null;
      if (read >= next) next = read + 1;
    }
    return {sequence: ((next - 1) % UINT32) + 1, data: this.ring.get((next - 1) % INBOX_CAPACITY)};
  }

  async pull(generation, cursor) {
    let item = this.after(cursor);
    if (!item) {
      await this.idle(generation);
      item = this.after(cursor);
    }
    if (!item) return this.reply(generation, 'LORANONE');
    this.reply(generation, `LORABUF ${item.sequence.toString(16).padStart(8, '0')} ${hex(item.data)}`);
  }
}
