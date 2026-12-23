/* Same AEAD wire format for a trusted local LAN where SubtleCrypto is unavailable.
 * Only use this fallback with trusted clients, networks and application code. */
import {gcm} from '@noble/ciphers/aes.js';
import {sha256} from '@noble/hashes/sha2.js';

function cipher(key, nonce, aad) {
  if (!(key instanceof Uint8Array) || key.length !== 32 ||
      !(nonce instanceof Uint8Array) || nonce.length !== 12 ||
      !(aad instanceof Uint8Array) || aad.length !== 3) throw new TypeError('Invalid parameters');
  return gcm(key, nonce, aad);
}
export async function seal(key, nonce, aad, bytes) {
  return cipher(key, nonce, aad).encrypt(bytes);
}
export async function open(key, nonce, aad, bytes) {
  return cipher(key, nonce, aad).decrypt(bytes);
}
export async function digest(bytes) {
  return sha256(bytes);
}
