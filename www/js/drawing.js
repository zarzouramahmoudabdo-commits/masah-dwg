// تحويل بيانات اللوحة إلى نموذج عرض + فهرس مكاني + الالتقاط (OSNAP)
import { aciRGB, rgbHex, closestOnSeg, lineIntersect, PI2, RAD } from './util.js';

let NOCAP = false;
const MAXV = () => NOCAP ? Infinity : ((typeof globalThis !== 'undefined' && globalThis.__MAXV) || 3_000_000);

export function buildDrawing(src) {
  const D = {
    layers: [], layerIdx: new Map(), polys: [], texts: [], snaps: [], dots: [],
    groups: new Map(), ext: null, origin: { x: 0, y: 0 }, verts: 0, types: {}, fills: [], fvc: 0, lazy: []
  };
  const deg = src.angDeg;
  const A = v => (deg ? (+v || 0) * RAD : (+v || 0));
  const layerOf = name => {
    name = name || '0';
    let i = D.layerIdx.get(name);
    if (i === undefined) {
      i = D.layers.length; D.layerIdx.set(name, i);
      D.layers.push({ name, color: '#ffffff', visible: true, count: 0 });
    }
    return i;
  };
  for (const l of src.layers || []) {
    const i = layerOf(l.name);
    const L = D.layers[i];
    L.color = l.trueColor != null && l.trueColor >= 0 && l.trueColor < 0x1000000 && l.trueColor !== 0 ? tc(l.trueColor) : rgbHex(aciRGB(l.colorIndex || 7));
    // طبقات XREF المدمجة (اسمها فيه $0$): حالة الإطفاء جاية من الملف الأصلي المربوط، والبرامج التانية بتعرضها — فبنظهرها
    L.visible = (!l.off && !l.frozen) || /\$\d\$/.test(l.name || '');
  }
  function tc(c) { return '#' + (c & 0xffffff).toString(16).padStart(6, '0'); }
  function colorOf(e, li, blockCol) {
    if (e.trueColor != null && e.trueColor > 0 && e.trueColor < 0x1000000 && !(e.colorIndex > 0 && e.colorIndex < 256 && e.trueColor === 0)) return tc(e.trueColor);
    let ci = e.colorIndex ?? e.color ?? 256;
    if (typeof ci === 'object' && ci) ci = ci.index ?? 256;
    if (ci === 256 || ci == null) return D.layers[li].color;
    if (ci === 0) return blockCol || D.layers[li].color;
    return rgbHex(aciRGB(ci));
  }
  const blocks = src.blocks || {};
  const I = [1, 0, 0, 1, 0, 0];
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const tp = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

  function addPoly(li, col, local, closed, m, meta, force) {
    if (local.length < 4 || (!force && D.verts > MAXV()) || D.verts > MAXV() * 2) return;
    const pts = new Float64Array(local.length);
    for (let k = 0; k < local.length; k += 2) { const [x, y] = tp(m, local[k], local[k + 1]); pts[k] = x; pts[k + 1] = y; }
    if (!isFinite(pts[0]) || !isFinite(pts[1])) return;
    D.verts += pts.length / 2;
    D.polys.push({ L: li, c: col, p: pts, closed: !!closed, meta });
    D.layers[li].count++;
  }
  function snap(m, x, y, k, li) { const [X, Y] = tp(m, x, y); if (isFinite(X) && isFinite(Y)) D.snaps.push({ x: X, y: Y, k, L: li }); }
  function arcPts(cx, cy, r, a0, a1, out) {
    let sw = a1 - a0; while (sw <= 0) sw += PI2;
    const n = Math.max(6, Math.min(180, Math.ceil(sw / (4 * RAD))));
    for (let k = 0; k <= n; k++) { const a = a0 + sw * k / n; out.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
    return out;
  }
  function bulgePts(x1, y1, x2, y2, b, out) {
    const th = 4 * Math.atan(b); const dx = x2 - x1, dy = y2 - y1; const c = Math.hypot(dx, dy);
    if (c < 1e-12 || Math.abs(th) < 1e-9) return;
    const r = c / (2 * Math.sin(th / 2));
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2; const h = r * Math.cos(th / 2);
    const cx = mx - h * dy / c, cy = my + h * dx / c;
    const a0 = Math.atan2(y1 - cy, x1 - cx);
    const n = Math.max(4, Math.min(90, Math.ceil(Math.abs(th) / (5 * RAD))));
    for (let k = 1; k < n; k++) { const a = a0 + th * k / n; out.push(cx + Math.abs(r) * Math.cos(a) * 1, cy + Math.abs(r) * Math.sin(a)); }
  }
  const pt = p => p ? [+(p.x ?? p[0]) || 0, +(p.y ?? p[1]) || 0] : null;

  // حدود البلوك (مستطيل) — بديل خفيف للبلوكات لما نعدي السقف
  const bmemo = new Map();
  const bbox = (nm, depth = 0) => {
    if (bmemo.has(nm)) return bmemo.get(nm); const B = blocks[nm]; if (!B || depth > 4) return null; bmemo.set(nm, null);
    let x0 = 1e300, y0 = 1e300, x1 = -1e300, y1 = -1e300; const add = (x, y) => { if (isFinite(x) && isFinite(y)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } };
    for (const be of B.entities || []) {
      const t = String(be.type || '').toUpperCase();
      if (t === 'LINE') { const a = pt(be.startPoint || be.start), b = pt(be.endPoint || be.end); if (a && b) { add(a[0], a[1]); add(b[0], b[1]); } }
      else if (t === 'LWPOLYLINE' || t.startsWith('POLYLINE')) { for (const v of be.vertices || be.points || []) add(+(v.x ?? v[0]), +(v.y ?? v[1])); }
      else if (t === 'CIRCLE' || t === 'ARC') { const c = pt(be.center), r = +be.radius || 0; if (c) { add(c[0] - r, c[1] - r); add(c[0] + r, c[1] + r); } }
      else if (t === 'INSERT' || t === 'MINSERT') { const n2 = be.name ?? be.blockName ?? be.block; const b2 = bbox(n2, depth + 1), ip = pt(be.insertionPoint || be.position); if (b2 && ip) { const sx = be.xScale ?? 1, sy = be.yScale ?? 1; add(ip[0] + b2[0] * sx, ip[1] + b2[1] * sy); add(ip[0] + b2[2] * sx, ip[1] + b2[3] * sy); } else if (ip) add(ip[0], ip[1]); }
    }
    const r = x1 >= x0 ? [x0, y0, x1, y1] : null; bmemo.set(nm, r); return r;
  };
  // حجم السهم الافتراضي للـLEADER: نسبة من ارتفاع النص الشائع في اللوحة (زي DIMASZ≈ارتفاع النص)
  let _ad = 0;
  const arrowDef = () => {
    if (_ad) return _ad;
    const hs = []; const ents = src.entities || [];
    for (let i = 0; i < ents.length && hs.length < 4000; i++) { const x = ents[i]; const t = x && x.type; if (t === 'TEXT' || t === 'MTEXT') { const h = +(x.textHeight ?? x.height); if (h > 0 && isFinite(h)) hs.push(h); } }
    if (!hs.length) { for (const B of Object.values(blocks)) { for (const x of (B && B.entities) || []) { const t = x && x.type; if (t === 'TEXT' || t === 'MTEXT') { const h = +(x.textHeight ?? x.height); if (h > 0 && isFinite(h)) hs.push(h); } if (hs.length > 400) break; } if (hs.length > 400) break; } }
    if (!hs.length) return (_ad = 0.9);
    hs.sort((a, b) => a - b); return (_ad = Math.max(1e-6, hs[hs.length >> 1] * 1.1));
  };
  function emit(e, m, depth, blockCol, parentLayer) {
    if (!e) return;
    if (D.verts > MAXV()) { const t0 = String(e.type || '').toUpperCase(); if (t0 !== 'INSERT' && t0 !== 'MINSERT') return; }
    // عناصر مخفية (Invisible) زي الأوتوكاد ما بيعرضهاش
    if (e.invisible === true || e.invisible === 1 || e.isInvisible === true || e.visible === false || e.isVisible === false) return;
    let lname = e.layer ?? e.layerName;
    if (typeof lname === 'object' && lname) lname = lname.name;
    if ((lname === '0' || !lname) && parentLayer != null) lname = D.layers[parentLayer].name;
    const li = layerOf(lname);
    const col = colorOf(e, li, blockCol);
    const t = String(e.type || '').toUpperCase();
    (D.types[t] = D.types[t] || [0, 0])[0]++;
    switch (t) {
      case 'LINE': {
        const a = pt(e.startPoint || e.start), b = pt(e.endPoint || e.end); if (!a || !b) return;
        addPoly(li, col, [a[0], a[1], b[0], b[1]], false, m);
        snap(m, a[0], a[1], 'end', li); snap(m, b[0], b[1], 'end', li); snap(m, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 'mid', li);
        break;
      }
      case 'LWPOLYLINE': case 'POLYLINE': case 'POLYLINE2D': case 'POLYLINE3D': {
        const V = (e.vertices || e.points || []).map(v => ({ x: +(v.x ?? v[0]) || 0, y: +(v.y ?? v[1]) || 0, b: +(v.bulge || 0) }));
        if (V.length < 2) return;
        const fl = e.flag ?? e.flags ?? 0;
        const closed = !!(e.closed || (fl & 1) || (fl & 512));
        const out = [];
        const N = V.length;
        for (let k = 0; k < N; k++) {
          const v = V[k]; out.push(v.x, v.y);
          snap(m, v.x, v.y, 'end', li);
          const w = k + 1 < N ? V[k + 1] : (closed ? V[0] : null);
          if (w) {
            if (v.b) { bulgePts(v.x, v.y, w.x, w.y, v.b, out); }
            else snap(m, (v.x + w.x) / 2, (v.y + w.y) / 2, 'mid', li);
          }
        }
        if (closed && V[N - 1].b) bulgePts(V[N - 1].x, V[N - 1].y, V[0].x, V[0].y, V[N - 1].b, out);
        addPoly(li, col, out, closed, m);
        break;
      }
      case 'CIRCLE': {
        const c = pt(e.center); const r = +e.radius; if (!c || !(r > 0)) return;
        const out = arcPts(c[0], c[1], r, 0, PI2, []); out.length -= 2;
        addPoly(li, col, out, true, m, { circle: r * Math.hypot(m[0], m[1]) });
        snap(m, c[0], c[1], 'cen', li);
        for (let q = 0; q < 4; q++) snap(m, c[0] + r * Math.cos(q * Math.PI / 2), c[1] + r * Math.sin(q * Math.PI / 2), 'quad', li);
        break;
      }
      case 'ARC': {
        const c = pt(e.center); const r = +e.radius; if (!c || !(r > 0)) return;
        const a0 = A(e.startAngle), a1 = A(e.endAngle);
        const out = arcPts(c[0], c[1], r, a0, a1, []);
        addPoly(li, col, out, false, m);
        snap(m, c[0], c[1], 'cen', li);
        snap(m, out[0], out[1], 'end', li); snap(m, out[out.length - 2], out[out.length - 1], 'end', li);
        const mi = (out.length / 2) | 0; snap(m, out[mi - (mi % 2)], out[mi - (mi % 2) + 1], 'mid', li);
        break;
      }
      case 'ELLIPSE': {
        const c = pt(e.center); const ma = pt(e.majorAxisEndPoint || e.majorAxis); if (!c || !ma) return;
        const ratio = +e.axisRatio || 1; let s0 = +e.startAngle || 0, s1 = e.endAngle != null ? +e.endAngle : PI2;
        let sw = s1 - s0; while (sw <= 0) sw += PI2;
        const rot = Math.atan2(ma[1], ma[0]); const R = Math.hypot(ma[0], ma[1]); const r2 = R * ratio;
        const n = Math.max(12, Math.ceil(sw / (4 * RAD))); const out = [];
        for (let k = 0; k <= n; k++) {
          const a = s0 + sw * k / n; const x = R * Math.cos(a), y = r2 * Math.sin(a);
          out.push(c[0] + x * Math.cos(rot) - y * Math.sin(rot), c[1] + x * Math.sin(rot) + y * Math.cos(rot));
        }
        addPoly(li, col, out, Math.abs(sw - PI2) < 1e-6, m); snap(m, c[0], c[1], 'cen', li);
        break;
      }
      case 'SPLINE': {
        const out = splinePts(e);
        if (out.length >= 4) { addPoly(li, col, out, false, m); snap(m, out[0], out[1], 'end', li); snap(m, out[out.length - 2], out[out.length - 1], 'end', li); }
        break;
      }
      case 'POINT': {
        const p = pt(e.position || e.point || e.location); if (!p) return;
        const [X, Y] = tp(m, p[0], p[1]); const pp = e.position || e.point || e.location || {}; D.dots.push({ L: li, c: col, x: X, y: Y, z: +(pp.z ?? pp[2]) || 0 }); snap(m, p[0], p[1], 'node', li);
        break;
      }
      case 'SOLID': case 'TRACE': case '3DFACE': {
        const P = (e.points || e.corners || [e.corner1, e.corner2, e.corner3, e.corner4]).filter(Boolean).map(pt);
        if (P.length >= 3) addPoly(li, col, P.flat(), true, m);
        break;
      }
      case 'ATTDEF': return;
      case 'TEXT': case 'MTEXT': case 'ATTRIB': {
        if (t === 'ATTRIB' || e._attr) { const af = e.flags ?? e.flag ?? e.attributeFlags ?? e._flag ?? 0; if ((af & 1) || e.isInvisible || e.invisible) return; }
        let s = e.text ?? e.value ?? e.contents ?? ''; if (typeof s !== 'string') s = String(s);
        s = cleanText(s); if (!s.trim()) return;
        // بيانات مخزنة كنص (قوائم أرقام طويلة) — مش للعرض
        if (junkText(s)) return;
        const isM = t === 'MTEXT';
        let p = pt(isM ? (e.insertionPoint || e.startPoint) : e.startPoint || e.insertionPoint);
        let ax = 0, ay = 0;
        if (isM) {
          const at = e.attachmentPoint || 1; ax = [0, 0, .5, 1, 0, .5, 1, 0, .5, 1][at] ?? 0; ay = [0, 1, 1, 1, .5, .5, .5, 0, 0, 0][at] ?? 1;
        } else {
          const ha = e.halign ?? e.horizontalAlignment ?? 0, va = e.valign ?? e.verticalAlignment ?? 0;
          if ((ha || va) && ha !== 3 && ha !== 5) {
            const q = pt(e.endPoint || e.alignmentPoint); if (q && (q[0] || q[1])) p = q;
            ax = ha === 1 || ha === 4 ? .5 : ha === 2 ? 1 : 0; ay = va === 3 ? 1 : va === 2 || ha === 4 ? .5 : 0;
          }
        }
        if (!p) return;
        let rot = A(e.rotation);
        if (isM && e.direction && (e.direction.x || e.direction.y)) rot = Math.atan2(e.direction.y, e.direction.x);
        const h = +(e.textHeight ?? e.height ?? e.nominalTextHeight ?? 1) || 1;
        const [X, Y] = tp(m, p[0], p[1]);
        const mrot = Math.atan2(m[1], m[0]); const sy = Math.hypot(m[2], m[3]);
        D.texts.push({ L: li, c: col, x: X, y: Y, h: h * sy, rot: rot + mrot, s, ax, ay, m: isM });
        snap(m, p[0], p[1], 'ins', li);
        break;
      }
      case 'INSERT': case 'MINSERT': case 'DIMENSION': {
        if (depth > 10) return;
        const nm = e.name ?? e.blockName ?? e.block ?? (e.blockRecord && e.blockRecord.name);
        const B = blocks[nm]; if (!B) return;
        const base = pt(B.basePoint) || [0, 0];
        let im;
        if (t === 'DIMENSION') im = I;
        else {
          const ip = pt(e.insertionPoint || e.position) || [0, 0];
          const sx = e.xScale ?? e.scale?.x ?? 1, sy = e.yScale ?? e.scale?.y ?? 1; const r = A(e.rotation);
          const cs = Math.cos(r), sn = Math.sin(r);
          im = [cs * sx, sn * sx, -sn * sy, cs * sy, ip[0], ip[1]];
          im = mul(im, [1, 0, 0, 1, -base[0], -base[1]]);
          snap(m, ip[0], ip[1], 'ins', li);
        }
        const cols = Math.max(1, e.columnCount || e.numColumns || 1), rows = Math.max(1, e.rowCount || e.numRows || 1);
        const csp = e.columnSpacing || 0, rsp = e.rowSpacing || 0;
        for (let rr = 0; rr < rows; rr++) for (let cc = 0; cc < cols; cc++) {
          let mm = im;
          if (rows > 1 || cols > 1) {
            const r = A(e.rotation); const ox = cc * csp, oy = rr * rsp;
            mm = mul([1, 0, 0, 1, ox * Math.cos(r) - oy * Math.sin(r), ox * Math.sin(r) + oy * Math.cos(r)], im);
          }
          const M = mul(m, mm);
          if (D.verts > MAXV() && t !== 'DIMENSION') { const bx = bbox(nm); if (bx && bx[2] > bx[0] && bx[3] > bx[1]) {
              const n0 = D.polys.length; addPoly(li, col, [bx[0], bx[1], bx[2], bx[1], bx[2], bx[3], bx[0], bx[3]], true, M, undefined, true); D.boxed = (D.boxed || 0) + 1;
              if (D.polys.length > n0) { const c4 = [[bx[0], bx[1]], [bx[2], bx[1]], [bx[2], bx[3]], [bx[0], bx[3]]].map(q => tp(M, q[0], q[1])); D.lazy.push({ nm, M: M.slice(), li, col, bp: D.polys[D.polys.length - 1], bb: [Math.min(...c4.map(q => q[0])), Math.min(...c4.map(q => q[1])), Math.max(...c4.map(q => q[0])), Math.max(...c4.map(q => q[1]))] }); }
            } continue; }
          for (const be of B.entities) emit(be, M, depth + 1, col, li);
        }
        if (e.attribs) for (const at of e.attribs) emit({ ...at, type: 'TEXT', _attr: true }, m, depth + 1, col, li);
        break;
      }
      case 'LEADER': {
        const vs = (e.vertices || e.points || []).map(pt).filter(Boolean);
        if (vs.length < 2) break;
        addPoly(li, col, vs.flat(), false, m);
        if (e.isArrowheadEnabled ?? e.hasArrowHead ?? e.arrowHeadEnabled ?? true) {
          const P0 = tp(m, vs[0][0], vs[0][1]); let P1 = null;
          for (let k = 1; k < vs.length; k++) { const q = tp(m, vs[k][0], vs[k][1]); if (Math.hypot(q[0] - P0[0], q[1] - P0[1]) > 1e-6) { P1 = q; break; } }
          if (P1) {
            const dx = P1[0] - P0[0], dy = P1[1] - P0[1], L = Math.hypot(dx, dy); const ux = dx / L, uy = dy / L;
            const sz = Math.min(L * 0.5, e.arrowSize || arrowDef()); const w = sz * 0.17;
            const loop = new Float64Array([P0[0], P0[1], P0[0] + ux * sz - uy * w, P0[1] + uy * sz + ux * w, P0[0] + ux * sz + uy * w, P0[1] + uy * sz - ux * w]);
            D.fills.push({ L: li, c: col, solid: true, op: true, loops: [loop], bb: [Math.min(loop[0], loop[2], loop[4]), Math.min(loop[1], loop[3], loop[5]), Math.max(loop[0], loop[2], loop[4]), Math.max(loop[1], loop[3], loop[5])] });
          }
        }
        D.layers[li].count++;
        break;
      }
      case 'ACAD_TABLE': case 'TABLE': {
        // الجدول بيتخزن في بلوك مجهول (*T..) — بنرسمه كإدراج في مكان الجدول
        const hh = String(e.blockRecordHandle ?? e.blockRecord ?? '').replace(/^0x/i, '').replace(/^0+/, '').toUpperCase(); if (!hh) break;
        if (!D._bh) { D._bh = new Map(); for (const [bn, bb] of Object.entries(blocks)) if (bb && bb.handle) D._bh.set(String(bb.handle).replace(/^0x/i, '').replace(/^0+/, '').toUpperCase(), bn); }
        const bn = D._bh.get(hh); if (!bn) break;
        emit({ type: 'INSERT', name: bn, insertionPoint: e.startPoint || e.insertionPoint || { x: 0, y: 0 }, xScale: 1, yScale: 1, rotation: 0, layer: e.layer, colorIndex: e.colorIndex, trueColor: e.trueColor }, m, depth + 1, blockCol, parentLayer);
        break;
      }
      case 'WIPEOUT': case 'IMAGE': {
        // إطار القناع/الصورة: بنرسمه كحدود بس (من غير ما نخفي اللي تحته) عشان ما يختفيش أي معلم
        const P = e.position || e.insertionPoint || e.origin, u = e.uPixel || e.uVector, v = e.vPixel || e.vVector, sz = e.imageSize || { x: 1, y: 1 };
        if (!P || !u || !v) break;
        const bnd = e.clippingBoundaryPath || e.clipBoundary || e.boundary || [];
        const loc = [];
        const W = (a, b) => [(+P.x || 0) + (a + 0.5) * (+u.x || 0) * (+sz.x || 1) + (b + 0.5) * (+v.x || 0) * (+sz.y || 1), (+P.y || 0) + (a + 0.5) * (+u.y || 0) * (+sz.x || 1) + (b + 0.5) * (+v.y || 0) * (+sz.y || 1)];
        if (bnd.length >= 3) for (const q of bnd) { const w = W(+(q.x ?? q[0]) || 0, +(q.y ?? q[1]) || 0); loc.push(w[0], w[1]); }
        else if (bnd.length === 2) { const a = bnd[0], b2 = bnd[1], xs = [+(a.x ?? a[0]) || 0, +(b2.x ?? b2[0]) || 0], ys = [+(a.y ?? a[1]) || 0, +(b2.y ?? b2[1]) || 0]; for (const [x, y] of [[xs[0], ys[0]], [xs[1], ys[0]], [xs[1], ys[1]], [xs[0], ys[1]]]) { const w = W(x, y); loc.push(w[0], w[1]); } }
        else { for (const [x, y] of [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]]) { const w = W(x, y); loc.push(w[0], w[1]); } }
        addPoly(li, col, loc, true, m, undefined, true);
        break;
      }
      case 'MULTILEADER': case 'MLEADER': {
        const thM = +e.textHeight || 0; let arrow = +e.arrowheadSize || 0;
        // بعض الملفات بتخزّن arrowheadSize بقيمة خام كبيرة (مثلاً 100) — لو أكبر بكتير من النص نستخدم حجم منطقي
        if (!(arrow > 0) || (thM > 0 && arrow > thM * 6)) arrow = thM > 0 ? thM * 1.1 : arrowDef();
        for (const sec of e.leaderSections || []) {
          const dog = sec.doglegVector || { x: 1, y: 0 }, dl = +(sec.doglegLength ?? e.doglegLength) || 0;
          const last = sec.lastLeaderLinePoint ? pt(sec.lastLeaderLinePoint) : null;
          for (const ln of sec.leaderLines || []) {
            const vs = (ln.vertices || []).map(pt).filter(Boolean);
            if (last) { vs.push(last); if (dl && (e.doglegEnabled ?? true)) vs.push([last[0] + (+dog.x || 0) * dl, last[1] + (+dog.y || 0) * dl]); }
            if (vs.length < 2 || e.leaderLineType === 0) continue;
            addPoly(li, col, vs.flat(), false, m, undefined, true);
            const P0 = tp(m, vs[0][0], vs[0][1]); const q = tp(m, vs[1][0], vs[1][1]);
            const dx = q[0] - P0[0], dy = q[1] - P0[1], L = Math.hypot(dx, dy);
            if (L > 1e-9) {
              const ux = dx / L, uy = dy / L, az = Math.min(L * 0.6, arrow), w = az * 0.17;
              const loop = new Float64Array([P0[0], P0[1], P0[0] + ux * az - uy * w, P0[1] + uy * az + ux * w, P0[0] + ux * az + uy * w, P0[1] + uy * az - ux * w]);
              D.fills.push({ L: li, c: col, solid: true, op: true, loops: [loop], bb: [Math.min(loop[0], loop[2], loop[4]), Math.min(loop[1], loop[3], loop[5]), Math.max(loop[0], loop[2], loop[4]), Math.max(loop[1], loop[3], loop[5])] });
            }
          }
        }
        let s = e.textContent ?? e.text ?? ''; if (typeof s === 'string') s = cleanText(s); else s = '';
        const A0 = e.textAnchor || e.contentBasePosition;
        if (s.trim() && A0) {
          const h = +(e.textHeight) || 1; const [X, Y] = tp(m, +A0.x || 0, +A0.y || 0);
          const sy = Math.hypot(m[2], m[3]), mrot = Math.atan2(m[1], m[0]); const rot = (+e.textRotation || 0) + mrot;
          D.texts.push({ L: li, c: col, x: X, y: Y, h: h * sy, rot, s, ax: 0, ay: 1, m: true });
          snap(m, +A0.x || 0, +A0.y || 0, 'ins', li);
          if (e.textFrameEnabled) {
            const lines = s.split(/\r?\n/); const wd = Math.max(...lines.map(x => x.length)) * h * 0.6, ht = lines.length * h * 1.25, g = h * 0.3;
            const c0 = Math.cos(rot), s0 = Math.sin(rot);
            const rp = (dx, dy) => [X + (dx * c0 - dy * s0) * sy, Y + (dx * s0 + dy * c0) * sy];
            const box = [rp(-g, g), rp(wd + g, g), rp(wd + g, -ht - g), rp(-g, -ht - g)].flat();
            D.polys.push({ L: li, c: col, p: new Float64Array(box), closed: true }); D.verts += 4; D.layers[li].count++;
          }
        }
        D.layers[li].count++;
        break;
      }
      case 'HATCH': {
        if (D.fvc > MAXV() / 2) break;
        const loops = [];
        for (const bp of e.boundaryPaths || e.paths || []) {
          const out = []; let bad = false;
          const vs = bp.vertices || bp.polylineVertices || bp.points;
          if (vs && vs.length) {
            const V = vs.map(v => ({ x: +(v.x ?? v[0]) || 0, y: +(v.y ?? v[1]) || 0, b: +(v.bulge || 0) }));
            const N = V.length;
            for (let k = 0; k < N; k++) { out.push(V[k].x, V[k].y); const w = V[(k + 1) % N]; if (V[k].b && (k + 1 < N || bp.isClosed !== false)) bulgePts(V[k].x, V[k].y, w.x, w.y, V[k].b, out); }
          } else {
            const edL = bp.edges || []; for (let ei = 0; ei < edL.length; ei++) {
              const ed = edL[ei]; const ty = ed.type ?? ed.edgeType;
              if (ty === 1) { const a = pt(ed.start), b = pt(ed.end); if (a && b) { if (!out.length) out.push(a[0], a[1]); out.push(b[0], b[1]); } }
              else if (ty === 2) {
                const c = pt(ed.center), r = +ed.radius || 0; if (!c || !r) continue;
                const a0 = A(ed.startAngle), a1 = A(ed.endAngle);
                // اتجاه القوس في HATCH ملخبط بين الملفات — نجرب 3 احتمالات ونختار اللي بيكمل على الحافة اللي قبله/بعده
                const cA = arcPts(c[0], c[1], r, a0, a1, []);
                const cB = []; { const t = arcPts(c[0], c[1], r, a1, a0, []); for (let k = t.length - 2; k >= 0; k -= 2) cB.push(t[k], t[k + 1]); }
                const cC = arcPts(c[0], c[1], r, -a1, -a0, []);
                const refs = [];
                const edg = bp.edges;
                if (out.length) refs.push([out[out.length - 2], out[out.length - 1]]);
                else for (const o of [edg[ei + 1], edg[edg.length - 1]]) if (o && (o.type ?? o.edgeType) === 1) { const p1 = pt(o.start), p2 = pt(o.end); if (p1) refs.push(p1); if (p2) refs.push(p2); }
                let best = cB, bd = Infinity;
                const ccw0 = ed.isCCW ?? ed.counterClockwise ?? ed.isCounterClockwise ?? true; best = ccw0 ? cA : cB;
                for (const cd of ccw0 ? [cA, cB, cC] : [cB, cA, cC]) {
                  const f1 = [cd[0], cd[1]], f2 = [cd[cd.length - 2], cd[cd.length - 1]];
                  for (const rf of refs) { const d1 = Math.hypot(f1[0] - rf[0], f1[1] - rf[1]), d2 = Math.hypot(f2[0] - rf[0], f2[1] - rf[1]); const d = Math.min(d1, d2); if (d < bd - 1e-9) { bd = d; best = d2 < d1 ? (() => { const q = []; for (let k = cd.length - 2; k >= 0; k -= 2) q.push(cd[k], cd[k + 1]); return q; })() : cd; } }
                }
                if (refs.length && bd > 0.05 + r * 0.001) bad = true;
                for (const v of best) out.push(v);
              }
              else if (ty === 3) {
                const c = pt(ed.center), mj = pt(ed.majorAxisEndPoint || ed.major || ed.endPoint); const ra = +(ed.axisRatio ?? ed.minorToMajorRatio ?? 1);
                if (!c || !mj) continue; let a0 = A(ed.startAngle), a1 = A(ed.endAngle); const ccw = ed.isCCW ?? ed.counterClockwise ?? true; if (a1 <= a0) a1 += PI2;
                const n = 40; for (let k = 0; k <= n; k++) { const tt = ccw ? a0 + (a1 - a0) * k / n : a1 - (a1 - a0) * k / n; out.push(c[0] + Math.cos(tt) * mj[0] - Math.sin(tt) * mj[1] * ra, c[1] + Math.cos(tt) * mj[1] + Math.sin(tt) * mj[0] * ra); }
              }
              else if (ty === 4) { for (const q of ed.fitDatum || ed.fitPoints || ed.controlPoints || []) { const p2 = pt(q); if (p2) out.push(p2[0], p2[1]); } }
            }
          }
          if (!bad && out.length >= 6) {
            { let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity; for (let k = 0; k < out.length; k += 2) { if (out[k] < a0) a0 = out[k]; if (out[k] > a1) a1 = out[k]; if (out[k + 1] < b0) b0 = out[k + 1]; if (out[k + 1] > b1) b1 = out[k + 1]; }
              const gap = Math.hypot(out[0] - out[out.length - 2], out[1] - out[out.length - 1]); if (gap > 0.05 + 0.01 * Math.hypot(a1 - a0, b1 - b0)) bad = true; }
          }
          if (!bad && out.length >= 6) {
            const pts = new Float64Array(out.length);
            for (let k = 0; k < out.length; k += 2) { const [x, y] = tp(m, out[k], out[k + 1]); pts[k] = x; pts[k + 1] = y; }
            if (isFinite(pts[0]) && isFinite(pts[1])) loops.push(pts);
          }
        }
        if (!loops.length) break;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, nv = 0;
        for (const a of loops) { nv += a.length / 2; for (let k = 0; k < a.length; k += 2) { if (a[k] < x0) x0 = a[k]; if (a[k] > x1) x1 = a[k]; if (a[k + 1] < y0) y0 = a[k + 1]; if (a[k + 1] > y1) y1 = a[k + 1]; } }
        D.fvc += nv; D.fills.push({ L: li, c: col, solid: !!(e.solidFill ?? e.isSolid), loops, bb: [x0, y0, x1, y1] });
        D.layers[li].count++;
        break;
      }
      case 'MLINE': {
        const V = e.vertices || []; if (V.length < 2) return;
        const nl = Math.max(1, e.numberOfLines || (V[0].lines || []).length || 1), sc = +e.scale || 1;
        const closed = !!((e.flags ?? 0) & 2);
        for (let j = 0; j < nl; j++) {
          const out = [];
          for (const v of V) {
            const p = pt(v.vertex), mi = pt(v.miterDirection) || [0, 0];
            if (!p) continue;
            const sp = v.lines && v.lines[j] && v.lines[j].segmentParams; const off = (sp && sp.length ? +sp[0] || 0 : 0) * (nl > 1 ? sc : 0);
            out.push(p[0] + mi[0] * off, p[1] + mi[1] * off);
          }
          addPoly(li, col, out, closed, m);
        }
        for (const v of V) { const p = pt(v.vertex); if (p) snap(m, p[0], p[1], 'end', li); }
        break;
      }
      case 'MESH': {
        const Vs = (e.vertices || []).map(pt), F = e.faces || [];
        for (const f of F) { const ix = Array.isArray(f) ? f : (f.vertices || f.indices || []); const o = []; for (const i of ix) { const q = Vs[i]; if (q) o.push(q[0], q[1]); } addPoly(li, col, o, true, m); }
        break;
      }
      case 'TOLERANCE': {
        const p = pt(e.insertionPoint); const s = cleanText(String(e.text || '')).replace(/\^J/g, ' '); if (!p || !s.trim()) return;
        const [X, Y] = tp(m, p[0], p[1]); D.texts.push({ L: li, c: col, x: X, y: Y, h: arrowDef() * 1.2 * Math.hypot(m[2], m[3]), rot: Math.atan2(m[1], m[0]), s, ax: 0, ay: 0, m: false });
        break;
      }
      case 'RAY': case 'XLINE': case 'SHAPE': case 'VIEWPORT': case 'OLE2FRAME': case 'PROXY_ENTITY': case 'ARCALIGNEDTEXT': case '3DSOLID': case 'REGION': case 'BODY': {
        D.types[t][1]++;
        try { const sm = (D.unsupS = D.unsupS || {}); if (!sm[t]) sm[t] = JSON.stringify(e, (k, v) => k === 'xdata' ? undefined : (Array.isArray(v) && v.length > 5 ? v.slice(0, 5).concat(['…' + v.length]) : v)).slice(0, 700); } catch (_) { }
        break;
      }
      default: {
        D.types[t][1]++;
        // عنصر مش بيترسم: نحفظ عيّنة خام منه للتقرير 🩺 عشان يتصلّح من غير ما نحتاج اللوحة (من غير علامة على الرسم عشان ما تبوّظش حدود الشاشة)
        try {
          const sm = (D.unsupS = D.unsupS || {}); if (!sm[t]) sm[t] = JSON.stringify(e, (k, v) => k === 'xdata' ? undefined : (Array.isArray(v) && v.length > 5 ? v.slice(0, 5).concat(['…' + v.length]) : v)).slice(0, 700);
        } catch (_) { }
        break;
      }
    }
  }
  // فتح تفاصيل بلوك كان معروض كمستطيل (عند التقريب)
  D.expand = inst => {
    const sv = { polys: D.polys, texts: D.texts, snaps: D.snaps, dots: D.dots, fills: D.fills, types: D.types, verts: D.verts, fvc: D.fvc, cnt: D.layers.map(l => l.count), boxed: D.boxed, lazy: D.lazy };
    D.polys = []; D.texts = []; D.snaps = []; D.dots = []; D.fills = []; D.types = {}; D.fvc = 0; D.lazy = []; NOCAP = true;
    try { const B = blocks[inst.nm]; for (const be of (B && B.entities) || []) emit(be, inst.M, 1, inst.col, inst.li); }
    catch (_) { }
    finally {
      NOCAP = false; inst.polys = D.polys; inst.fills = D.fills;
      D.polys = sv.polys; D.texts = sv.texts; D.snaps = sv.snaps; D.dots = sv.dots; D.fills = sv.fills; D.types = sv.types; D.verts = sv.verts; D.fvc = sv.fvc; D.boxed = sv.boxed; D.lazy = sv.lazy;
      D.layers.forEach((l, i) => { if (i < sv.cnt.length) l.count = sv.cnt[i]; });
    }
    for (const p of inst.polys) { const a = p.p; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let k = 0; k < a.length; k += 2) { if (a[k] < x0) x0 = a[k]; if (a[k] > x1) x1 = a[k]; if (a[k + 1] < y0) y0 = a[k + 1]; if (a[k + 1] > y1) y1 = a[k + 1]; } p.bb = [x0, y0, x1, y1]; }
  };
  // ترتيب التحميل: الخفيف الأول والبلوكات التقيلة المتكررة (بيوت مثلاً) آخر حاجة،
  // عشان لو وصلنا لسقف النقط ميضيعش الطرق والخطوط وتتقص تفاصيل البلوكات بس
  const wmemo = new Map();
  const weigh = (nm, depth = 0) => {
    if (wmemo.has(nm)) return wmemo.get(nm); const B = blocks[nm]; if (!B || depth > 6) return 0; wmemo.set(nm, 0); let w = 0;
    for (const be of B.entities || []) {
      const t = String(be.type || '').toUpperCase();
      if (t === 'LWPOLYLINE' || t === 'POLYLINE' || t === 'POLYLINE2D' || t === 'POLYLINE3D') w += (be.vertices ? be.vertices.length : 4) + 1;
      else if (t === 'LINE') w += 2; else if (t === 'CIRCLE') w += 40; else if (t === 'ARC') w += 20; else if (t === 'ELLIPSE' || t === 'SPLINE') w += 40;
      else if (t === 'INSERT' || t === 'MINSERT') { const n2 = be.name ?? be.blockName ?? be.block ?? (be.blockRecord && be.blockRecord.name); w += weigh(n2, depth + 1) * Math.max(1, (be.columnCount || 1) * (be.rowCount || 1)); }
    }
    wmemo.set(nm, w); return w;
  };
  const ents = src.entities || []; const light = [], ins = [];
  D.srcTop = {}; for (const e of ents) { const k = String(e.type || '?').toUpperCase(); D.srcTop[k] = (D.srcTop[k] || 0) + 1; }
  D.srcInfo = { blocks: Object.keys(blocks).length, srcKeys: Object.keys(src).slice(0, 20).join(','), layouts: src.layouts ? Object.keys(src.layouts).length : 0, xref: Object.entries(blocks).filter(([, b]) => b && (b.xref || b.isXref || b.xrefPath || b.path)).map(([k]) => k).slice(0, 8) };
  for (const e of ents) {
    const t = String(e.type || '').toUpperCase();
    if (t === 'INSERT' || t === 'MINSERT') { const nm = e.name ?? e.blockName ?? e.block ?? (e.blockRecord && e.blockRecord.name); const w = weigh(nm) * Math.max(1, (e.columnCount || 1) * (e.rowCount || 1)); ins.push([w, e]); continue; }
    light.push(e);
  }
  // الأول العناصر المباشرة (خطوط، بوليلاين...) وبعدها البلوكات من الأخف للأتقل
  let sk = 0;
  for (const e of light) { if (D.verts > MAXV()) { sk++; continue; } emit(e, I, 0, null, null); }
  ins.sort((a, b) => a[0] - b[0]);
  let hv = 0; for (const [w, e] of ins) { emit(e, I, 0, null, null); if (w > 4000 && D.verts <= MAXV()) hv++; }
  if (sk) D.truncated = (D.truncated || 0) + sk;
  const nh = ins.filter(x => x[0] > 4000).length;
  if (nh) D.heavy = { n: nh, shown: hv };

  // الامتداد: نختار التجمع الرئيسي للرسم ونتجاهل العناصر البعيدة الشاذة
  let xs = [], ys = [];
  // عينة لكل عنصر (مش لكل رأس) عشان الدوائر الكثيفة ما تغلبش على الرسم
  const pstep = Math.max(1, Math.floor(D.polys.length / 40000));
  for (let j = 0; j < D.polys.length; j += pstep) {
    const a = D.polys[j].p, n = a.length;
    xs.push(a[0]); ys.push(a[1]); xs.push(a[n - 2]); ys.push(a[n - 1]);
    if (n > 8) { const m = (n / 4 | 0) * 2; xs.push(a[m]); ys.push(a[m + 1]); }
  }
  for (const t of D.texts) { xs.push(t.x); ys.push(t.y); }
  for (const d of D.dots) { xs.push(d.x); ys.push(d.y); }
  if (xs.length) {
    const full = bboxOf(xs, ys);
    D.fullExt = full;
    let idx = xs.map((_, i) => i);
    for (let it = 0; it < 8 && idx.length > 20; it++) {
      const bb = bboxOf(idx.map(i => xs[i]), idx.map(i => ys[i]));
      const G = 24, w = (bb.x1 - bb.x0) || 1, h = (bb.y1 - bb.y0) || 1;
      const cell = i => { const cx = Math.min(G - 1, Math.floor((xs[i] - bb.x0) / w * G)), cy = Math.min(G - 1, Math.floor((ys[i] - bb.y0) / h * G)); return cy * G + cx; };
      const cnts = new Map(); for (const i of idx) { const c = cell(i); cnts.set(c, (cnts.get(c) || 0) + 1); }
      // أكبر مجموعة خلايا متصلة
      const seen = new Set(); let best = null, bestN = 0;
      for (const c0 of cnts.keys()) {
        if (seen.has(c0)) continue; const comp = new Set([c0]); const st = [c0]; seen.add(c0); let n = 0;
        while (st.length) { const c = st.pop(); n += cnts.get(c); const cx = c % G, cy = (c / G) | 0;
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= G || ny >= G) continue; const k = ny * G + nx; if (cnts.has(k) && !seen.has(k)) { seen.add(k); comp.add(k); st.push(k); } } }
        if (n > bestN) { bestN = n; best = comp; }
      }
      if (best.size === cnts.size) break; // كله متصل
      // نحذف فقط العناصر البعيدة فعلاً عن التجمع الرئيسي
      const core = idx.filter(i => best.has(cell(i)));
      const cb = bboxOf(core.map(i => xs[i]), core.map(i => ys[i]));
      const m = Math.max(cb.x1 - cb.x0, cb.y1 - cb.y0, w / G) * 1.5;
      const keep = idx.filter(i => xs[i] >= cb.x0 - m && xs[i] <= cb.x1 + m && ys[i] >= cb.y0 - m && ys[i] <= cb.y1 + m);
      if (keep.length === idx.length || keep.length < idx.length * 0.75) break;
      idx = keep;
    }
    let ix = idx.map(i => xs[i]).sort((a, b) => a - b), iy = idx.map(i => ys[i]).sort((a, b) => a - b);
    const q = ix.length > 300 ? 0.005 : 0; const lo = Math.floor(ix.length * q), hi = Math.max(lo, Math.ceil(ix.length * (1 - q)) - 1);
    D.ext = { x0: ix[lo], x1: ix[hi], y0: iy[lo], y1: iy[hi] };
    D.origin = { x: (D.ext.x0 + D.ext.x1) / 2, y: (D.ext.y0 + D.ext.y1) / 2 };
  }
  // نصوص عملاقة بالنسبة للرسم (غالباً بيانات مخفية) — نشيلها
  if (D.ext) { const sz = Math.max(D.ext.x1 - D.ext.x0, D.ext.y1 - D.ext.y0); if (sz > 0) D.texts = D.texts.filter(t => t.h < sz * 0.35); }
  for (const p of D.polys) { const a = p.p; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let k = 0; k < a.length; k += 2) { const x = a[k], y = a[k + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } p.bb = [x0, y0, x1, y1]; }
  buildPaths(D);
  buildIndex(D);
  return D;
}

