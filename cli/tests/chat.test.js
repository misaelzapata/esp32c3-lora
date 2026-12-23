import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { SerialPortMock } from 'serialport';
import { createCode } from '../../loraphone/room.js';
import { chat, main, options, visible } from '../chat.js';
import { NodePort, PortError } from '../port.js';
import { Terminal } from '../terminal.js';

function screen() {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = output.isTTY = true;
  input.setRawMode = value => { input.isRaw = value; };
  output.columns = 72;
  let text = '';
  output.on('data', chunk => { text += chunk.toString(); });
  const view = new Terminal(input, output);
  return { view, input, type: line => input.write(line + '\r'), text: () => text };
}

async function until(check, ms = 3500) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail('Timed out waiting for a simulated node');
    await delay(5);
  }
}

// SerialPortMock exercises the actual Node stream path. Only the C3 modem and radio
// are synthetic. The room, fragmentation, request order and receive loop are Direct.
function radio({ legacy = false, noEcho = false } = {}) {
  SerialPortMock.binding.reset();
  const traffic = { A: [], B: [] }, inbox = { A: [], B: [] };
  for (const path of ['A', 'B']) SerialPortMock.binding.createPort(path,
    { vendorId: '303a', productId: '1001', maxReadSize: 5 });
  class Modem extends SerialPortMock {
    write(line, done) {
      return super.write(line, error => {
        if (error) return done(error);
        const command = line.slice(0, -1);
        const side = this.path;
        traffic[side].push(command);
        const reply = data => { if (this.isOpen) this.port.emitData(data + '\n'); };
        if (command === 'LORA?') reply('LORA 1 SF6 812500 2441400 8');
        if (command === 'LORAINBOX?') reply(legacy ? 'ERR command' : 'LORAINBOX 1');
        if (command.startsWith('LORAPULL ')) {
          const cursor = parseInt(command.slice(9), 16);
          const frame = inbox[side][cursor];
          if (frame) reply('LORABUF ' + (cursor + 1).toString(16).padStart(8, '0') + ' ' + frame);
          else setTimeout(() => reply('LORANONE'), 8);
        }
        if (command.startsWith('LORAECHO ')) {
          reply('LORAREADY');
          setTimeout(() => reply('LORAEND 1 0 0 0'), 8);
        }
        if (command.startsWith('LORAPING ')) {
          const frame = command.split(' ')[1];
          if (!noEcho) inbox[side === 'A' ? 'B' : 'A'].push(frame);
          reply('TXFIXEND 32 cycles 532480 for 13312\nLORAREADY');
          reply(noEcho ? 'LORAEND 0 0 0 0' : 'LORADATA ' + frame + '\nLORAEND 1 2 2 0');
        }
        done();
      });
    }
  }
  return { traffic, inbox, port: side => new NodePort(side, { Driver: Modem, settleMs: 0 }) };
}

test('arguments require exactly one port and side and never accept a room key', () => {
  assert.deepEqual(options(['--list']), { list: true });
  assert.deepEqual(options([]), { help: true });
  assert.deepEqual(options(['--side', 'B', '--port', 'COM8']), { side: 'B', path: 'COM8' });
  assert.deepEqual(options(['--port', '/dev/cu.usbmodem123', '--new', '--side', 'A']),
    { side: 'A', path: '/dev/cu.usbmodem123', create: true });
  for (const argv of [['--port', 'tty'], ['--side', 'B'], ['--side', 'Z', '--port', 'tty'],
    ['--list', '--new'], ['--side', 'A', '--port', 'p', '--port', 'q'], ['--side', 'A', '--port', 'p', '--code', 'private']]) {
    assert.throws(() => options(argv), error => !error.message.includes('private'));
  }
});

test('piped input and redirected output fail before any USB query or secret prompt', async () => {
  const args = ['--side', 'A', '--port', 'fake', '--new'];
  await assert.rejects(main(args, { isTTY: false }, { isTTY: true }), /terminal interactiva/);
  await assert.rejects(main(args, { isTTY: true }, { isTTY: false }), /terminal interactiva/);
});

test('hidden entry, no readline history, interrupted prompt and terminal restoration', async () => {
  const term = screen();
  const secret = await createCode();
  const answer = term.view.ask('Código ', true);
  term.type(secret);
  assert.equal(await answer, secret);
  assert.ok(!term.text().includes(secret));
  assert.deepEqual(term.view.rl.history, []);
  const interrupted = term.view.ask('Chat ');
  term.input.write('borrador');
  term.view.say('Ingreso');
  assert.equal(term.view.rl.line, 'borrador');
  term.input.write('\x03');
  assert.equal(await interrupted, null);
  term.view.dispose();
  assert.equal(term.input.isRaw, false);
  assert.ok(term.text().endsWith('\x1b[?1049l'));
});

