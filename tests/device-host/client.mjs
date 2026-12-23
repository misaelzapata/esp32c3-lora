// The production Devices client talks to the same C state machines used on
// the C3. TEST commands drive only the host fixture, never a real serial port.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { Devices } from '../../loraphone/device-api.js';
import { decodeAccess } from '../../loraphone/device-crypto.js';
import { allowed } from '../../loraphone/serial.js';

const child = spawn(process.argv[2], [], {stdio:['pipe','pipe','inherit']});
const exit = once(child,'exit');
const input = createInterface({input:child.stdout})[Symbol.asyncIterator]();
async function command(line) {
  child.stdin.write(line+'\n');
  const {done,value} = await input.next();
  assert(!done,'Firmware stopped early');
  return value;
}
async function fixture(line) { assert.equal(await command('TEST '+line),'OK'); }

class Port {
  wire = [];
  async open() {}
  async close() {}
  async configureDevice(line) { this.next = await command(line); }
  async write(line) {
    assert(allowed(line));
    const answer = await command(line);
    if (line.startsWith('NDQ')) {
      this.wire.push(line);
      if (this.dropIndex === this.wire.length) {
        assert(answer.startsWith('NDR '));
        this.next = 'NDTIMEOUT';
        return;
      }
    }
    this.next = answer;
  }
  async read() {
    const value = this.next;
    this.next = undefined;
    assert(value);
    return value;
  }
}

async function client(port=new Port()) {
  const api = new Devices(port);
  await api.init();
  await api.connect();
  return api;
}
async function asGateway(api) {
  await api.close();
  await fixture('BOARD gateway');
  assert.equal(await api.connect(),'gateway');
}
const action = (api,record,op='read') => api.act(record.id,op);
const settings = {board:'output',name:'Patio',kind:1,pin:3,aux:0};

try {
  const port = new Port();
  const owner = await client(port);
  const record = await owner.configure(settings);
  const id = record.id;
  const backup = await owner.recover(id);
  const credential = await decodeAccess(backup);
  await asGateway(owner);
  for (const hops of [0,1,2]) {
    await fixture('HOPS '+hops);
    const {values,hops:actual} = await action(owner,record);
    assert.equal(actual,hops);
    assert.deepEqual(values,[0,0]);
  }
  await fixture('HOPS 0');
  // Drop confirmation of a valid mutation. A routed resend must carry the
  // same sealed request and the firmware must answer with the cached result.
  port.dropIndex = port.wire.length+2;
  assert.deepEqual((await action(owner,record,'on')).values,[1,0]);
  assert.equal(port.wire.at(-2).replace('NDQ 0','NDQ 2'),port.wire.at(-1));
  const viewCode = await owner.grant(id,{slot:1,role:'view',label:'Casa'});
  const controlCode = await owner.grant(id,{slot:4,role:'control',label:'Taller'});
  const view = await decodeAccess(viewCode);
  assert.equal(view.pin,null);
  assert.equal(view.aux,null);
  assert.notEqual(view.root,credential.root);
  assert.equal(await owner.invitation(id,1),viewCode);
  assert.equal(await owner.recover(id),backup);
  const guest = await client();
  const monitor = await guest.importCode(viewCode);
  const operator = await guest.importCode(controlCode);
  assert.deepEqual(monitor.grants,[]);
  assert.deepEqual((await action(guest,monitor)).values,[1,0]);
  await assert.rejects(action(guest,monitor,'off'),/permiso/);
  assert.deepEqual((await action(guest,operator,'off')).values,[0,0]);
  await assert.rejects(guest.grant(operator.id,{slot:3,role:'view'}),/permiso/);
  await assert.rejects(owner.grant(id,{slot:4,role:'view'}),/ocupado/);

  // Backup transfers the owner capability, without copying named guest keys.
  const restored = await client();
  assert.equal((await restored.importCode(backup)).id,id);
  await action(restored,record);
  assert.deepEqual((await restored.list())[0].grants,[
    {slot:1,role:'view',label:''},{slot:4,role:'control',label:''},
  ]);
  await assert.rejects(restored.invitation(id,4),/no está/);
  await fixture('SAVE 0');
  await assert.rejects(restored.revoke(id,4),/guardar/);
  assert.equal((await restored.list())[0].grants.length,2);
  await fixture('SAVE 1');
  await restored.revoke(id,4);
  await fixture('REBOOT');
  await assert.rejects(action(guest,operator),/Sin respuesta/);
  await action(owner,record);
  await assert.rejects(owner.invitation(id,4),/no está/);
  assert.deepEqual((await owner.list())[0].grants,[{slot:1,role:'view',label:'Casa'}]);

  await owner.revoke(id,1);
  const replacement = await owner.grant(id,{slot:1,role:'view'});
  assert.notEqual(replacement,viewCode);
  await assert.rejects(action(guest,monitor),/Sin respuesta/);
  await action(guest,await guest.importCode(replacement));
  for (const line of port.wire) {
    assert.match(line,/^NDQ [02] [0-9a-f]{84}$/);
    assert(!line.includes(credential.root));
    assert(!line.includes(view.root));
  }

  for (const [kind,aux,expected] of [[2,0,[1,0]],[3,0,[2345,0]],[4,4,[23.56,57.25]],
      [5,4,[-6.25,80.25]],[6,4,[1234.17,0]]]) {
    const sensor = await owner.configure({...settings,kind,aux});
    await asGateway(owner);
    assert.deepEqual((await action(owner,sensor)).values,expected);
    await assert.rejects(owner.grant(sensor.id,{slot:2,role:'control'}),/permiso/);
    await fixture('IO 0');
    await assert.rejects(action(owner,sensor),/sin lectura/);
    const code = await owner.grant(sensor.id,{slot:2,role:'view'});
    await owner.revoke(sensor.id,2);
    await fixture('IO 1');
    await assert.rejects(action(guest,await guest.importCode(code)),/Sin respuesta/);
  }
  await Promise.all([owner.close(),guest.close(),restored.close()]);
} finally {
  child.stdin.end();
  const [code] = await exit;
  assert.equal(code,0);
}
