// Run the shared JavaScript client unchanged, with USB events supplied by a simulated Android host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { Direct } from '../../loraphone/direct.js';
import { Serial } from '../../loraphone/serial.js';
import { createCode, CryptoBox } from '../../loraphone/room.js';
import { encode, fromHex, hex, Receiver } from '../../loraphone/wire.js';

async function until(check) {
  const deadline = Date.now() + 6500;
  while (!check()) {
    if (Date.now() >= deadline) assert.fail('No progress from the simulated port');
    await wait(15);
  }
}

test('native gateway sends only framed requests, preserves 90-byte replies and waits for the radio', async () => {
  const payload = 'b3c5'.repeat(21);
  const writes = [];
  const replies = new Map([
    ['LORA?\n', 'LORA 1 SF6 812500 2441400 8'],
    ['ND?\n', 'ND 1 gateway'],
    ['NDQ 0 ' + payload + '\n', 'NDTIMEOUT'],
    ['NDQ 2 ' + payload + '\n', 'NDR 1 ' + 'a0d7'.repeat(21)],
  ]);
  globalThis.LoRaDroid = {
    postMessage(json) {
      const { id, line } = JSON.parse(json);
      const emit = globalThis.loraNativeEvent;
      queueMicrotask(() => emit({ id, ok: true }));
      if (line) writes.push(line);
      // Radio work can outlast the 2 s used to confirm the USB write.
      if (replies.has(line)) setTimeout(() => emit({ line: replies.get(line) }), line.startsWith('NDQ 2') ? 2250 : 1);
    },
  };
  const port = new Serial();
  try {
    await port.open();
    for (const [request, response] of [...replies].slice(1)) {
      await port.write(request.slice(0, -1));
      assert.equal(await port.read(25000), response);
    }
    for (const denied of ['NDSET G', 'NDSET F', 'NDSET O 010401 ' + payload.slice(0, 64),
      'NDQ 1 ' + payload, 'NDQ 2 ' + payload.toUpperCase(),
      'NDQ 2 ' + payload.slice(1), 'ND?\nLORA?']) {
      await assert.rejects(port.write(denied));
      if (denied.startsWith('NDSET ')) await assert.rejects(port.configureDevice(denied));
    }
    assert.deepEqual(writes, ['\n', ...replies.keys()]);
  } finally {
    await port.close();
    delete globalThis.LoRaDroid;
  }
});

test('open, LF commands, encrypted payloads in both directions, disconnect and close', async () => {
  const room = await CryptoBox.fromCode(await createCode());
  const incoming = encode('B', await room.seal('B', 'Te recibo'), 12);
  const remote = new Receiver('B');
  const commands = [];
  const errors = [];
  let outbound;
  const transmit = 'TXFIXEND 32 cycles 532484 for 13312';
  const report = 'LORAEND 5 2 2 0';
  let opened = false;

  globalThis.LoRaDroid = {
    postMessage(json) {
      const request = JSON.parse(json);
      const { id, op, line } = request;
      const emit = globalThis.loraNativeEvent;
      if (typeof id !== 'number' || commands.some(c => c.id === id)) errors.push('bad id');
      commands.push(request);
      const replies = [];
      if (op === 'open' && !opened) {
        opened = true;
      } else if (op === 'close') {
        opened = false;
      } else if (opened && op === 'write') {
        if (line === 'LORA?\n') {
          replies.push('LORA 1 SF6 812500 2441400 8');
        } else if (line === 'LORAINBOX?\n') {
          replies.push('ERR');
        } else if (/^LORAECHO [1-9][0-9]{0,3} 0\n$/.test(line) && Number(line.split(' ')[1]) <= 1200) {
          replies.push('LORAREADY');
          if (incoming.length) replies.push('LORADATA ' + hex(incoming.shift()), report, transmit);
          else replies.push('LORAEND 10 0 0 0');
        } else if (/^LORAPING [a-f0-9]{16} 0\n$/.test(line)) {
          const frame = line.split(' ')[1];
          const received = remote.add(fromHex(frame));
          if (received) outbound = received;
          replies.push(transmit, 'LORAREADY', 'LORADATA ' + frame, report);
        } else if (line !== '\n') errors.push('bad command');
      } else errors.push('bad operation');
      queueMicrotask(() => emit({ id, ok: !errors.length }));
      if (replies.length) setTimeout(() => replies.forEach(value => emit({ line: value })), 5);
    },
  };

  const client = new Direct('A', room);
  try {
    assert.equal(Direct.supported(), true);
    await client.connect();
    await until(() => client.messages.length === 1);
    const first = await client.snapshot();
    assert.equal(first.inbox, false);
    assert.equal(first.messages[0].status, 'delivered');
    assert.equal(first.messages[0].text, 'Te recibo');
    assert.deepEqual(first.boards, [{ id: 'A', connected: true }, { id: 'B', connected: false }]);
    await client.send('A', '¡Hola!');
    await until(() => outbound && !client.job);
    assert.equal(await room.open('A', outbound), '¡Hola!');
    assert.equal((await client.snapshot()).messages[1].status, 'sent');
    assert.ok(!JSON.stringify(commands).includes('Hola'));
    assert.equal(commands[0].op, 'open');
    assert.equal(commands[1].line, '\n');
    assert.equal(commands[2].line, 'LORA?\n');
    assert.equal(commands[3].line, 'LORAINBOX?\n');
    globalThis.loraNativeEvent({ disconnected: true });
    await until(() => !client.connected && !opened);
    assert.equal(commands.at(-1).op, 'close');
    assert.deepEqual(errors, []);
  } finally {
    await client.close();
    delete globalThis.LoRaDroid;
    room.destroy();
  }
});

