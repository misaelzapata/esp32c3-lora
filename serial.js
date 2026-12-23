// Single-reader, bounded ASCII channel shared by Web Serial, Android USB host,
// WebUSB CDC and the iOS CoreMIDI adapter. No terminal or arbitrary writes.
const VID = 0x303a, PID = 0x1001;
const identity = 'LORA 1 SF6 812500 2441400 8';
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const problem = (code, message) => Object.assign(new Error(message), {code});
const unavailable = () => problem('usb_io_error','Se interrumpió la conexión USB.');
const slowRead = () => problem('timeout','La C3 tardó demasiado en responder.');
function radioError(event) {
  if (!/^usb_[a-z_]{1,36}$/.test(event?.code ?? '')) return unavailable();
  const message = event.error;
  return problem(event.code, typeof message === 'string' && message.length <= 160 &&
    !/[\x00-\x1f]|LP1\.|[0-9a-f]{16}/i.test(message) ? message : 'La C3 no completó la operación USB.');
}
const nativePort = () => globalThis.LoRaDroid || globalThis.webkit?.messageHandlers?.LoRaNative;
let lastId = 0;

export function allowed(line) {
  return typeof line === 'string' && !line.includes('\n') && !line.includes('\r') &&
    /^(?:ND\?|NDQ [02] [0-9a-f]{84}|LORA\?|LORAINBOX\?|LORAPULL [0-9a-f]{8}|LORAPING [0-9a-f]{16} 0|LORAECHO (?:[1-9]\d{0,2}|1[01]\d\d|1200) 0|)$/u.test(line);
}

class Lines {
  constructor() {
    this.buffer = '';
    this.queue = [];
  }
  fail(reason = unavailable()) {
    if (this.lost) return;
    this.lost = true;
    this.reason = reason;
    this.pending?.(null);
    this.queue.length = 0;
    this.onDisconnect?.();
  }
  push(line) {
    if (this.lost || !line || line.length > 96 || !/^[ -~]+$/.test(line)) return;
    if (this.pending) this.pending(line);
    else {
      if (this.queue.length === 32) this.queue.shift();
      this.queue.push(line);
    }
  }
  bytes(chunk) {
    for (const byte of chunk) {
      if (byte === 10) {
        this.push(this.buffer);
        this.buffer = '';
      } else if (byte !== 13 && this.buffer.length <= 96) this.buffer += String.fromCharCode(byte);
    }
  }
  async read(timeout = 1500) {
    if (this.lost) throw this.reason;
    if (this.pending) throw problem('protocol','Ya hay una lectura USB en curso.');
    if (this.queue.length) return this.queue.shift();
    return new Promise((resolve, reject) => {
      const finish = line => {
        clearTimeout(timer);
        this.pending = null;
        if (line == null) reject(this.reason || slowRead());
        else resolve(line);
      };
      const timer = setTimeout(() => finish(null),timeout);
      this.pending = finish;
    });
  }
}

class Native {
  constructor(port, input) {
    this.port = port;
    this.requests = new Map();
    globalThis.loraNativeEvent = this.receive = event => {
      if (event?.disconnected) {
        const reason = radioError(event);
        input.fail(reason);
        for (const callback of [...this.requests.values()]) callback(false,reason);
      } else if (typeof event?.line === 'string') input.push(event.line);
      else if (event?.id) this.requests.get(event.id)?.(event.ok === true,event.ok ? null : radioError(event));
    };
  }
  call(op, line) {
    return new Promise((ok, fail) => {
      const id = ++lastId;
      const timer = setTimeout(() => finish(false,problem('usb_request_timeout','El sistema no respondió a la operación USB.')), op === 'open' ? 60000 : 2000);
      const finish = (success,error) => {
        this.requests.delete(id);
        clearTimeout(timer);
        if (success) ok(); else fail(error || unavailable());
      };
      this.requests.set(id, finish);
      try { this.port.postMessage(JSON.stringify({id, op, line})); }
      catch { finish(false); }
    });
  }
  open(silent) { return this.call(silent ? 'resume' : 'open'); }
  write(line) { return this.call('write', line + '\n'); }
  async close() {
    try { await this.call('close'); }
    finally {
      if (globalThis.loraNativeEvent === this.receive) delete globalThis.loraNativeEvent;
    }
  }
}

