import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {Installer, connectC3} from '../installer.js'
import {FLASH, digest, inspectImage, validateTable, verifyFiles, loadFiles} from '../images.js'
import {fakeBoard, security} from './fake-board.js'

const packaged = new URL('../../loraphone/',import.meta.url)
const bundle = readFileSync(new URL('flash-bundle.js',packaged),'utf8')
const files = {}, manifest = {}
for (const [id,part] of Object.entries(FLASH)) {
  const data = new Uint8Array(readFileSync(new URL('firmware/'+part.name,packaged)))
  manifest[id] = {sha256:await digest(data),bytes:data.length}
  files[id] = data
}
const empty = {layout:'empty',confirmed:true}
const update = {layout:'update',confirmed:true}
const normal = () => fakeBoard(files)
const fresh = () => fakeBoard(files,{empty:true})
const session = loader => new Installer(loader,manifest,files)

test('the shipped script pins the full SHA-256 of all three ESP-IDF files',async () => {
  for (const {sha256} of Object.values(manifest)) assert.ok(bundle.includes(sha256))
  await verifyFiles(files,manifest)
  assert.ok(Buffer.from(files.app).includes('LORATX '))
  assert.ok(!Buffer.from(files.app).includes('ELRS'))
  const data = await inspectImage(files.app)
  assert.deepEqual(data,{minRev:3,maxRev:199,length:files.app.length})
  for (const key of ['app','boot','table']) {
    const altered = structuredClone(files)
    altered[key][12] ^= 1
    await assert.rejects(verifyFiles(altered,manifest),/SHA-256/)
  }
})

test('the page loads only local pinned firmware paths without cookies, redirects or cache',async () => {
  const paths = []
  const results = await loadFiles(manifest,async (path,options) => {
    paths.push(path)
    assert.deepEqual(options,{cache:'no-store',mode:'same-origin',redirect:'error',credentials:'omit'})
    return new Response(readFileSync(new URL(path,packaged)))
  })
  assert.deepEqual(paths,['./firmware/bootloader.bin','./firmware/partition-table.bin','./firmware/esp_sdr.bin'])
  assert.deepEqual(results,files)
  await assert.rejects(loadFiles(manifest,async () => new Response('bad')),/SHA-256/)
  await assert.rejects(loadFiles(manifest,async () => new Response(null,{status:404})),/descargar/)
})

test('wrong target, invalid digest, size, checksum, segments and missing image bytes fail',async () => {
  for (const pos of [0,1,12,23,29,72,files.boot.length-1]) {
    const altered = files.boot.slice()
    altered[pos] ^= 1
    await assert.rejects(inspectImage(altered))
  }
  await assert.rejects(inspectImage(files.app.subarray(0,27)))
  const bad = files.table.slice()
  bad[69] ^= 1
  assert.throws(() => validateTable(bad))
})

test('ROM identification and security gates run before uploading any stub or reading flash',async () => {
  for (const patch of [
    {chip:{CHIP_NAME:'ESP32-S3'}}, {syncStubDetected:true}, {secureDownloadMode:true},
    {getSecurityInfo:async()=>{ throw new Error('timeout') }},
    ...[{flags:1},{flags:4},{chipId:9},{flashCryptCnt:1},{flashCryptCnt:3},{flashCryptCnt:7},
      {parsedFlags:null},{parsedFlags:{SECURE_BOOT_EN:true,SECURE_DOWNLOAD_ENABLE:false}}]
      .map(change=>({getSecurityInfo:async()=>({...security,...change})}))
  ]) {
    const loader = Object.assign(normal(),patch)
    await assert.rejects(connectC3(loader))
    assert.equal(loader.IS_STUB,false)
    assert.deepEqual(loader.reads,[])
    assert.deepEqual(loader.writes,[])
  }
})

test('small, unknown, wrong revision or non-stub devices cannot reach the flash plan',async () => {
  for (const patch of [
    {detectFlashSize:async()=>'1MB'},{detectFlashSize:async()=>undefined},{runStub:async()=>{}},
    {chip:{...normal().chip,getMinorChipVersion:async()=>2}},
    {chip:{...normal().chip,getMajorChipVersion:async()=>2}}
  ]) {
    const loader = Object.assign(normal(),patch)
    await assert.rejects(session(loader).inspect())
    assert.equal(loader.writes.length,0)
  }
})

