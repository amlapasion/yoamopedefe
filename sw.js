/* YO AMO EL PEDEFE · service worker: permite instalar la app y usarla sin conexión.
   Sube VERSION al publicar cambios para renovar la caché. */
const VERSION = '1.10.1';
const CACHE = 'pedefe-' + VERSION;
const CORE = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png', 'icons/favicon-32.png',
  'lib/ocr-engine.js', 'vendor/pdf-lib.min.js', 'vendor/jszip.min.js', 'vendor/pdfjs/pdf.js', 'vendor/pdfjs/pdf.worker.js',
  'editor/core.js', 'editor/pdf-editor.js', 'editor/pdf-ops.js', 'editor/pdfcrypt.js', 'editor/tiff.js', 'editor/editor.css'];
const CDN = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.allSettled(CORE.map((u) => c.add(new Request(u, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('pedefe-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

const put = async (req, res) => { if (res && (res.ok || res.type === 'opaque')) { try { (await caches.open(CACHE)).put(req, res.clone()); } catch (_) { } } return res; };
const timeout = (ms) => new Promise((_, ko) => setTimeout(() => ko(new Error('timeout')), ms));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const u = new URL(req.url);
  if (u.origin === self.location.origin) {
    const heavy = /\/(vendor|icons|lib)\//.test(u.pathname);
    if (heavy) { // librerías y iconos: caché primero
      e.respondWith(caches.match(req).then((m) => m || fetch(req).then((r) => put(req, r))));
    } else { // lo demás: red primero (siempre la última versión) y caché si no hay conexión
      e.respondWith(Promise.race([fetch(req), timeout(6000)]).then((r) => put(req, r)).catch(async () => (await caches.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? caches.match('index.html') : Response.error())));
    }
  } else if (CDN.includes(u.hostname)) { // librerías de CDN: caché primero. Siempre en modo CORS para que la copia guardada sirva igual a <script> y a fetch()
    const creq = new Request(req.url, { mode: 'cors', credentials: 'omit' });
    e.respondWith(caches.match(creq.url).then((m) => (m && m.type !== 'opaque') ? m : fetch(creq).then((r) => put(creq, r)).catch(() => m || Response.error())));
  }
});
