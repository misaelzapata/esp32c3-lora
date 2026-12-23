// Two independent Direct instances, real Web Crypto and the C3 serial grammar.
// Time is accelerated. The modem echo is independent of application progress.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn, setTimeout as delay } from 'node:timers/promises';
import { Direct, exchange } from '../direct.js';
import { CryptoBox } from '../room.js';
import { allowed } from '../serial.js';
import { encode, hex } from '../wire.js';

const tx = 'TXFIXEND 32 cycles 532480 for 13312';
const response = data => data ?
  ['LORAREADY','LORADATA '+data,'LORAEND 1 2 2 0'] : ['LORAREADY','LORAEND 0 0 0 0'];

async function until(condition) {
  const end = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > end) assert.fail('Timed out waiting for the two simulated C3s');
    await delay(2);
  }
}

class Radio {
  frames = {A:[],B:[]};
  sent = [];
  errors = [];
  fault = () => null;

  port(side,inbox) {
    const remote = side === 'A' ? 'B' : 'A';
    const queue = this.frames[side];
    const output = [];
    const radio = this;
    let open = false, index = 0;
    return {
      async open() { open = true; },
      async close() { open = false; output.length = 0; },
      async read() {
        await turn();
        if (!open || !output.length) throw new Error('Closed USB');
        return output.shift();
      },
      async write(line) {
        if (!line) return;
        if (!open || output.length || !allowed(line)) {
          radio.errors.push('Concurrent write, disconnected port or unsupported command');
          throw new Error(radio.errors.at(-1));
        }
        if (line === 'LORAINBOX?') output.push(inbox ? 'LORAINBOX 1' : 'ERR command');
        else if (line.startsWith('LORAPULL ')) {
          const cursor = parseInt(line.slice(9),16);
          output.push(queue[cursor] ? 'LORABUF '+(cursor+1).toString(16).padStart(8,'0')+' '+queue[cursor] : 'LORANONE');
        } else if (line.startsWith('LORAECHO ')) {
          const data = queue[index];
          output.push(...response(data));
          if (data) { index++; output.push(tx); }
        } else {
          const word = line.split(' ')[1];
          const packet = {side,word,tag:word[0],index:parseInt(word.slice(4,6),16)};
          radio.sent.push(packet);
          const loss = radio.fault(packet);
          if (loss === 'disconnect') throw Object.assign(new Error('Cable desconectado'),{code:'USB_LOST'});
          if (loss !== 'drop') radio.frames[remote].push(word);
          output.push(tx,...response(loss ? null : word));
        }
      },
    };
  }
}

async function pair(t,{inbox=true, startB=true, enabledA=true, enabledB=true, changeB}={}) {
  const radio = new Radio();
  const key = crypto.getRandomValues(new Uint8Array(32));
  const a = new Direct('A',await CryptoBox.fromBytes(key),radio.port('A',inbox),{sleep:turn});
  let roomB = await CryptoBox.fromBytes(key);
  if (changeB) roomB = changeB(roomB);
  const b = new Direct('B',roomB,radio.port('B',inbox),{sleep:turn, receipts:enabledB});
  t.after(async () => {
    await Promise.all([a.close(),b.close()]);
    assert.deepEqual(radio.errors,[]);
  });
  await a.connect({receipts:enabledA});
  if (startB) await b.connect();
  await until(() => !a.backlog && !b.backlog);
  return {a,b,radio};
}

for (const inbox of [true,false]) {
  test('authenticated 233-byte delivery using '+(inbox ? 'buffered' : 'foreground')+' reception',async t => {
    const {a,b,radio} = await pair(t,{inbox});
    const states = [];
    a.onChange = () => states.push(a.messages[0]?.status);
    const text = '📡'+'a'.repeat(229);
    const outbound = await a.send('A',text);
    assert.match(outbound.receiptId,/^[0-9a-f]{24}$/);
    await until(() => a.messages[0]?.status === 'delivered' && !b.controls.length);
    assert.deepEqual([...new Set(states)],['sending','sent','delivered']);
    assert.equal(a.messages[0].parts,55);
    assert.equal(a.messages[0].progress,55);
    assert.equal(b.messages.length,1);
    assert.equal(b.messages[0].text,text);
    assert.equal(b.messages[0].receiptId,outbound.receiptId);
    assert.equal(radio.sent.filter(frame => frame.side === 'A').length,57);
    assert.equal(radio.sent.filter(frame => frame.side === 'B').length,13);
    assert(radio.sent.filter(frame => frame.side === 'B').every(frame => frame.tag === 'f'));
    assert(!radio.sent.map(frame => frame.word).join('').includes(Buffer.from(text).toString('hex')));
    assert.equal((await a.snapshot()).receiptBusy,false);
  });
}