test('only a matching factory layout or an empty set of destination sectors qualifies',async () => {
  for (const [factory,offset] of [[true,0x8000],[true,0x8050],[true,0x8fff],[true,0x12],[true,0x20],
    [false,0],[false,0x8000],[false,0x10000],[false,0x10ffff]]) {
    const loader = factory ? normal() : fresh()
    loader.bytes[offset] ^= 1
    await assert.rejects(session(loader).inspect())
    assert.equal(loader.writes.length,0)
  }
})

test('a verified app-only backup contains the whole factory partition and no settings',async () => {
  const loader = normal(), tool = session(loader)
  await assert.rejects(tool.backup())
  const info = await tool.inspect()
  assert.deepEqual(info,{revision:4,label:'v0.4',size:'4MB',layout:'update'})
  const copy = await tool.backup()
  assert.equal(copy.data.length,0x100000)
  assert.deepEqual(copy.data,loader.bytes.slice(0x10000,0x110000))
  assert.equal(await digest(copy.data),copy.sha256)
  assert.equal(loader.writes.length,0)
})

test('two different backup reads never produce a downloadable copy',async () => {
  const loader = normal(), tool = session(loader)
  await tool.inspect()
  const read = loader.readFlash
  let seen = false
  loader.readFlash = async (...args) => {
    const data = await read(...args)
    if (args[0] === 0x10000) {
      if (seen) data[10] ^= 1
      seen = true
    }
    return data
  }
  await assert.rejects(tool.backup(),/lecturas/)
  assert.equal(loader.writes.length,0)
})

test('explicit confirmation for the exact selected mode is required, once only',async () => {
  const loader = normal(), tool = session(loader)
  await assert.rejects(tool.install(update))
  await tool.inspect()
  for (const bad of [undefined, empty, {layout:'update',confirmed:1}, {layout:'update',confirmed:false}]) {
    await assert.rejects(tool.install(bad))
  }
  assert.equal(loader.writes.length,0)
  const request = tool.install(update)
  await assert.rejects(tool.install(update))
  await request
  await assert.rejects(tool.install(update))
  assert.equal(loader.writes.length,1)
})

test('update writes only application, fresh board writes only three images, both are compared after flashing',async () => {
  for (const config of [empty,update]) {
    const loader = config === empty ? fresh() : normal()
    const original = loader.bytes.slice()
    const tool = session(loader)
    const {layout} = await tool.inspect()
    assert.equal(layout,config.layout)
    if (layout === 'empty') await assert.rejects(tool.backup())
    const ids = await tool.install(config)
    assert.deepEqual(ids,config === empty ? ['app','table','boot'] : ['app'])
    const write = loader.writes[0]
    assert.deepEqual(write.fileArray.map(x=>x.address),config === empty ? [0x10000,0x8000,0] : [0x10000])
    assert.equal(write.eraseAll,false)
    assert.equal(write.compress,true)
    assert.equal(write.flashMode,'keep')
    assert.equal(write.flashSize,'keep')
    assert.equal(write.flashFreq,'keep')
    for (const id of ids) {
      const offset = FLASH[id].address
      assert.deepEqual(loader.bytes.slice(offset,offset+files[id].length),files[id])
    }
    assert.deepEqual(loader.bytes.slice(0x9000,0x10000),original.slice(0x9000,0x10000))
    if (layout === 'update') assert.deepEqual(loader.bytes.slice(0,0x10000),original.slice(0,0x10000))
  }
})

test('an absent, changed or corrupted device never gives a false success',async () => {
  for (const change of ['size','table','write','read','short']) {
    const loader = normal(), tool = session(loader)
    await tool.inspect()
    if (change === 'size') loader.detectFlashSize = async ()=>'2MB'
    if (change === 'table') loader.bytes[0x8000] ^= 8
    if (change === 'write') loader.writeFlash = async () => { throw new Error('lost') }
    if (change === 'read') {
      const write = loader.writeFlash
      loader.writeFlash = async opts => { await write(opts); loader.bytes[0x11000] ^= 1 }
    }
    if (change === 'short') loader.readFlash = async()=>new Uint8Array(1)
    await assert.rejects(tool.install(update))
    await assert.rejects(tool.install(update))
    assert.equal(loader.writes.length,change === 'read' ? 1 : 0)
  }
})
