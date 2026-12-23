import {FLASH, C3_ID, InstallError, check, digest, inspectImage, verifyFiles, rounded, blank, equal} from './images.js'

const noProgress = () => {}

function compatible(info,revision) {
  check(revision >= info.minRev && revision <= info.maxRev,
    'La revisión de esta C3 no es compatible con el firmware.')
}

// Query the ROM first. The RAM stub can only be uploaded to a verified C3
// with no secure-boot, encryption or secure-download configuration.
export async function connectC3(loader) {
  await loader.detectChip('default_reset',3)
  check(loader.chip?.CHIP_NAME === 'ESP32-C3' && loader.chip.IMAGE_CHIP_ID === C3_ID &&
        loader.chip.BOOTLOADER_FLASH_OFFSET === 0,'Sólo se admite el ESP32-C3.')
  check(!loader.syncStubDetected,'Desconectá y reconectá la placa para iniciar desde la ROM.')
  let security
  try { security = await loader.getSecurityInfo() } catch {
    throw new InstallError('No se pudo verificar la configuración de seguridad de la placa.')
  }
  check(security?.chipId === C3_ID && Number.isInteger(security.flags) && security.flags >= 0 &&
        security.parsedFlags?.SECURE_BOOT_EN === false && security.parsedFlags?.SECURE_DOWNLOAD_ENABLE === false &&
        (security.flags & 5) === 0 && security.flashCryptCnt === 0 && loader.secureDownloadMode === false,
  'Instalación bloqueada. Se detectó Secure Boot, cifrado de flash, descarga protegida o datos incompletos.')
  const major = await loader.chip.getMajorChipVersion(loader)
  const minor = await loader.chip.getMinorChipVersion(loader)
  check(Number.isInteger(major) && major >= 0 && major <= 3 && Number.isInteger(minor) &&
        minor >= 0 && minor <= 15,'La revisión de la placa no se pudo verificar.')
  await loader.runStub()
  check(loader.IS_STUB === true,'No se inició el asistente de Espressif en RAM.')
  const size = await loader.detectFlashSize()
  check(['2MB','4MB','8MB','16MB'].includes(size),'La memoria flash debe ser de 2, 4, 8 o 16 MB.')
  return Object.freeze({revision:major*100+minor,label:'v'+major+'.'+minor,size})
}

// Split long reads to keep esptool-js from growing a single buffer per packet.
// Never read or write the NVS and PHY sectors, even when saving the backup.
async function read(loader,section,length,onProgress = noProgress) {
  const target = FLASH[section]
  check(target && length > 0 && rounded(length) <= target.capacity,'Lectura fuera de la partición.')
  const data = new Uint8Array(rounded(length))
  for (let pos=0;pos<data.length;) {
    const bytes = Math.min(0x20000,data.length-pos)
    const chunk = await loader.readFlash(target.address+pos,bytes,(_,count) => onProgress((pos+count)/data.length))
    check(chunk instanceof Uint8Array && chunk.length === bytes,'Lectura incompleta de la memoria.')
    data.set(chunk,pos)
    pos += chunk.length
    // The stub can finish a READ_FLASH transfer with a trailing digest packet.
    await loader.transport.drainInput(25,125)
  }
  return data.subarray(0,length)
}

async function identifyLayout(loader,files,revision,progress) {
  const table = await read(loader,'table',FLASH.table.capacity)
  const boot = await read(loader,'boot',FLASH.boot.capacity)
  if (blank(table) && blank(boot)) {
    const app = await read(loader,'app',FLASH.app.capacity,p => progress('Revisando la placa vacía',p))
    check(blank(app),'La zona de aplicación contiene datos. La instalación inicial quedó bloqueada.')
    return 'empty'
  }
  check(equal(table.subarray(0,files.table.length),files.table) && blank(table.subarray(files.table.length)),
    'La placa no tiene la tabla de fábrica de 1 MiB compatible. Se conservó su contenido.')
  const info = await inspectImage(boot)
  compatible(info,revision)
  return 'update'
}

