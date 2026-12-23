// Virtual time for the simulation. Every wait in the radios, the USB links
// and Direct's injected sleep goes through one queue, so a run is
// deterministic and minutes of radio traffic take a fraction of a second.

const quiet = () => new Promise(done => setImmediate(done));

export class Clock {
  constructor() {
    this.now = 0;
    this.timers = [];
    this.sequence = 0;
  }

  at(time, callback) {
    const timer = {time: Math.max(time, this.now), order: this.sequence++, callback, cancelled: false};
    let low = 0, high = this.timers.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const other = this.timers[middle];
      if (other.time < timer.time || (other.time === timer.time && other.order < timer.order)) low = middle + 1;
      else high = middle;
    }
    this.timers.splice(low, 0, timer);
    return () => { timer.cancelled = true; };
  }

  after(ms, callback) {
    return this.at(this.now + ms, callback);
  }

  sleep(ms) {
    return new Promise(done => this.after(ms, done));
  }

  // Promise chains settle between macrotasks. Two turns also cover a
  // continuation that schedules another resolved promise.
  async settle() {
    await quiet();
    await quiet();
  }

  // Advance until the predicate holds, the queue empties or the limit passes.
  async run(done = () => false, limit = 60000) {
    const end = this.now + limit;
    for (;;) {
      await this.settle();
      if (done()) return true;
      let timer;
      do timer = this.timers.shift();
      while (timer?.cancelled);
      if (!timer || timer.time > end) {
        if (timer) this.timers.unshift(timer);
        this.now = Math.max(this.now, Math.min(end, timer?.time ?? end));
        return done();
      }
      this.now = timer.time;
      timer.callback();
    }
  }
}
