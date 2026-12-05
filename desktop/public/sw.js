const CACHE_NAME = 'openspeak-pwa-v1';
const SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_ASSETS)).catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

function isApiOrAuthPath(pathname) {
  return (
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/admin/') ||
    pathname === '/health' ||
    pathname === '/session' ||
    pathname === '/state' ||
    pathname.startsWith('/state/') ||
    pathname === '/subagent' ||
    pathname === '/translate-turn' ||
    pathname === '/tts' ||
    pathname === '/transcribe' ||
    pathname === '/briefings' ||
    pathname.startsWith('/briefings/') ||
    pathname.startsWith('/proficiency/') ||
    pathname.startsWith('/pedagogy/') ||
    pathname.startsWith('/ambient/')
  );
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') {
    return;
  }
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || isApiOrAuthPath(url.pathname)) {
    return;
  }
  // Network-first for HTML/JS/CSS so deploys land immediately; fall back to cache offline
  event.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok && res.type === 'basic') {
          const clone = res.clone();
          void caches.open(CACHE_NAME).then(cache => cache.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req).then(cached => cached || caches.match('/'))),
  );
});
