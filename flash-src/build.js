import {readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {FLASH, digest, equal, verifyFiles} from './images.js'

const src = new URL('./',import.meta.url)
const out = new URL('../loraphone/',src)
const idf = new URL('../build/esp-sdr/build/',src)
const bins = {boot:'bootloader/bootloader.bin',table:'partition_table/partition-table.bin',app:'esp_sdr.bin'}
const args = JSON.parse(await readFile(new URL('flasher_args.json',idf),'utf8'))
if (args.extra_esptool_args?.chip !== 'esp32c3' || Object.keys(args.flash_files).length !== 3) {
  throw new Error('Expected a standard ESP32-C3 build with three flash files')
}
const files = {}, manifest = {}
for (const [id,part] of Object.entries(FLASH)) {
  if (args.flash_files['0x'+part.address.toString(16)] !== bins[id]) throw new Error('Unexpected layout for '+id)
  const image = await readFile(new URL(bins[id],idf))
  const shipped = await readFile(new URL('firmware/'+part.name,out))
  if (!equal(image,shipped)) throw new Error('Firmware differs from build output: '+part.name)
  files[id] = image
  manifest[id] = {bytes:image.length,sha256:await digest(image)}
  console.log(manifest[id].sha256,part.name)
}
await verifyFiles(files,manifest)
// This installer deliberately packages only the standalone LoRaPhone build with private devices.
const marker = 'ESP-SDR-VERSION:'
const offset = files.app.indexOf(marker)
if (offset < 0 || !files.app.includes('LORA 1 SF6 812500 2441400 8') ||
    !files.app.includes('LORAINBOX 1') || !files.app.includes('NDOK output ') ||
    !files.app.includes('NDOK forwarder') || !files.app.includes('NDTIMEOUT') ||
    !files.app.includes('LORATX ') || !files.app.includes('LORARX ') || files.app.includes('ELRS')) {
  throw new Error('Expected the standalone LoRaPhone app')
}
const version = JSON.parse(files.app.toString('utf8',offset+marker.length,files.app.indexOf(0,offset)))
if (version.profile !== 'esp32c3' || !Number.isFinite(Date.parse(version.build_timestamp))) {
  throw new Error('Missing ESP32-C3 version metadata')
}
manifest.date = version.build_timestamp

const notices = [
  ['Espressif esptool-js','esptool-js/LICENSE'],
  ['Google web-serial-polyfill, Copyright 2019 Google LLC','web-serial-polyfill/LICENSE'],
  ['pako','pako/LICENSE'],['atob-lite','atob-lite/LICENSE.md']
]
const licenses = await Promise.all(notices.map(async ([label,path]) =>
  label+'\n'+(await readFile(new URL('node_modules/'+path,src),'utf8')).trim()
))
const result = await build({
  absWorkingDir:fileURLToPath(src), entryPoints:['browser.js'], format:'iife', platform:'browser',
  bundle:true, minify:true, target:'es2020', write:false, legalComments:'inline',
  banner:{js:'/*! LoRaPhone · Bundled dependencies and their licenses\n'+licenses.join('\n\n')+'\n*/'},
  define:{__FIRMWARE__:JSON.stringify(manifest)},
  plugins:[{
    name:'only-c3-stub',
    setup(builder) {
      builder.onResolve({filter:/\/stub_flasher\/.*\.json$/},args => {
        if (!args.path.endsWith('/esp32c3.json')) return {path:'other-chip',namespace:'unsupported'}
      })
      builder.onLoad({filter:/.*/,namespace:'unsupported'},() => ({contents:'null',loader:'json'}))
    }
  }]
})
if (result.outputFiles.length !== 1) throw new Error('Expected one self-contained script')
await writeFile(new URL('flash-bundle.js',out),result.outputFiles[0].contents)
console.log('Wrote flash-bundle.js ('+result.outputFiles[0].contents.length+' bytes)')