test('resume only uses existing access, reads the inbox and suppresses replays across reopen', async () => {
  const room = await CryptoBox.fromCode(await createCode());
  const first = 'Mensaje en espera';
  const second = '¿Llegó?';
  const stored = new Map();
  globalThis.localStorage = {
    getItem: key => stored.get(key),
    setItem: (key, value) => stored.set(key, value),
  };
  const buffer = encode('A', await room.seal('A', first), 92).map(hex);
  const commands = [];
  const errors = [];
  let granted = false;
  let attached = false;
  globalThis.LoRaDroid = {
    postMessage(json) {
      const { id, op, line } = JSON.parse(json);
      const emit = globalThis.loraNativeEvent;
      commands.push({ op, line });
      let ok = true;
      let reply;
      if (op === 'resume' && !attached) {
        ok = attached = granted;
      } else if (op === 'close') attached = false;
      else if (op === 'write' && attached) {
        const pull = /^LORAPULL ([0-9a-f]{8})\n$/.exec(line);
        if (line === 'LORA?\n') reply = 'LORA 1 SF6 812500 2441400 8';
        else if (line === 'LORAINBOX?\n') reply = 'LORAINBOX 1';
        else if (pull) {
          const index = Number.parseInt(pull[1], 16);
          reply = buffer[index] ? 'LORABUF ' + (index + 1).toString(16).padStart(8, '0') + ' ' +
            buffer[index] : 'LORANONE';
        } else if (line !== '\n') errors.push('unexpected command');
      } else errors.push('unexpected native operation');
      queueMicrotask(() => emit({ id, ok }));
      if (reply) setTimeout(() => emit({ line: reply }), 5);
    },
  };
  let link = new Direct('B', room);
  try {
    await assert.rejects(link.connect({ silent: true }));
    assert.deepEqual(commands.map(c => c.op), ['resume', 'close']);
    granted = true;
    for (const text of [first, second]) {
      link = new Direct('B', room);
      await link.connect({ silent: true });
      await until(() => link.messages.length >= 1);
      const snapshot = await link.snapshot();
      assert.equal(snapshot.inbox, true);
      assert.deepEqual(snapshot.messages.map(m => m.text), [text]);
      await link.close();
      if (text === first) buffer.push(...encode('A', await room.seal('A', second), 93).map(hex));
    }
    assert.equal(commands.filter(c => c.line === 'LORAPULL 00000000\n').length, 2);
    assert.ok(commands.every(c => c.op !== 'open'));
    assert.ok(!JSON.stringify([...stored]).includes(first));
    assert.deepEqual(errors, []);
  } finally {
    await link.close();
    delete globalThis.LoRaDroid;
    delete globalThis.localStorage;
    room.destroy();
  }
});