function bboxOf(xs, ys) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < xs.length; i++) { const x = xs[i], y = ys[i]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return { x0, y0, x1, y1 }; }

export function buildPaths(D) {
  D.groups = new Map();
  const ox = D.origin.x, oy = D.origin.y;
  for (const p of D.polys) {
    const key = p.L + '|' + p.c;
    let g = D.groups.get(key);
    if (!g) { g = { L: p.L, c: p.c, items: [] }; D.groups.set(key, g); }
    g.items.push(p);
  }
}

function splinePts(e) {
  const P = (e.controlPoints || []).map(p => [+p.x || 0, +p.y || 0]);
  const F = (e.fitPoints || []).map(p => [+p.x || 0, +p.y || 0]);
  const U = e.knots || e.knotValues || [];
  const p = e.degree || 3;
  if (P.length > p && U.length === P.length + p + 1) {
    const out = []; const n = P.length;
    const u0 = U[p], u1 = U[n]; const N = Math.min(2000, Math.max(16, n * 10));
    for (let s = 0; s <= N; s++) {
      let u = u0 + (u1 - u0) * s / N; if (s === N) u -= 1e-10 * (u1 - u0);
      let k = p; while (k < n - 1 && u >= U[k + 1]) k++;
      const d = []; for (let j = 0; j <= p; j++) d.push(P[j + k - p].slice());
      for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
        const i = j + k - p; const den = U[i + p - r + 1] - U[i]; const al = den ? (u - U[i]) / den : 0;
        d[j][0] = (1 - al) * d[j - 1][0] + al * d[j][0]; d[j][1] = (1 - al) * d[j - 1][1] + al * d[j][1];
      }
      out.push(d[p][0], d[p][1]);
    }
    return out;
  }
  return (F.length >= 2 ? F : P).flat();
}

