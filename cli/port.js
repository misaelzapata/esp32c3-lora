// One native C3 USB Serial/JTAG port. Direct owns command sequencing and the radio protocol.
import { setTimeout as delay } from 'node:timers/promises';
import { SerialPort } from 'serialport';
import { allowed } from '../loraphone/serial.js';

const identity = 'LORA 1 SF6 812500 2441400 8';
export class PortError extends Error {}
const offline = () => new PortError('Se interrumpió la conexión USB.');

function isC3(info) {
  return typeof info.path === 'string' && info.path.length > 0 && !/[\p{Cc}\p{Cf}]/u.test(info.path) &&
    /^(?:0x)?303a$/i.test(info.vendorId) && /^(?:0x)?1001$/i.test(info.productId);
}

// Enumeration never opens a device. Reject ambiguous reports for a path.
export async function listC3(Driver = SerialPort) {
  let devices;
  try { devices = await Driver.list(); }
  catch { throw new PortError('No se pudo consultar la lista de puertos USB.'); }
  return devices.filter(d => isC3(d) && devices.filter(p => p.path === d.path).length === 1)
    .map(d => d.path).sort();
}

function operation(start, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(offline()), timeout);
    const finish = error => {
      clearTimeout(timer);
      if (error) reject(offline());
      else resolve();
    };
    try { start(finish); } catch (error) { finish(error); }
  });
}

export class NodePort {
  constructor(path, { Driver = SerialPort, settleMs = 320, queryMs = 1000 } = {}) {
    this.path = path;
    this.Driver = Driver;
    this.settleMs = settleMs;
    this.queryMs = queryMs;
  }

  async open() {
    if (this.device) throw new PortError('El puerto ya está abierto.');
    if (!(await listC3(this.Driver)).includes(this.path)) {
      throw new PortError('Elegí un puerto de la lista USB 303a:1001 con --list.');
    }
    this.queue = [];
    this.partial = '';
    this.lost = this.verified = false;
    try {
      const device = this.device = new this.Driver({
        path: this.path, baudRate: 115200, autoOpen: false, lock: true, hupcl: false,
      });
      const fail = () => { if (this.device === device) this.fail(); };
      device.on('error', fail);
      device.on('close', fail);
      device.on('data', chunk => { if (this.device === device && !this.lost) this.bytes(chunk); });
      await operation(done => device.open(error => {
        if (!error && this.device !== device) device.close(() => {});
        done(error);
      }), 5000);
      await this.write('');
      await delay(this.settleMs);
      for (let attempt = 0; attempt < 3 && !this.lost; ++attempt) {
        this.queue.length = 0;
        await this.write('LORA?');
        const end = Date.now() + this.queryMs;
        while (!this.lost && Date.now() < end) {
          const line = await this.read(end - Date.now()).catch(() => null);
          if (line === null) break;
          if (line === 'ERR busy') throw new PortError('La C3 está ocupada. Cerrá el otro cliente y esperá cinco segundos.');
          if (line === identity) {
            this.verified = true;
            return;
          }
        }
      }
      throw new PortError('La placa no confirmó el firmware LoRaPhone SF6.');
    } catch (error) {
      await this.close();
      if (error instanceof PortError) throw error;
      throw new PortError('No se pudo abrir el puerto de la C3.');
    }
  }

  // A malformed or too-long modem line is discarded up to the next LF.
  bytes(chunk) {
    for (const byte of chunk) {
      if (byte === 10) {
        const line = this.partial?.replace(/\r$/, '');
        this.partial = '';
        if (!line || line.length > 96 || !/^[ -~]+$/.test(line)) continue;
        if (this.pending) this.pending(line);
        else {
          if (this.queue.length === 32) this.queue.shift();
          this.queue.push(line);
        }
      } else if (this.partial !== null) {
        if (this.partial.length === 97) this.partial = null;
        else this.partial += String.fromCharCode(byte);
      }
    }
  }

  async read(ms = 1500) {
    if (!this.device?.isOpen || this.lost || this.pending) throw offline();
    if (this.queue.length) return this.queue.shift();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.pending(null), ms);
      this.pending = line => {
        clearTimeout(timer);
        this.pending = null;
        if (line === null) reject(offline());
        else resolve(line);
      };
    });
  }

  async write(line) {
    const device = this.device;
    if (!device?.isOpen || this.lost || !allowed(line) ||
        (!this.verified && line !== '' && line !== 'LORA?')) throw offline();
    await operation(done => device.write(line + '\n', done));
  }

  fail() {
    this.lost = true;
    this.pending?.(null);
    this.queue.length = 0;
    this.partial = '';
  }

  async close() {
    const device = this.device;
    if (!device) return;
    this.device = null;
    this.fail();
    if (device.isOpen) await operation(done => device.close(done)).catch(() => {});
  }
}