test('a receipt in progress accepts an immediate reply without concurrent serial writes',async t => {
  const {a,b,radio} = await pair(t);
  let queued, state;
  b.onChange = () => {
    if (!queued && b.messages[0]?.status === 'delivered') {
      state = b.snapshot();
      queued = b.send('B','eco solicitado');
    }
  };
  await a.send('A','consulta');
  await until(() => a.messages.length === 2 && b.messages.length === 2 &&
    [a,b].every(node => node.messages.every(m => m.status === 'delivered')));
  assert((await state).receiptBusy && !(await state).busy);
  assert.equal((await queued).status,'sending');
  assert.deepEqual(a.messages.map(m => m.text),['consulta','eco solicitado']);
  const fromB = radio.sent.filter(f => f.side === 'B');
  assert.deepEqual(fromB.slice(0,13).map(p => p.index),Array.from({length:13},(_,i) => i));
  assert.deepEqual(fromB.slice(13,15).map(p => p.index),[254,255]);
});

test('simultaneous sends with lost data, missed echoes and a missing receipt fragment recover once',async t => {
  const {a,b,radio} = await pair(t);
  const first = new Map([['A:a:3','drop'],['B:b:1','echo'],['B:f:4','drop'],['A:e:7','echo']]);
  radio.fault = ({side,tag,index}) => {
    const key = [side,tag,index].join(':');
    const fault = first.get(key);
    first.delete(key);
    return fault;
  };
  await Promise.all([a.send('A','uno'),b.send('B','dos')]);
  await until(() => [a,b].every(node => node.messages.length === 2 &&
    node.messages.every(m => m.status === 'delivered') && !node.controls.length));
  assert.equal(first.size,0);
  for (const side of [a,b]) {
    assert.deepEqual(side.messages.map(m => m.text).sort(),['dos','uno']);
    assert.equal(side.pending.size,0);
  }
});

test('both inboxes keep the peer transfer during a long simultaneous local send',async t => {
  const {a,b,radio} = await pair(t);
  // Pause only at idle poll boundaries so both serial streams start clean.
  const gate = Promise.withResolvers(), paused = new Set();
  const clock = {A:0,B:0};
  for (const node of [a,b]) {
    node.sleep = () => { paused.add(node); return gate.promise; };
    node.rx.now = node.controlRx.frames.now = node.controlRx.now = () => clock[node.side];
  }
  try {
    await until(() => paused.size === 2);
    const first = 'a'.repeat(233), second = 'b'.repeat(177);
    await Promise.all([a.send('A',first),b.send('B',second)]);
    // Both parties have read the request and the first part of the peer's
    // text. Completing their own sends next delays each inbox read by >10 s.
    for (const [local,remote] of [[a,b],[b,a]]) {
      const task = local.job;
      while (task.index <= task.prefix) {
        assert(await exchange(local.port,task.frames[task.index++]));
        assert(await remote.pull());
      }
      task.message.progress++;
      assert.equal(remote.rx.parts.length,1);
    }
    radio.fault = ({side}) => { clock[side] += 410; };
    a.sleep = b.sleep = turn;
    gate.resolve();
    await until(() => [a,b].every(n => n.messages.length === 2 &&
      n.messages.every(m => m.status === 'delivered') && !n.controls.length));
    assert(clock.A > 10000 && clock.B > 10000);
    assert.deepEqual(a.messages.map(m => m.text),[first,second]);
    assert.deepEqual(b.messages.map(m => m.text),[second,first]);
  } finally { gate.resolve(); }
});

