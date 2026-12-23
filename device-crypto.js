// LPD1, shared with firmware/src/device_crypto.h. Only platform Web Crypto
// handles secret key operations. Access codes are private bearer credentials.
const utf8 = new TextEncoder();
const decode = new TextDecoder('utf-8', {fatal:true});
const roles = ['', 'view', 'control', 'owner'];
export const pins = Object.freeze([0,1,3,4,5,6,7,10]);
export const adcPins = Object.freeze([0,1,3,4]);
export const relayPins = Object.freeze([0,1,3,4,5]);
export const kinds = Object.freeze(['Relé','Contacto digital','Entrada analógica','SHT31','AHT20','BH1750']
  .map((label,i) => Object.freeze({id:i+1,label})));
export const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2,'0')).join('');
export const randomBytes = n => crypto.getRandomValues(new Uint8Array(n));
const digest = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
const badAccess = () => new Error('Código de acceso inválido o incompleto.');
const invalid = () => new Error('La respuesta del equipo no se pudo verificar.');
const bytesOf = value => Uint8Array.from(value.match(/../g), b => parseInt(b,16));

export function validPins({kind,pin,aux}) {
  if (!pins.includes(pin)) return false;
  if (kind === 1 || kind === 2) return (kind === 2 || relayPins.includes(pin)) && (aux === 0 || aux === 1);
  if (kind === 3) return adcPins.includes(pin) && aux === 0;
  return [4,5,6].includes(kind) && pins.includes(aux) && pin !== aux;
}

export function validLabel(name) {
  return typeof name === 'string' && name.length <= 36 && name === name.trim() &&
    !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(name) &&
    decode.decode(utf8.encode(name)) === name;
}

function validRoot(root) {
  return typeof root === 'string' && /^[a-f0-9]{64}$/.test(root) && /[^0]/.test(root);
}

function checkRecord(record) {
  const {name,kind,pin,aux,role,root} = record;
  if (!name || !validLabel(name) || !kinds.some(k => k.id === kind) || !validRoot(root) ||
      !['view','control','owner'].includes(role) || (kind !== 1 && role === 'control') ||
      (role === 'owner' ? !validPins(record) : (pin !== null || aux !== null))) throw badAccess();
}

export async function localId(record) {
  checkRecord(record);
  return hex((await digest(bytesOf(record.root))).slice(0,16));
}

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');

export async function encodeAccess(record) {
  checkRecord(record);
  const {name,kind,pin,aux,role,root} = record;
  // A backup includes the owner's key, never the local guest history.
  // A guest receives only the key for that slot, with no pin information.
  const bytes = utf8.encode(JSON.stringify([name,kind,pin,aux,role,root]));
  return 'LPD1.' + b64(bytes) + '.' + hex((await digest(bytes)).slice(0,8));
}

export async function decodeAccess(code) {
  if (typeof code !== 'string' || code.length > 512) throw badAccess();
  const clean = code.trim();
  const match = /^LPD1\.([a-zA-Z0-9_-]+)\.([0-9a-f]{16})$/.exec(clean);
  if (!match) throw badAccess();
  try {
    const binary = atob(match[1].replaceAll('-','+').replaceAll('_','/'));
    const fields = JSON.parse(decode.decode(Uint8Array.from(binary, c => c.charCodeAt(0))));
    if (!Array.isArray(fields) || fields.length !== 6) throw badAccess();
    const [name,kind,pin,aux,role,root] = fields;
    const record = {name,kind,pin,aux,role,root};
    // This checksum catches copy errors. Only the endpoint can grant access.
    if (await encodeAccess(record) !== clean) throw badAccess();
    return record;
  } catch { throw badAccess(); }
}

const concat = (...arrays) => {
  const bytes = new Uint8Array(arrays.reduce((length,part) => length + part.length,0));
  let offset = 0;
  for (const part of arrays) {
    bytes.set(part,offset);
    offset += part.length;
  }
  return bytes;
};

