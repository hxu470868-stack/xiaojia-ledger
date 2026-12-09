const root = new URL(self.registration.scope);
const cacheName = `xiaojia-ledger-single-3:${root.pathname}`;
const files = ['./', 'styles.css', 'app.js', 'ledger.js', 'manifest.webmanifest',
  'icon-180.png', 'icon-192.png', 'icon-512.png', 'category-icons.png'].map(file => new URL(file, root).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(files.map(url => new Request(url, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key !== cacheName && key.startsWith('xiaojia-ledger-single-')
      && key.endsWith(`:${root.pathname}`)).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  const canonical = url.href === new URL('index.html', root).href ? root.href : url.href;
  if (files.includes(canonical)) {
    event.respondWith(caches.match(canonical, { cacheName }).then(cached => cached ?? fetch(request)));
  }
});

self.addEventListener('message', event => {
  if (event.data === 'activate') event.waitUntil(self.skipWaiting());
});