test('offline inbox and reconnect deliver text without retrospective radio traffic',async t => {
  const {a,b,radio} = await pair(t,{startB:false});
  await a.send('A','mientras la app no estaba');
  await until(() => a.messages[0]?.status === 'sent');
  const sent = radio.sent.length;
  const ready = [];
  b.onChange = async () => ready.push((await b.snapshot()).receiptReady);
  await b.connect();
  await until(() => !b.backlog && b.messages.length === 1);
  assert.equal(ready.at(0),false);
  assert.equal(ready.at(-1),true);
  assert.equal(b.messages[0].status,'delivered');
  assert.equal(a.messages[0].status,'sent');
  await b.close();
  assert.equal((await b.snapshot()).receiptReady,false);
  await b.connect();
  await until(() => !b.backlog);
  assert.equal(radio.sent.length,sent);
  assert.equal(b.messages.length,1);
  await a.send('A','ya está abierta');
  await until(() => a.messages[1]?.status === 'delivered');
  assert.equal(a.messages[0].status,'sent');
  await a.close();
  await a.connect({receipts:true});
  await until(() => !a.backlog);
  assert.deepEqual(a.messages.map(m => m.status),['sent','delivered']);
});

test('legacy endpoints exchange the same text without generating receipts',async t => {
  for (const [enabledA,enabledB] of [[false,true],[true,false]]) {
    const {a,b,radio} = await pair(t,{enabledA,enabledB});
    await a.send('A','legacy');
    await until(() => a.messages[0]?.status === 'sent' && b.messages.length === 1);
    assert.equal(a.messages[0].status,'sent');
    assert.equal(b.messages[0].text,'legacy');
    assert.equal(radio.sent.length,a.messages[0].parts + (enabledA ? 2 : 0));
    assert(radio.sent.every(frame => frame.side === 'A'));
    await Promise.all([a.close(),b.close()]);
  }
});

test('a missing opt-in or exhausted receipt retries keep a complete echo at sent',async t => {
  const {a,b,radio} = await pair(t);
  radio.fault = f => f.tag === 'e' && f.index === 254 ? 'drop' : null;
  await a.send('A','sin solicitud');
  await until(() => a.messages[0]?.status === 'sent' && b.messages.length === 1);
  assert.equal(radio.sent.filter(f => f.index === 254).length,2);
  assert.equal(radio.sent.filter(f => f.side === 'B').length,0);
  radio.fault = f => f.side === 'B' && f.index === 2 ? 'drop' : null;
  await a.send('A','recibo perdido');
  await until(() => b.messages.length === 2 && !b.controls.length);
  assert.equal(radio.sent.filter(f => f.side === 'B' && f.index === 2).length,4);
  assert.deepEqual(a.messages.map(m => m.status),['sent','sent']);
  radio.fault = () => null;
  await a.send('A','recibo nuevo');
  await until(() => a.messages[2]?.status === 'delivered');
  assert.deepEqual(a.messages.map(m => m.status),['sent','sent','delivered']);
});

test('an absent peer gets three data attempts before the first successful fragment',async t => {
  const {a,radio} = await pair(t);
  radio.fault = () => 'drop';
  await a.send('A','sin respuesta');
  await until(() => a.messages[0]?.status === 'failed');
  assert.equal(radio.sent.filter(f => f.tag === 'a' && f.index === 0).length,3);
  assert.equal(a.messages[0].progress,0);
});

test('a late authenticated receipt settles the last lost echo without another text',async t => {
  const {a,b,radio} = await pair(t);
  radio.fault = f => f.side === 'A' && f.tag==='a' && f.index === a.messages[0]?.parts - 1 ? 'echo' : null;
  await a.send('A','confirmación');
  await until(() => a.messages[0]?.status === 'delivered');
  assert.equal(a.messages[0].progress,a.messages[0].parts);
  assert.equal(b.messages.length,1);
  assert.equal(a.pending.size,0);
  assert.equal(a.job,null);
  assert.equal(radio.sent.filter(f=>f.tag==='a' && f.index===0).length,1);
});

