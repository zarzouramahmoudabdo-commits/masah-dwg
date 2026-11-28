// Service worker: الشبكة أولاً لملفات التطبيق، والكاش أولاً لمحرك DWG
const RT = 'masah-rt';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
function timeout(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)); }
async function netFirst(req) {
  const c = await caches.open(RT);
  try {
    const r = await Promise.race([fetch(req, { cache: 'no-store' }), timeout(4000)]);
    if (r && r.ok) c.put(req, r.clone());
    return r;
  } catch {
    const m = await c.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (m) return m;
    if (req.mode === 'navigate') { const i = await c.match(new URL('./index.html', self.registration.scope).href) || await c.match(self.registration.scope); if (i) return i; }
    return fetch(req);
  }
}
async function cacheFirst(req) {
  const c = await caches.open(RT); const m = await c.match(req); if (m) return m;
  const r = await fetch(req); if (r && (r.ok || r.type === 'opaque')) c.put(req, r.clone()); return r;
}
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.pathname.endsWith('version.json') || u.hostname === 'api.github.com') return;
  if (u.hostname.includes('jsdelivr') || u.pathname.includes('/vendor/')) { e.respondWith(cacheFirst(req)); return; }
  if (u.origin === location.origin) e.respondWith(netFirst(req));
});
