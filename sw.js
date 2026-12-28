// BETPREDICT Service Worker — auto-update on deploy
const VERSION = 'bp-v3-shell-20261228';
const CACHE = `betpredict-${VERSION}`;

// App shell — fișiere statice cache-uite
const SHELL = [
  './manifest.json'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()) // activare imediată, fără așteptare
  );
});

// Mesaj de la pagină: activează imediat versiunea nouă (fără să aștepte).
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    // Șterge toate cache-urile vechi
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()) // preia controlul tuturor tab-urilor deschise
      .then(() => {
        // Trimite mesaj la toate tab-urile: "versiune nouă, reîncarcă"
        return self.clients.matchAll({ type: 'window' });
      })
      .then(clients => clients.forEach(c => c.postMessage({ type: 'SW_UPDATED', version: VERSION })))
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // HTML principal — întotdeauna din rețea (niciodată cache vechi)
  if (url.pathname.endsWith('/') || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Fișiere JSON din /data/ și /api/ — întotdeauna din rețea (date proaspete), fallback cache
  if (url.pathname.includes('/data/') || url.pathname.includes('/api/')) {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then(res => {
          // doar răspunsurile bune intră în cache (nu 404-urile) — și nu istoricul complet de ~10 MB
          if (res.ok && !url.pathname.endsWith('/history.json')) { const clone = res.clone(); caches.open(CACHE).then(c => c.put(req, clone)); }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // CSS/JS — rețea întâi, ca un deploy nou să nu rămână blocat în cache-ul vechi.
  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req).then(cached => cached || Response.error()))
  );
});
