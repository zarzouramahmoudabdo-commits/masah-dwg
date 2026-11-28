// قراءة وكتابة ملفات النقط: SDR (سوكيا وغيرها)، GSI (لايكا)، CSV/TXT
import { RAD } from './util.js';

const num = s => { s = String(s ?? '').trim(); if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return NaN; return parseFloat(s); };

export function detectFormat(text, name = '') {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (ext === 'sdr' || /^00NM/m.test(text) || /^0[89][A-Z0-9]{2}/m.test(text)) return 'sdr';
  if (ext === 'gsi' || /^\*?(11|41)[0-9.]{4}[+-]/m.test(text)) return 'gsi';
  return 'csv';
}

// ==== SDR ====
export function parseSDR(text, opts = {}) {
  const lines = text.split(/\r\n|\r|\n/);
  let order = opts.order || 'auto'; let angUnit = opts.angle || 'auto';
  const coords = new Map(); const stations = []; const obs = []; const info = [];
  let curStn = null, curBS = null, ht = 0, headerOrder = null, headerAng = null;
  const F = (s, a, b) => s.substring(a, b).trim();
  function fields(s, widths) { // widths: [w1,w2...] بعد أول 4 حروف
    const out = []; let p = 4; for (const w of widths) { out.push(F(s, p, p + w)); p += w; } return out;
  }
  function tryParse(s, longW, shortW, numIdx) {
    for (const W of [longW, shortW]) {
      const f = fields(s, W);
      if (numIdx.every(i => !isNaN(num(f[i])))) return f;
    }
    const tk = s.substring(4).trim().split(/\s+/);
    if (numIdx.every(i => !isNaN(num(tk[i])))) return tk;
    return null;
  }
  for (const raw of lines) {
    const s = raw.replace(/\s+$/, ''); if (s.length < 4) continue;
    const rt = s.substring(0, 2);
    if (rt === '00') {
      info.push(s.substring(4).trim());
      const m = s.match(/(\d)(\d)(\d)(\d)(\d)(\d)\s*$/);
      if (m) { headerAng = m[1]; headerOrder = m[5] === '2' ? 'EN' : 'NE'; }
    } else if (rt === '08') {
      const f = tryParse(s, [16, 16, 16, 16, 16], [4, 10, 10, 10, 16], [1, 2]);
      if (!f) continue;
      coords.set(f[0], { id: f[0], a: num(f[1]), b: num(f[2]), z: isNaN(num(f[3])) ? 0 : num(f[3]), code: (f[4] || '').trim(), src: 'sdr' });
    } else if (rt === '02') {
      const f = tryParse(s, [16, 16, 16, 16, 16, 16], [4, 10, 10, 10, 10, 16], [1, 2]);
      if (f) { curStn = { id: f[0], a: num(f[1]), b: num(f[2]), z: num(f[3]) || 0, hi: num(f[4]) || 0 }; stations.push(curStn); curBS = null; }
      else { const g = fields(s, [16]); curStn = { id: g[0] || s.substring(4, 8).trim(), hi: 0 }; stations.push(curStn); }
    } else if (rt === '03') {
      const v = num(F(s, 4, 20)); const v2 = num(F(s, 4, 14)); const t = s.substring(4).trim().split(/\s+/)[0];
      ht = !isNaN(v) ? v : !isNaN(v2) ? v2 : (num(t) || 0);
    } else if (rt === '07') {
      const f = tryParse(s, [16, 16, 16, 16], [4, 4, 10, 10], [2]);
      if (f) curBS = { stn: f[0], bs: f[1], az: num(f[2]), ha: isNaN(num(f[3])) ? 0 : num(f[3]) };
    } else if (rt === '09') {
      const f = tryParse(s, [16, 16, 16, 16, 16, 16], [4, 4, 10, 10, 10, 16], [2, 3, 4]);
      if (f) obs.push({ stn: curStn, bs: curBS, from: f[0], to: f[1], sd: num(f[2]), va: num(f[3]), ha: num(f[4]), code: (f[5] || '').trim(), ht });
    }
  }
  if (angUnit === 'auto') angUnit = headerAng === '2' ? 'gon' : 'deg';
  const ang = v => angUnit === 'gon' ? v * Math.PI / 200 : angUnit === 'dms' ? dmsToRad(v) : v * RAD;
  return { coords, stations, obs, headerOrder, info, finish };

  function finish(ord) {
    const sw = ord === 'EN';
    const P = new Map();
    for (const c of coords.values()) P.set(c.id, { id: c.id, n: sw ? c.b : c.a, e: sw ? c.a : c.b, z: c.z, code: c.code, src: 'sdr' });
    const stnXY = st => {
      if (!st) return null;
      if (st.a != null && !isNaN(st.a)) return { n: sw ? st.b : st.a, e: sw ? st.a : st.b, z: st.z || 0 };
      const p = P.get(st.id); return p ? { n: p.n, e: p.e, z: p.z } : null;
    };
    let computed = 0;
    for (const o of obs) {
      if (P.has(o.to) || isNaN(o.sd)) continue;
      const S = stnXY(o.stn); if (!S) continue;
      let corr = 0;
      if (o.bs) {
        let az = o.bs.az;
        if (isNaN(az)) { const B = P.get(o.bs.bs); if (B) az = Math.atan2(B.e - S.e, B.n - S.n) / RAD; }
        if (!isNaN(az)) corr = ang(az) - ang(o.bs.ha || 0);
      }
      const z = ang(o.va), A = ang(o.ha) + corr;
      const hd = o.sd * Math.sin(z), dz = o.sd * Math.cos(z) + (o.stn.hi || 0) - (o.ht || 0);
      P.set(o.to, { id: o.to, n: S.n + hd * Math.cos(A), e: S.e + hd * Math.sin(A), z: S.z + dz, code: o.code, src: 'obs' });
      computed++;
    }
    return { points: [...P.values()], computed };
  }
}
function dmsToRad(v) { const s = v < 0 ? -1 : 1; v = Math.abs(v); const d = Math.floor(v); const r = (v - d) * 100; const m = Math.floor(r + 1e-9); const sec = (r - m) * 100; return s * (d + m / 60 + sec / 3600) * RAD; }

