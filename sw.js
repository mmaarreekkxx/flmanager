/* Panel (Fleet & Docs Suite) service worker — korzeń repozytorium, wersja v6
   Układ plików w repo: index.html = Panel (rejestruje ./sw.js ze scope './'),
   flmanager.html = FLManager otwierany przez panel w iframe,
   flmanager-worker.js = dedykowany Web Worker FLManagera (ten sam katalog).
   Zmiany względem v5:
   1) flmanager-worker.js dodany do powłoki (precache) — dedykowany Web Worker
      działa też offline; dla niego fetch jest NETWORK-FIRST, żeby nowa wersja
      workera nie była trzymana w cache w nieskończoność (fallback: cache).
      Rozpoznawanie po destination==='worker' ALBO po ścieżce kończącej się
      na /flmanager-worker.js (obejmuje też dogrzewający fetch z panelu).
   2) Instalacja odporna na brak opcjonalnych plików (manifest/ikony):
      cache.addAll tylko dla plików krytycznych, reszta pojedynczo w tle.
   3) Reszta zachowania v5 bez zmian:
      - Zapytania Range (doczytywanie urwanego engine.html w Obserwatorium)
        NIE sa obslugiwane przez cache - leza prosto do serwera, zeby dostac 206.
      - Fallback offline dla dokumentow: najpierw WŁASNY cache danego adresu,
        index.html (Panel) tylko dla "/" i "/index.html" — juz nie podajemy
        Panelu zamiast engine.html (zla aplikacja).
   4) CACHE v6 — activate usuwa stare wersje. Przy kazdej zmianie sw.js
      podbijaj "-vN", inaczej przegladarka moze trzymac stary skrypt. */
const CACHE = 'fleet-panel-shell-v6';
const SHELL = ['./', './index.html', './flmanager-worker.js'];
const OPTIONAL = ['./manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(SHELL).then(() => Promise.allSettled(
        OPTIONAL.map(url => cache.add(url).catch(() => {}))
      )))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  /* (1) Range / odzyskiwanie pliku — bez obslugi SW */
  if (event.request.headers.has('Range')) return;
  /* (1b) Web Worker: sieć najpierw (aktualizacje od razu), cache tylko offline */
  if (event.request.destination === 'worker' || url.pathname.endsWith('/flmanager-worker.js')) {
    event.respondWith(fetch(event.request).then(response => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(event.request, copy)); }
      return response;
    }).catch(() => caches.match(event.request).then(cached => cached || Response.error())));
    return;
  }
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