test('a partial transfer stops after five attempts and a lost USB reports the error',async t => {
  const {a,b,radio} = await pair(t);
  radio.fault = f => f.tag === 'a' && f.index === 1 ? 'drop' : null;
  await a.send('A','pérdida');
  await until(() => a.messages[0]?.status === 'failed');
  assert.equal(radio.sent.filter(f => f.tag === 'a' && f.index === 1).length,5);
  assert.equal(b.messages.length,0);
  radio.fault = () => 'disconnect';
  let disconnected = 0;
  a.onChange = () => { if (!a.connected) disconnected++; };
  await a.send('A','desconexión');
  await a.run;
  assert.equal(disconnected,1);
  const state = await a.snapshot();
  assert.equal(state.busy,false);
  assert.equal(state.receiptBusy,false);
  assert.equal(state.messages[1].status,'failed');
  assert.deepEqual(state.error,{code:'USB_LOST',message:'Cable desconectado'});
});

test('closing during asynchronous receipt preparation never transmits after USB close',async t => {
  const signing = Promise.withResolvers(), resume = Promise.withResolvers();
  const {a,b,radio} = await pair(t,{changeB:room => ({
    fingerprint:room.fingerprint,
    open:(...args) => room.open(...args),
    async seal(...args) {
      signing.resolve();
      await resume.promise;
      return room.seal(...args);
    },
  })});
  await a.send('A','solo una vez');
  await signing.promise;
  const closing = b.close();
  resume.resolve();
  await closing;
  assert(!b.connected && !b.controls.length);
  assert.equal(radio.sent.filter(f => f.side === 'B').length,0);
  await until(() => a.messages[0].status === 'sent');
});

const timeout = () => Object.assign(new Error('Se agotó el tiempo de espera.'),{code:'timeout'});
const identity = 'LORA 1 SF6 812500 2441400 8';
const item = (i,frame='aa00000000000000') => 'LORABUF '+i.toString(16).padStart(8,'0')+' '+frame;

function scripted(room,lines,writeErrors=[]) {
  const writes = [];
  const port = {
    async write(line) {
      writes.push(line);
      const error = writeErrors.shift();
      if (error) throw error;
    },
    async read() {
      if (!lines.length) throw new Error('Unexpected read');
      const value = lines.shift();
      if (value instanceof Error) throw value;
      return value;
    },
    async close() {},
  };
  const node = new Direct('B',room,port,{receipts:true,sleep:turn});
  node.connected = node.inbox = true;
  node.cursor = '00000000';
  return {node,writes};
}

test('pull write timeouts fence a late reply or retry only the same cursor',async () => {
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const stalled = Object.assign(new Error('Escritura pendiente'),{code:'usb_write_timeout'});
  const cmd = 'LORAPULL 00000001';
  for (const [lines,failures,commands] of [
    [['ERR args',item(2)],[],[cmd]],
    [[item(2),identity],[stalled],[cmd,'LORA?']],
    [[identity,item(2)],[stalled],[cmd,'LORA?',cmd]],
    [['ERR args',identity,item(2)],[stalled],[cmd,'LORA?',cmd]],
    [['ERR args',timeout(),item(2),identity],[],[cmd,'LORA?']],
  ]) {
    const {node,writes} = scripted(room,lines,failures);
    node.cursor = '00000001';
    assert(await node.pull());
    assert.deepEqual(writes,commands);
    assert.equal(node.cursor,'00000002');
    assert.equal(node.inboxDropped,0);
    assert.equal(lines.length,0);
    await node.close();
  }
  for (const [lines,failures,code] of [
    [['ERR args','ERR args',item(2)],[],'protocol'],
    [[item(2),item(2),identity],[stalled],'protocol'],
    [[identity,item(3)],[stalled],'protocol'],
    [[identity],[stalled,null,stalled],'usb_write_timeout'],
    [[item(2)],[stalled,stalled],'usb_write_timeout'],
  ]) {
    const {node} = scripted(room,lines,failures);
    node.cursor = '00000001';
    await node.loop();
    assert.equal(node.error?.code,code);
    assert.equal(node.cursor,'00000001');
    assert.equal(node.connected,false);
  }
});

