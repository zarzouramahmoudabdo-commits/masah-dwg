// تحويل إحداثيات GPS (WGS84) لأنظمة الإحداثيات المستخدمة في مصر
const WGS = { a: 6378137, f: 1 / 298.257223563 };
const HEL = { a: 6378200, f: 1 / 298.3 }; // Helmert 1906 (Egypt 1907)
const D2R = Math.PI / 180;

export const CRS = {
  red: { t: 'الحزام الأحمر (مصر 1907)', ell: HEL, sh: [-130, 110, -13], lat0: 30, lon0: 31, k: 1, fe: 615000, fn: 810000 },
  purple: { t: 'الحزام البنفسجي', ell: HEL, sh: [-130, 110, -13], lat0: 30, lon0: 27, k: 1, fe: 700000, fn: 200000 },
  xpurple: { t: 'البنفسجي الممتد', ell: HEL, sh: [-130, 110, -13], lat0: 30, lon0: 27, k: 1, fe: 700000, fn: 1200000 },
  blue: { t: 'الحزام الأزرق', ell: HEL, sh: [-130, 110, -13], lat0: 30, lon0: 35, k: 1, fe: 300000, fn: 1100000 },
  utm36: { t: 'UTM 36 شمال (WGS84)', ell: WGS, sh: null, lat0: 0, lon0: 33, k: 0.9996, fe: 500000, fn: 0 },
  utm35: { t: 'UTM 35 شمال (WGS84)', ell: WGS, sh: null, lat0: 0, lon0: 27, k: 0.9996, fe: 500000, fn: 0 },
  utm37: { t: 'UTM 37 شمال (WGS84)', ell: WGS, sh: null, lat0: 0, lon0: 39, k: 0.9996, fe: 500000, fn: 0 }
};

function toECEF(lat, lon, h, E) {
  const e2 = E.f * (2 - E.f), s = Math.sin(lat), N = E.a / Math.sqrt(1 - e2 * s * s);
  return [(N + h) * Math.cos(lat) * Math.cos(lon), (N + h) * Math.cos(lat) * Math.sin(lon), (N * (1 - e2) + h) * s];
}
function fromECEF(X, Y, Z, E) {
  const e2 = E.f * (2 - E.f), p = Math.hypot(X, Y), lon = Math.atan2(Y, X);
  let lat = Math.atan2(Z, p * (1 - e2)), h = 0;
  for (let i = 0; i < 6; i++) { const s = Math.sin(lat), N = E.a / Math.sqrt(1 - e2 * s * s); h = p / Math.cos(lat) - N; lat = Math.atan2(Z, p * (1 - e2 * N / (N + h))); }
  return [lat, lon, h];
}
function arc(lat, a, e2) {
  const e4 = e2 * e2, e6 = e4 * e2;
  return a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * lat - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * lat)
    + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * lat) - (35 * e6 / 3072) * Math.sin(6 * lat));
}
function tm(lat, lon, c) {
  const { a, f } = c.ell, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const s = Math.sin(lat), co = Math.cos(lat), N = a / Math.sqrt(1 - e2 * s * s);
  const T = Math.tan(lat) ** 2, C = ep2 * co * co, A = (lon - c.lon0 * D2R) * co;
  const M = arc(lat, a, e2), M0 = arc(c.lat0 * D2R, a, e2);
  const x = c.k * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120);
  const y = c.k * (M - M0 + N * Math.tan(lat) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
  return { e: c.fe + x, n: c.fn + y };
}
// latDeg, lonDeg من الـ GPS → {e, n} في النظام المختار
export function project(latDeg, lonDeg, key) {
  const c = CRS[key]; if (!c) return null;
  let lat = latDeg * D2R, lon = lonDeg * D2R;
  if (c.sh) { const [X, Y, Z] = toECEF(lat, lon, 0, WGS); [lat, lon] = fromECEF(X - c.sh[0], Y - c.sh[1], Z - c.sh[2], c.ell); }
  return tm(lat, lon, c);
}
// اختيار النظام اللي بيوقّع الموقع جوه حدود الشغل
export function guessCRS(latDeg, lonDeg, ext, margin = 3000) {
  if (!ext) return null;
  let best = null;
  for (const k of Object.keys(CRS)) {
    const p = project(latDeg, lonDeg, k);
    const dx = Math.max(ext.x0 - p.e, 0, p.e - ext.x1), dy = Math.max(ext.y0 - p.n, 0, p.n - ext.y1);
    const d = Math.hypot(dx, dy);
    if (d <= margin && (!best || d < best.d)) best = { k, d };
  }
  return best && best.k;
}
function itm(x, y, c) {
  const { a, f } = c.ell, e2 = f * (2 - f), ep2 = e2 / (1 - e2), e4 = e2 * e2, e6 = e4 * e2;
  const M = arc(c.lat0 * D2R, a, e2) + (y - c.fn) / c.k;
  const mu = M / (a * (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256)), e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s = Math.sin(p1), co = Math.cos(p1), C1 = ep2 * co * co, T1 = Math.tan(p1) ** 2, N1 = a / Math.sqrt(1 - e2 * s * s), R1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, D = (x - c.fe) / (N1 * c.k);
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
  const lon = c.lon0 * D2R + (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / co;
  return [lat, lon];
}
// {e, n} في النظام → {lat, lon} WGS84 بالدرجات
export function unproject(e, n, key) {
  const c = CRS[key]; if (!c) return null;
  let [lat, lon] = itm(e, n, c);
  if (c.sh) { const [X, Y, Z] = toECEF(lat, lon, 0, c.ell); [lat, lon] = fromECEF(X + c.sh[0], Y + c.sh[1], Z + c.sh[2], WGS); }
  return { lat: lat / D2R, lon: lon / D2R };
}
