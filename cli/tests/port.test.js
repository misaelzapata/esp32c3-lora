import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialPortMock } from 'serialport';
import { listC3, NodePort, PortError } from '../port.js';

const path = '/dev/cu.simulated';
const capability = 'LORA 1 SF6 812500 2441400 8\n';

function setup(respond) {
  SerialPortMock.binding.reset();
  SerialPortMock.binding.createPort(path, { vendorId: '303A', productId: '1001', maxReadSize: 2 });
  const writes = [];
  class Driver extends SerialPortMock {
    write(data, done) {
      return super.write(data, error => {
        if (!error) {
          writes.push(data);
          const output = respond(data, writes);
          if (output) this.port.emitData(output);
        }
        done(error);
      });
    }
  }
  return { writes, port: new NodePort(path, { Driver, settleMs: 0, queryMs: 40 }) };
}

test('discovery lists only unambiguous C3 IDs and never opens a device', async () => {
  const info = { path, vendorId: '303a', productId: '1001' };
  const devices = [info, { ...info, path: 'COM12', vendorId: '0x303A' },
    { ...info, path: '/dev/ttyACM0' }, { ...info, path: 'missing', productId: undefined },
    { ...info, path: 'other', vendorId: '1234' }, { ...info, path: 'wrong', productId: '1002' },
    { ...info, path: 'duplicate' }, { ...info, path: 'duplicate' }, { ...info, path: 'bad\x1b' }];
  let opened = 0;
  class Driver {
    static async list() { return devices; }
    constructor() { ++opened; }
  }
  assert.deepEqual(await listC3(Driver), [path, '/dev/ttyACM0', 'COM12']);
  for (const bad of ['', undefined, 'other', 'wrong', 'duplicate', 'missing', '/dev/random']) {
    await assert.rejects(new NodePort(bad, { Driver }).open(), PortError);
  }
  assert.equal(opened, 0);
});

test('explicit serial lock and fragmented handshake tolerate reset noise and one retry', async t => {
  const { port, writes } = setup((line, history) =>
    line === 'LORA?\n' && history.length === 3 ? 'boot\r\n' + capability : null);
  t.after(() => port.close());
  await port.open();
  assert.equal(port.device.settings.path, path);
  assert.equal(port.device.settings.lock, true);
  assert.equal(port.device.settings.baudRate, 115200);
  assert.equal(port.device.settings.hupcl, false);
  assert.deepEqual(writes, ['\n', 'LORA?\n', 'LORA?\n']);
  await assert.rejects(port.open(), PortError);
  await port.close();
  await port.close();
  assert.equal(port.device, null);
});

test('wrong firmware or missing capability closes the selected port', async () => {
  for (const reply of ['LORA 2 SF6 812500 2441400 8\n', null, 'ERR busy\n']) {
    const { port, writes } = setup(line => line === 'LORA?\n' && reply);
    await assert.rejects(port.open(), PortError);
    assert.equal(port.device, null);
    assert.deepEqual(writes, ['\n', ...Array(reply === 'ERR busy\n' ? 1 : 3).fill('LORA?\n')]);
  }
});

test('only the shared Direct command set reaches the serial driver', async t => {
  const { port, writes } = setup(line => line === 'LORA?\n' && capability);
  t.after(() => port.close());
  await port.open();
  for (const bad of ['RESET', 'LORA?\nLORA?', 'LORAPULL 0000000F', 'LORAECHO 1201 0', 'LORATX 1 0123456789abcdef 0']) {
    await assert.rejects(port.write(bad), PortError);
  }
  assert.deepEqual(writes, ['\n', 'LORA?\n']);
  const allowed = ['LORAINBOX?', 'LORAPULL 0000abcd', 'LORAPING 0123456789abcdef 0', 'LORAECHO 400 0', ''];
  for (const line of allowed) await port.write(line);
  assert.deepEqual(writes.slice(2), allowed.map(line => line + '\n'));
});

test('bad lines are discarded and a slow reader only retains the last 32 complete lines', async t => {
  const { port } = setup(line => line === 'LORA?\n' && capability);
  t.after(() => port.close());
  await port.open();
  port.bytes(Buffer.from('a'.repeat(200) + 'LORA?\nwrong\rline\n\x00\n\x1b[0m\n\nvalid\r\n'));
  assert.equal(await port.read(100), 'valid');
  await assert.rejects(port.read(5), PortError);
  port.bytes(Buffer.from(Array.from({ length: 40 }, (_, i) => i + '\n').join('')));
  for (let i = 8; i < 40; ++i) assert.equal(await port.read(100), String(i));
  await assert.rejects(port.read(5), PortError);
});

test('disconnect, error or local close releases an outstanding read without logging raw errors', async () => {
  for (const event of ['close', 'error', 'local']) {
    const { port } = setup(line => line === 'LORA?\n' && capability);
    await port.open();
    const read = port.read(1000);
    await assert.rejects(port.read(10), PortError);
    const rejected = assert.rejects(read, error => error instanceof PortError && !error.message.includes('private'));
    if (event === 'local') await port.close();
    else port.device.emit(event, new Error('private'));
    await rejected;
    await assert.rejects(port.write('LORA?'), PortError);
    await port.close();
  }
});