test('only a confirmed truncated inbox or a live gap reports lost frames',async () => {
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const full = Array.from({length:512},(_,i) => item(39+i));
  const resumed = scripted(room,[...full,'LORANONE']).node;
  for (let i=0; i<511; i++) assert(await resumed.pull());
  assert.equal((await resumed.snapshot()).inboxDropped,0);
  assert(await resumed.pull());
  assert.equal((await resumed.snapshot()).inboxDropped,38);
  assert(!await resumed.pull());
  await resumed.close();
  const replay = scripted(room,[...full,item(554),'LORANONE']).node;
  for (let i=0; i<512; i++) assert(await replay.pull());
  assert.equal((await replay.snapshot()).inboxDropped,0);
  assert(await replay.pull());
  assert.equal((await replay.snapshot()).inboxDropped,3);
  await replay.close();
  const partial = scripted(room,[item(580),'LORANONE']).node;
  assert(await partial.pull());
  assert(!await partial.pull());
  assert.equal((await partial.snapshot()).inboxDropped,0);
  await partial.close();
  const rollover = scripted(room,[item(0xffffffff),item(1)]).node;
  assert(await rollover.pull());
  assert(await rollover.pull());
  assert.equal((await rollover.snapshot()).inboxDropped,0);
  await rollover.close();
});

test('an isolated pull timeout recovers a missing or late frame without advancing twice',async () => {
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const frames = encode('A',await room.seal('A','Llegó una sola vez'));
  const lines = frames.flatMap((frame,i) => {
    const line = item(i+1,hex(frame));
    if (i === 0) return [timeout(),identity,line]; // dropped USB reply
    if (i === 2) return [timeout(),line,identity]; // late USB reply
    return [line];
  });
  lines.push(timeout(),'LORANONE',identity);
  const {node,writes} = scripted(room,lines);
  for (let i=0; i<frames.length; i++) {
    assert.equal(await node.pull(),true);
    assert.equal(parseInt(node.cursor,16),i+1);
  }
  assert.equal(await node.pull(),false);
  assert.deepEqual(writes.slice(0,6),['LORAPULL 00000000','LORA?','LORAPULL 00000000',
    'LORAPULL 00000001','LORAPULL 00000002','LORA?']);
  assert.equal(writes.filter(line => line === 'LORA?').length,3);
  assert.equal(writes.length,frames.length+5);
  assert.equal(node.messages.length,1);
  assert.equal(node.messages[0].text,'Llegó una sola vez');
  assert.equal(node.rejected,0);
  assert.equal(node.connected,true);
  assert.equal(node.error,null);
  await node.close();
});

test('ambiguous USB order, repeated timeouts and physical removal end the session without skipping frames',async () => {
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const usb = () => Object.assign(new Error('Cable ausente'),{code:'usb'});
  for (const [lines,code,commands] of [
    [[timeout(),timeout()],'timeout',2],
    [[timeout(),identity,timeout()],'timeout',3],
    [[timeout(),'LORANONE',identity,timeout()],'timeout',3],
    [[timeout(),item(2),item(2),identity],'protocol',2],
    [[timeout(),item(3),identity],'protocol',2],
    [[timeout(),identity,item(3)],'protocol',3],
    [[timeout(),'LORANONE',identity,item(3)],'protocol',3],
    [[timeout(),'LORAREADY'],'protocol',2],
    [[timeout(),item(2),usb()],'usb',2],
    [[usb()],'usb',1],
  ]) {
    const {node,writes} = scripted(room,lines);
    node.cursor = '00000001';
    await node.loop();
    const state = await node.snapshot();
    assert.equal(state.connected,false);
    assert.equal(state.error.code,code);
    assert.equal(node.cursor,'00000001');
    assert.equal(state.messages.length,0);
    assert.equal(writes.length,commands);
    assert(writes.every(line => line === 'LORA?' || line === 'LORAPULL 00000001'));
  }
});

