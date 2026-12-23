// A private interactive terminal. Suppress echo during room entry and disable readline history.
import { createInterface, cursorTo, clearScreenDown, moveCursor } from 'node:readline';
import { Writable } from 'node:stream';

const clear = '\x1b[2J\x1b[H';

export class Terminal {
  constructor(input = process.stdin, output = process.stdout) {
    if (!input.isTTY || !output.isTTY) throw new Error('TTY required');
    this.output = output;
    const relay = new Writable({
      write: (chunk, _, done) => {
        if (this.echo) output.write(chunk);
        done();
      },
    });
    Object.defineProperty(relay, 'columns', { get: () => output.columns || 80 });
    this.rl = createInterface({ input, output: relay, terminal: true, historySize: 0, crlfDelay: Infinity });
    this.rl.on('line', line => this.pending?.(line));
    this.rl.on('SIGINT', () => this.stop());
    this.rl.on('close', () => {
      this.stopped = true;
      this.pending?.(null);
    });
    output.write('\x1b[?1049h' + clear);
  }

  clear() { this.output.write(clear); }

  ask(prompt, hidden = false) {
    if (this.stopped) return Promise.resolve(null);
    if (this.pending) throw new Error('A prompt is already open');
    // Ignore any paste left over from the previous prompt.
    this.rl.line = '';
    this.rl.cursor = 0;
    this.echo = !hidden;
    if (hidden) this.output.write(prompt);
    this.rl.setPrompt(hidden ? '' : prompt);
    return new Promise(resolve => {
      this.pending = line => {
        this.pending = null;
        this.echo = false;
        if (hidden) this.output.write('\n');
        resolve(line);
      };
      this.rl.prompt();
    });
  }

  say(text) {
    if (this.stopped) return;
    if (!this.pending || !this.echo) {
      this.output.write(text + '\n');
      return;
    }
    // Redraw a partially typed message after asynchronous incoming messages.
    const { rows } = this.rl.getCursorPos();
    if (rows) moveCursor(this.output, 0, -rows);
    cursorTo(this.output, 0);
    clearScreenDown(this.output);
    this.output.write(text + '\n');
    if (rows) moveCursor(this.output, 0, rows);
    this.rl.prompt(true);
  }

  stop() { this.rl.close(); }

  dispose() {
    this.stop();
    this.output.write(clear + '\x1b[?1049l');
  }
}
