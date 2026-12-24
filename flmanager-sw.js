/* FLManager service worker — wersja poprawiona (v5)
   Zmiany względem v4:
   1) Zapytania Range (doczytywanie urwanego engine.html w Obserwatorium)
      NIE sa obslugiwane przez cache - leza prosto do serwera, zeby dostac 206.
      Wcześniej cache-first zwracał stare 200 i lateCheck w engine.html failowal
      (objaw: K3D ze ekranem "Wskaż plik…" / "Spróbuj ponownie").
   2) Fallback offline dla dokumentow: najpierw WŁASNY cache danego adresu,
      index.html tylko dla "/" i "/index.html" — juz nie podajemy FLManager
      zamiast engine.html (zla aplikacja).
   3) CACHE v5 — activate usuwa stare wersje. Przy kazdej zmianie sw.js
      podbijaj "-vN", inaczej przegladarka moze trzymac stary skrypt. */
const CACHE = 'fleet-panel-shell-v5';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  /* (1) Range / odzyskiwanie pliku — bez obslugi SW */
  if (event.request.headers.has('Range')) return;
  event.respondWith((event.request.destination === 'document' || event.request.destination === 'manifest')
    ? fetch(event.request).then(response => {
        if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(event.request, copy)); }
        return response;
      }).catch(() => caches.match(event.request).then(cached =>
        cached || (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')
          ? caches.match('./index.html')
          : Response.error())))
    : caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
        if (response.ok && event.request.destination === 'image') { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(event.request, copy)); }
        return response;
      })));
});