test('a timeout during a write exchange never sends another ping or tries to drain a mailbox',async () => {
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const {node,writes} = scripted(room,[timeout()]);
  await node.send('B','Envío incierto');
  await node.loop();
  assert.equal(writes.length,1);
  assert.match(writes[0],/^LORAPING /);
  const state = await node.snapshot();
  assert.equal(state.error.code,'timeout');
  assert.equal(state.messages[0].status,'failed');
});

function localStore(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const memory = new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key => memory.get(key) ?? null,
    setItem:(key,value) => memory.set(key,value),
    removeItem:key => memory.delete(key),
  }});
  t.after(() => {
    if (original) Object.defineProperty(globalThis,'localStorage',original);
    else delete globalThis.localStorage;
  });
  return memory;
}

test('a new client reopens the powered board without redelivering or answering its history',async t => {
  const memory = localStore(t);
  const {a,b,radio} = await pair(t);
  const message = await a.send('A','historial de prueba');
  await until(() => a.messages[0]?.status === 'delivered' && !b.controls.length);
  await b.close();
  assert.equal(memory.size,1);
  assert.deepEqual(JSON.parse(memory.get(b.cacheKey)),[message.receiptId]);
  const before = radio.sent.length;
  const next = new Direct('B',b.room,radio.port('B',true),{receipts:true,sleep:turn});
  t.after(() => next.close());
  await next.connect();
  await until(() => !next.backlog);
  assert.equal(radio.sent.length,before);
  assert.equal(next.messages.length,0);
  assert.equal(next.controls.length,0);
});

test('unsaved texts survive an abrupt restart, explicit chat clear suppresses replay, room forget removes IDs',async t => {
  const memory = localStore(t);
  const {a,b,radio} = await pair(t,{startB:false});
  const first = await a.send('A','historial anterior');
  await until(() => a.messages[0]?.status === 'sent');
  const old = JSON.stringify([first.receiptId]);
  memory.set(b.cacheKey,old); // v0.3.0 wrote before the chat was saved
  await b.connect({seenReceiptIds:[]});
  await until(() => !b.backlog);
  assert.equal(b.messages[0].receiptId,first.receiptId);
  const second = await a.send('A','pendiente al cerrar');
  await until(() => a.messages[1]?.status === 'delivered' && !b.controls.length);
  assert.deepEqual([...memory],[[b.cacheKey,old]]);
  await b.close();
  const before = radio.sent.length;
  const reopen = async seenReceiptIds => {
    const next = new Direct('B',b.room,radio.port('B',true),{receipts:true,sleep:turn});
    t.after(() => next.close());
    await next.connect({seenReceiptIds});
    await until(() => !next.backlog);
    await next.close();
    assert.equal(before,radio.sent.length);
    return next.messages;
  };
  const recovered = await reopen([first.receiptId]);
  assert.deepEqual(recovered.map(m => m.receiptId),[second.receiptId]);
  assert.deepEqual(await reopen([first.receiptId,second.receiptId]),[]);
  assert(Direct.rememberCleared('B',b.room,b.messages));
  assert(!JSON.stringify([...memory]).includes('pendiente al cerrar'));
  assert.deepEqual(await reopen([]),[]);
  memory.set('unrelated','keep');
  Direct.forgetRoom(b.room);
  assert.deepEqual([...memory],[['unrelated','keep']]);
  assert.deepEqual((await reopen([])).map(m => m.receiptId),[first.receiptId,second.receiptId]);
  // A blocked storage API is reported to the app. Suppression still lasts
  // across a suspend/resume for the remainder of this in-memory room.
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get() { throw new Error('Disabled'); }});
  assert.equal(Direct.rememberCleared('B',b.room,b.messages),false);
  assert.deepEqual(await reopen([]),[]);
  assert.doesNotThrow(() => Direct.forgetRoom(b.room));
});

