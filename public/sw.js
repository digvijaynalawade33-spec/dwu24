const CACHE_NAME = 'dwu24-shell-v2';
const RSS_CACHE_NAME = 'dwu24-rss-v2';
const FONT_CACHE_NAME = 'dwu24-fonts-v1';

const APP_SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const keep = new Set([CACHE_NAME, RSS_CACHE_NAME, FONT_CACHE_NAME]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Cache-first for Google Fonts
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh && (fresh.ok || fresh.type === 'opaque')) {
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      })
    );
    return;
  }

  // Only handle same-origin requests beyond fonts
  if (url.origin !== self.location.origin) return;

  // Never intercept Vite dev HMR modules or live AI/admin/health endpoints
  if (
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/api/ai/') ||
    url.pathname.startsWith('/api/admin/') ||
    url.pathname === '/api/health'
  ) {
    return;
  }

  const isJsonResponse = (res) => {
    if (!res) return false;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    return ct.includes('application/json');
  };

  // Network-first with cached offline JSON fallback for GET /api/rss
  if (url.pathname === '/api/rss' && !url.searchParams.has('force')) {
    event.respondWith(
      caches.open(RSS_CACHE_NAME).then(async (cache) => {
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok && isJsonResponse(fresh)) {
            cache.put(req, fresh.clone()).catch(() => {});
            return fresh;
          }
          const cached = await cache.match(req);
          if (cached && isJsonResponse(cached)) return cached;
          return new Response(JSON.stringify({ success: false, news: [], nonJsonFallback: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        } catch {
          const cached = await cache.match(req);
          if (cached && isJsonResponse(cached)) return cached;
          return new Response(JSON.stringify({ success: false, news: [], offline: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
      })
    );
    return;
  }

  // Skip other /api/ endpoints
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for navigation and static assets with offline fallback
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      try {
        const fresh = await fetch(req);
        const ct = (fresh && fresh.headers && fresh.headers.get('content-type')) || '';
        const isHtmlForAsset = req.mode !== 'navigate' && ct.toLowerCase().includes('text/html');
        if (fresh && fresh.ok && fresh.type === 'basic' && !isHtmlForAsset) {
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch {
        const cached = await cache.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const fallback = await cache.match('/');
          if (fallback) return fallback;
        }

        return new Response('Offline', { status: 503 });
      }
    })
  );
});
