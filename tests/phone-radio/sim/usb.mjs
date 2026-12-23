// The phone side of one USB link, with the contract of loraphone/serial.js:
// the same command allowlist, the same line filter and 32-line queue, a read
// that rejects on timeout or loss, and the same open handshake.
import {allowed} from '../../../loraphone/serial.js';
import {IDENTITY} from './c3.mjs';

export const LINE_MS = 1;
const problem = (code, message) => Object.assign(new Error(message), {code});
const unavailable = () => problem('usb_io_error', 'Se interrumpió la conexión USB.');
const slowRead = () => problem('timeout', 'La C3 tardó demasiado en responder.');

export class Usb {
  constructor(world, c3, name = c3.name) {
    this.world = world;
    this.clock = world.clock;
    this.c3 = c3;
    this.name = name;
    this.link = null;
    this.plugged = true;
    this.faults = [];
    this.writes = [];
  }

  async open() {
    if (this.link || !this.plugged || !this.c3.powered || this.c3.output) throw unavailable();
    const link = this.link = {lost: false, queue: [], pending: null};
    link.output = line => this.clock.after(LINE_MS, () => this.push(link, line));
    this.c3.attach(link.output);
    await this.clock.sleep(5);
    await this.write('');
    await this.clock.sleep(320);
    for (let attempt = 0; attempt < 3 && !link.lost; attempt++) {
      link.queue.length = 0;
      await this.write('LORA?');
      const end = this.clock.now + 1000;
      try {
        while (this.clock.now < end) if (await this.read(end - this.clock.now) === IDENTITY) return;
      } catch { /* a reset during open */ }
    }
    throw link.reason || problem('usb_firmware', 'La C3 no confirmó el firmware de LoRaPhone SF6.');
  }

  push(link, line) {
    if (link.lost || !line || line.length > 96 || !/^[ -~]+$/.test(line)) return;
    this.world.trace(this.name, '<', line);
    if (link.pending) link.pending(line);
    else {
      if (link.queue.length === 32) link.queue.shift();
      link.queue.push(line);
    }
  }

  async write(line) {
    if (!allowed(line)) throw unavailable();
    const link = this.link;
    if (!link) throw unavailable();
    if (link.lost) throw link.reason;
    const index = this.faults.findIndex(fault => fault.test(line));
    if (index >= 0) {
      this.faults.splice(index, 1);
      throw unavailable();
    }
    this.writes.push(line);
    this.world.trace(this.name, '>', line);
    await this.clock.sleep(LINE_MS);
    if (link.lost) throw link.reason;
    this.c3.deliver(line);
  }

  read(timeout = 1500) {
    const link = this.link;
    if (!link) return Promise.reject(unavailable());
    if (link.lost) return Promise.reject(link.reason);
    if (link.pending) return Promise.reject(problem('protocol', 'Ya hay una lectura USB en curso.'));
    if (link.queue.length) return Promise.resolve(link.queue.shift());
    return new Promise((resolve, reject) => {
      const finish = line => {
        cancel();
        link.pending = null;
        if (line == null) reject(link.reason || slowRead());
        else resolve(line);
      };
      const cancel = this.clock.after(timeout, () => finish(null));
      link.pending = finish;
    });
  }

  async close() {
    const link = this.link;
    if (!link) return;
    this.link = null;
    this.lose(link);
  }

  lose(link) {
    if (link.lost) return;
    link.lost = true;
    link.reason = unavailable();
    link.pending?.(null);
    link.queue.length = 0;
    this.c3.detach(link.output);
  }

  // The cable or the host stack fails. With power the C3 reboots and its
  // volatile inbox is gone. Without power the board keeps listening.
  cut({power = false} = {}) {
    this.world.trace(this.name, '!', power ? 'unplugged' : 'USB link lost');
    if (this.link) this.lose(this.link);
    this.plugged = false;
    if (power) this.c3.powerOff();
  }

  replug() {
    this.plugged = true;
    if (!this.c3.powered) this.c3.powerOn();
  }

  // The next write matching the pattern fails as a host transfer error.
  failWrite(pattern) {
    this.faults.push(pattern);
  }
}
