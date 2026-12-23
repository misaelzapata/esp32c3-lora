// One shared 2.4 GHz channel. A C3 radiates a train of identical copies and a
// listener needs a sync word plus two clean copies, as in peer_listen(). The
// radio is half duplex and any overlapping energy corrupts the copies it hits.

export const PACKET_MS = 4;          // TX_PACKET_US
export const COPIES = 32;            // PEER_PING_COPIES
export const CATCH_MS = 3 * PACKET_MS;
export const SYNC = Object.freeze({ping: 'ping', echo: 'echo', noise: 'noise'});

export class Air {
  constructor(clock, {lose = () => false, corrupt = () => false} = {}) {
    this.clock = clock;
    this.lose = lose;
    this.corrupt = corrupt;
    this.trains = [];
    this.log = [];
    this.listeners = new Set();
    this.verdicts = new WeakMap();
  }

  transmit(node, sync, data, copies = COPIES) {
    const start = this.clock.now + 0.1;
    const train = {node, sync, data: Uint8Array.from(data), start, end: start + copies * PACKET_MS};
    this.trains.push(train);
    this.log.push(train);
    this.prune();
    for (const listener of this.listeners) this.attempt(listener, train, start);
    let finish;
    const result = new Promise(done => { finish = done; });
    const cancel = this.clock.at(train.end, () => finish(copies));
    return {
      result,
      stop: () => {
        cancel();
        const sent = Math.min(copies, Math.max(0, Math.ceil((this.clock.now - start) / PACKET_MS)));
        train.end = Math.min(train.end, start + sent * PACKET_MS);
        finish(sent);
      },
    };
  }

  // Broadband interference, for example another system on the same channel.
  jam(start, end) {
    this.clock.at(start, () => {
      this.transmit({name: 'noise'}, SYNC.noise, new Uint8Array(8), Math.ceil((end - start) / PACKET_MS));
    });
  }

  listen(node, sync, ms) {
    let finish;
    const result = new Promise(done => { finish = done; });
    const listener = {node, sync, start: this.clock.now, active: true};
    const cancel = this.clock.after(ms, () => listener.finish(null));
    listener.finish = value => {
      if (!listener.active) return;
      listener.active = false;
      this.listeners.delete(listener);
      cancel();
      finish(value);
    };
    this.listeners.add(listener);
    for (const train of this.trains) if (train.end > this.clock.now) this.attempt(listener, train, listener.start);
    return {result, stop: () => listener.finish(null)};
  }

  attempt(listener, train, from) {
    if (listener.sync !== train.sync || listener.node === train.node) return;
    const begin = Math.max(from, train.start, listener.start);
    const at = begin + CATCH_MS;
    if (at > train.end) return;
    this.clock.at(at, () => {
      if (!listener.active || at > train.end) return;
      const hits = this.trains.filter(other => other !== train && other.start < at && other.end > begin);
      if (hits.length) {
        this.attempt(listener, train, Math.max(...hits.map(other => other.end)));
        return;
      }
      if (this.lost(train, listener.node)) return;
      const data = Uint8Array.from(train.data);
      if (this.corrupt({train, to: listener.node})) data[7] ^= 0x01;
      listener.finish(data);
    });
  }

  // Fading or a missed sync decides a whole train for one receiver.
  lost(train, node) {
    let verdicts = this.verdicts.get(train);
    if (!verdicts) this.verdicts.set(train, verdicts = new Map());
    if (!verdicts.has(node)) verdicts.set(node, Boolean(this.lose({train, to: node})));
    return verdicts.get(node);
  }

  prune() {
    const horizon = this.clock.now - 1000;
    this.trains = this.trains.filter(train => train.end > horizon);
  }
}
