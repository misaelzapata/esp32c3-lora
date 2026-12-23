// Exact shell allowlist. Firmware, flash.html, other tools, API requests and message bodies
// are never cached. Use the registration path because Pages hosts many projects per origin.
const PREFIX = 'loraphone:' + new URL(self.registration.scope).pathname + ':';
const CACHE = PREFIX + '6';
const SHELL = ['index.html', 'app.js', 'link.js', 'room.js', 'setup.js', 'style.css', 'wire.js',
  'manifest.webmanifest', 'mark.svg', 'icon-192.png', 'icon-512.png'];
const USB = ['direct.js', 'serial.js', 'portable.js'];
const ASSETS = [...SHELL, ...USB];
const local = name => new URL(name, self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map(local));
    // A local bridge can serve a subset without the standalone USB modules.
    try { await cache.addAll(USB.map(local)); } catch { /* shell only */ }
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
    const offline = files.every((file, i) => file?.ok &&
      (!ASSETS[i].endsWith('.js') || /javascript/i.test(file.headers.get('content-type'))));
    event.ports[0].postMessage({ offline });
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || request.headers.has('authorization')) return;
  const asset = [local(''), local('index.html')].includes(url.origin + url.pathname)
    ? 'index.html' : ASSETS.find(name => local(name) === url.href);
  if (!asset) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const stored = await cache.match(local(asset));
    if (stored) return stored;
    const response = await fetch(request);
    if (response.ok && USB.includes(asset) && /javascript/i.test(response.headers.get('content-type'))) {
      await cache.put(local(asset), response.clone());
    }
    return response;
  })());
});
