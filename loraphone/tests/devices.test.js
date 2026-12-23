import test from 'node:test';
import assert from 'node:assert/strict';
import { allowed, Serial } from '../serial.js';
import { Devices, pins, relayPins, adcPins } from '../device-api.js';
import {
  validLabel, validPins, encodeAccess, decodeAccess, localId, setupProof, sealRequest,
  guestRoot, openResult, randomBytes, hex,
} from '../device-crypto.js';

const endpoint = () => ({name:'Luz del jardín 💡',kind:1,pin:3,aux:1,role:'owner',root:hex(randomBytes(32))});
const invite = () => ({...endpoint(),role:'view',pin:null,aux:null});
const ack = record => setupProof(record).then(proof => 'NDOK output '+proof);
const noop = async () => {};
class Port {
  writes = [];
  responses = [];
  async open() { this.opened = true; }
  async close() { this.opened = false; }
  async write(line) { assert(allowed(line)); this.writes.push(line); }
  async read() {
    if (!this.responses.length) throw Error('Unscripted read');
    return this.responses.shift();
  }
  async configureDevice(line) {
    const root = line.split(' ')[3];
    this.responses.push(await ack({...endpoint(),root}));
  }
}
async function connected(board='gateway') {
  const port = new Port();
  const api = new Devices(port);
  await api.init();
  port.responses.push('ND 1 '+board);
  await api.connect();
  return {api,port};
}

test('only ND? and exact NDQ envelopes enter the normal USB channel',async () => {
  const request = await sealRequest(endpoint());
  const query = 'NDQ 0 '+request.box;
  for (const good of [query,'NDQ 2 '+request.box,'ND?']) assert(allowed(good));
  for (const bad of [query+'\n',query+'\r',query.slice(1),query.slice(0,-1),query+'0',
    'NDQ 1 '+request.box,'NDSET G','NDSET F','NDSET O 010301 '+endpoint().root,'ND? ',null]) {
    assert(!allowed(bad));
  }
  const serial = new Serial();
  await assert.rejects(serial.configureDevice('NDSET F'));
  await assert.rejects(serial.write('NDSET G'));
});

test('device pins match the firmware role allowlists',() => {
  for (let pin=-1; pin<=22; pin++) {
    assert.equal(validPins({kind:1,pin,aux:1}),relayPins.includes(pin));
    assert.equal(validPins({kind:2,pin,aux:0}),pins.includes(pin));
    assert.equal(validPins({kind:3,pin,aux:0}),adcPins.includes(pin));
    assert(!validPins({kind:3,pin,aux:1}));
    for (const kind of [4,5,6]) for (const aux of pins) {
      assert.equal(validPins({kind,pin,aux}),pins.includes(pin) && pin!==aux);
    }
  }
  assert(!validLabel('A\nB'));
  assert(!validLabel('A\u202eB'));
  assert(!validLabel('A'.repeat(37)));
  assert(!validLabel(' name'));
  assert(!validLabel('\ud800'));
});

test('canonical access codes round-trip, omit other people and reject malformed data', async () => {
  const owner = endpoint(), guest = invite();
  for (const record of [owner,guest]) {
    const code = await encodeAccess({...record,grants:[guest]});
    assert.deepEqual(await decodeAccess(' '+code+'\n'),record);
    assert.equal((await localId(record)).length,32);
    for (const invalid of [code.slice(0,-1),code+'0','LPD2.'+code.slice(5),null,' '.repeat(600)]) {
      await assert.rejects(decodeAccess(invalid),/inválido/);
    }
  }
  for (const invalid of [{...guest,pin:3},{...owner,name:''},{...guest,kind:2,role:'control'},
    {...owner,pin:9},{...guest,root:'00'.repeat(32)},{...owner,role:'admin'}]) {
    await assert.rejects(encodeAccess(invalid));
  }
  await assert.rejects(setupProof(guest));
});

