// Bind production Web Serial to the firmware host. The browser can only send
// actual USB commands. TEST controls stay on this side of the binding.
'use strict';
const {spawn,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname,'../..');
const origin = 'http://127.0.0.1:8719';
const assets = new Set(['devices.html','devices.css','devices.js','device-crypto.js',
  'device-api.js','serial.js','mark.svg']);
const shape = /^(?:|LORA\?|ND\?|NDSET (?:G|F|O [0-9a-f]{6} [0-9a-f]{64})|NDQ [02] [0-9a-f]{84})$/;

class Firmware {
  #process;
  #exit;
  #lines;
  #pending = false;
  #lease = null;
  #owner;
  #private = [];
  #http = [];
  #radio = [];
  #issues = 0;
  #loads = new Set();
  queries = [];
  roles = [];

  constructor() {
    const host = path.join(root,'build/device-integration/host');
    execFileSync(path.join(root,'tests/device-host/build.sh'),[host],{stdio:'inherit'});
    this.#process = spawn(host,[],{stdio:['pipe','pipe','inherit']});
    this.#exit = once(this.#process,'exit');
    this.#lines = createInterface({input:this.#process.stdout})[Symbol.asyncIterator]();
  }

  async #exchange(command) {
    assert(!this.#pending,'Concurrent USB requests');
    this.#pending = true;
    let timer;
    try {
      this.#process.stdin.write(command + '\n');
      const {value,done} = await Promise.race([this.#lines.next(),new Promise((_,reject) => {
        timer = setTimeout(() => reject(new Error('Firmware host stalled')),3000);
      })]);
      assert(!done,'Firmware host stopped');
      return value;
    } finally {
      clearTimeout(timer);
      this.#pending = false;
    }
  }

  async test(command) {
    assert(await this.#exchange('TEST ' + command) === 'OK','Unsupported host control');
  }

  async #usb(page,line) {
    if (this.#lease !== page || typeof line !== 'string' || !shape.test(line) || line.includes('\n')) {
      this.#issues++;
      throw new Error('Unexpected serial command');
    }
    const response = await this.#exchange(line);
    if (line.startsWith('NDSET ')) {
      this.roles.push(line.slice(6,7));
      if (line.startsWith('NDSET O ')) {
        // Provisioning is the single local write carrying a fresh owner root.
        const root = line.slice(15);
        this.privateText(root,Buffer.from(root,'hex'));
        if (response.startsWith('NDOK output ')) this.#owner = root;
      }
    } else if (line.startsWith('NDQ ')) {
      this.#radio.push(line,response);
      const previous = this.#radio.at(-4);
      this.queries.push({
        limit:Number(line[4]),
        result:response === 'NDTIMEOUT' ? null : Number(response[4]),
        retry:previous?.slice(6) === line.slice(6),
      });
    }
    return response;
  }

  privateText(...values) {
    for (const value of values) this.#private.push(Buffer.from(value));
  }

  checkCredential(code,role,name) {
    assert(/^LPD1\.[A-Za-z0-9_-]+\.[a-f0-9]{16}$/.test(code),'Expected an access code');
    const fields = JSON.parse(Buffer.from(code.split('.')[1],'base64url').toString());
    const [label,kind,pin,aux,permission,key] = fields;
    assert(fields.length === 6 && label === name && kind === 1 && permission === role);
    assert(/^[0-9a-f]{64}$/.test(key),'Missing test key');
    if (role === 'owner') assert(pin === 3 && aux === 1 && key === this.#owner);
    else assert(pin === null && aux === null && key !== this.#owner,'Guest got owner data');
    this.privateText(code,key,Buffer.from(key,'hex'));
  }

  #noPlaintext(bytes,where) {
    const data = Buffer.from(bytes);
    assert(!this.#private.some(secret => data.includes(secret)) && !data.includes('LPD1.'),
      'Unexpected private data in ' + where);
  }

  async storage(page,count) {
    const audit = await page.evaluate(async () => {
      const request = r => new Promise((resolve,reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const dbs = (await indexedDB.databases()).map(db => db.name);
      const db = await request(indexedDB.open('loraphone-devices'));
      const stores = [...db.objectStoreNames];
      const tx = db.transaction(stores);
      const [ids,keys,rows] = await Promise.all([request(tx.objectStore('keys').getAllKeys()),
        request(tx.objectStore('keys').getAll()),request(tx.objectStore('devices').getAll())]);
      db.close();
      const key = keys[0];
      return {
        clean:localStorage.length === 0 && sessionStorage.length === 0 && !document.cookie &&
          !(await caches.keys()).length && dbs.length === 1 && dbs[0] === 'loraphone-devices' &&
          stores.join() === 'devices,keys' && ids.length === 1 && ids[0] === 'local',
        sealed:key instanceof CryptoKey && !key.extractable && key.type === 'secret' &&
          key.algorithm.name === 'AES-GCM' && key.algorithm.length === 256 &&
          [...key.usages].sort().join() === 'decrypt,encrypt',
        rows:rows.map(row => ({
          valid:Object.keys(row).sort().join() === 'box,id,iv' && /^[0-9a-f]{32}$/.test(row.id) &&
            row.iv instanceof Uint8Array && row.iv.length === 12 &&
            row.box instanceof ArrayBuffer && row.box.byteLength > 16,
          data:Array.from(new Uint8Array(row.box)),
        })),
      };
    });
    assert(audit.clean && audit.sealed,'Unexpected storage or vault key');
    assert.equal(audit.rows.length,count);
    for (const record of audit.rows) {
      assert(record.valid,'Vault must only store id, IV and ciphertext');
      this.#noPlaintext(record.data,'IndexedDB');
    }
    assert(!(await page.context().cookies()).length,'Unexpected cookies');
  }

  async page(browser,mobile=false) {
    const ctx = await browser.newContext({serviceWorkers:'block',locale:'es-AR',
      viewport:mobile ? {width:390,height:844} : {width:1280,height:900}});
    const page = await ctx.newPage();
    page.setDefaultTimeout(4500);
    page.on('pageerror',() => this.#issues++);
    page.on('console',message => {
      if (message.type() === 'error') this.#issues++;
    });
    await ctx.routeWebSocket('**/*',socket => { this.#issues++; return socket.close(); });
    // All resources are fulfilled from disk, including the production JS. No
    // listener, development API, fetched module or service worker is involved.
    await ctx.route('**/*',async route => {
      const request = route.request();
      const url = new URL(request.url());
      const name = url.pathname.slice(1);
      this.#http.push(JSON.stringify([request.url(),await request.allHeaders(),request.postData()]));
      if (url.origin !== origin || url.search || request.method() !== 'GET' || request.postData() ||
          !assets.has(name)) {
        this.#issues++;
        return route.abort();
      }
      this.#loads.add(name);
      return route.fulfill({path:path.join(root,'loraphone',name)});
    });
    await page.exposeFunction('__usbPort',(open,locked) => {
      if (locked || (open ? this.#lease !== null : this.#lease !== page)) {
        this.#issues++;
        throw new Error('Invalid Web Serial port state');
      }
      this.#lease = open ? page : null;
    });
    await page.exposeFunction('__usbLine',line => this.#usb(page,line));
    await page.addInitScript(installWebSerial);
    await page.goto(origin+'/devices.html');
    await page.locator('#import-code:enabled').waitFor();
    assert(await page.evaluate(() => window.isSecureContext && Boolean(crypto.subtle)));
    assert(!await page.isVisible('#storage-note'),'Vault is running in temporary mode');
    return page;
  }

  verify() {
    assert(!this.#lease,'Web Serial port not released');
    assert.equal(this.#issues,0,'Unexpected commands, page errors, network or console errors');
    for (const asset of assets) if (asset.endsWith('.js')) assert(this.#loads.has(asset),asset);
    for (const item of this.#http) this.#noPlaintext(item,'HTTP');
    for (const item of this.#radio) this.#noPlaintext(item,'radio frames');
  }

  async close() {
    this.#process.stdin.end();
    const kill = setTimeout(() => this.#process.kill(),2000);
    try { assert.deepEqual(await this.#exit,[0,null]); }
    finally { clearTimeout(kill); }
  }
}

// Only the browser port is simulated. Exercise actual streams, chunked replies
// and the app's own framing, queue, timeout, disconnect and identity logic.
function installWebSerial() {
  Object.defineProperty(navigator,'usb',{value:undefined});
  Object.defineProperty(navigator,'serial',{value:{
    async requestPort({filters}) {
      if (!navigator.userActivation.isActive || filters.length !== 1 ||
          filters[0].usbVendorId !== 0x303a || filters[0].usbProductId !== 0x1001) {
        throw new Error('USB chooser contract');
      }
      let input;
      return {
        async open({baudRate,bufferSize}) {
          if (baudRate !== 2000000 || bufferSize !== 4096) throw new Error('USB options');
          await globalThis.__usbPort(true,false);
          this.readable = new ReadableStream({start(controller) { input = controller; }});
          this.writable = new WritableStream({
            async write(bytes) {
              const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
              if (!text.endsWith('\n')) throw new Error('Unterminated USB command');
              const reply = await globalThis.__usbLine(text.slice(0,-1));
              const data = new TextEncoder().encode(reply+'\r\n');
              for (let i=0; i<data.length; i+=7) input.enqueue(data.slice(i,i+7));
            },
          });
        },
        async close() {
          await globalThis.__usbPort(false,this.readable.locked || this.writable.locked);
        },
      };
    },
  }});
}

module.exports = {Firmware};
