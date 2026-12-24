// Service worker: guarda os arquivos do app para funcionar sem internet.
const CACHE = 'plano-financeiro-v14';
const SHARE_CACHE = 'plano-share';
const ASSETS = [
  './', 'index.html', 'styles.css', 'app.js', 'invest.js', 'cards.js', 'quick.js', 'inbox.js', 'comprovante.js', 'sync.js', 'config.js', 'vendor/qrcode.js', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== SHARE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Rede primeiro (para receber atualizações), cache como reserva quando offline.
self.addEventListener('fetch', (e) => {
  // Comprovante compartilhado pelo menu "Compartilhar" do Android → guarda e abre o app
  if (e.request.method === 'POST' && new URL(e.request.url).pathname.endsWith('/compartilhar')) {
    e.respondWith((async () => {
      try {
        const fd = await e.request.formData();
        const c = await caches.open(SHARE_CACHE);
        for (const k of await c.keys()) await c.delete(k);
        let i = 0;
        for (const f of fd.getAll('files')) {
          if (!(f instanceof File)) continue;
          await c.put(`shared/${Date.now()}-${i++}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'comprovante') } }));
        }
      } catch { /* abre o app mesmo assim */ }
      return Response.redirect(new URL('./?compartilhado=1', self.registration.scope).href, 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;
  if (new URL(e.request.url).origin !== self.location.origin) return; // não guarda respostas da nuvem (Supabase)
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});
