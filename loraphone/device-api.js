// LoRaPhone devices. USB setup and the radio protocol share the same serial
// connection. Radio requests contain no plaintext name, GPIO or key.
import { Serial } from './serial.js';
import {
  encodeAccess, decodeAccess, hex, randomBytes, localId, validLabel,
  setupProof, guestRoot, sealRequest, openResult,
} from './device-crypto.js';
export { kinds, pins, adcPins, relayPins } from './device-crypto.js';

const utf8 = new TextEncoder();
const statusErrors = [
  '', 'Tu permiso no permite esta operación.',
  'La confirmación venció. Consultá el equipo antes de volver a intentarlo.',
  'La C3 respondió sin lectura. Revisá el sensor, los puertos y el cableado.',
  'Ese acceso ya está ocupado. Actualizá los permisos y elegí otro.',
  'La C3 no pudo guardar el cambio. Revisá los permisos del equipo.',
  'La C3 rechazó la operación.',
];
const denied = () => new Error(statusErrors[1]);
const interrupted = () => new Error('Conexión interrumpida. Volvé a conectar la C3.');
const missing = () => new Error('Este equipo ya no está en tu lista.');
const slotValid = n => Number.isInteger(n) && n >= 1 && n <= 4;
const isNative = () => Boolean(globalThis.LoRaDroid?.postMessage ||
  globalThis.webkit?.messageHandlers?.LoRaNative?.postMessage);

function summary({id,name,kind,pin,aux,role,grants}) {
  return {id,name,kind,pin,aux,role,grants:grants.map(({slot,role,label}) => ({slot,role,label}))};
}