test('received control sequences and line breaks are displayed as text', () => {
  assert.equal(visible('¡Hola! 🛰'), '¡Hola! 🛰');
  assert.equal(visible('\x1b[2J\n\x9b\u202e'), '\\u001b[2J\\u000a\\u009b\\u202e');
});

test('a private code is shown once and both nodes independently authenticate and exchange text', async t => {
  const net = radio();
  const a = screen(), b = screen();
  const first = net.port('A'), second = net.port('B');
  const sender = chat({ side: 'A', path: 'A', create: true }, a.view, first, 10);
  let receiver;
  t.after(async () => {
    a.view.stop(); b.view.stop();
    await Promise.allSettled([sender, receiver]);
    a.view.dispose(); b.view.dispose();
  });
  const codePattern = /LP1\.[\w-]{43}\.[A-F0-9]{8}/;
  await until(() => codePattern.test(a.text()));
  const code = a.text().match(codePattern)[0];
  a.type('');
  receiver = chat({ side: 'B', path: 'B' }, b.view, second, 10);
  b.type('invalid-secret');
  await until(() => b.text().includes('Código inválido'));
  b.type(code);
  await until(() => a.text().includes('buzón activo') && b.text().includes('buzón activo'));
  assert.equal(a.text().split(code).length, 2);
  assert.ok(!b.text().includes('invalid-secret') && !b.text().includes(code));
  const fingerprint = a.text().match(/sala  ([A-F0-9]{16})/)[1];
  assert.ok(b.text().includes(fingerprint));
  for (const word of ['/ayuda', '/estado', 'a'.repeat(234), '', '/desconocido']) {
    a.type(word);
    await delay(12);
  }
  assert.equal(net.inbox.B.length, 0);
  a.type('¿Hola?');
  await until(() => a.text().includes('Enviando'));
  a.type('No encolar');
  await until(() => a.text().includes('sin enviar'));
  await until(() => b.text().includes('[A] ¿Hola?'));
  await until(() => a.text().includes('Enviado.'));
  b.type('Hola 🛰');
  await until(() => a.text().includes('[B] Hola 🛰'));
  await until(() => b.text().includes('Enviado.'));
  assert.equal(net.inbox.A.length, 9);
  assert.equal(net.inbox.B.length, 9);
  for (const side of ['A', 'B']) {
    const commands = net.traffic[side].join('\n');
    for (const privateText of [code, '¿Hola?', 'Hola 🛰', 'No encolar']) assert.ok(!commands.includes(privateText));
  }
  a.type('/salir');
  b.type('/salir');
  await Promise.all([sender, receiver]);
  assert.equal(first.device, null);
  assert.equal(second.device, null);
  assert.deepEqual(a.view.rl.history, []);
  assert.deepEqual(b.view.rl.history, []);
});

test('legacy firmware listens without sending messages and closes on Ctrl+D', async () => {
  const net = radio({ legacy: true }), term = screen(), port = net.port('A');
  const task = chat({ side: 'A', path: 'A' }, term.view, port, 10);
  term.type(await createCode());
  await until(() => term.text().includes('sólo con la sesión abierta'));
  await until(() => net.traffic.A.includes('LORAECHO 400 0'));
  term.input.write('\x04');
  await task;
  assert.ok(net.traffic.A.every(line => ['', 'LORA?', 'LORAINBOX?', 'LORAECHO 400 0'].includes(line)));
  assert.equal(port.device, null);
  term.view.dispose();
});

test('missing echoes stop at the Direct retry limit and never claim delivery', async () => {
  const net = radio({ noEcho: true }), term = screen(), port = net.port('A');
  const task = chat({ side: 'A', path: 'A' }, term.view, port, 10);
  term.type(await createCode());
  await until(() => term.text().includes('buzón activo'));
  term.type('¿Estás?');
  await until(() => term.text().includes('Envío sin confirmar'));
  assert.equal(net.traffic.A.filter(line => line.startsWith('LORAPING ')).length, 3);
  assert.ok(!term.text().includes('Enviado.'));
  term.type('/salir');
  await task;
  term.view.dispose();
});

test('USB loss closes the terminal without leaking low-level error details', async () => {
  const net = radio(), term = screen(), port = net.port('A');
  const task = chat({ side: 'A', path: 'A' }, term.view, port, 10);
  term.type(await createCode());
  await until(() => term.text().includes('buzón activo'));
  port.device.emit('error', new Error('secret-context'));
  await assert.rejects(task, PortError);
  assert.ok(!term.text().includes('secret-context'));
  assert.equal(port.device, null);
  term.view.dispose();
});