async function derive(root, label, ...context) {
  if (!validRoot(root)) throw badAccess();
  const key = await crypto.subtle.importKey('raw',bytesOf(root),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC',key,concat(utf8.encode('LPD1/'+label),...context)));
}

export async function setupProof(record) {
  checkRecord(record);
  if (record.role !== 'owner') throw badAccess();
  return hex((await derive(record.root,'setup',Uint8Array.of(record.kind,record.pin,record.aux))).slice(0,16));
}

export async function guestRoot(owner, request) {
  checkRecord(owner);
  if (owner.role !== 'owner' || ![3,4].includes(request.op) || ![1,2,3,4].includes(request.slot) ||
      request.iv?.length !== 12) throw badAccess();
  return hex(await derive(owner.root,'grant',Uint8Array.of(request.slot,request.op-2),request.iv));
}

function params(iv,replyTo) {
  const header = Uint8Array.of(78,68,1,replyTo ? 1 : 0);
  return {name:'AES-GCM',iv,tagLength:128,additionalData:replyTo ? concat(header,replyTo) : header};
}

async function aes(root, label, usage) {
  const raw = await derive(root,label);
  try { return await crypto.subtle.importKey('raw',raw,'AES-GCM',false,[usage]); }
  finally { raw.fill(0); }
}

export async function sealRequest(record, op=0, slot=0, challenge=null) {
  checkRecord(record);
  if (![0,1,2,3,4,5].includes(op) || (op >= 3 ? ![1,2,3,4].includes(slot) : slot !== 0) ||
      (op === 0 ? challenge !== null : !(challenge instanceof Uint8Array && challenge.length === 12)) ||
      (op >= 3 && record.role !== 'owner') || (op && record.role === 'view') ||
      ([1,2,4].includes(op) && record.kind !== 1)) throw new Error('Este permiso no permite esa operación.');
  const clear = new Uint8Array(14);
  clear.set([op,slot]);
  if (challenge) clear.set(challenge,2);
  const iv = randomBytes(12);
  const key = await aes(record.root,'command','encrypt');
  const sealed = await crypto.subtle.encrypt(params(iv),key,clear);
  return {iv,op,slot,box:hex(concat(iv,new Uint8Array(sealed)))};
}

export async function openResult(record, request, box) {
  if (typeof box !== 'string' || !/^[a-f0-9]{84}$/.test(box)) throw invalid();
  const data = bytesOf(box);
  const challenge = data.slice(0,12);
  let plain;
  try {
    const key = await aes(record.root,'reply','decrypt');
    plain = new Uint8Array(await crypto.subtle.decrypt(params(challenge,request.iv),key,data.subarray(12)));
  } catch { throw invalid(); }
  const [status,kind,mask,level] = plain;
  if (plain.length !== 14 || status > 6 || kind !== record.kind || level !== roles.indexOf(record.role) ||
      (level !== 3 && mask) || plain[12] !== request.op || plain[13] !== request.slot) throw invalid();
  const grants = [];
  for (let i=0; i<4; i++) {
    const bits = (mask >> (i*2)) & 3;
    if (bits === 3 || (bits === 2 && kind !== 1)) throw invalid();
    if (bits) grants.push({slot:i+1,role:roles[bits]});
  }
  const view = new DataView(plain.buffer,plain.byteOffset,plain.byteLength);
  const a = view.getInt32(4), b = view.getInt32(8);
  if (status || request.op >= 3) {
    if (a || b) throw invalid();
  } else if ((kind <= 2 && (a < 0 || a > 1)) || (kind === 3 && (a < 0 || a > 4095)) ||
      (kind === 4 && (a < -4500 || a > 13000)) || (kind === 5 && (a < -5000 || a > 15000)) ||
      (kind === 6 && (a < 0 || a > 5461167)) ||
      ([4,5].includes(kind) ? b < 0 || b > 10000 : b !== 0) ||
      (request.op === 1 && a !== 1) || (request.op === 2 && a !== 0)) throw invalid();
  return {status,challenge,grants,values:kind >= 4 ? [a/100,b/100] : [a,b]};
}
