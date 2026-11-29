// أدوات حسابية وتنسيق عامة
export const PI2 = Math.PI * 2;
export const RAD = Math.PI / 180;

export function dist2(a, b) { const dx = b.x - a.x, dy = b.y - a.y; return Math.sqrt(dx * dx + dy * dy); }

// الانحراف (Azimuth) من الشمال مع عقارب الساعة، بالراديان 0..2π
export function azimuth(a, b) {
  let t = Math.atan2(b.x - a.x, b.y - a.y);
  if (t < 0) t += PI2;
  return t;
}

export function normAng(t) { t %= PI2; if (t < 0) t += PI2; return t; }

export function toDMS(rad, dec = 0) {
  let d = rad / RAD; const neg = d < 0; d = Math.abs(d);
  let deg = Math.floor(d); let mf = (d - deg) * 60; let min = Math.floor(mf);
  let sec = (mf - min) * 60;
  sec = +sec.toFixed(dec);
  if (sec >= 60) { sec = 0; min++; }
  if (min >= 60) { min = 0; deg++; }
  return (neg ? '-' : '') + deg + '°' + String(min).padStart(2, '0') + "'" + (dec ? sec.toFixed(dec).padStart(3 + dec, '0') : String(sec).padStart(2, '0')) + '"';
}

export function fmtAng(rad, mode = 'dms') {
  if (mode === 'deg') return (rad / RAD).toFixed(4) + '°';
  if (mode === 'gon') return (rad * 200 / Math.PI).toFixed(4) + 'g';
  return toDMS(rad, 1);
}

// يقبل: 45.3020 (DD.MMSS) لو dms=true أو 45°30'20" أو 45 30 20 أو 45.5
export function parseAngle(str, dmsDot = true) {
  if (str == null) return NaN;
  str = String(str).trim();
  if (!str) return NaN;
  const parts = str.replace(/[°'"dDmMsS:]/g, ' ').trim().split(/\s+/);
  if (parts.length > 1) {
    const [d, m = 0, s = 0] = parts.map(Number);
    const sg = d < 0 || str.startsWith('-') ? -1 : 1;
    return sg * (Math.abs(d) + m / 60 + s / 3600) * RAD;
  }
  const v = parseFloat(str);
  if (!dmsDot) return v * RAD;
  const sg = v < 0 ? -1 : 1; const a = Math.abs(v);
  const d = Math.floor(a); const rest = (a - d) * 100;
  const m = Math.floor(rest + 1e-9); const s = (rest - m) * 100;
  return sg * (d + m / 60 + s / 3600) * RAD;
}

export function fmtN(v, d = 3) { return (v == null || isNaN(v)) ? '—' : Number(v).toFixed(d); }

export const FEDDAN = 4200.833;
export function areaUnits(a) {
  const qirat = FEDDAN / 24, sahm = qirat / 24;
  const tot = Math.round(Math.abs(a) / sahm * 100); // بالسهم × 100
  const f = Math.floor(tot / 57600), q = Math.floor((tot % 57600) / 2400), s = (tot % 2400) / 100;
  return `${f} ف  ${q} ط  ${s.toFixed(2)} س`;
}

export function polyArea(pts) {
  let s = 0;
  for (let i = 0, n = pts.length; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; s += a.x * b.y - b.x * a.y; }
  return s / 2;
}
export function polyPerim(pts, closed = true) {
  let s = 0; const n = pts.length;
  for (let i = 0; i < n - (closed ? 0 : 1); i++) s += dist2(pts[i], pts[(i + 1) % n]);
  return s;
}
export function centroid(pts) {
  let a = 0, cx = 0, cy = 0; const n = pts.length;
  for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; const f = p.x * q.y - q.x * p.y; a += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f; }
  if (Math.abs(a) < 1e-12) { let x = 0, y = 0; pts.forEach(p => { x += p.x; y += p.y; }); return { x: x / n, y: y / n }; }
  a *= 3; return { x: cx / a, y: cy / a };
}

export function lineIntersect(a1, a2, b1, b2, segOnly = false) {
  const d = (a2.x - a1.x) * (b2.y - b1.y) - (a2.y - a1.y) * (b2.x - b1.x);
  if (Math.abs(d) < 1e-14) return null;
  const t = ((b1.x - a1.x) * (b2.y - b1.y) - (b1.y - a1.y) * (b2.x - b1.x)) / d;
  const u = ((b1.x - a1.x) * (a2.y - a1.y) - (b1.y - a1.y) * (a2.x - a1.x)) / d;
  if (segOnly && (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9)) return null;
  return { x: a1.x + t * (a2.x - a1.x), y: a1.y + t * (a2.y - a1.y), t, u };
}

// إسقاط نقطة على خط: يرجع المسافة على الخط (chainage) والإزاحة (يمين +)
export function projectOnLine(a, b, p) {
  const L = dist2(a, b); if (L < 1e-12) return { ch: 0, off: dist2(a, p), foot: { ...a } };
  const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
  const ch = (p.x - a.x) * ux + (p.y - a.y) * uy;
  const off = (p.x - a.x) * uy - (p.y - a.y) * ux; // موجب = يمين الاتجاه
  return { ch, off, foot: { x: a.x + ux * ch, y: a.y + uy * ch }, L };
}

export function closestOnSeg(ax, ay, bx, by, px, py) {
  const dx = bx - ax, dy = by - ay; const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return { x: ax + t * dx, y: ay + t * dy, t };
}

export function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ألوان AutoCAD (ACI) تقريبية
const ACI_BASE = { 1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255], 5: [0, 0, 255], 6: [255, 0, 255], 7: [255, 255, 255], 8: [128, 128, 128], 9: [192, 192, 192] };
function hsv(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c; let r, g, b;
  if (h < 60) [r, g, b] = [c, x, 0]; else if (h < 120) [r, g, b] = [x, c, 0]; else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c]; else if (h < 300) [r, g, b] = [x, 0, c]; else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
export function aciRGB(i) {
  i = Math.abs(i | 0);
  if (ACI_BASE[i]) return ACI_BASE[i];
  if (i >= 250 && i <= 255) { const g = [51, 91, 132, 173, 214, 255][i - 250]; return [g, g, g]; }
  if (i < 10 || i > 255) return [255, 255, 255];
  const h = Math.floor((i - 10) / 10) * 15; const k = (i - 10) % 10;
  const v = [1, 1, .8, .8, .6, .6, .5, .5, .3, .3][k]; const s = k % 2 ? .5 : 1;
  return hsv(h, s, v);
}
export function rgbHex([r, g, b]) { return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''); }

export function download(name, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

export function b64FromBytes(bytes) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
export function bytesFromB64(b64) {
  const s = atob(b64); const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

export function decodeText(buf) {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u); }
  catch { try { return new TextDecoder('windows-1256').decode(u); } catch { return new TextDecoder('latin1').decode(u); } }
}
