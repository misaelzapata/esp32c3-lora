// Exact shell allowlist. Firmware, flash.html, other tools, API requests and message bodies
// are never cached. Use the registration path because Pages hosts many projects per origin.
const PREFIX = 'loraphone:' + new URL(self.registration.scope).pathname + ':';
const CACHE = PREFIX + '9';
const SHELL = ['index.html', 'app.js', 'link.js', 'room.js', 'setup.js', 'history.js', 'qr.js', 'style.css', 'wire.js',
  'manifest.webmanifest', 'mark.svg', 'icon-192.png', 'icon-512.png'];
const USB = ['direct.js', 'serial.js', 'portable.js'];
const DEVICES = ['devices.html', 'devices.css', 'devices.js', 'device-api.js', 'device-crypto.js'];
const ASSETS = [...SHELL, ...USB, ...DEVICES];
const local = name => new URL(name, self.registration.scope).href;
const fresh = name => new Request(local(name), { cache: 'reload' });
const valid = (name, file) => {
  if (!file?.ok) return false;
  const mime = file.headers.get('content-type') || '';
  if (name.endsWith('.js')) return /javascript/i.test(mime);
  if (name.endsWith('.css')) return /^text\/css\b/i.test(mime);
  if (name.endsWith('.html')) return /^text\/html\b/i.test(mime);
  return true;
};

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map(fresh));
    // A local bridge can serve a subset without the standalone USB modules.
    for (const group of [USB, DEVICES]) {
      try { await cache.addAll(group.map(fresh)); } catch { /* report incomplete below */ }
    }
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener('message', event => {
  if (event.data !== 'check-offline' || !event.ports.length) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const files = await Promise.all(ASSETS.map(name => cache.match(local(name))));
    const offline = files.every((file, i) => valid(ASSETS[i], file));
    event.ports[0].postMessage({ offline });
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || request.headers.has('authorization')) return;
  const asset = [local(''), local('index.html')].includes(url.origin + url.pathname)
    ? 'index.html' : url.href === local('devices.html?setup=1')
      ? 'devices.html' : ASSETS.find(name => local(name) === url.href);
  if (!asset) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const stored = await cache.match(local(asset));
    if (valid(asset, stored)) return stored;
    const response = await fetch(request);
    if ((USB.includes(asset) || DEVICES.includes(asset)) && valid(asset, response) && url.href === local(asset)) {
      await cache.put(local(asset), response.clone());
    }
    return response;
  })());
});
