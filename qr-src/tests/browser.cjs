// Exercise real QR decoding against an in-memory video stream. No live camera, radio or user data.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const dir = path.resolve(__dirname,'../..');
const output = path.join(dir,'build/qr');
const origin = 'https://appassets.androidplatform.net';
const android = path.join(dir,'android/app/build/generated/phone');
fs.mkdirSync(output,{recursive:true});

async function check(engine) {
  const browser = await engine.launch(engine === chromium ? {channel:'chrome'} : {});
  const errors = [];
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  const base = process.env.QR_ANDROID ? android : path.join(dir,'loraphone');
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if(url.origin !== origin || !/^\/[\w.-]+$/.test(url.pathname)) {
        errors.push('unexpected network request');
        return route.abort();
      }
      return route.fulfill({path:path.join(base,url.pathname.slice(1))});
    });
    await page.addInitScript(() => {
      window.LoRaDroid = { postMessage() {} };
      window.permissionCalls = 0;
      window.camera = 'denied';
      const getUserMedia = async options => {
        window.permissionCalls++;
        if (options.audio !== false || options.video.facingMode.ideal !== 'environment') throw Error('unexpected camera options');
        if (window.camera === 'denied') throw new DOMException('denied','NotAllowedError');
        if (window.camera === 'slow') await new Promise(resolve => {window.grantCamera=resolve;});
        const frame = document.createElement('canvas');
        frame.width = 800; frame.height = 640;
        const ctx = frame.getContext('2d');
        ctx.fillStyle = 'white'; ctx.fillRect(0,0,800,640);
        if (window.camera === 'qr') ctx.drawImage(window.source,144,64,512,512);
        window.stream = frame.captureStream(8);
        window.tick = setInterval(() => {
          if (stream.getTracks()[0].readyState === 'ended') clearInterval(window.tick);
          else ctx.fillRect(0,0,1,1);
        },75);
        return window.stream;
      };
      Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia}});
    });
    await page.goto(origin+'/index.html?usb=1');
    const click = id => page.click('#'+id);
    const wait = (id,visible=true) => page.locator('#'+id).waitFor({state:visible?'visible':'hidden'});
    const stopped = () => page.waitForFunction(() => window.stream.getTracks().every(t=>t.readyState==='ended') &&
      !document.getElementById('scan-video').srcObject);
    await click('start-room');
    assert.equal(await page.evaluate(()=>window.permissionCalls),0);
    for (const [width,height] of [[320,568],[390,844],[850,390]]) {
      await page.setViewportSize({width,height});
      await wait('scan-room');
      assert(await page.evaluate(()=>{ const d=document.querySelector('#room-dialog'); return d.scrollWidth<=d.clientWidth+1; }));
      await page.screenshot({path:path.join(output,engine.name()+'-choose-'+width+'.png')});
    }
    await page.setViewportSize({width:390,height:844});
    await click('scan-room');
    await page.locator('#room-alert').filter({hasText:'Permití'}).waitFor();
    await wait('room-input');
    await page.evaluate(()=>{window.camera='blank';});
    await click('scan-room');
    await page.waitForFunction(()=>window.stream);
    await click('stop-scan');
    await stopped();
    await page.evaluate(()=>{window.camera='slow';});
    await click('scan-room');
    await click('stop-scan');
    await page.evaluate(()=>window.grantCamera());
    await stopped();
    await page.evaluate(()=>{window.camera='blank';});
    await click('scan-room');
    await page.waitForFunction(()=>document.querySelector('video').srcObject);
    await page.evaluate(()=>window.dispatchEvent(new Event('loraphone-suspend')));
    await stopped();
    await click('generate');
    await wait('room-qr');
    await page.evaluate(async()=>{
      const qr = document.getElementById('room-qr');
      const {CryptoBox} = await import('./room.js');
      const key = await CryptoBox.fromCode(document.getElementById('new-code').value);
      window.expected = key.fingerprint;
      key.destroy();
      window.source = document.createElement('canvas');
      window.source.width=window.source.height=qr.width;
      window.source.getContext('2d').drawImage(qr,0,0);
      window.camera = 'qr';
    });
    await click('close-room');
    await page.waitForFunction(()=>document.getElementById('room-qr').width===0 && document.getElementById('new-code').value==='');
    await click('start-room');
    await click('scan-room');
    await wait('room-dialog',false);
    await stopped();
    await click('open-room');
    assert(await page.evaluate(()=>document.getElementById('fingerprint').textContent.replaceAll(' ','')===window.expected));
    assert.deepEqual(errors,[]);
    console.log('OK',engine.name(),'local QR video, join, fingerprint, cancel, denial, suspension, late grants, layout');
  } catch(error) {
    console.error(engine.name(),errors,await page.textContent('#room-alert').catch(()=>''),error.message.slice(0,380));
    process.exitCode=1;
  } finally {await browser.close();}
}
Promise.all([check(chromium),check(webkit)]);
