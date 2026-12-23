import {ESPLoader, Transport} from 'esptool-js'
import {SerialPort as CdcPort} from 'web-serial-polyfill'
import {check} from './images.js'
import {mount} from './ui.js'

const usbVendorId = 0x303a, usbProductId = 0x1001
const support = {
  secure: window.isSecureContext && !!crypto.subtle,
  serial: !!navigator.serial?.requestPort,
  usb: !!navigator.usb?.requestDevice
}

async function select(mode) {
  // Keep both permission prompts in a user gesture. The USB ID is only a filter.
  // The loader separately requires a C3 ROM and supported flash layout.
  const port = mode === 'serial'
    ? await navigator.serial.requestPort({filters:[{usbVendorId,usbProductId}]})
    : new CdcPort(await navigator.usb.requestDevice({filters:[{vendorId:usbVendorId,productId:usbProductId}]}))
  const info = port.getInfo()
  check(info.usbVendorId === usbVendorId && info.usbProductId === usbProductId,
    'Se requiere una C3 con USB nativo de Espressif.')
  const transport = new Transport(port,false)
  const terminal = {clean(){},write(){},writeLine(){}}
  return new ESPLoader({
    transport, baudrate:115200, romBaudrate:115200, terminal, debugLogging:false,
    serialOptions:{bufferSize:mode === 'serial' ? 65536 : 256, dataBits:8, stopBits:1, parity:'none', flowControl:'none'}
  })
}

mount({support,select,manifest:__FIRMWARE__})