export function cleanText(s) {
  return s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\[Pp]/g, '\n').replace(/\\S([^;]*?)[\^/#]([^;]*?);/g, '$1/$2')
    .replace(/\\[ACcFfHhQTW][^;]*;/g, '').replace(/\\[LlOoKk]/g, '')
    .replace(/\\~/g, ' ').replace(/[{}]/g, '').replace(/\\\\/g, '\\')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoOkK]/g, '').replace(/%%%/g, '%');
}

// ===== فهرس مكاني =====
function buildIndex(D) {
  // حجم الخلية من كثافة الرسم الفعلي (مش من أبعد عنصر شاذ) عشان الالتقاط يفضل سريع في اللوح الكبيرة
  const e = D.ext || D.fullExt || { x0: 0, y0: 0, x1: 1, y1: 1 };
  let nseg0 = 0; for (const p of D.polys) nseg0 += p.p.length / 2;
  const ew = Math.max(e.x1 - e.x0, 1e-6), eh = Math.max(e.y1 - e.y0, 1e-6), w = Math.max(ew, eh);
  const cs = Math.max(Math.sqrt(ew * eh * 6 / Math.max(nseg0 + D.snaps.length / 2, 1)), w / 2048, 1e-6);
  const G = { cs, x0: e.x0, y0: e.y0, snaps: new Map(), segs: new Map(), big: [] };
  const key = (i, j) => i * 2097152 + j;
  D.snaps.forEach((s, idx) => {
    const k = key(Math.floor((s.x - G.x0) / cs), Math.floor((s.y - G.y0) / cs));
    let a = G.snaps.get(k); if (!a) G.snaps.set(k, a = []); a.push(idx);
  });
  // المقاطع
  let nseg = 0; for (const p of D.polys) nseg += p.p.length / 2 - 1 + (p.closed ? 1 : 0);
  const S = new Float64Array(nseg * 4); const SP = new Int32Array(nseg); let si = 0;
  D.polys.forEach((p, pi) => {
    const a = p.p; const n = a.length / 2;
    for (let k = 0; k < n - (p.closed ? 0 : 1); k++) {
      const k2 = (k + 1) % n;
      S[si * 4] = a[k * 2]; S[si * 4 + 1] = a[k * 2 + 1]; S[si * 4 + 2] = a[k2 * 2]; S[si * 4 + 3] = a[k2 * 2 + 1]; SP[si] = pi;
      const i0 = Math.floor((Math.min(S[si * 4], S[si * 4 + 2]) - G.x0) / cs), i1 = Math.floor((Math.max(S[si * 4], S[si * 4 + 2]) - G.x0) / cs);
      const j0 = Math.floor((Math.min(S[si * 4 + 1], S[si * 4 + 3]) - G.y0) / cs), j1 = Math.floor((Math.max(S[si * 4 + 1], S[si * 4 + 3]) - G.y0) / cs);
      const add = (i, j) => { const kk = key(i, j); let ar = G.segs.get(kk); if (!ar) G.segs.set(kk, ar = []); if (ar[ar.length - 1] !== si) ar.push(si); };
      if (!isFinite(i0 + i1 + j0 + j1) || (i1 - i0) + (j1 - j0) > 3000) G.big.push(si);
      else if (i0 === i1 || j0 === j1) { for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) add(i, j); }
      else { // تتبع الخلايا اللي المقطع بيعدي عليها فعلاً (للخطوط المايلة)
        const ax = (S[si * 4] - G.x0) / cs, ay = (S[si * 4 + 1] - G.y0) / cs, bx = (S[si * 4 + 2] - G.x0) / cs, by = (S[si * 4 + 3] - G.y0) / cs;
        let i = Math.floor(ax), j = Math.floor(ay); const ie = Math.floor(bx), je = Math.floor(by);
        const dx = bx - ax, dy = by - ay, sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
        const tdx = Math.abs(1 / dx), tdy = Math.abs(1 / dy);
        let tx = (dx > 0 ? (i + 1 - ax) : (ax - i)) * tdx, ty = (dy > 0 ? (j + 1 - ay) : (ay - j)) * tdy;
        add(i, j); let guard = 0;
        while ((i !== ie || j !== je) && guard++ < 7000) { if (tx < ty) { tx += tdx; i += sx; } else { ty += tdy; j += sy; } add(i, j); }
      }
      si++;
    }
  });
  G.S = S; G.SP = SP;
  D.grid = G;
}

