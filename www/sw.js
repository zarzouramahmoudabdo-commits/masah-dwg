// Service worker: فتح سريع من الكاش مع تحديث في الخلفية
const RT = 'masah-rt';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
function timeout(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)); }
// الكاش أولاً (فتح فوري) + تحديث في الخلفية — التحديثات الجديدة بتوصل عن طريق version.json وزرار 🔄
async function swr(req, ev) {
  const c = await caches.open(RT);
  const m = await c.match(req, { ignoreSearch: req.mode === 'navigate' });
  const net = fetch(req, { cache: 'no-store' }).then(r => { if (r && r.ok) c.put(req, r.clone()); return r; });
  if (m) { ev.waitUntil(net.catch(() => { })); return m; }
  try { return await net; } catch {
    if (req.mode === 'navigate') { const i = await c.match(new URL('./index.html', self.registration.scope).href) || await c.match(self.registration.scope); if (i) return i; }
    throw new Error('offline');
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
  if (u.origin === location.origin) e.respondWith(swr(req, e));
});
