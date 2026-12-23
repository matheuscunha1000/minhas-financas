// Guarda o app no aparelho para abrir sem internet. Não toca nos dados do usuário.
const CACHE = 'financas-54acc61e2d';
const FILES = ['./', 'manifest.webmanifest', 'icone-180.png', 'icone-192.png', 'icone-512.png', 'icone-mascara-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('financas-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    // página: tenta a versão nova por 3 segundos, senão abre a guardada
    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), 3000);
    e.respondWith(fetch(req.url, { signal: wait.signal })
      .then(r => { if (!r.ok) throw new Error(r.status); const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put('./', copy))); return r; })
      .catch(() => caches.match('./').then(r => r || Response.error()))
      .finally(() => clearTimeout(timer)));
    return;
  }
  e.respondWith(caches.match(req).then(r => r || fetch(req)));
});
