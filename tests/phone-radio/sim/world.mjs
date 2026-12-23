// One test world: virtual clock, seeded randomness, shared air, browser
// storage and the phones. Phone mirrors app.js and mobile/native/engine.js: a
// new Direct per connection, the visible conversation keeps the messages of
// earlier connections, and their receipt IDs are handed back on connect.
import {Direct} from '../../../loraphone/direct.js';
import {Air} from './air.mjs';
import {C3} from './c3.mjs';
import {Clock} from './clock.mjs';
import {generator, replaceRandomValues} from './random.mjs';
import {Room} from './room.mjs';
import {Usb} from './usb.mjs';

class Storage {
  constructor() {
    this.items = new Map();
    this.blocked = new Set();
  }
  getItem(key) {
    if (this.blocked.has(key)) throw new Error('storage disabled');
    return this.items.has(key) ? this.items.get(key) : null;
  }
  setItem(key, value) {
    if (this.blocked.has(key)) throw new Error('storage disabled');
    this.items.set(key, String(value));
  }
  removeItem(key) { this.items.delete(key); }
}

export class Phone {
  // history: pass seenReceiptIds from the kept conversation, as the clients do.
  constructor(world, side, c3, {receipts = false, room = world.room, history = true} = {}) {
    this.world = world;
    this.history = history;
    this.side = side;
    this.c3 = c3;
    this.receipts = receipts;
    this.room = room;
    this.usb = new Usb(world, c3, side);
    this.earlier = [];
    this.direct = null;
    this.connections = 0;
  }

  get cacheKey() {
    return 'loraphone:seen:' + this.room.fingerprint + ':' + (this.side === 'A' ? 'B' : 'A');
  }

  async connect() {
    if (this.direct) await this.disconnect();
    const direct = new Direct(this.side, this.room, this.usb, {
      receipts: this.receipts, sleep: ms => this.world.clock.sleep(ms)});
    this.direct = direct;
    this.connections++;
    const seenReceiptIds = this.history
      ? this.earlier.filter(m => m.from !== this.side && m.receiptId).map(m => m.receiptId) : undefined;
    try { await this.world.settle(direct.connect({seenReceiptIds})); }
    catch (error) {
      this.direct = null;
      throw error;
    }
  }

  async disconnect() {
    const direct = this.direct;
    if (!direct) return;
    this.direct = null;
    await this.world.settle(direct.close());
    const {messages} = await direct.snapshot();
    this.earlier.push(...messages.map(m => ({...m, status: m.status === 'sending' ? 'failed' : m.status})));
  }

  get connected() { return Boolean(this.direct?.connected); }

  send(text) {
    return this.world.settle(this.direct.send(this.side, text));
  }

  messages() {
    return [...this.earlier, ...(this.direct ? this.direct.messages.map(m => ({...m})) : [])];
  }
  inbound() { return this.messages().filter(m => m.from !== this.side); }
  outbound() { return this.messages().filter(m => m.from === this.side); }
  idle() { return Boolean(this.direct && !this.direct.job && !this.direct.preparing); }
}

export class World {
  // loss and corruption are per-train probabilities. lose and corrupt replace
  // them with a scripted decision: ({train, to}) => boolean.
  constructor({seed = 1, loss = 0, corruption = 0, lose, corrupt, verbose = false} = {}) {
    this.seed = seed;
    this.random = generator(seed);
    this.clock = new Clock();
    this.lines = [];
    this.verbose = verbose;
    this.room = new Room('pair-1');
    const radio = generator(seed ^ 0x5eed);
    this.air = new Air(this.clock, {
      lose: lose ?? (() => radio() < loss),
      corrupt: corrupt ?? (() => radio() < corruption),
    });
    this.storage = new Storage();
  }

  install() {
    this.restoreRandom = replaceRandomValues(this.random);
    this.realNow = Date.now;
    const epoch = Date.UTC(2026, 0, 1);
    Date.now = () => epoch + Math.floor(this.clock.now);
    this.previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {value: this.storage, configurable: true, writable: true});
  }

  uninstall() {
    this.restoreRandom?.();
    if (this.realNow) Date.now = this.realNow;
    if (this.previousStorage) Object.defineProperty(globalThis, 'localStorage', this.previousStorage);
    else delete globalThis.localStorage;
  }

  c3(name, options) { return new C3(this, name, options); }

  // Two connected phones. Waits until both have read their inbox backlog.
  async pair({receipts = false, history = true, a = {}, b = {}} = {}) {
    const first = this.phone('A', this.c3('c3-a', a), {receipts, history});
    const second = this.phone('B', this.c3('c3-b', b), {receipts, history});
    await first.connect();
    await second.connect();
    await this.until(() => !first.direct.backlog && !second.direct.backlog, 5000);
    return {a: first, b: second};
  }
  phone(side, c3, options) { return new Phone(this, side, c3, options); }

  trace(who, direction, line) {
    this.lines.push(`${this.clock.now.toFixed(1).padStart(9)} ${who} ${direction} ${line}`);
    if (this.lines.length > 400) this.lines.splice(0, this.lines.length - 300);
    if (this.verbose) console.log(this.lines.at(-1));
  }

  recent(count = 40) {
    return `seed ${this.seed}, t=${this.clock.now.toFixed(1)} ms\n` + this.lines.slice(-count).join('\n');
  }

  // Run virtual time until the promise settles.
  async settle(promise, limit = 120000) {
    let state = 'pending', value, failure;
    promise.then(result => { state = 'done'; value = result; }, error => { state = 'failed'; failure = error; });
    if (!await this.clock.run(() => state !== 'pending', limit)) {
      throw new Error(`no result after ${limit} virtual ms\n${this.recent()}`);
    }
    if (state === 'failed') throw failure;
    return value;
  }

  until(predicate, limit = 120000) { return this.clock.run(predicate, limit); }
  advance(ms) { return this.clock.run(() => false, ms); }
}

// Build, run and always tear down one world.
export async function simulate(options, body) {
  const world = new World(options);
  world.install();
  try { return await body(world); }
  catch (error) {
    if (error && typeof error === 'object' && !String(error.message).includes('seed ')) {
      error.message += '\n' + world.recent();
    }
    throw error;
  } finally {
    world.uninstall();
  }
}

// PHONE_RADIO_SEEDS sets how many seeds, PHONE_RADIO_SEED_BASE where they start.
export const seeds = (fallback = 8) => {
  const count = Number(process.env.PHONE_RADIO_SEEDS) || fallback;
  const base = Number(process.env.PHONE_RADIO_SEED_BASE) || 0;
  return Array.from({length: count}, (_, i) => base + i + 1);
};
