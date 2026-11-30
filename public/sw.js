'use strict';
// Keeps the app shell available offline. Network first, so updates always
// show. Nothing from /api or /twilio is ever stored.

const CACHE = 'saakshi-v10';
const SHELL = ['./', 'index.html', 'styles.css', 'icons.svg', 'icon.svg', 'icon-192.png', 'icon-512.png', 'manifest.json',
  ...['app', 'call', 'charts', 'core', 'demo', 'screens', 'text', 'voice', 'welcome'].map((name) => `js/${name}.js`),
  ...['latin', 'devanagari', 'tamil'].map((name) => `fonts/anek-${name}.woff2`)];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  const isShell = SHELL.some((file) => new URL(file, self.registration.scope).pathname === pathname);
  if (request.method !== 'GET' || origin !== self.location.origin || !isShell) return;
  event.respondWith(fetch(request).then((response) => {
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
    }
    return response;
  }).catch(async () => (await caches.match(request)) || Response.error()));
});