// ==== GSI ====
export function parseGSI(text) {
  const pts = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const L = line.replace(/^\*/, '').trim(); if (!L) continue;
    const words = L.split(/\s+/); const p = { id: '', n: NaN, e: NaN, z: 0, code: '' };
    for (const w of words) {
      const wi = w.substring(0, 2); const unit = w.charAt(5); const val = w.substring(6);
      const sign = val.charAt(0) === '-' ? -1 : 1; const digits = val.replace(/^[+-]/, '');
      const div = { '0': 1000, '1': 1000 / 0.3048, '6': 10000, '7': 10000 / 0.3048, '8': 100000 }[unit] || 1000;
      if (wi === '11' || wi === '41') { if (wi === '11') p.id = digits.replace(/^0+(?=.)/, ''); }
      else if (wi === '81') p.e = sign * parseInt(digits, 10) / div;
      else if (wi === '82') p.n = sign * parseInt(digits, 10) / div;
      else if (wi === '83') p.z = sign * parseInt(digits, 10) / div;
      else if (wi === '71') p.code = digits.replace(/^0+(?=.)/, '');
    }
    if (p.id && !isNaN(p.n) && !isNaN(p.e)) pts.push({ ...p, src: 'gsi' });
  }
  return pts;
}

// ==== CSV / TXT ====
export function parseCSV(text, order = 'PNEZD') {
  const pts = []; let auto = 1;
  const O = order.toUpperCase();
  for (const line of text.split(/\r\n|\r|\n/)) {
    const t = line.trim(); if (!t || t.startsWith('#') || t.startsWith('//')) continue;
    const f = t.split(/\s*[,;\t]\s*|\s+/).filter(x => x !== '');
    const p = { id: '', n: NaN, e: NaN, z: 0, code: '' };
    let k = 0;
    for (const ch of O) {
      const v = f[k++];
      if (ch === 'P') p.id = v ?? '';
      else if (ch === 'N') p.n = num(v);
      else if (ch === 'E') p.e = num(v);
      else if (ch === 'Z') p.z = isNaN(num(v)) ? 0 : num(v);
      else if (ch === 'D') p.code = f.slice(k - 1).join(' ');
    }
    if (isNaN(p.n) || isNaN(p.e)) continue;
    if (!p.id) p.id = String(auto);
    auto++;
    pts.push({ ...p, src: 'csv' });
  }
  return pts;
}

