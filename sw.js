// BETPREDICT Service Worker — auto-update on deploy
const VERSION = 'bp-v3-shell-20261228b';
const CACHE = `betpredict-${VERSION}`;
// Fișierele cu amprentă în nume (index-AbC123.js) nu se schimbă niciodată: le ținem în telefon și nu le mai descărcăm la fiecare deschidere.
const ASSETS = 'betpredict-assets';
const ASSETS_MAX = 150; // ce rămâne de la versiunile vechi se șterge, de la cel mai vechi
const SLOW_MS = 4000;   // rețea lentă: după atât arătăm ultima copie, iar cifrele noi le înlocuiesc când sosesc

async function asset(req) {
  const c = await caches.open(ASSETS);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await c.put(req, res.clone()).catch(() => {});
    c.keys().then(ks => Promise.all(ks.slice(0, Math.max(0, ks.length - ASSETS_MAX)).map(k => c.delete(k)))).catch(() => {});
  }
  return res;
}

// Datele: din rețea (cererea e condiționată, deci un fișier neschimbat nu se mai descarcă); fără rețea sau peste SLOW_MS, ultima copie.
function data(event, req, url) {
  let late = false;
  const net = fetch(req, { cache: req.cache === 'no-store' ? 'no-store' : 'no-cache' }).then(async res => {
    // doar răspunsurile bune intră în cache (nu 404-urile) și nu istoricul complet de ~10 MB
    if (res.ok && !url.pathname.endsWith('/history.json')) {
      const copy = res.clone();
      await caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      if (late) (await self.clients.matchAll({ type: 'window' })).forEach(c => c.postMessage({ type: 'DATA', url: url.href }));
    }
    return res;
  });
  event.waitUntil(net.catch(() => {}));
  if (req.cache === 'no-store') return net.catch(() => caches.match(req).then(h => h || Response.error()));
  return new Promise(resolve => {
    const saved = () => caches.match(req);
    const t = setTimeout(() => saved().then(h => { if (h) { late = true; resolve(h); } }), SLOW_MS);
    net.then(r => { clearTimeout(t); resolve(r); },
      () => { clearTimeout(t); saved().then(h => resolve(h || Response.error())); });
  });
}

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
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== ASSETS).map(k => caches.delete(k))))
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

  if (/\/assets\/.+-[\w-]{8}\.(js|css|woff2)$/.test(url.pathname)) { event.respondWith(asset(req)); return; }

  if (url.pathname.includes('/data/') || url.pathname.includes('/api/')) { event.respondWith(data(event, req, url)); return; }

  // Restul — rețea întâi, ca un deploy nou să nu rămână blocat în cache-ul vechi.
  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req).then(cached => cached || Response.error()))
  );
});
