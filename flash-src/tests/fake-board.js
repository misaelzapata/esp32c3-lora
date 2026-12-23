// In-memory stand-in for the public ESPLoader methods used by Installer.
export const chip = {
  CHIP_NAME:'ESP32-C3', IMAGE_CHIP_ID:5, BOOTLOADER_FLASH_OFFSET:0,
  getMajorChipVersion:async () => 0, getMinorChipVersion:async () => 4
}
export const security = {
  chipId:5,flags:0,flashCryptCnt:0,
  parsedFlags:{SECURE_BOOT_EN:false,SECURE_DOWNLOAD_ENABLE:false}
}
export function fakeBoard(files,{empty=false} = {}) {
  const bytes = new Uint8Array(2*1024*1024).fill(255)
  // Two sentinels cover NVS and PHY. They must never be touched.
  bytes.fill(0x1c,0x9000,0xf000)
  bytes.fill(0x7e,0xf000,0x10000)
  if (!empty) {
    bytes.set(files.boot,0)
    bytes.set(files.table,0x8000)
    bytes.fill(0x6d,0x10000,0x110000)
  }
  const reads = [], writes = []
  return {
    bytes,reads,writes,chip:{...chip},secureDownloadMode:false,IS_STUB:false,syncStubDetected:false,
    transport:{async drainInput(){},async disconnect(){}},
    async detectChip(){},
    async getSecurityInfo(){ return structuredClone(security) },
    async runStub(){ this.IS_STUB=true },
    async detectFlashSize(){ return '4MB' },
    async after(){},
    async readFlash(address,length,progress) {
      reads.push([address,length])
      if (address < 0x10000 && address+length > 0x9000) throw new Error('Unexpected NVS/PHY read')
      progress?.(null,length,length)
      return bytes.slice(address,address+length)
    },
    async writeFlash(options) {
      writes.push(options)
      for (const [index,{address,data}] of options.fileArray.entries()) {
        const end = address+Math.ceil(data.length/4096)*4096
        if (address < 0x10000 && end > 0x9000) throw new Error('Unexpected NVS/PHY erase')
        bytes.fill(255,address,end)
        bytes.set(data,address)
        options.reportProgress(index,data.length,data.length)
      }
    }
  }
}