// اختيار الترتيب الأقرب للوحة
export function guessSwap(pts, ext) {
  if (!ext || !pts.length) return false;
  const cx = (ext.x0 + ext.x1) / 2, cy = (ext.y0 + ext.y1) / 2;
  let a = 0, b = 0;
  for (const p of pts.slice(0, 200)) { a += Math.hypot(p.e - cx, p.n - cy); b += Math.hypot(p.n - cx, p.e - cy); }
  return b < a * 0.5;
}

// ==== كتابة ====
export function toCSV(points, order = 'PNEZD', d = 3) {
  return points.map(p => order.split('').map(c => c === 'P' ? p.id : c === 'N' ? p.n.toFixed(d) : c === 'E' ? p.e.toFixed(d) : c === 'Z' ? (+p.z || 0).toFixed(d) : (p.code || '')).join(',')).join('\r\n') + '\r\n';
}

export function toSDR(points) {
  const L = (s, w) => String(s ?? '').substring(0, w).padEnd(w, ' ');
  const R = (v, w) => String(v).substring(0, w).padStart(w, ' ');
  const d = new Date(); const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  const head = `00NMSDR33 V04-04.02    ${String(d.getDate()).padStart(2, '0')}-${mon}-${String(d.getFullYear()).slice(2)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 111111`;
  const out = [head, '10NMMASAH           121111'];
  for (const p of points) out.push('08KI' + L(p.id, 16) + R(p.n.toFixed(4), 16) + R(p.e.toFixed(4), 16) + R((+p.z || 0).toFixed(4), 16) + L(p.code, 16));
  return out.join('\r\n') + '\r\n';
}

// DXF R12 بسيط. geo = {lines:[{layer,pts:[{x,y}],closed,color}], texts:[{layer,x,y,h,rot(rad),s,color}], points:[{layer,x,y,z}]}
export function toDXF(geo, layers) {
  const o = [];
  const w = (c, v) => { o.push(String(c)); o.push(String(v)); };
  w(0, 'SECTION'); w(2, 'HEADER'); w(9, '$ACADVER'); w(1, 'AC1009'); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'TABLES');
  w(0, 'TABLE'); w(2, 'LAYER'); w(70, layers.length);
  for (const l of layers) { w(0, 'LAYER'); w(2, sanitize(l.name)); w(70, 0); w(62, l.color || 7); w(6, 'CONTINUOUS'); }
  w(0, 'ENDTAB'); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'ENTITIES');
  const f = v => (+v).toFixed(4);
  for (const L of geo.lines) {
    if (L.pts.length === 2 && !L.closed) {
      w(0, 'LINE'); w(8, sanitize(L.layer)); if (L.color) w(62, L.color);
      w(10, f(L.pts[0].x)); w(20, f(L.pts[0].y)); w(30, 0); w(11, f(L.pts[1].x)); w(21, f(L.pts[1].y)); w(31, 0);
    } else {
      w(0, 'POLYLINE'); w(8, sanitize(L.layer)); if (L.color) w(62, L.color); w(66, 1); w(10, 0); w(20, 0); w(30, 0); w(70, L.closed ? 1 : 0);
      for (const p of L.pts) { w(0, 'VERTEX'); w(8, sanitize(L.layer)); w(10, f(p.x)); w(20, f(p.y)); w(30, 0); }
      w(0, 'SEQEND'); w(8, sanitize(L.layer));
    }
  }
  for (const t of geo.texts) {
    w(0, 'TEXT'); w(8, sanitize(t.layer)); if (t.color) w(62, t.color);
    w(10, f(t.x)); w(20, f(t.y)); w(30, 0); w(40, f(t.h)); w(1, String(t.s).replace(/\n/g, ' ')); if (t.rot) w(50, (t.rot * 180 / Math.PI).toFixed(4));
  }
  for (const p of geo.points) { w(0, 'POINT'); w(8, sanitize(p.layer)); w(10, f(p.x)); w(20, f(p.y)); w(30, f(p.z || 0)); }
  w(0, 'ENDSEC'); w(0, 'EOF');
  return o.join('\r\n') + '\r\n';
}
function sanitize(n) { return String(n || '0').replace(/[<>\/\\":;?*|=,]/g, '_').substring(0, 250) || '0'; }