// Commit the key atomically. Two first visits in different tabs must use one
// key. A key is never exported or replaced to work around a read failure.
function openDB() {
  return new Promise((resolve,reject) => {
    const req = indexedDB.open('loraphone-devices',1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('keys');
      req.result.createObjectStore('devices',{keyPath:'id'});
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(new Error('No se pudo abrir la lista local.'));
  });
}

function transact(db,store,mode,operation) {
  return new Promise((resolve,reject) => {
    const tx = db.transaction(store,mode);
    tx.onabort = () => reject(tx.error || new Error('No se guardó el cambio local.'));
    const req = operation(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
  });
}

class Vault {
  #db;
  #key;
  #items = new Map();
  get persistent() { return Boolean(this.#db); }

  async init() {
    if (!globalThis.crypto?.subtle) throw new Error('Abrí LoRaPhone por HTTPS o en la app para usar el cifrado.');
    if (!globalThis.indexedDB) return;
    let db;
    try {
      db = await openDB();
      const candidate = await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
      const key = await transact(db,'keys','readwrite',store => {
        const req = store.get('local');
        req.onsuccess = () => { if (!req.result) store.add(candidate,'local'); };
        return req;
      });
      this.#key = key || candidate;
      if (this.#key.extractable !== false || this.#key.algorithm?.name !== 'AES-GCM') throw new Error();
      this.#db = db;
      db.onversionchange = () => this.#temporary();
    } catch {
      db?.close();
      this.#temporary();
    }
    await this.refresh();
  }

  #temporary() {
    this.#db?.close();
    this.#db = this.#key = null;
  }

  async refresh() {
    if (!this.#db) return;
    const items = new Map();
    let rows;
    try {
      rows = await transact(this.#db,'devices','readonly',store => store.getAll());
    } catch {
      this.#temporary();
      return;
    }
    for (const {id,iv,box} of rows) {
      try {
        const params = {name:'AES-GCM',iv,additionalData:utf8.encode(id)};
        const clear = await crypto.subtle.decrypt(params,this.#key,box);
        const record = JSON.parse(new TextDecoder().decode(clear));
        if (id !== record.id || id !== await localId(record) || !Array.isArray(record.grants)) throw new Error();
        items.set(id,record);
      } catch {
        throw new Error('No se pudo verificar la lista privada. Conservá los respaldos de tus equipos.');
      }
    }
    this.#items = items;
  }

  list() { return [...this.#items.values()].map(summary); }
  get(id) { return this.#items.get(id); }

  async save(record) {
    const id = record.id;
    if (this.#db) {
      try {
        const iv = randomBytes(12);
        const params = {name:'AES-GCM',iv,additionalData:utf8.encode(id)};
        const box = await crypto.subtle.encrypt(params,this.#key,utf8.encode(JSON.stringify(record)));
        await transact(this.#db,'devices','readwrite',store => store.put({id,iv,box}));
      } catch {
        // Keep the newly commissioned device recoverable even on quota errors.
        this.#temporary();
      }
    }
    this.#items.set(id,record);
  }

  async remove(id) {
    if (this.#db) await transact(this.#db,'devices','readwrite',store => store.delete(id));
    this.#items.delete(id);
  }
}

export class Devices {
  #vault = new Vault();
  #port;
  #generation = 0;
  #ready = false;
  #busy = false;
  #closing;
  connected = false;
  board = null;
  onProgress = () => {};
  onDisconnect = () => {};

  constructor(port = new Serial()) {
    this.#port = port;
    port.onDisconnect = () => {
      const lost = this.connected;
      void this.close().catch(() => {});
      if (lost) this.onDisconnect();
    };
  }

  get native() { return isNative(); }
  get supported() { return Serial.supported(); }
  get persistent() { return this.#vault.persistent; }

  async init() {
    if (!this.#ready) await this.#vault.init();
    this.#ready = true;
  }

  async list() {
    if (!this.#ready) throw new Error('Abrí tu lista local.');
    if (!this.#busy) await this.#vault.refresh();
    return this.#vault.list();
  }

  async #run(action) {
    if (!this.#ready || this.#busy || this.#closing) throw new Error('Esperá a que termine la operación actual.');
    this.#busy = true;
    const generation = this.#generation;
    const check = () => {
      if (generation !== this.#generation || globalThis.document?.hidden) throw interrupted();
    };
    try {
      check();
      return await action(check);
    } finally { this.#busy = false; }
  }

  async connect() {
    return this.#run(async check => {
      if (this.connected) return this.board;
      try {
        // Start requestPort before yielding the browser's user activation.
        await this.#port.open();
        check();
        await this.#port.write('ND?');
        const line = await this.#port.read(1800).catch(() => '');
        check();
        const match = /^ND 1 (gateway|forwarder|output|unconfigured)$/.exec(line);
        if (!match) throw new Error('Actualizá el firmware de LoRaPhone en la C3 y, si usás iPhone, el adaptador S3.');
        this.board = match[1];
        this.connected = true;
        return this.board;
      } catch (err) {
        await this.close().catch(() => {});
        throw err;
      }
    });
  }

  async close() {
    this.#generation++;
    this.connected = false;
    this.board = null;
    if (this.#closing) return this.#closing;
    this.#closing = Promise.resolve().then(() => this.#port.close());
    try { await this.#closing; }
    finally { this.#closing = null; }
  }

  async configure({board,name,kind,pin,aux}) {
    return this.#run(async check => {
      if (!this.connected || this.native || !['gateway','forwarder','output'].includes(board)) {
        throw new Error('Configurá la placa desde el navegador con el cable USB.');
      }
      let record, line, expected = 'NDOK ' + board;
      if (board === 'output') {
        record = {name,kind,pin,aux,role:'owner',root:hex(randomBytes(32)),grants:[]};
        record.id = await localId(record);
        expected += ' ' + await setupProof(record);
        line = 'NDSET O ' + hex(Uint8Array.of(kind,pin,aux)) + ' ' + record.root;
      } else line = board === 'gateway' ? 'NDSET G' : 'NDSET F';
      check();
      let result;
      try {
        await this.#port.configureDevice(line);
        result = await this.#port.read(4300);
      } catch {
        await this.close().catch(() => {});
        throw new Error('Sin confirmación del guardado. Reconectá la C3 y volvé a configurarla.');
      }
      if (result === 'ERR boot') throw new Error('Soltá BOOT y volvé a mantenerlo presionado al guardar.');
      if (result === 'ERR pins') throw new Error('No se pudieron preparar los pines. Revisá la configuración y el cableado.');
      if (result === 'ERR save') throw new Error('La C3 no pudo verificar el guardado. Reconectala y revisá su función.');
      if (result !== expected) {
        await this.close().catch(() => {});
        throw new Error('No se pudo verificar el guardado. Volvé a configurar la placa por USB.');
      }
      // Even if the page closes after the C3 replied, retain the confirmed key.
      if (record) await this.#vault.save(record);
      check();
      this.board = board;
      return record ? summary(record) : null;
    });
  }

  #record(id, owner=false) {
    const record = this.#vault.get(id);
    if (!record) throw missing();
    if (owner && record.role !== 'owner') throw denied();
    return record;
  }

  async recover(id) { return encodeAccess(this.#record(id,true)); }

  async importCode(code) {
    return this.#run(async () => {
      const record = await decodeAccess(code);
      record.id = await localId(record);
      await this.#vault.refresh();
      const existing = this.#vault.get(record.id);
      if (existing) return summary(existing);
      record.grants = [];
      await this.#vault.save(record);
      return summary(record);
    });
  }

  async remove(id) {
    return this.#run(async () => {
      this.#record(id);
      await this.#vault.remove(id);
    });
  }

  async invitation(id,slot) {
    const owner = this.#record(id,true);
    const grant = owner.grants.find(g => g.slot === slot);
    if (!grant?.root) throw new Error('Este código no está guardado acá. Para reemplazarlo, revocá el acceso y creá otro.');
    return encodeAccess({name:owner.name,kind:owner.kind,pin:null,aux:null,role:grant.role,root:grant.root});
  }


  async #send(record,request,check) {
    for (const limit of [0,2]) {
      check();
      this.onProgress(limit ? 'Sin respuesta directa. Probando por repetidores…' :
        request.op ? 'Esperando confirmación del equipo…' : 'Consultando por radio…');
      let line;
      try {
        // Retransmit the exact same authenticated request. The endpoint caches
        // the reply, so a missing acknowledgement cannot toggle a relay twice.
        await this.#port.write('NDQ ' + limit + ' ' + request.box);
        line = await this.#port.read(limit ? 25000 : 9000);
      } catch {
        await this.close().catch(() => {});
        throw interrupted();
      }
      check();
      if (line === 'NDTIMEOUT') continue;
      const match = /^NDR ([012]) ([0-9a-f]{84})$/.exec(line);
      if (!match || Number(match[1]) > limit) {
        await this.close().catch(() => {});
        throw new Error('Respuesta de mando inválida. Revisá el firmware de la C3.');
      }
      const result = await openResult(record,request,match[2]);
      return {...result,hops:Number(match[1])};
    }
    throw new Error('Sin respuesta del equipo. Revisá la alimentación, el alcance y tu acceso.');
  }

  async #sync(record,reply,issued) {
    if (record.role !== 'owner') return;
    const grants = reply.grants.map(grant => {
      const previous = record.grants.find(g => grant.slot === g.slot && grant.role === g.role);
      if (issued && issued.slot === grant.slot && issued.role === grant.role) return issued;
      return previous || {...grant,label:''};
    });
    if (JSON.stringify(grants) === JSON.stringify(record.grants)) return;
    record.grants = grants;
    await this.#vault.save(record);
  }

  async #exchange(id,op,slot=0,label='') {
    return this.#run(async check => {
      if (!this.connected || this.board !== 'gateway') throw new Error('Primero conectá una C3 de mando.');
      await this.#vault.refresh();
      const record = this.#record(id,op >= 3);
      if (op && record.role === 'view' || [1,2,4].includes(op) && record.kind !== 1) throw denied();
      const started = performance.now();
      // A fresh, per-credential challenge is mandatory for every change.
      let reply = await this.#send(record,await sealRequest(record),check);
      await this.#sync(record,reply);
      if (reply.status && !(op >= 3 && reply.status === 3)) throw new Error(statusErrors[reply.status]);
      if (op) {
        if (op >= 3) {
          const occupied = record.grants.some(entry => entry.slot === slot);
          if (op !== 5 && occupied) throw new Error(statusErrors[4]);
          if (op === 5 && !occupied) return;
        }
        const request = await sealRequest(record,op,slot,reply.challenge);
        reply = await this.#send(record,request,check);
        const role = op === 3 ? 'view' : 'control';
        const issued = !reply.status && (op === 3 || op === 4) ?
          {slot,role,label,root:await guestRoot(record,request)} : null;
        await this.#sync(record,reply,issued);
        if (reply.status) throw new Error(statusErrors[reply.status]);
        if (op >= 3) {
          const grant = reply.grants.find(g => g.slot === slot);
          if (issued ? grant?.role !== role : grant) throw new Error('No se pudo confirmar el cambio de permisos.');
          if (issued) return this.invitation(id,slot);
          return;
        }
      }
      return {values:reply.values,hops:reply.hops,elapsedMs:Math.round(performance.now()-started),at:Date.now()};
    });
  }

  async act(id,action) {
    const op = ['read','on','off'].indexOf(action);
    if (op < 0) throw denied();
    return this.#exchange(id,op);
  }

  async grant(id,{slot,role,label=''}) {
    if (!slotValid(slot) || !['view','control'].includes(role) || !validLabel(label)) throw denied();
    return this.#exchange(id,role === 'view' ? 3 : 4,slot,label);
  }

  async revoke(id,slot) {
    if (!slotValid(slot)) throw denied();
    return this.#exchange(id,5,slot);
  }
}