function cellsAround(G, x, y, r) {
  r = Math.min(r, G.cs * 25); // في الزوم البعيد نكتفي باللي حوالين الإصبع
  const i0 = Math.floor((x - r - G.x0) / G.cs), i1 = Math.floor((x + r - G.x0) / G.cs);
  const j0 = Math.floor((y - r - G.y0) / G.cs), j1 = Math.floor((y + r - G.y0) / G.cs);
  const out = [];
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.push(i * 2097152 + j);
  return out;
}

export function segsNear(D, x, y, r) {
  const G = D.grid; if (!G) return [];
  const cells = cellsAround(G, x, y, r); const set = new Set(G.big);
  if (cells) for (const k of cells) { const a = G.segs.get(k); if (a) for (const s of a) set.add(s); }
  const res = [];
  for (const s of set) {
    const P0 = D.polys[G.SP[s]]; if (P0.gone || P0.fh || !D.layers[P0.L].visible) continue;
    const S = G.S; const c = closestOnSeg(S[s * 4], S[s * 4 + 1], S[s * 4 + 2], S[s * 4 + 3], x, y);
    const d = Math.hypot(c.x - x, c.y - y);
    if (d <= r) res.push({ s, d, x: c.x, y: c.y });
  }
  res.sort((a, b) => a.d - b.d);
  return res;
}