async function snapshot(loader,layout,progress) {
  check(layout === 'update','Sólo hay respaldo de la aplicación en placas con tabla de fábrica.')
  const data = await read(loader,'app',FLASH.app.capacity,p => progress('Leyendo tu aplicación',p))
  const sha256 = await digest(data)
  const repeated = await read(loader,'app',FLASH.app.capacity,p => progress('Verificando el respaldo',p))
  check(await digest(repeated) === sha256,'Las dos lecturas no coinciden. No se generó un respaldo.')
  return {data,sha256}
}

// One selected device per session. Re-check the exact layout and release files
// after confirmation. The UI never chooses a file or an arbitrary address.
export class Installer {
  #loader
  #manifest
  #files
  #progress
  #device = null
  #busy = false
  #closed = false

  constructor(loader,manifest,files,progress = noProgress) {
    this.#loader = loader
    this.#manifest = manifest
    this.#files = files
    this.#progress = progress
  }

  async #exclusive(action) {
    check(!this.#closed && !this.#busy,'La sesión está ocupada o cerrada.')
    this.#busy = true
    try { return await action() }
    finally { this.#busy = false }
  }

  inspect() {
    return this.#exclusive(async () => {
      check(!this.#device,'Ya se verificó la placa.')
      await verifyFiles(this.#files,this.#manifest)
      const board = await connectC3(this.#loader)
      for (const id of ['app','boot']) compatible(await inspectImage(this.#files[id]),board.revision)
      this.#progress('Leyendo las particiones')
      const layout = await identifyLayout(this.#loader,this.#files,board.revision,this.#progress)
      this.#device = Object.freeze({...board,layout})
      return this.#device
    })
  }

  backup() {
    return this.#exclusive(() => snapshot(this.#loader,this.#device?.layout,this.#progress))
  }

  install({confirmed,layout} = {}) {
    return this.#exclusive(async () => {
      check(confirmed === true && !!this.#device && this.#device.layout === layout,
        'Confirmá la operación para esta placa antes de escribir.')
      this.#closed = true
      this.#progress('Revisando antes de escribir')
      const files = this.#files
      const loader = this.#loader
      await verifyFiles(files,this.#manifest)
      check(loader.IS_STUB === true && loader.chip.CHIP_NAME === 'ESP32-C3' &&
        await loader.detectFlashSize() === this.#device.size,'La conexión con la C3 cambió.')
      const current = await identifyLayout(loader,files,this.#device.revision,this.#progress)
      check(current === layout,'Cambió la tabla de particiones. Volvé a conectar la placa.')
      // Program the bootloader last. Compressed stub writes erase only the
      // required 4 KiB sectors, including one sector for the partition table.
      const ids = layout === 'empty' ? ['app','table','boot'] : ['app']
      const parts = ids.map(id => ({address:FLASH[id].address,data:files[id]}))
      const total = parts.reduce((sum,part) => sum+part.data.length,0)
      this.#progress('Escribiendo LoRaPhone',0)
      await loader.writeFlash({
        fileArray:parts, eraseAll:false, compress:true, flashMode:'keep', flashFreq:'keep', flashSize:'keep',
        reportProgress:(index,sent,size) => {
          const prior = parts.slice(0,index).reduce((sum,part) => sum+part.data.length,0)
          const done = prior + parts[index].data.length * sent / size
          this.#progress('Escribiendo '+FLASH[ids[index]].name,done/total)
        }
      })
      let verified = 0
      for (const id of ids) {
        const data = await read(loader,id,files[id].length,
          p => this.#progress('Verificando la memoria',(verified+p*files[id].length)/total))
        check(await digest(data) === this.#manifest[id].sha256,
              'La lectura final no coincide con '+FLASH[id].name+'. No se pudo confirmar la instalación.')
        verified += files[id].length
      }
      return ids
    })
  }
}
