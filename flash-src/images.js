// ESP-IDF single factory application. No address comes from the browser or a file.
export const FLASH = Object.freeze({
  boot: Object.freeze({name:'bootloader.bin', address:0, capacity:0x8000}),
  table: Object.freeze({name:'partition-table.bin', address:0x8000, capacity:0x1000}),
  app: Object.freeze({name:'esp_sdr.bin', address:0x10000, capacity:0x100000})
})
export const C3_ID = 5
export const SECTOR = 0x1000
export const rounded = n => Math.ceil(n/SECTOR)*SECTOR
export const blank = data => data.every(b => b === 0xff)
export const equal = (a,b) => a.length === b.length && a.every((byte,i) => byte === b[i])
export class InstallError extends Error {}
export const check = (condition,message) => {
  if (!condition) throw new InstallError(message)
}
export const hex = bytes => Array.from(bytes,n => n.toString(16).padStart(2,'0')).join('')
export async function digest(bytes) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
}

function view(bytes) {
  return new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
}

export async function inspectImage(bytes) {
  const invalid = 'La imagen ESP32-C3 está incompleta, alterada o es de otro modelo.'
  check(bytes.length >= 64 && bytes[0] === 0xe9 && bytes[1] > 0 && bytes[1] <= 16,invalid)
  const data = view(bytes)
  check(data.getUint16(12,true) === C3_ID && bytes[23] === 1,invalid)
  let pos = 24, checksum = 0xef
  for (let i = 0; i < bytes[1]; i++) {
    check(pos+8 <= bytes.length,invalid)
    const length = data.getUint32(pos+4,true)
    pos += 8
    check(pos+length <= bytes.length,invalid)
    for (let k=0; k<length; k++) checksum ^= bytes[pos++]
  }
  const hashAt = Math.ceil((pos+1)/16)*16
  check(hashAt+32 <= bytes.length && bytes[hashAt-1] === checksum,invalid)
  check(await digest(bytes.subarray(0,hashAt)) === hex(bytes.subarray(hashAt,hashAt+32)),invalid)
  const minRev = data.getUint16(15,true), maxRev = data.getUint16(17,true)
  check(minRev <= maxRev,invalid)
  return {minRev,maxRev,length:hashAt+32}
}

// ESP-IDF table with a single factory app. Its complete contents, including the
// IDF checksum and padding, are pinned together with the images at build time.
export function validateTable(bytes) {
  const invalid = 'La tabla de particiones no corresponde a la versión de LoRaPhone.'
  check(bytes.length === 0xc00,invalid)
  const data = view(bytes)
  const layout = [
    [1,2,0x9000,0x6000,'nvs'],
    [1,1,0xf000,0x1000,'phy_init'],
    [0,0,FLASH.app.address,FLASH.app.capacity,'factory']
  ]
  layout.forEach(([type,subtype,address,size,label],i) => {
    const pos = 32*i
    const name = new TextDecoder().decode(bytes.subarray(pos+12,pos+28)).split('\0')[0]
    check(data.getUint16(pos,true) === 0x50aa && bytes[pos+2] === type && bytes[pos+3] === subtype &&
      data.getUint32(pos+4,true) === address && data.getUint32(pos+8,true) === size &&
      name === label && data.getUint32(pos+28,true) === 0,invalid)
  })
  check(data.getUint16(96,true) === 0xebeb && blank(bytes.subarray(128)),invalid)
}

export async function verifyFiles(files,manifest) {
  for (const [id,{name,capacity}] of Object.entries(FLASH)) {
    const data = files[id], expected = manifest[id]
    check(data instanceof Uint8Array && !!expected && data.length === expected.bytes &&
      data.length > 0 && rounded(data.length) <= capacity && await digest(data) === expected.sha256,
    'Falló la verificación SHA-256 de '+name+'. Volvé a cargar el instalador.')
  }
  validateTable(files.table)
  for (const id of ['app','boot']) {
    const info = await inspectImage(files[id])
    check(info.length === files[id].length,'Hay datos adicionales en la imagen.')
  }
}

export async function loadFiles(manifest, fetchFile = fetch) {
  const files = {}
  for (const [id,section] of Object.entries(FLASH)) {
    const response = await fetchFile('./firmware/'+section.name,{
      cache:'no-store', mode:'same-origin', redirect:'error', credentials:'omit'
    })
    check(response.ok,'No se pudo descargar '+section.name+'. Revisá la conexión.')
    files[id] = new Uint8Array(await response.arrayBuffer())
  }
  await verifyFiles(files,manifest)
  return files
}