// الالتقاط: modes = Set من end, mid, cen, quad, int, ins, node, near
export function snapQuery(D, x, y, r, modes) {
  if (!D || !D.grid) return null;
  const G = D.grid; let best = null;
  const cells = cellsAround(G, x, y, r);
  if (cells) for (const k of cells) {
    const a = G.snaps.get(k); if (!a) continue;
    for (const idx of a) {
      const s = D.snaps[idx]; if (!modes.has(s.k)) continue;
      if (!D.layers[s.L].visible) continue;
      const d = Math.hypot(s.x - x, s.y - y);
      if (d <= r && (!best || d < best.d) && (!D.fv || D.fv(s))) best = { x: s.x, y: s.y, k: s.k, d };
    }
  }
  let NR = null; const nearAll = () => NR || (NR = segsNear(D, x, y, r));
  if (modes.has('int')) {
    const near = nearAll().slice(0, 120); const S = G.S;
    for (let a = 0; a < near.length; a++) for (let b = a + 1; b < near.length; b++) {
      const s1 = near[a].s, s2 = near[b].s;
      const p = lineIntersect({ x: S[s1 * 4], y: S[s1 * 4 + 1] }, { x: S[s1 * 4 + 2], y: S[s1 * 4 + 3] }, { x: S[s2 * 4], y: S[s2 * 4 + 1] }, { x: S[s2 * 4 + 2], y: S[s2 * 4 + 3] }, true);
      if (!p) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= r && (!best || d < best.d * 0.999)) {
        // تجاهل التقاطع عند نهاية مشتركة (يغطيه end)
        if (best && best.k === 'end' && Math.hypot(best.x - p.x, best.y - p.y) < r * 0.05) continue;
        best = { x: p.x, y: p.y, k: 'int', d };
      }
    }
  }
  if (!best && modes.has('near')) {
    const n = nearAll()[0];
    if (n) best = { x: n.x, y: n.y, k: 'near', d: n.d };
  }
  return best;
}

