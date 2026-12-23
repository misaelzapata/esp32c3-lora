import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Direct, exchange} from '../direct.js';
import {CryptoBox} from '../room.js';
import {encode, hex} from '../wire.js';
import {allowed} from '../serial.js';

const frame = Uint8Array.of(0xaa,0x12,3,0,0,0,0,0);
const ok = 'TXFIXEND 32 cycles 532480 for 13312';
const fake = lines => ({
  sent: [],
  async read() { if (!lines.length) throw Error('end'); return lines.shift(); },
  async write(line) { this.sent.push(line); },
  async close() {},
});

test('match exact echo with at least two full decodes and require both modem phases', async () => {
  const sent = [ok,'LORAREADY','LORADATA '+hex(frame),'LORAEND 3 2 2 0'];
  const port = fake([...sent]);
  assert.deepEqual(await exchange(port,frame), frame);
  assert.deepEqual(port.sent, ['LORAPING '+hex(frame)+' 0']);
  assert.deepEqual(await exchange(fake([...sent.slice(1),ok])), frame);
  assert.equal(await exchange(fake([...sent.slice(0,3),'LORAEND 3 2 1 0']),frame), null);
  assert.equal(await exchange(fake(sent.map(s=>s.replace('aa12','aa13'))),frame), null);
  assert.equal(await exchange(fake([ok,'LORAREADY','LORAEND 4 0 0 0']),frame), null);
  await assert.rejects(exchange(fake(sent.slice(1)),frame));
  await assert.rejects(exchange(fake(sent.slice(1))));
  await assert.rejects(exchange(fake([ok,'LORAREADY','ERR busy']),frame));
});

test('modem command allowlist cannot send extra lines or arbitrary packets', () => {
  for (const s of ['','LORA?','LORAECHO 1200 0','LORAINBOX?','LORAPULL ffffffff','LORAPING '+hex(frame)+' 0']) {
    assert(allowed(s));
    assert(!allowed(s+'\n'));
    assert(!allowed(s+'\r\nLORA?'));
  }
  for (const s of ['LORAECHO 0 0','LORAECHO 1201 0','LORAECHO 002 0','LORAPULL 1111111','LORAPULL 0000000Z',
    'LORAPING 00000000000000000 0','VERSION?','LORATX 80 0011223344556677 0',null]) assert(!allowed(s));
});

test('reopen a powered receiver, authenticate buffered envelopes, reject duplicates and other rooms', async () => {
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const other = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const text = '✓'+'a'.repeat(230);
  const box = await room.seal('A',text);
  const frames = [...encode('A',box,3),...encode('A',box,7),
    ...encode('A',await other.seal('A','unrelated'),2)];
  const port = fake(frames.map((p,i)=>'LORABUF '+(i+1).toString(16).padStart(8,'0')+' '+hex(p)));
  const link = new Direct('B',room,port);
  link.connected = link.inbox = true;
  link.cursor = '00000000';
  for (const f of frames) await link.pull();
  const view = await link.snapshot();
  assert.equal(view.messages.length,1);
  assert.equal(view.messages[0].text,text);
  assert.equal(view.messages[0].status,'delivered');
  assert.equal(view.messages[0].parts,55);
  assert.equal(view.rejected,1);
  assert.equal(port.sent[0],'LORAPULL 00000000');
  assert.equal(port.sent[5],'LORAPULL 00000005');
  await link.close();
});

test('a lost cable ends a job without silently reporting delivery', async () => {
  const room = await CryptoBox.fromBytes(new Uint8Array(32));
  const port = fake(['ERR busy']);
  const link = new Direct('A',room,port);
  link.connected=true;
  assert.equal((await link.send('A','hola')).status,'sending');
  await assert.rejects(link.send('A','en paralelo'));
  await link.loop();
  const view = await link.snapshot();
  assert.equal(view.connected,false);
  assert.equal(view.busy,false);
  assert.equal(view.messages[0].status,'failed');
});