test('the client requests fresh challenges and validates grants before sending',async () => {
  const owner = endpoint(), guest = invite(), iv = randomBytes(12);
  const a = await sealRequest(owner,3,1,iv);
  const b = await sealRequest(owner,3,1,iv);
  assert.notEqual(a.box,b.box);
  assert.notEqual(await guestRoot(owner,a),await guestRoot(owner,b));
  for (const params of [[guest,1,0,iv],[owner,1],[owner,3,5,iv],[owner,3,0,iv],[owner,2,1,iv],[owner,0,0,iv],
    [{...owner,kind:2},4,1,iv],[guest,5,1,iv]]) await assert.rejects(sealRequest(...params));
  await assert.rejects(openResult(owner,a,b.box),/verificar/);
});

test('temporary vault exposes summaries only and keeps separate records',async () => {
  const {api} = await connected('unconfigured');
  assert(!api.persistent);
  const owner = await api.configure({board:'output',name:'Cocina',kind:1,pin:3,aux:1});
  assert.equal(owner.name,'Cocina');
  assert.equal(api.board,'output');
  const backup = await api.recover(owner.id);
  const other = await api.importCode(await encodeAccess(invite()));
  assert.deepEqual(await api.importCode(backup),owner);
  assert.deepEqual(await api.list(),[owner,other]);
  assert(!JSON.stringify(await api.list()).includes('root'));
  await assert.rejects(api.recover(other.id));
  await assert.rejects(api.act(owner.id,'read'),/mando/);
  await api.remove(owner.id);
  await assert.rejects(api.recover(owner.id));
  assert.deepEqual(await api.list(),[other]);
  assert.deepEqual(await api.importCode(backup),owner);
});

test('no implicit commands or routing retries after rejected or interrupted operations', async () => {
  const {api,port} = await connected();
  const row = await api.importCode(await encodeAccess(invite()));
  for (const action of ['on','off','toggle']) await assert.rejects(api.act(row.id,action));
  await assert.rejects(api.revoke(row.id,1));
  await assert.rejects(api.grant(row.id,{slot:1,role:'control'}));
  assert.deepEqual(port.writes,['ND?']);
  port.responses.push('NDTIMEOUT','NDTIMEOUT');
  await assert.rejects(api.act(row.id,'read'),/Sin respuesta/);
  assert.equal(port.writes.length,3);
  assert.equal(port.writes[1].replace('NDQ 0','NDQ 2'),port.writes[2]);
  port.responses.push('NDR 1 '+'ff'.repeat(42));
  await assert.rejects(api.act(row.id,'read'),/inválida/);
  assert.equal(port.writes.length,4);
  assert(!api.connected);
  assert(!port.opened);
});

test('disconnect invalidates pending changes and leaves only a new explicit connect', async () => {
  const {api,port} = await connected();
  const row = await api.importCode(await encodeAccess(endpoint()));
  let disconnected = 0;
  api.onDisconnect = () => disconnected++;
  const pending = Promise.withResolvers();
  const sent = Promise.withResolvers();
  port.read = () => { sent.resolve(); return pending.promise; };
  const first = api.act(row.id,'on');
  await sent.promise;
  await assert.rejects(api.act(row.id,'off'),/Esperá/);
  port.onDisconnect();
  await api.close();
  pending.resolve('NDTIMEOUT');
  await assert.rejects(first,/interrumpida/);
  assert.equal(disconnected,1);
  assert.equal(port.writes.length,2);
  assert.equal(api.board,null);
  assert(!api.connected);
});

test('configuration requires the matching confirmation and never forwards setup on native',async () => {
  const {api,port} = await connected();
  const config = {board:'output',kind:1,pin:3,aux:1,name:'Prueba'};
  const before = globalThis.LoRaDroid;
  try {
    globalThis.LoRaDroid = {postMessage:noop};
    await assert.rejects(api.configure(config),/navegador/);
  } finally {
    if (before === undefined) delete globalThis.LoRaDroid; else globalThis.LoRaDroid = before;
  }
  port.configureDevice = noop;
  for (const [reply,err] of [['ERR boot',/BOOT/],['ERR pins',/pines/],['ERR save',/guardado/],
    ['NDOK output '+'00'.repeat(16),/verificar/]]) {
    port.responses.push(reply);
    await assert.rejects(api.configure(config),err);
    assert.deepEqual(await api.list(),[]);
  }
  assert(!api.connected);
});
