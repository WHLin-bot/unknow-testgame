// generado por game/pwa-plugin.ts: no editar a mano
const SHELL = 'ro-shell-a92db158671c-hans-full-v44-falcondive';
const ASSETS = 'ro-assets-0fc5a76e4765-hans-v7-training';
const FONTS = 'ro-fonts';
const PRECACHE = JSON.parse(atob('W1siaW5kZXguaHRtbCIsNDg4NzVdLFsiYXBwLW1hbmlmZXN0Lmpzb24iLDY2NV0sWyJidWlsZC9CaXRtYXBGb250LUIyTUlxNTZOLmpzIiwxMzM2NF0sWyJidWlsZC9DYW52YXNQb29sLWJMcURXYlVxLmpzIiw3ODYyXSxbImJ1aWxkL0NhbnZhc1JlbmRlcmVyLUNWdEhtaTZZLmpzIiwxODgyN10sWyJidWlsZC9GaWx0ZXItQ2RnSFlVMHouanMiLDExMzFdLFsiYnVpbGQvUmVuZGVyVGFyZ2V0U3lzdGVtLURGdmhwNWR0LmpzIiw1NDIyNF0sWyJidWlsZC9UZXh0U3R5bGUtQ0s5TUs3dk8uanMiLDIyMTUyXSxbImJ1aWxkL1dlYkdMUmVuZGVyZXItRGphWlZQak0uanMiLDc0MTg5XSxbImJ1aWxkL1dlYkdQVVJlbmRlcmVyLURrd3drVl9TLmpzIiw1Njc3Nl0sWyJidWlsZC9icm93c2VyQWxsLTFRUXNpQXpHLmpzIiw0NDQ1NV0sWyJidWlsZC9nZXRQbzJUZXh0dXJlRnJvbVNvdXJjZS1CaUh3MDViay5qcyIsNzAwXSxbImJ1aWxkL2dldFRleGVsUmFuZ2VSZWN0cy1ENjRGZlRlVC5qcyIsMTA1NjJdLFsiYnVpbGQvbWFpbi1CNWZQWkgxTS5qcyIsMjA1MTAyOF0sWyJidWlsZC9tYWluLWhPY082cHp1LmNzcyIsMjU0NzMyXSxbImJ1aWxkL3NvdWxfbGlua2VyLUpJN19aekZ3LmpzIiwzNzE2ODgyXSxbImJ1aWxkL3RhbGVudHMtQzNxZ2VhMDMuanMiLDk0NzZdLFsiYnVpbGQvd2Vid29ya2VyQWxsLUNLT1BOTm5WLmpzIiwxNTUwMl0sWyJhcHAtaWNvbnMvYXBwLXJvLTE5Mi5wbmciLDMwOTk0XSxbImFwcC1pY29ucy9hcHAtcm8tNTEyLnBuZyIsMTM3NjU0XSxbImFwcC1pY29ucy9hcHAtcm8tYXBwbGUtMTgwLnBuZyIsMjQ1OTFdLFsiYXBwLWljb25zL2FwcC1yby1tYXNrYWJsZS01MTIucG5nIiwxMDgwNzddLFsiYXBwLWljb25zL2Zhdmljb24tcm8tNjQucG5nIiw1MDA5XV0='));
const SCOPE = new URL(self.registration.scope);
const INDEX = new URL('index.html', SCOPE).href;

const TOTAL = PRECACHE.reduce((n, [, size]) => n + size, 0) || 1;

// lo que lleva bajado, a las páginas abiertas (como mucho cada 100 ms): la portada enseña «Actualizando… X%» (pwa.ts)
let loaded = 0;
let lastReport = 0;
async function report(force) {
  const now = Date.now();
  if (!force && now - lastReport < 100) return;
  lastReport = now;
  const p = Math.min(1, loaded / TOTAL);
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ t: 'sw-progress', p });
}

// cada archivo se cuenta mientras llega (leyendo una copia) y se guarda entero; si falla uno, falla la instalación
// (como addAll) y se queda la versión de antes
async function precache() {
  const cache = await caches.open(SHELL);
  await Promise.all(PRECACHE.map(async ([u]) => {
    // cache: 'reload' para no meter en la caché nueva una copia vieja de la caché HTTP
    const res = await fetch(new Request(u, { cache: 'reload' }));
    if (!res.ok) throw new Error(u + ': ' + res.status);
    const body = res.clone().body;
    if (body) {
      const reader = body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        loaded += value.length;
        void report(false);
      }
    }
    await cache.put(u, res);
  }));
  await report(true);
}

