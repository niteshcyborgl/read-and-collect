// Change VERSION whenever any app file changes, or phones keep the old copy.
const VERSION = 'rc-1';
const FILES = ["./", "index.html", "app.css", "app.js", "jszip.min.js", "epub.min.js", "dexie.min.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys =>
  Promise.all(keys.filter(k => k.startsWith('rc-') && k !== VERSION && k !== 'rc-fonts').map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Saved copy first; fonts are saved the first time they are used.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
    if (/fonts\.(googleapis|gstatic)\.com$/.test(new URL(e.request.url).hostname)) {
      const copy = res.clone(); caches.open('rc-fonts').then(c => c.put(e.request, copy));
    }
    return res;
  })));
});
