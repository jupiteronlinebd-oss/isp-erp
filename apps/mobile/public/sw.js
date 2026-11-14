const CACHE = 'jupiter-mobile-shell-v1';
const BASE = '/mobile-app';
const SHELL = [BASE + '/', BASE + '/manifest.json'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('jupiter-mobile-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') { event.respondWith(fetch(request).catch(() => caches.match(BASE + '/'))); return; }
  if (url.pathname.startsWith(BASE + '/_expo/static/') || /\.[a-f0-9]{6,}\./i.test(url.pathname)) {
    event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => { if (response.ok) { const copy=response.clone(); void caches.open(CACHE).then(cache=>cache.put(request,copy)); } return response; })));
  }
});