test('a queued second text receives its own confirmation even while the first receipt is in flight',async t => {
  const {a,b} = await pair(t);
  let second;
  a.onChange = () => {
    if (!second && a.messages[0]?.status === 'sent') second = a.send('A','siguiente');
  };
  const first = await a.send('A','primero');
  await until(() => a.messages.length === 2 && a.messages.every(m => m.status === 'delivered'));
  assert.notEqual(first.receiptId,(await second).receiptId);
  assert.deepEqual(a.messages.map(m => m.receiptId),b.messages.map(m => m.receiptId));
  assert.deepEqual(b.messages.map(m => m.text),['primero','siguiente']);
});

test('interrupted asynchronous text sealing cannot leak a job into a later session',async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const {b,radio} = await pair(t,{changeB:room => ({
    fingerprint:room.fingerprint, open:(...args) => room.open(...args),
    async seal(...args) {
      started.resolve();
      await finish.promise;
      return room.seal(...args);
    },
  })});
  const pending = b.send('B','pendiente');
  await started.promise;
  await b.close();
  await b.connect();
  finish.resolve();
  await assert.rejects(pending);
  await until(() => !b.backlog);
  assert.equal(radio.sent.length,0);
  assert.equal((await b.snapshot()).busy,false);
});

test('real Serial timer and native disconnect feed distinct Direct outcomes',{timeout:8000},async t => {
  // Do not shorten the 2400 ms pull timeout. Only the native USB bridge is fake.
  const commands = [];
  let pulls = 0;
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const node = new Direct('A',room);
  const original = Object.getOwnPropertyDescriptor(globalThis,'LoRaDroid');
  t.after(async () => {
    await node.close();
    if (original) Object.defineProperty(globalThis,'LoRaDroid',original);
    else delete globalThis.LoRaDroid;
  });
  Object.defineProperty(globalThis,'LoRaDroid',{configurable:true,value:{
    postMessage(raw) {
      const {op,id,line} = JSON.parse(raw);
      const emit = globalThis.loraNativeEvent;
      emit({id,ok:true});
      if (op !== 'write') return;
      commands.push(line.trim());
      if (line === 'LORA?\n') emit({line:identity});
      if (line === 'LORAINBOX?\n') emit({line:'LORAINBOX 1'});
      if (line === 'LORAPULL 00000000\n') {
        pulls++;
        if (pulls === 2) emit({line:'LORANONE'});
        if (pulls === 3) setImmediate(() => emit({disconnected:true,code:'usb_detached',error:'Cable ausente'}));
      }
    },
  }});
  const states = [];
  node.onChange = async () => states.push(await node.snapshot());
  await node.connect({receipts:true});
  await node.run;
  assert.deepEqual(commands,['','LORA?','LORAINBOX?','LORAPULL 00000000','LORA?',
    'LORAPULL 00000000','LORAPULL 00000000']);
  assert(states.some(s => s.receiptReady && s.connected && !s.error));
  assert.deepEqual(states.at(-1).error,{code:'usb_detached',message:'Cable ausente'});
  assert.equal(states.at(-1).connected,false);
  assert.equal(node.messages.length,0);
});

test('incoming progress exposes counts only, fades on a stalled transfer and omits the backlog',async () => {
  const room = await CryptoBox.fromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const node = new Direct('B',room,{});
  node.connected = true;
  const frames = encode('A',await room.seal('A','reserved until complete'));
  const states = [];
  node.onChange = async () => states.push(await node.snapshot());
  await node.receive(frames[0]);
  await node.receive(frames[0]);
  await node.receive(frames[1]);
  const partial = await node.snapshot();
  assert.equal(partial.receiving,true);
  assert.equal(partial.incomingProgress,2);
  assert.equal(partial.incomingParts,frames.length);
  assert.deepEqual(partial.messages,[]);
  assert.equal(states.length,2);
  node.incomingUntil = Date.now()-1;
  assert.equal((await node.snapshot()).receiving,false);
  for(const frame of frames.slice(2)) await node.receive(frame);
  const full = await node.snapshot();
  assert.equal(full.receiving,false);
  assert.equal(full.incomingParts,0);
  assert.equal(full.messages[0].text,'reserved until complete');
  node.backlog = 512;
  await node.receive(frames[0]);
  assert.equal((await node.snapshot()).receiving,false);
});
