import test from 'node:test';
import assert from 'node:assert/strict';
import { CryptoBox } from '../room.js';
import { Direct } from '../direct.js';
import { encode, encodeReceipt, hex, receiptMarkers, Receiver, ReceiptReceiver } from '../wire.js';

const fresh = () => CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
const iv = Uint8Array.from({length:12},(_,i) => i);
const join = (rx,frames) => frames.map(frame => rx.add(frame)).filter(Boolean);
const feed = async (node,frames) => {
  for (const frame of frames) await node.receive(frame);
};

test('a corrected copy replaces a corrupted fragment, including CRC, padding and final payload',async () => {
  const room = await fresh();
  for (const [text,encodeBox,receiver] of [
    ['x'.repeat(100),encode,Receiver],['y'.repeat(233),encode,Receiver],
    ['LPR1:'+hex(iv),encodeReceipt,ReceiptReceiver],
  ]) {
    const box = await room.seal('A',text);
    const frames = encodeBox('A',box);
    for (let i=0; i<frames.length; i++) {
      for (const position of [i ? 3 : 5,7]) {
        const bad = frames[i].slice();
        bad[position] ^= 1;
        const before = [...frames.slice(0,i),bad,bad];
        const retry = [frames[i],frames[i]];
        const after = frames.slice(i+1);
        const rx = new receiver('B');
        assert.deepEqual(join(rx,before),[]);
        assert.deepEqual(join(rx,[...retry,...after,frames.at(-1)]),[box]);
        // A malformed initial version is rejected before a transfer exists.
        if (!i && position === 7 && box.length > 255) continue;
        // A fresh copy can also arrive after an unsuccessful CRC check.
        assert.deepEqual(join(rx,[...before,...after]),[]);
        assert.deepEqual(join(rx,retry),[box]);
      }
    }
  }
});

test('v1 opt-in markers copy the full public IV, with independent E/F control frames', async () => {
  const room = await fresh();
  for (const [from,to,tag] of [['A','B','e'],['B','A','f']]) {
    const markers = receiptMarkers(from,iv);
    assert.deepEqual(markers.map(hex),[tag+'100fe0102030405',tag+'106ff0708090a0b']);
    const rx = new ReceiptReceiver(to);
    assert.deepEqual(join(rx,[markers[0],...markers,markers[1]]),[]);
    assert.equal(rx.take(hex(iv)),true);
    assert.equal(rx.take(hex(iv)),false);
    const text = 'LPR1:' + hex(iv);
    const box = await room.seal(from,text);
    const controls = encodeReceipt(from,box,0xfff);
    assert.equal(controls.length,13);
    assert(controls.every((frame,i) => hex(frame).startsWith(tag+'fff') && frame[2] === i));
    assert.deepEqual(join(new Receiver(to),[...markers,...controls]),[]);
    assert.deepEqual(join(new ReceiptReceiver(from),controls),[]);
    assert.deepEqual(join(rx,encode(from,box)),[]);
    const decoded = join(rx,controls.flatMap(frame => [frame,frame]));
    assert.deepEqual(decoded,[box]);
    assert.equal(await room.open(from,decoded[0]),text);
  }
});

test('missing, expired, wrong-side and wrong-version opt-ins do not request a receipt', () => {
  let now = 0;
  const rx = new ReceiptReceiver('B',() => now);
  const [first,second] = receiptMarkers('A',iv);
  const other = receiptMarkers('B',iv);
  const unknown = first.slice();
  unknown[0] = 0xe2;
  for (const frames of [[first],[second],[second,first],other,[unknown,second]]) {
    join(rx,frames);
    assert(!rx.take(hex(iv)));
  }
  rx.add(first);
  now += 10001;
  rx.add(second);
  assert(!rx.take(hex(iv)));
  const corrupt = second.slice();
  corrupt[7] ^= 1;
  join(rx,[first,corrupt,second]);
  assert(rx.take(hex(iv)));
  rx.add(second);
  assert(!rx.take(hex(iv)));
  join(rx,[first,second]);
  assert(!rx.take(hex(iv).slice(0,-1)+'f'));
  assert.throws(() => receiptMarkers('C',iv));
  assert.throws(() => receiptMarkers('A',iv.slice(1)));
  assert.throws(() => encodeReceipt('B',new Uint8Array(256).fill(2)));
  assert.throws(() => encodeReceipt('A',new Uint8Array(42).fill(1)));
});

test('a control needs a matching sent nonce, authenticated direction and exact version', async () => {
  const room = await fresh(), unrelated = await fresh();
  const node = new Direct('A',room,{}, {receipts:true});
  node.connected = true;
  const send = async () => {
    const message = await node.send('A','same text');
    const job = node.job;
    job.message.progress = job.message.parts;
    node.finish(job,true);
    return message.receiptId;
  };
  const one = await send(), two = await send();
  assert.notEqual(one,two);
  const control = async (text,box=room,side='B') => encodeReceipt('B',await box.seal(side,text));
  const valid = 'LPR1:' + two;
  const different = two.slice(0,-1) + (two.endsWith('f') ? '0' : 'f');
  for (const text of ['LPR2:'+two,'LPR1:'+different,'LPR1:'+two.slice(0,-1),valid+' ',' '+valid]) {
    await feed(node,await control(text));
  }
  await feed(node,await control(valid,unrelated));
  await feed(node,await control(valid,room,'A'));
  const snapshot = await node.snapshot();
  assert.deepEqual(snapshot.messages.map(m => m.status),['sent','sent']);
  assert.equal(snapshot.rejected,2);
  await feed(node,encode('B',await room.seal('B',valid)));
  assert.equal(node.messages[1].status,'sent','literal user text cannot be an acknowledgement');
  assert.equal(node.messages.at(-1).text,valid);
  const receipt = await control(valid);
  await feed(node,receipt.slice(0,-1));
  assert.equal(node.messages[1].status,'sent');
  await feed(node,receipt.slice(-1));
  await feed(node,receipt);
  assert.deepEqual(node.messages.map(m => m.status),['sent','delivered','delivered']);
  assert.equal(node.controls.length,0);
  await feed(node,await control('LPR1:'+one));
  assert.equal(node.messages[0].status,'delivered');
  assert.equal(node.pending.size,0);
});

test('unverified, unrequested and repeated data never produce a control loop', async () => {
  const room = await fresh(), wrong = await fresh();
  const node = new Direct('B',room,{}, {receipts:true});
  node.connected = true;
  const make = async (key,text) => {
    const box = await key.seal('A',text);
    return [...receiptMarkers('A',box.slice(1,13)),...encode('A',box)];
  };
  await feed(node,await make(wrong,'wrong room'));
  await feed(node,(await make(room,'legacy')).slice(2));
  const mismatch = await make(room,'mismatched marker');
  mismatch[0][4] ^= 1;
  await feed(node,mismatch);
  assert.equal(node.controls.length,0);
  const frames = await make(room,'requested');
  await feed(node,frames);
  await feed(node,frames);
  assert.equal(node.controls.length,1);
  const state = await node.snapshot();
  assert.deepEqual(state.messages.map(m => m.text),['legacy','mismatched marker','requested']);
  assert.equal(state.receiptBusy,true);
  assert.equal(state.busy,false);
  assert.equal(state.rejected,1);
});
