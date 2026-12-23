// Local Playwright intercepts. No real USB device is ever requested.
const assert = require('node:assert/strict')
const {mkdirSync,readFileSync} = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const {build} = require('esbuild')
const {chromium} = require('playwright')
const root = path.resolve(__dirname,'..')
const files = path.resolve(root,'../loraphone')
const output = path.resolve(root,'build')
const base = 'https://local.test/esp32c3-lora/'

async function mockApp() {
  const manifest = {date:'2026-12-23T00:36:54Z'}
  const bins = {app:'esp_sdr.bin',boot:'bootloader.bin',table:'partition-table.bin'}
  for (const [id,name] of Object.entries(bins)) {
    const binary = readFileSync(path.join(files,'firmware',name))
    manifest[id] = {bytes:binary.length,sha256:createHash('sha256').update(binary).digest('hex')}
  }
  const result = await build({
    stdin:{resolveDir:root,contents:`
      import {mount} from './ui.js'
      import {fakeBoard} from './tests/fake-board.js'
      import {loadFiles} from './images.js'
      const manifest = ${JSON.stringify(manifest)}
      const select = async () => {
        const mock = fakeBoard(await loadFiles(manifest),{empty:window.empty})
        if (window.locked) mock.secureDownloadMode = true
        window.mockWrites = mock.writes
        return mock
      }
      mount({manifest,support:{secure:true,serial:true,usb:true},select})`},
    bundle:true,write:false,format:'iife',platform:'browser'
  })
  return result.outputFiles[0].text
}

async function run() {
  mkdirSync(output,{recursive:true})
  const testApp = await mockApp()
  const browser = await chromium.launch({channel:process.env.BENCH_BROWSER || 'chrome',headless:true})
  try {
    const page = await browser.newPage({viewport:{width:1366,height:900},acceptDownloads:true})
    page.setDefaultTimeout(5500)
    const errors = []
    let mocked = false, corrupt = false
    page.on('pageerror',err=>errors.push(err.message))
    await page.addInitScript(() => {
      const cancel = async filter => {
        window.requested = filter
        throw new DOMException('Canceled','NotFoundError')
      }
      Object.defineProperty(navigator,'serial',{value:{requestPort:cancel}})
      Object.defineProperty(navigator,'usb',{value:{requestDevice:cancel}})
    })
    await page.route('**/*',r=>{
      const url = r.request().url()
      const relative = url.slice(base.length)
      const asset = relative.startsWith('flash.html?') ? 'flash.html' : relative
      const allowed = ['flash.html','flash-bundle.js','flash.css','mark.svg',
        'firmware/bootloader.bin','firmware/partition-table.bin','firmware/esp_sdr.bin']
      if (!url.startsWith(base) || !allowed.includes(asset) || r.request().method() !== 'GET') {
        errors.push(url)
        return r.abort()
      }
      if (asset === 'flash-bundle.js' && mocked) return r.fulfill({body:testApp,contentType:'text/javascript'})
      if (asset === 'firmware/esp_sdr.bin' && corrupt) return r.fulfill({body:'x'})
      return r.fulfill({path:path.join(files,asset)})
    })
    const goto = async (query='') => page.goto(base+'flash.html'+query)
    const state = s => page.waitForSelector('body[data-state="'+s+'"]')
    const snap = async label => {
      await page.waitForTimeout(180)
      const dims = await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth])
      assert.equal(dims[0],dims[1])
      await page.screenshot({path:path.join(output,label+'.png'),fullPage:true})
    }
    // Exercise the actual shipped bundle and both selection APIs, stopping at the mocked chooser.
    await goto()
    await state('ready')
    await snap('desktop')
    assert.equal(await page.locator('#home').getAttribute('href'),'./index.html?usb=1')
    await page.click('#connect')
    await state('ready')
    assert.deepEqual(await page.evaluate(()=>window.requested),{filters:[{usbVendorId:0x303a,usbProductId:0x1001}]})
    await goto()
    await state('ready')
    await page.selectOption('#connection','usb')
    await page.setViewportSize({width:390,height:844})
    await snap('phone')
    await page.click('#connect')
    await state('ready')
    assert.deepEqual(await page.evaluate(()=>window.requested),{filters:[{vendorId:0x303a,productId:0x1001}]})
    corrupt = true
    await goto()
    await state('error')
    assert.match(await page.textContent('#status-detail'),/SHA-256/)
    assert.equal(await page.isVisible('#connect'),false)
    corrupt = false
    mocked = true
    await goto('?next=https%3A%2F%2Fother.invalid%2F')
    await state('ready')
    assert.equal(await page.getAttribute('#home','href'),'./index.html?usb=1')
    assert.equal(await page.isVisible('#open'),false)
    assert.equal(await page.isVisible('#alternate'),false)
    await page.click('#connect')
    await state('selected')
    assert.equal(await page.isDisabled('#install'),true)
    assert.equal(await page.evaluate(()=>window.mockWrites.length),0)
    await page.click('#save')
    await state('selected')
    await snap('backup')
    const [file] = await Promise.all([page.waitForEvent('download'),page.click('#download')])
    assert.ok(readFileSync(await file.path()).equals(Buffer.alloc(1048576,0x6d)))
    await page.check('#confirm')
    await page.click('#install')
    await state('complete')
    assert.deepEqual(await page.evaluate(()=>window.mockWrites[0].fileArray.map(p=>p.address)),[0x10000])
    assert.equal(await page.getAttribute('#open','href'),'./index.html?usb=1')
    assert.equal(await page.getAttribute('#alternate','href'),'./devices.html?setup=1')
    assert.equal(await page.isVisible('#alternate'),true)
    assert.match(await page.textContent('#status-detail'),/NVS/)
    await page.click('#again')
    await state('ready')
    assert.equal(await page.isVisible('#alternate'),false)
    await goto('?next=devices')
    await state('ready')
    assert.equal(await page.getAttribute('#home','href'),'./devices.html')
    assert.equal(await page.isVisible('#open'),false)
    await page.evaluate(()=>{window.empty=true})
    await page.click('#connect')
    await state('selected')
    assert.equal(await page.isVisible('#save'),false)
    assert.equal(await page.isDisabled('#install'),true)
    await page.setViewportSize({width:320,height:568})
    await snap('empty')
    await page.check('#confirm')
    await page.click('#install')
    await state('complete')
    assert.deepEqual(await page.evaluate(()=>window.mockWrites[0].fileArray.map(p=>p.address)),[0x10000,0x8000,0])
    assert.equal(await page.getAttribute('#open','href'),'./devices.html?setup=1')
    assert.equal(await page.isVisible('#open'),true)
    assert.equal(await page.getAttribute('#alternate','href'),'./index.html?usb=1')
    assert.match(await page.textContent('#status-detail'),/arranca como mando/)
    await snap('devices')
    await page.click('#again')
    await state('ready')
    await page.evaluate(()=>{window.locked=true})
    await page.click('#connect')
    await state('error')
    assert.match(await page.textContent('#status-detail'),/Secure Boot/)
    assert.equal(await page.evaluate(()=>window.mockWrites.length),0)
    assert.equal(await page.isVisible('#open'),false)
    assert.equal(await page.isVisible('#alternate'),false)
    assert.deepEqual(errors,[])
    console.log('OK production SHA checks, both chooser filters, mock backup, update, blank install, device setup links and protected-device refusal')
  } finally { await browser.close() }
}
run().catch(error=>{console.error(error);process.exitCode=1})