self.addEventListener('install', (e) => {
  e.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  const keep = [SHELL, ASSETS, FONTS];
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ro-') && !keep.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// precarga desde la plaza (prefetch.ts): la página manda los archivos de los mapas de sus stages y aquí se bajan y
// guardan de uno en uno, sin pasar por la página (en el iPhone, la memoria de la página es la que cierra Safari).
// 'warm-stop' (al salir de la plaza) la corta para dejar la red a la partida.
let warmGen = 0;
let warmAbort = null;
async function warm(gen, urls) {
  const cache = await openCache(ASSETS);
  if (!cache) return;
  const abort = (warmAbort = new AbortController());
  for (const u of urls) {
    if (gen !== warmGen) return;
    try {
      if (await cached(cache, u, { ignoreVary: true })) continue;
      const net = new URL(u);
      net.searchParams.set('v', ASSETS);
      const res = await fetch(net.href, { signal: abort.signal, priority: 'low' });
      if (res.ok && res.status === 200 && gen === warmGen) await cache.put(u, res).catch(() => {});
    } catch {
      // cortada o sin red: lo que falte se bajará al jugar
    }
  }
}

// la página manda 'skip-waiting' cuando el jugador acepta la versión nueva
self.addEventListener('message', (e) => {
  const d = e.data;
  if (d === 'skip-waiting') self.skipWaiting();
  else if (d && (d.t === 'warm' || d.t === 'warm-stop')) {
    warmGen++;
    warmAbort?.abort();
    warmAbort = null;
    if (d.t !== 'warm' || !Array.isArray(d.urls)) return;
    const urls = d.urls.filter((u) => typeof u === 'string' && u.startsWith(SCOPE.origin + SCOPE.pathname + 'assets/'));
    e.waitUntil(warm(warmGen, urls));
  }
});

// ignoreVary: el servidor puede mandar "Vary: Origin" y los módulos JS/CSS se piden con cabecera Origin
// version: se añade a la URL al bajarlo (?v=) para que la CDN (Cloudflare) no devuelva la copia de antes del despliegue
// la caché puede fallar (borrados los datos del sitio con el worker aún vivo, almacenamiento lleno o bloqueado): entonces
// se va a la red como sin worker, en vez de dejar la página sin sus archivos
const openCache = (name) => caches.open(name).catch(() => null);
const cached = (cache, req, opts) => (cache ? cache.match(req, opts).catch(() => undefined) : undefined);
const store = (cache, req, res) => void cache?.put(req, res).catch(() => {});

async function cacheFirst(req, cacheName, version) {
  const cache = await openCache(cacheName);
  const hit = await cached(cache, req, { ignoreVary: true });
  if (hit) return hit;
  let net = req;
  if (version) {
    const u = new URL(req.url);
    u.searchParams.set('v', version);
    net = u.href;
  }
  const res = await fetch(net);
  if (res.ok && res.status === 200) store(cache, req, res.clone());
  return res;
}

// el índice de los assets va siempre a la red (la caché solo sin conexión): si se pidió mientras se subía un
// despliegue y se guardó uno viejo, con cacheFirst se quedaría atascado y el código nuevo no encontraría lo nuevo
async function networkFirst(req, cacheName) {
  const cache = await openCache(cacheName);
  try {
    const res = await fetch(req, { cache: 'no-store' });
    if (res.ok && res.status === 200) store(cache, req, res.clone());
    return res;
  } catch (err) {
    const hit = await cached(cache, req, { ignoreVary: true });
    if (hit) return hit;
    throw err;
  }
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await openCache(cacheName);
  const hit = await cached(cache, req, { ignoreVary: true });
  const net = fetch(req).then((res) => {
    if (res.ok || res.type === 'opaque') store(cache, req, res.clone());
    return res;
  });
  return hit || net;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  // la música va por <audio>, que pide trozos (Range): esa la sirve la red tal cual
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(staleWhileRevalidate(req, FONTS));
    return;
  }
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;

  // solo la portada es el juego; otras páginas (legal.html) van a la red como cualquier web
  if (req.mode === 'navigate' && (url.pathname === SCOPE.pathname || url.pathname === SCOPE.pathname + 'index.html')) {
    e.respondWith(caches.match(INDEX, { cacheName: SHELL, ignoreVary: true }).catch(() => undefined).then((r) => r || fetch(req)));
    return;
  }
  if (url.pathname === SCOPE.pathname + 'assets/manifest.json') {
    e.respondWith(networkFirst(req, ASSETS));
    return;
  }
  if (url.pathname.startsWith(SCOPE.pathname + 'assets/')) {
    e.respondWith(cacheFirst(req, ASSETS, ASSETS));
    return;
  }
  e.respondWith(caches.match(req, { cacheName: SHELL, ignoreSearch: true, ignoreVary: true }).catch(() => undefined).then((r) => r || fetch(req)));
});