export function pickPoly(D, x, y, r) {
  const n = segsNear(D, x, y, r)[0];
  return n ? D.grid.SP[n.s] : -1;
}

// نص بيانات (قوائم أرقام مفصولة بفواصل) مش للعرض
function junkText(s) {
  if (s.length > 40 && /^[\d.,;:\s+\-eE]+$/.test(s)) return true;
  const commas = (s.match(/[,;]/g) || []).length;
  if (commas >= 4) {
    const num = (s.match(/[\d.,;\s+\-]/g) || []).length;
    if (num / s.length >= 0.8) return true;
  }
  return false;
}

// كل مقاطع اللوحة الظاهرة داخل مستطيل → [{A,B,pi}]
export function segsInBox(D, x0, y0, x1, y1) {
  const G = D && D.grid; if (!G) return [];
  const i0 = Math.floor((x0 - G.x0) / G.cs), i1 = Math.floor((x1 - G.x0) / G.cs);
  const j0 = Math.floor((y0 - G.y0) / G.cs), j1 = Math.floor((y1 - G.y0) / G.cs);
  const set = new Set(G.big);
  if ((i1 - i0 + 1) * (j1 - j0 + 1) <= 70000) { for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const a = G.segs.get(i * 2097152 + j); if (a) for (const q of a) set.add(q); } }
  else for (const a of G.segs.values()) for (const q of a) set.add(q);
  const out = [], S = G.S;
  for (const q of set) {
    const P0 = D.polys[G.SP[q]]; if (P0.gone || P0.fh || !D.layers[P0.L].visible) continue;
    const k = q * 4, ax = S[k], ay = S[k + 1], bx = S[k + 2], by = S[k + 3];
    if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) continue;
    out.push({ A: { x: ax, y: ay }, B: { x: bx, y: by }, pi: G.SP[q] });
  }
  return out;
}
