/* TENANT OS service worker (production only).
 * Goal: a till that loses the network can still be reloaded and keep selling cash offline.
 * - /_next/static/* and icons: cache-first (file names are content-hashed / versioned)
 * - page navigations to /pos and /app: network-first, falling back to the last copy
 * - API calls are never cached here (the till keeps its menu and sales in IndexedDB)
 */
const VERSION = 'tos-v1';
const STATIC = `${VERSION}-static`;
const PAGES = `${VERSION}-pages`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(PAGES).then((c) => c.addAll(['/pos']).catch(() => undefined)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/fonts/')) {
    e.respondWith(
      caches.open(STATIC).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) c.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  if (req.mode === 'navigate' && (url.pathname === '/pos' || url.pathname.startsWith('/pos/') || url.pathname.startsWith('/app'))) {
    e.respondWith(
      (async () => {
        const c = await caches.open(PAGES);
        try {
          const res = await fetch(req);
          if (res.ok && res.type === 'basic') c.put(url.pathname, res.clone());
          return res;
        } catch {
          return (await c.match(url.pathname)) || (await c.match('/pos')) || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
      })(),
    );
  }
});