class WebPort {
  constructor(input) { this.input = input; }
  async open() {
    this.port = await navigator.serial.requestPort({filters: [{usbVendorId: VID, usbProductId: PID}]});
    await this.port.open({baudRate: 2000000, bufferSize: 4096});
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.pump = this.consume();
  }
  async consume() {
    try {
      while (!this.input.lost) {
        const {value, done} = await this.reader.read();
        if (done) break;
        this.input.bytes(value);
      }
    } catch { /* cable removed */ }
    finally { this.input.fail(); }
  }
  write(line) { return this.writer.write(new TextEncoder().encode(line + '\n')); }
  async close() {
    await this.reader?.cancel().catch(() => {});
    await this.pump;
    this.reader?.releaseLock();
    this.writer?.releaseLock();
    await this.port?.close().catch(() => {});
  }
}

class USB {
  constructor(input) { this.input = input; }
  async open() {
    const d = this.device = await navigator.usb.requestDevice({filters: [{vendorId: VID, productId: PID}]});
    await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    const data = d.configuration.interfaces.find(i => i.alternate.interfaceClass === 10);
    const control = d.configuration.interfaces.find(i => i.alternate.interfaceClass === 2);
    if (!data || !control) throw unavailable();
    for (const i of [control, data]) await d.claimInterface(i.interfaceNumber);
    for (const e of data.alternate.endpoints) {
      if (e.type === 'bulk') this[e.direction] = e.endpointNumber;
    }
    if (!(this.in && this.out)) throw unavailable();
    const config = {requestType:'class', recipient:'interface', index:control.interfaceNumber};
    const speed = await d.controlTransferOut({...config, request:32, value:0},
      Uint8Array.of(0x80,0x84,0x1e,0,0,0,8));
    if (speed.status !== 'ok') throw unavailable();
    await d.controlTransferOut({...config, request:34, value:1});
    this.consume();
  }
  async consume() {
    try {
      while (!this.input.lost) {
        const {data, status} = await this.device.transferIn(this.in, 64);
        if (status !== 'ok') break;
        this.input.bytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      }
    } catch { /* cable removed */ }
    finally { this.input.fail(); }
  }
  async write(line) {
    const bytes = new TextEncoder().encode(line + '\n');
    const result = await this.device.transferOut(this.out, bytes);
    if (result.status !== 'ok' || result.bytesWritten !== bytes.length) throw unavailable();
  }
  async close() { await this.device?.close(); }
}

export class Serial {
  static supported() {
    return Boolean(nativePort()?.postMessage || globalThis.navigator?.serial?.requestPort ||
      globalThis.navigator?.usb?.requestDevice);
  }
  async open({silent = false} = {}) {
    const input = this.input = new Lines();
    input.onDisconnect = () => {
      if (this.input === input && this.port) this.onDisconnect?.();
    };
    const native = nativePort();
    if (silent && !native) throw unavailable();
    this.port = native ? new Native(native, this.input)
      : navigator.serial?.requestPort ? new WebPort(this.input) : new USB(this.input);
    const port = this.port;
    await port.open(silent);
    if (input.lost || this.input !== input) {
      await port.close().catch(() => {});
      throw input.reason || unavailable();
    }
    await this.write('');
    await wait(320);
    for (let attempt = 0; attempt < 3 && !this.input.lost; attempt++) {
      this.input.queue.length = 0;
      await this.write('LORA?');
      const end = Date.now() + 1000;
      try {
        while (Date.now() < end) if (await this.read(end - Date.now()) === identity) return;
      } catch { /* allow a reset during port open */ }
    }
    throw input.reason || problem('usb_firmware','La C3 no confirmó el firmware de LoRaPhone SF6.');
  }
  async write(line) {
    if (!allowed(line)) throw unavailable();
    return this.#send(line);
  }
  async configureDevice(line) {
    if (!(this.port instanceof WebPort || this.port instanceof USB) ||
        typeof line !== 'string' || !/^NDSET (?:[GF]|O [0-9a-f]{6} [0-9a-f]{64})$/u.test(line)) throw unavailable();
    return this.#send(line);
  }
  async #send(line) {
    if (!this.port || this.input?.lost) throw this.input?.reason || unavailable();
    let timer;
    try {
      await Promise.race([this.port.write(line), new Promise((_, reject) => {
        timer = setTimeout(() => reject(unavailable()), 2100);
      })]);
    } finally { clearTimeout(timer); }
  }
  read(ms) { return this.input.read(ms); }
  async close() {
    if (!this.port) return;
    const port = this.port;
    this.port = null;
    this.input.fail();
    await port.close().catch(() => {});
  }
}
