const CACHE_NAME = 'dwu24-shell-v4';
const RSS_CACHE_NAME = 'dwu24-rss-v4';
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

  // Never intercept Vite dev HMR modules or live AI/admin/auth/poll/translate/private endpoints
  if (
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/api/ai/') ||
    url.pathname.startsWith('/api/admin/') ||
    url.pathname.startsWith('/api/auth') ||
    url.pathname.startsWith('/api/poll') ||
    url.pathname.startsWith('/api/push/') ||
    url.pathname === '/api/push' ||
    url.pathname.startsWith('/api/translate') ||
    url.pathname.startsWith('/api/click') ||
    url.pathname.startsWith('/api/extra') ||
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

const PUSH_DB_NAME = 'dwu24-push';
const PUSH_DB_VERSION = 1;
const PUSH_PREFS_STORE = 'prefs';
const PUSH_PREFS_KEY = 'current';

function normalizeNotificationUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '/';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500 || /[\r\n\t\\]/.test(trimmed)) return '/';
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return '/';
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin !== self.location.origin) return '/';
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '/';
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return '/';
  }
}

function readPushPrefsFromIdb() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(PUSH_DB_NAME, PUSH_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PUSH_PREFS_STORE)) {
          db.createObjectStore(PUSH_PREFS_STORE);
        }
      };
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        try {
          if (!db.objectStoreNames.contains(PUSH_PREFS_STORE)) {
            db.close();
            return resolve(null);
          }
          const tx = db.transaction(PUSH_PREFS_STORE, 'readonly');
          const store = tx.objectStore(PUSH_PREFS_STORE);
          const getReq = store.get(PUSH_PREFS_KEY);
          getReq.onsuccess = () => {
            const val = getReq.result;
            db.close();
            if (val && typeof val === 'object' && !Array.isArray(val)) resolve(val);
            else resolve(null);
          };
          getReq.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch {
          try { db.close(); } catch {}
          resolve(null);
        }
      };
    } catch {
      resolve(null);
    }
  });
}

function base64UrlToUint8ArraySw(base64Url) {
  const padded = String(base64Url || '').replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const raw = atob(padded + '='.repeat(padLen));
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

async function notifyClientsResyncRequired() {
  try {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      try {
        client.postMessage({ type: 'DWU24_PUSH_RESYNC_REQUIRED' });
      } catch {}
    }
  } catch {}
}

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') data = parsed;
    } catch {
      try {
        const text = event.data.text();
        if (text && typeof text === 'string') data = { body: text.slice(0, 180) };
      } catch {}
    }
  }

  const title = typeof data.title === 'string' && data.title.trim()
    ? data.title.trim().slice(0, 80)
    : 'DWU24 Breaking';
  const body = typeof data.body === 'string' && data.body.trim()
    ? data.body.trim().slice(0, 220)
    : 'Tap to read the latest update.';
  const tag = typeof data.tag === 'string' && data.tag.trim()
    ? data.tag.trim().slice(0, 80)
    : 'dwu24-breaking';
  const rawTargetUrl = (data.data && typeof data.data.url === 'string')
    ? data.data.url
    : (typeof data.url === 'string' ? data.url : '/');
  const url = normalizeNotificationUrl(rawTargetUrl);

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: {
        url,
        category: (data.data && typeof data.data.category === 'string') ? data.data.category : '',
        country: (data.data && typeof data.data.country === 'string') ? data.data.country : '',
        sourceCount: (data.data && Number.isFinite(Number(data.data.sourceCount))) ? Number(data.data.sourceCount) : 1,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = normalizeNotificationUrl(event.notification?.data?.url);
  const fullTargetUrl = new URL(targetUrl, self.location.origin).href;

  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      try {
        const clientUrl = new URL(client.url);
        if (clientUrl.origin === self.location.origin) {
          if ('focus' in client) await client.focus();
          if ('navigate' in client) {
            await client.navigate(fullTargetUrl).catch(() => {});
          }
          return;
        }
      } catch {}
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(fullTargetUrl);
    }
  })());
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const savedPrefs = await readPushPrefsFromIdb();
    if (!savedPrefs) {
      await notifyClientsResyncRequired();
      return;
    }

    let appServerKey = event.oldSubscription?.options?.applicationServerKey || null;
    if (!appServerKey) {
      try {
        const keyRes = await fetch('/api/push/public-key', { cache: 'no-store' });
        if (keyRes.ok) {
          const keyJson = await keyRes.json();
          if (keyJson?.success && typeof keyJson.publicKey === 'string' && keyJson.publicKey.trim()) {
            appServerKey = base64UrlToUint8ArraySw(keyJson.publicKey.trim());
          }
        }
      } catch {}
    }

    if (!appServerKey) {
      await notifyClientsResyncRequired();
      return;
    }

    try {
      const newSub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      });
      const subJson = newSub.toJSON();
      const saveRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: subJson, preferences: savedPrefs }),
      });
      if (!saveRes.ok) {
        await notifyClientsResyncRequired();
      }
    } catch {
      await notifyClientsResyncRequired();
    }
  })());
});
