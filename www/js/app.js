// مساح DWG — التطبيق الرئيسي
import * as U from './util.js';
import { parseDXF } from './dxf.js';
import { parseDWG } from './dwg.js';
import { buildDrawing, snapQuery, pickPoly, segsNear } from './drawing.js';
import * as PT from './points.js';
import * as N from './native.js';
import * as ST from './store.js';
import * as UP from './update.js';

const $ = s => document.querySelector(s);
const cv = $('#cv'); const ctx = cv.getContext('2d');
const DEF = {
  dec: 3, ang: 'dms', csv: 'PNEZD', showIds: true, showZ: false, showCode: false, ptSize: 5, light: false,
  aim: true, snapOn: true, snapModes: ['pnt', 'end', 'mid', 'cen', 'int', 'node', 'ins', 'quad', 'near'],
  feddan: true, labelPx: 12, prefix: '', nextId: 1
};
function loadSet() { try { return JSON.parse(localStorage.getItem('masah_set') || '{}'); } catch { return {}; } }
const S = {
  D: null, dname: '', points: [], objs: [], view: { cx: 0, cy: 0, s: 1 }, tool: null,
  set: { ...DEF, ...loadSet() }, show: { drawing: true, pts: true, lines: true, dims: true, areas: true, txt: true, dtext: true },
  undo: [], redo: [], hover: null, aim: null, flash: null, ptMap: new Map(), measure: null
};
const saveSet = () => { try { localStorage.setItem('masah_set', JSON.stringify(S.set)); } catch { } };
let W = 0, H = 0, DPR = 1, dirty = false;
const fmt = v => U.fmtN(v, S.set.dec);
const fA = r => U.fmtAng(r, S.set.ang);

// ================= أدوات عامة للواجهة =================
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }
function busy(on, txt) { $('#busy').hidden = !on; if (txt) $('#busyTxt').textContent = txt; }
function redraw() { if (!dirty) { dirty = true; requestAnimationFrame(render); } }

function sheet(title, html, onMount) {
  const w = $('#sheetWrap'), s = $('#sheet');
  s.innerHTML = `<h3>${title}<button class="x" data-close>✕</button></h3>${html}`;
  w.hidden = false;
  s.querySelectorAll('[data-close]').forEach(b => b.onclick = closeSheet);
  w.onclick = e => { if (e.target === w) closeSheet(); };
  onMount && onMount(s);
  return s;
}
function closeSheet() { $('#sheetWrap').hidden = true; $('#sheet').innerHTML = ''; }

// fields: [{k,label,type,value,options,ph,half}]
function form(title, fields, ok = 'موافق', extra = '') {
  return new Promise(res => {
    let html = '';
    for (const f of fields) {
      if (f.type === 'row') { html += `<div class="row${f.items.length}">` + f.items.map(fi => fieldHtml(fi)).join('') + '</div>'; continue; }
      html += fieldHtml(f);
    }
    html += extra + `<div class="acts"><button class="btn" data-close>إلغاء</button><button class="btn pri" id="fOk">${ok}</button></div>`;
    const s = sheet(title, html);
    const done = v => { res(v); };
    s.querySelector('[data-close]:not(.x)').onclick = () => { closeSheet(); done(null); };
    s.querySelector('.x').onclick = () => { closeSheet(); done(null); };
    $('#sheetWrap').onclick = e => { if (e.target.id === 'sheetWrap') { closeSheet(); done(null); } };
    const first = s.querySelector('input:not([type=checkbox]),textarea'); if (first) setTimeout(() => first.focus(), 80);
    const submit = () => {
      const v = {}; s.querySelectorAll('[data-k]').forEach(i => v[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value);
      closeSheet(); done(v);
    };
    s.querySelector('#fOk').onclick = submit;
    s.querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); }));
  });
}
function fieldHtml(f) {
  const v = U.esc(f.value ?? '');
  if (f.type === 'select') return `<div class="fld"><label>${f.label}</label><select data-k="${f.k}">${f.options.map(o => `<option value="${U.esc(o[0])}" ${String(o[0]) === String(f.value) ? 'selected' : ''}>${U.esc(o[1])}</option>`).join('')}</select></div>`;
  if (f.type === 'checkbox') return `<label class="chk"><input type="checkbox" data-k="${f.k}" ${f.value ? 'checked' : ''}> ${f.label}</label>`;
  if (f.type === 'textarea') return `<div class="fld"><label>${f.label}</label><textarea data-k="${f.k}" rows="3">${v}</textarea></div>`;
  const mode = f.type === 'num' ? 'inputmode="decimal" dir="ltr"' : f.type === 'ltr' ? 'dir="ltr"' : '';
  return `<div class="fld"><label>${f.label}</label><input data-k="${f.k}" value="${v}" ${mode} placeholder="${U.esc(f.ph || '')}"></div>`;
}
function confirmBox(msg, ok = 'نعم') {
  return new Promise(res => {
    const s = sheet('تأكيد', `<p>${msg}</p><div class="acts"><button class="btn" id="cNo">لا</button><button class="btn bad" id="cYes">${ok}</button></div>`);
    s.querySelector('#cNo').onclick = () => { closeSheet(); res(false); };
    s.querySelector('#cYes').onclick = () => { closeSheet(); res(true); };
    s.querySelector('.x').onclick = () => { closeSheet(); res(false); };
  });
}
function menu(title, items) {
  return new Promise(res => {
    const s = sheet(title, `<div class="menu">${items.map((it, i) => `<button data-i="${i}"><span style="font-size:20px">${it.ic || ''}</span><span>${it.t}${it.sub ? `<small>${it.sub}</small>` : ''}</span></button>`).join('')}</div>`);
    s.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { closeSheet(); res(items[+b.dataset.i]); });
    s.querySelector('.x').onclick = () => { closeSheet(); res(null); };
  });
}

function showResult(title, rows, btns = []) {
  const r = $('#result');
  r.innerHTML = `<h4>${title}</h4><table>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table><div class="rb">${btns.map((b, i) => `<button class="btn sm ${b.pri ? 'pri' : ''}" data-i="${i}">${b.t}</button>`).join('')}<button class="btn sm" data-copy>نسخ</button><button class="btn sm" data-x>إغلاق</button></div>`;
  r.hidden = false;
  r.querySelectorAll('[data-i]').forEach(b => b.onclick = () => btns[+b.dataset.i].fn());
  r.querySelector('[data-x]').onclick = hideResult;
  r.querySelector('[data-copy]').onclick = () => {
    const txt = title + '\n' + rows.map(([a, b]) => a + ': ' + String(b).replace(/<[^>]+>/g, '')).join('\n');
    navigator.clipboard?.writeText(txt).then(() => toast('تم النسخ')).catch(() => toast('تعذر النسخ'));
  };
}
function hideResult() { $('#result').hidden = true; S.measure = null; redraw(); }

// ================= العرض والإحداثيات =================
function resize() {
  const r = cv.getBoundingClientRect(); DPR = window.devicePixelRatio || 1;
  W = r.width; H = r.height; cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); redraw();
}
const w2s = (x, y) => [W / 2 + (x - S.view.cx) * S.view.s, H / 2 - (y - S.view.cy) * S.view.s];
const s2w = (sx, sy) => [S.view.cx + (sx - W / 2) / S.view.s, S.view.cy - (sy - H / 2) / S.view.s];

function zoomTo(ext, pad = 0.08) {
  if (!ext) return;
  let w = ext.x1 - ext.x0, h = ext.y1 - ext.y0;
  if (w < 1e-6 && h < 1e-6) { w = h = 20; }
  S.view.cx = (ext.x0 + ext.x1) / 2; S.view.cy = (ext.y0 + ext.y1) / 2;
  S.view.s = Math.min(W / (w || h) , H / (h || w)) * (1 - pad * 2);
  if (!isFinite(S.view.s) || S.view.s <= 0) S.view.s = 1;
  redraw();
}
function ptsExt(pts) {
  if (!pts.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { if (p.e < x0) x0 = p.e; if (p.e > x1) x1 = p.e; if (p.n < y0) y0 = p.n; if (p.n > y1) y1 = p.n; }
  return { x0, y0, x1, y1 };
}
function unionExt(a, b) { if (!a) return b; if (!b) return a; return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }; }
function zoomExtents() { zoomTo(unionExt(S.D && S.show.drawing ? S.D.ext : null, ptsExt(S.points))); }
function zoomAt(sx, sy, f) {
  const [wx, wy] = s2w(sx, sy); S.view.s *= f;
  S.view.cx = wx - (sx - W / 2) / S.view.s; S.view.cy = wy + (sy - H / 2) / S.view.s; redraw();
}

// ================= المراجع والنقط =================
function reindex() { S.ptMap = new Map(S.points.map(p => [String(p.id), p])); }
function refOf(p) { return p.pid != null ? { p: String(p.pid), x: p.x, y: p.y, z: p.z } : { x: p.x, y: p.y, z: p.z }; }
function res(r) {
  if (r.p != null) { const q = S.ptMap.get(r.p); if (q) return { x: q.e, y: q.n, z: q.z, pid: q.id }; }
  return { x: r.x, y: r.y, z: r.z };
}
function peekId() { let n = S.set.nextId || 1; while (S.ptMap.has(S.set.prefix + n)) n++; return S.set.prefix + n; }
function nextId() {
  let n = S.set.nextId || 1;
  const used = S.ptMap;
  while (used.has(S.set.prefix + n)) n++;
  S.set.nextId = n + 1; saveSet();
  return S.set.prefix + n;
}
function addPoint(p) {
  const id = String(p.id ?? nextId());
  const ex = S.ptMap.get(id);
  if (ex) { Object.assign(ex, { n: p.n, e: p.e, z: p.z ?? ex.z, code: p.code ?? ex.code }); return ex; }
  const q = { id, n: +p.n, e: +p.e, z: +(p.z || 0), code: p.code || '', src: p.src || 'user' };
  S.points.push(q); S.ptMap.set(id, q); return q;
}
function snapshot() {
  S.undo.push(JSON.stringify({ p: S.points, o: S.objs }));
  if (S.undo.length > 80) S.undo.shift();
  S.redo.length = 0;
}
function restore(js) { const o = JSON.parse(js); S.points = o.p; S.objs = o.o; reindex(); changed(false); }
function undo() { if (!S.undo.length) return toast('لا يوجد ما يمكن التراجع عنه'); S.redo.push(JSON.stringify({ p: S.points, o: S.objs })); restore(S.undo.pop()); toast('تم التراجع'); }
function redoF() { if (!S.redo.length) return toast('لا يوجد'); S.undo.push(JSON.stringify({ p: S.points, o: S.objs })); restore(S.redo.pop()); toast('تمت الإعادة'); }
let saveT;
function changed(snap = true) {
  updateEmpty(); redraw();
  clearTimeout(saveT); saveT = setTimeout(() => ST.put('project', { points: S.points, objs: S.objs }), 500);
}
function updateEmpty() { $('#empty').style.display = (S.D || S.points.length || S.objs.length) ? 'none' : 'flex'; }

// ================= الالتقاط =================
const snapR = () => (S.lastPtr === 'mouse' ? 14 : 26);
function pickAt(sx, sy) {
  const [wx, wy] = s2w(sx, sy); const r = snapR() / S.view.s;
  const modes = new Set(S.set.snapModes);
  let best = null;
  if (S.show.pts && (modes.has('pnt') || !S.set.snapOn)) {
    for (const p of S.points) {
      const d = Math.hypot(p.e - wx, p.n - wy);
      if (d < r && (!best || d < best.d)) best = { x: p.e, y: p.n, z: p.z, pid: p.id, k: 'pnt', d };
    }
    if (best) return best;
  }
  if (S.set.snapOn) {
    if (modes.has('end')) for (const o of S.objs) {
      const refs = o.t === 'dim' ? [o.a, o.b] : o.t === 'text' ? [] : o.v;
      for (const rf of refs) { const q = res(rf); const d = Math.hypot(q.x - wx, q.y - wy); if (d < r && (!best || d < best.d)) best = { ...q, k: 'end', d }; }
    }
    if (best) return best;
    if (S.D && S.show.drawing) { const s = snapQuery(S.D, wx, wy, r, modes); if (s) return s; }
  }
  return { x: wx, y: wy, k: null };
}

// ================= الرسم =================
function render() {
  dirty = false;
  const light = S.set.light;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = light ? '#ffffff' : '#14181e'; ctx.fillRect(0, 0, W, H);
  const V = S.view; const D = S.D;
  const adj = c => light ? (c === '#ffffff' ? '#000000' : c === '#ffff00' ? '#b59a00' : c) : (c === '#000000' ? '#ffffff' : c);
  if (D && S.show.drawing) {
    ctx.lineWidth = 1; ctx.lineJoin = 'round';
    const vx0 = V.cx - W / 2 / V.s, vx1 = V.cx + W / 2 / V.s, vy0 = V.cy - H / 2 / V.s, vy1 = V.cy + H / 2 / V.s;
    const minSz = 0.6 / V.s, s = V.s, hw = W / 2, hh = H / 2, cx = V.cx, cy = V.cy;
    const M = 4000, bx0 = -M, by0 = -M, bx1 = W + M, by1 = H + M;
    for (const g of D.groups.values()) {
      if (!D.layers[g.L].visible) continue;
      ctx.strokeStyle = adj(g.c); ctx.beginPath();
      for (const p of g.items) {
        const b = p.bb; if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
        if (b[2] - b[0] < minSz && b[3] - b[1] < minSz) continue;
        const a = p.p, n = a.length; let px = hw + (a[0] - cx) * s, py = hh - (a[1] - cy) * s; let pen = false;
        const seg = (x1, y1, x2, y2) => {
          if (x1 >= bx0 && x1 <= bx1 && y1 >= by0 && y1 <= by1 && x2 >= bx0 && x2 <= bx1 && y2 >= by0 && y2 <= by1) { if (!pen) { ctx.moveTo(x1, y1); pen = true; } ctx.lineTo(x2, y2); return; }
          // قص المقطع على حدود الشاشة (Liang–Barsky)
          let t0 = 0, t1 = 1; const dx = x2 - x1, dy = y2 - y1;
          for (const [pp, qq] of [[-dx, x1 - bx0], [dx, bx1 - x1], [-dy, y1 - by0], [dy, by1 - y1]]) {
            if (pp === 0) { if (qq < 0) { pen = false; return; } continue; }
            const r = qq / pp; if (pp < 0) { if (r > t1) { pen = false; return; } if (r > t0) t0 = r; } else { if (r < t0) { pen = false; return; } if (r < t1) t1 = r; }
          }
          ctx.moveTo(x1 + t0 * dx, y1 + t0 * dy); ctx.lineTo(x1 + t1 * dx, y1 + t1 * dy); pen = t1 === 1;
        };
        for (let k = 2; k < n; k += 2) { const x = hw + (a[k] - cx) * s, y = hh - (a[k + 1] - cy) * s; seg(px, py, x, y); px = x; py = y; }
        if (p.closed && n > 4) seg(px, py, hw + (a[0] - cx) * s, hh - (a[1] - cy) * s);
      }
      ctx.stroke();
    }
    for (const d of D.dots) {
      if (!D.layers[d.L].visible) continue; const [x, y] = w2s(d.x, d.y);
      if (x < -5 || y < -5 || x > W + 5 || y > H + 5) continue; ctx.fillStyle = adj(d.c); ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
    if (S.show.dtext) drawTexts(D, adj);
  }
  drawObjs(adj);
  if (S.show.pts) drawPoints();
  drawTool();
  drawSnap();
}

function drawTexts(D, adj) {
  const s = S.view.s; ctx.textBaseline = 'alphabetic';
  for (const t of D.texts) {
    const hp = t.h * s; if (hp < 3.5 || hp > 3000) continue;
    if (!D.layers[t.L].visible) continue;
    const [x, y] = w2s(t.x, t.y);
    const R = hp * Math.max(4, t.s.length) * 0.8;
    if (x < -R || y < -R || x > W + R || y > H + R) continue;
    ctx.save(); ctx.translate(x, y); if (t.rot) ctx.rotate(-t.rot);
    ctx.fillStyle = adj(t.c); ctx.font = `${hp}px sans-serif`;
    const lines = t.s.split('\n'); const lh = hp * 1.35;
    let y0 = t.ay === 1 ? hp : t.ay === .5 ? hp / 2 - (lines.length - 1) * lh / 2 : -(lines.length - 1) * lh;
    ctx.direction = 'ltr';
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i]; let dx = 0;
      if (t.ax) dx = -ctx.measureText(ln).width * t.ax;
      ctx.fillText(ln, dx, y0 + i * lh);
    }
    ctx.restore();
  }
}

function drawPoints() {
  const sz = S.set.ptSize; const lp = S.set.labelPx; const light = S.set.light;
  ctx.font = `${lp}px sans-serif`; ctx.textBaseline = 'middle'; ctx.direction = 'ltr';
  const many = S.points.length > 3000 && S.view.s < 0.5;
  for (const p of S.points) {
    const [x, y] = w2s(p.e, p.n);
    if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;
    const sel = S.flash && S.flash === p.id;
    ctx.strokeStyle = sel ? '#ff4d6d' : (p.src === 'check' ? '#ff9f1c' : (light ? '#d00000' : '#ff5a5f')); ctx.lineWidth = sel ? 2.5 : 1.5;
    ctx.beginPath(); ctx.moveTo(x - sz, y); ctx.lineTo(x + sz, y); ctx.moveTo(x, y - sz); ctx.lineTo(x, y + sz); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, sz * 0.55, 0, U.PI2); ctx.stroke();
    if (many) continue;
    let ly = y - lp * 0.6;
    ctx.fillStyle = light ? '#003a8c' : '#7fd1ff';
    if (S.set.showIds) { ctx.fillText(p.id, x + sz + 3, ly); ly += lp * 1.15; }
    ctx.fillStyle = light ? '#1b6e20' : '#9be564';
    if (S.set.showZ) { ctx.fillText((+p.z || 0).toFixed(S.set.dec > 2 ? 2 : S.set.dec), x + sz + 3, ly); ly += lp * 1.15; }
    ctx.fillStyle = light ? '#7a4a00' : '#ffd166';
    if (S.set.showCode && p.code) ctx.fillText(p.code, x + sz + 3, ly);
  }
}

function strokePts(pts, closed) {
  ctx.beginPath();
  pts.forEach((p, i) => { const [x, y] = w2s(p.x, p.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  if (closed) ctx.closePath();
}
function drawObjs(adj) {
  const light = S.set.light;
  for (let i = 0; i < S.objs.length; i++) {
    const o = S.objs[i]; const sel = S.selObj === i;
    if (o.t === 'area' && S.show.areas) {
      const P = o.v.map(res); strokePts(P, true);
      ctx.fillStyle = light ? 'rgba(0,140,120,.12)' : 'rgba(47,179,154,.16)'; ctx.fill();
      ctx.strokeStyle = sel ? '#ff4d6d' : '#2fb39a'; ctx.lineWidth = sel ? 2.5 : 1.6; ctx.stroke();
      const c = U.centroid(P); const [x, y] = w2s(c.x, c.y); const a = Math.abs(U.polyArea(P));
      ctx.font = `bold ${S.set.labelPx + 1}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.direction = 'rtl';
      ctx.fillStyle = light ? '#005f50' : '#bff5ea';
      ctx.fillText(`${fmt(a)} م²`, x, y);
      if (S.set.feddan) { ctx.font = `${S.set.labelPx}px sans-serif`; ctx.fillText(U.areaUnits(a), x, y + S.set.labelPx + 3); }
      ctx.textAlign = 'start'; ctx.direction = 'ltr';
    } else if (o.t === 'line' && S.show.lines) {
      const P = o.v.map(res); strokePts(P, o.closed);
      ctx.strokeStyle = sel ? '#ff4d6d' : (light ? '#c77700' : '#ffd166'); ctx.lineWidth = sel ? 2.6 : 1.8; ctx.stroke();
    } else if (o.t === 'dim' && S.show.dims) {
      drawDim(res(o.a), res(o.b), o.off || 0, sel ? '#ff4d6d' : (light ? '#0057b8' : '#8ecbff'));
    } else if (o.t === 'text' && S.show.txt) {
      const [x, y] = w2s(o.x, o.y); const hp = Math.max(6, o.h * S.view.s);
      if (hp > 2000) continue;
      ctx.save(); ctx.translate(x, y); ctx.rotate(-(o.rot || 0)); ctx.font = `${hp}px sans-serif`; ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = sel ? '#ff4d6d' : (light ? '#222' : '#ffffff'); ctx.direction = 'rtl'; ctx.textAlign = 'right';
      ctx.fillText(o.s, 0, 0); ctx.restore(); ctx.textAlign = 'start';
    }
  }
}
function drawDim(a, b, off, color) {
  const L = U.dist2(a, b); if (L < 1e-9) return;
  const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L; const nx = -uy, ny = ux;
  const A = { x: a.x + nx * off, y: a.y + ny * off }, B = { x: b.x + nx * off, y: b.y + ny * off };
  const [ax, ay] = w2s(a.x, a.y), [bx, by] = w2s(b.x, b.y), [Ax, Ay] = w2s(A.x, A.y), [Bx, By] = w2s(B.x, B.y);
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.2;
  const ext = 4; const sg = Math.sign(off) || 1; const ex = -ny * 0 + nx * sg, ey = ny * sg;
  ctx.beginPath();
  if (Math.abs(off) * S.view.s > 2) { ctx.moveTo(ax, ay); ctx.lineTo(Ax + ex * ext, Ay - ey * ext); ctx.moveTo(bx, by); ctx.lineTo(Bx + ex * ext, By - ey * ext); }
  ctx.moveTo(Ax, Ay); ctx.lineTo(Bx, By); ctx.stroke();
  // أسهم
  const sx = (Bx - Ax), sy = (By - Ay); const sl = Math.hypot(sx, sy) || 1; const dx = sx / sl, dy = sy / sl; const as = 8;
  for (const [px, py, d] of [[Ax, Ay, 1], [Bx, By, -1]]) {
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + d * dx * as - dy * as * 0.3, py + d * dy * as + dx * as * 0.3); ctx.lineTo(px + d * dx * as + dy * as * 0.3, py + d * dy * as - dx * as * 0.3); ctx.closePath(); ctx.fill();
  }
  let ang = Math.atan2(dy, dx); if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
  ctx.save(); ctx.translate((Ax + Bx) / 2, (Ay + By) / 2); ctx.rotate(ang);
  ctx.font = `bold ${S.set.labelPx}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.direction = 'ltr';
  const txt = fmt(L); const tw = ctx.measureText(txt).width;
  ctx.fillStyle = S.set.light ? 'rgba(255,255,255,.8)' : 'rgba(20,24,30,.75)'; ctx.fillRect(-tw / 2 - 2, -S.set.labelPx - 4, tw + 4, S.set.labelPx + 2);
  ctx.fillStyle = color; ctx.fillText(txt, 0, -3); ctx.restore(); ctx.textAlign = 'start';
}

const SNAP_NAMES = { pnt: 'نقطة', end: 'نهاية', mid: 'منتصف', cen: 'مركز', int: 'تقاطع', node: 'نقطة', ins: 'إدراج', quad: 'ربع', near: 'أقرب' };
function drawSnap() {
  const h = S.hover; if (!h) return;
  const [x, y] = w2s(h.x, h.y);
  if (S.aim) {
    const [fx, fy] = S.aim.finger;
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(S.aim.x, S.aim.y); ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = S.set.light ? '#000' : '#fff'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(S.aim.x - 26, S.aim.y); ctx.lineTo(S.aim.x + 26, S.aim.y); ctx.moveTo(S.aim.x, S.aim.y - 26); ctx.lineTo(S.aim.x, S.aim.y + 26); ctx.stroke();
  }
  if (!h.k) return;
  ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 2; const r = 7;
  ctx.beginPath();
  if (h.k === 'end' || h.k === 'pnt' || h.k === 'node') ctx.rect(x - r, y - r, r * 2, r * 2);
  else if (h.k === 'mid') { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r); ctx.lineTo(x - r, y + r); ctx.closePath(); }
  else if (h.k === 'cen' || h.k === 'quad') ctx.arc(x, y, r, 0, U.PI2);
  else if (h.k === 'int') { ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); }
  else if (h.k === 'ins') { ctx.rect(x - r, y - r, r, r); ctx.rect(x, y, r, r); }
  else { ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y - r); ctx.lineTo(x - r, y + r); ctx.lineTo(x + r, y + r); ctx.closePath(); }
  ctx.stroke();
  ctx.font = '11px sans-serif'; ctx.fillStyle = '#ffe14d'; ctx.direction = 'rtl'; ctx.textBaseline = 'top';
  ctx.fillText(SNAP_NAMES[h.k] + (h.pid != null ? ' ' + h.pid : ''), x - 10, y + 10); ctx.direction = 'ltr';
}

// ================= الأدوات =================
const TOOLS = {};
function rubber(picks, extra, closed) {
  const P = [...picks]; if (extra) P.push(extra);
  if (P.length < 2) return;
  strokePts(P, closed && P.length > 2); ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]);
}
function markPicks(P) { ctx.fillStyle = '#ffe14d'; for (const p of P) { const [x, y] = w2s(p.x, p.y); ctx.fillRect(x - 3, y - 3, 6, 6); } }

TOOLS.select = {
  prompt: () => 'اضغط على نقطة أو خط أو مساحة لعرض بياناتها • إصبعين للتحريك والتكبير',
  tap(t, sx, sy) { selectAt(sx, sy); }
};
TOOLS.dist = {
  prompt: t => t.picks.length ? 'اختر النقطة الثانية' : 'اختر النقطة الأولى للقياس',
  pick(t, p) { t.picks.push(p); if (t.picks.length === 2) { distResult(t.picks[0], t.picks[1]); S.measure = { a: t.picks[0], b: t.picks[1] }; t.picks = []; } },
  draw(t) { if (S.measure) { strokePts([S.measure.a, S.measure.b]); ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 2; ctx.stroke(); markPicks([S.measure.a, S.measure.b]); } rubber(t.picks, S.hover); markPicks(t.picks); }
};
function distResult(a, b, title = 'نتيجة القياس') {
  const dE = b.x - a.x, dN = b.y - a.y; const hd = Math.hypot(dE, dN);
  const hasZ = a.z != null && b.z != null && !isNaN(a.z) && !isNaN(b.z);
  const dZ = hasZ ? b.z - a.z : null; const az = U.azimuth(a, b);
  const rows = [];
  if (a.pid != null || b.pid != null) rows.push(['من ← إلى', `${a.pid ?? '•'} → ${b.pid ?? '•'}`]);
  rows.push(['المسافة الأفقية', fmt(hd)], ['ΔE (شرقي)', fmt(dE)], ['ΔN (شمالي)', fmt(dN)]);
  if (hasZ) rows.push(['ΔZ (فرق منسوب)', fmt(dZ)], ['المسافة المائلة', fmt(Math.hypot(hd, dZ))], ['الميل %', hd > 0 ? (dZ / hd * 100).toFixed(2) + '%' : '—']);
  rows.push(['الانحراف (Azimuth)', fA(az)], ['الانحراف العكسي', fA(U.normAng(az + Math.PI))]);
  showResult(title, rows, [{ t: 'إضافة بُعد', pri: true, fn: () => { snapshot(); S.objs.push({ t: 'dim', a: refOf(a), b: refOf(b), off: 0 }); changed(); toast('تمت إضافة البُعد'); } }, { t: 'توصيل خط', fn: () => { snapshot(); S.objs.push({ t: 'line', v: [refOf(a), refOf(b)] }); changed(); toast('تم التوصيل'); } }]);
}
TOOLS.dim = {
  prompt: t => ['اختر بداية البُعد', 'اختر نهاية البُعد', 'حدد مكان خط البُعد (الإزاحة)'][t.picks.length],
  pick(t, p) {
    t.picks.push(p);
    if (t.picks.length === 3) {
      const [a, b, c] = t.picks; const pr = U.projectOnLine(a, b, c);
      snapshot(); S.objs.push({ t: 'dim', a: refOf(a), b: refOf(b), off: -pr.off }); t.picks = []; changed();
    }
  },
  draw(t) {
    if (t.picks.length === 1) rubber(t.picks, S.hover);
    if (t.picks.length === 2 && S.hover) { const pr = U.projectOnLine(t.picks[0], t.picks[1], S.hover); drawDim(t.picks[0], t.picks[1], -pr.off, '#ffe14d'); }
    markPicks(t.picks);
  }
};
TOOLS.line = {
  prompt: t => t.picks.length ? `نقطة ${t.picks.length + 1} — الطول: ${fmt(U.polyPerim(t.picks, false))}` : 'اختر أول نقطة للتوصيل',
  pick(t, p) { t.picks.push(p); },
  buttons: t => [
    t.picks.length >= 2 && { t: 'إنهاء ✓', pri: true, fn: () => finishLine(t, false) },
    t.picks.length >= 3 && { t: 'إغلاق ⬠', fn: () => finishLine(t, true) },
    t.picks.length && { t: 'رجوع ↶', fn: () => { t.picks.pop(); refreshTool(); } }
  ],
  enter: t => t.picks.length >= 2 && finishLine(t, false),
  draw(t) { rubber(t.picks, S.hover); markPicks(t.picks); }
};
function finishLine(t, closed) {
  snapshot(); S.objs.push({ t: 'line', v: t.picks.map(refOf), closed }); t.picks = []; changed(); refreshTool();
  toast(closed ? 'تم رسم شكل مغلق' : 'تم التوصيل');
}
TOOLS.area = {
  prompt: t => t.obj ? 'اضغط على شكل مغلق في اللوحة (بولي لاين / دائرة)' : t.picks.length >= 3 ? `المساحة الحالية: ${fmt(Math.abs(U.polyArea(t.picks)))} م²` : 'اختر رؤوس قطعة الأرض بالترتيب',
  pick(t, p) { t.picks.push(p); },
  tap(t, sx, sy) {
    if (!t.obj) return false;
    const [wx, wy] = s2w(sx, sy);
    const near = S.D ? segsNear(S.D, wx, wy, snapR() / S.view.s) : [];
    const hit = near.find(n => S.D.polys[S.D.grid.SP[n.s]].closed) || near[0];
    const pi = hit ? S.D.grid.SP[hit.s] : -1;
    if (pi < 0) { toast('لم يتم العثور على شكل'); return true; }
    const poly = S.D.polys[pi]; const P = []; for (let k = 0; k < poly.p.length; k += 2) P.push({ x: poly.p[k], y: poly.p[k + 1] });
    S.measure = { poly: P };
    areaResult(P, poly.meta && poly.meta.circle ? Math.PI * poly.meta.circle ** 2 : null, poly.closed);
    return true;
  },
  buttons: t => [
    t.picks.length >= 3 && { t: 'حساب ✓', pri: true, fn: () => finishArea(t) },
    t.picks.length && { t: 'رجوع ↶', fn: () => { t.picks.pop(); refreshTool(); } },
    S.D && { t: t.obj ? 'بالنقاط' : 'من شكل باللوحة', fn: () => { t.obj = !t.obj; t.picks = []; refreshTool(); } }
  ],
  enter: t => t.picks.length >= 3 && finishArea(t),
  draw(t) {
    if (S.measure && S.measure.poly) { strokePts(S.measure.poly, true); ctx.fillStyle = 'rgba(255,225,77,.18)'; ctx.fill(); ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 2; ctx.stroke(); }
    if (t.picks.length >= 2) { const P = [...t.picks]; if (S.hover) P.push(S.hover); strokePts(P, true); ctx.fillStyle = 'rgba(255,225,77,.15)'; ctx.fill(); }
    rubber(t.picks, S.hover, true); markPicks(t.picks);
  }
};
function areaResult(P, exact, closed = true) {
  const a = exact ?? Math.abs(U.polyArea(P)); const per = U.polyPerim(P, true);
  const rows = [['المساحة', fmt(a) + ' م²']];
  if (S.set.feddan) rows.push(['بالفدان', U.areaUnits(a)]);
  rows.push(['المساحة بالهكتار', (a / 10000).toFixed(4)], ['المحيط', fmt(per)], ['عدد الرؤوس', P.length]);
  if (!closed) rows.push(['ملاحظة', 'الشكل غير مغلق — تم إغلاقه حسابياً']);
  showResult('حساب المساحة', rows, [{ t: 'حفظ على اللوحة', pri: true, fn: () => { snapshot(); S.objs.push({ t: 'area', v: P.map(p => refOf(p)) }); changed(); hideResult(); toast('تم حفظ المساحة'); } }]);
}
function finishArea(t) {
  const P = t.picks; areaResult(P);
  const r = $('#result'); const b = r.querySelector('[data-i="0"]');
  b.onclick = () => { snapshot(); S.objs.push({ t: 'area', v: P.map(refOf) }); changed(); hideResult(); toast('تم حفظ المساحة'); };
  S.measure = { poly: [...P] }; t.picks = []; refreshTool();
}
TOOLS.angle = {
  prompt: t => ['اختر النقطة الأولى (الضلع الأول)', 'اختر رأس الزاوية', 'اختر النقطة الثالثة (الضلع الثاني)'][t.picks.length],
  pick(t, p) {
    t.picks.push(p);
    if (t.picks.length === 3) {
      const [a, v, b] = t.picks; const cw = U.normAng(U.azimuth(v, b) - U.azimuth(v, a));
      const inner = cw > Math.PI ? U.PI2 - cw : cw;
      showResult('الزاوية', [['الزاوية الداخلية', fA(inner)], ['الزاوية مع عقارب الساعة', fA(cw)], ['الزاوية الخارجية', fA(U.PI2 - inner)], ['انحراف الضلع 1', fA(U.azimuth(v, a))], ['انحراف الضلع 2', fA(U.azimuth(v, b))]]);
      S.measure = { ang: [a, v, b] }; t.picks = [];
    }
  },
  draw(t) {
    if (S.measure && S.measure.ang) { strokePts(S.measure.ang); ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 2; ctx.stroke(); }
    rubber(t.picks, S.hover); markPicks(t.picks);
  }
};
TOOLS.id = {
  prompt: () => 'اختر أي نقطة لمعرفة إحداثياتها',
  pick(t, p) {
    S.measure = { pt: p };
    const rows = [['E (شرقي)', fmt(p.x)], ['N (شمالي)', fmt(p.y)]];
    if (p.z != null && !isNaN(p.z)) rows.push(['Z (منسوب)', fmt(p.z)]);
    if (p.pid != null) rows.unshift(['رقم النقطة', p.pid]);
    if (p.k) rows.push(['نوع الالتقاط', SNAP_NAMES[p.k]]);
    showResult('إحداثيات', rows, p.pid == null ? [{ t: 'إضافة كنقطة', pri: true, fn: () => addPointDialog(p) }] : []);
  },
  draw() { if (S.measure && S.measure.pt) markPicks([S.measure.pt]); }
};
TOOLS.addpt = {
  prompt: () => 'اضغط مكان النقطة الجديدة (مع الالتقاط) أو أدخل الإحداثيات',
  pick(t, p) { addPointDialog(p); },
  buttons: () => [{ t: 'إدخال إحداثيات', pri: true, fn: () => addPointDialog(null) }]
};
async function addPointDialog(p) {
  const id = peekId();
  const v = await form('نقطة جديدة', [
    { type: 'row', items: [{ k: 'id', label: 'رقم النقطة', value: id, type: 'ltr' }, { k: 'code', label: 'الكود / الوصف', value: '' }] },
    { type: 'row', items: [{ k: 'e', label: 'E شرقي', value: p ? p.x.toFixed(4) : '', type: 'num' }, { k: 'n', label: 'N شمالي', value: p ? p.y.toFixed(4) : '', type: 'num' }, { k: 'z', label: 'Z منسوب', value: p && p.z != null ? (+p.z).toFixed(3) : '0', type: 'num' }] }
  ], 'إضافة');
  if (!v) return;
  const e = parseFloat(v.e), n = parseFloat(v.n);
  if (isNaN(e) || isNaN(n)) return toast('إحداثيات غير صحيحة');
  if (S.ptMap.has(v.id) && !(await confirmBox(`النقطة ${U.esc(v.id)} موجودة. استبدال إحداثياتها؟`, 'استبدال'))) return;
  snapshot(); addPoint({ id: v.id || nextId(), e, n, z: parseFloat(v.z) || 0, code: v.code });
  const m = /^(.*?)(\d+)$/.exec(v.id); if (m) { S.set.prefix = m[1]; S.set.nextId = +m[2] + 1; saveSet(); }
  changed(); toast('تمت إضافة النقطة ' + v.id);
}
TOOLS.move = {
  prompt: t => t.picks.length ? `حدد المكان الجديد للنقطة ${t.picks[0].pid}` : 'اختر نقطة (من نقط المساحة) لتحريكها',
  pick(t, p) {
    if (!t.picks.length) { if (p.pid == null) return toast('اختر نقطة مساحة (علامة +)'); t.picks.push(p); refreshTool(); return; }
    const q = S.ptMap.get(String(t.picks[0].pid)); if (!q) { t.picks = []; return; }
    snapshot(); q.e = p.x; q.n = p.y; if (p.z != null && p.pid != null && p.pid !== q.id) q.z = p.z;
    t.picks = []; changed(); toast(`تم تحريك النقطة ${q.id}`); refreshTool();
  },
  draw(t) { rubber(t.picks, S.hover); markPicks(t.picks); }
};
TOOLS.erase = {
  prompt: () => 'اضغط على العنصر المراد مسحه (خط، بُعد، مساحة، نص، نقطة)',
  async tap(t, sx, sy) {
    const h = hitTest(sx, sy);
    if (!h) { toast('لا يوجد عنصر هنا'); return true; }
    if (h.pt) { if (!(await confirmBox(`مسح النقطة ${U.esc(h.pt.id)}؟`, 'مسح'))) return true; snapshot(); S.points = S.points.filter(p => p !== h.pt); reindex(); }
    else { snapshot(); S.objs.splice(h.obj, 1); S.selObj = null; }
    changed(); toast('تم المسح'); return true;
  }
};
TOOLS.perp = {
  prompt: t => ['اختر بداية خط المرجع', 'اختر نهاية خط المرجع', 'اختر النقطة لحساب إزاحتها (يمكن تكرارها)'][Math.min(t.picks.length, 2)],
  pick(t, p) {
    if (t.picks.length < 2) { t.picks.push(p); refreshTool(); return; }
    const [a, b] = t.picks; const r = U.projectOnLine(a, b, p);
    t.last = { p, foot: r.foot };
    const rows = [['المسافة على الخط (Chainage)', fmt(r.ch)], ['الإزاحة العمودية', fmt(Math.abs(r.off)) + (Math.abs(r.off) < 1e-9 ? '' : r.off > 0 ? ' يمين' : ' يسار')], ['طول خط المرجع', fmt(r.L)], ['E القدم', fmt(r.foot.x)], ['N القدم', fmt(r.foot.y)]];
    if (r.ch < 0 || r.ch > r.L) rows.push(['ملاحظة', 'القدم خارج حدود الخط']);
    showResult('إزاحة من خط', rows, [{ t: 'إضافة نقطة القدم', fn: () => addPointDialog({ ...r.foot }) }, { t: 'بُعد الإزاحة', fn: () => { snapshot(); S.objs.push({ t: 'dim', a: refOf(r.foot), b: refOf(p), off: 0 }); changed(); } }]);
  },
  buttons: t => [t.picks.length >= 2 && { t: 'خط مرجع جديد', fn: () => { t.picks = []; t.last = null; refreshTool(); } }],
  draw(t) {
    if (t.picks.length >= 2) {
      const [a, b] = t.picks; strokePts([a, b]); ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 2; ctx.stroke();
      const q = t.last || (S.hover && { p: S.hover, foot: U.projectOnLine(a, b, S.hover).foot });
      if (q) { strokePts([q.foot, q.p]); ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]); markPicks([q.foot]); }
    } else rubber(t.picks, S.hover);
    markPicks(t.picks);
  }
};
TOOLS.polar = {
  prompt: t => t.picks.length ? 'اختر نقطة رجوع (Backsight) أو اضغط «انحراف ومسافة»' : 'اختر نقطة الأساس (المحطة)',
  pick(t, p) {
    t.picks.push(p);
    if (t.picks.length === 2) polarDialog(t, t.picks[0], t.picks[1]); else refreshTool();
  },
  buttons: t => [t.picks.length === 1 && { t: 'انحراف ومسافة', pri: true, fn: () => polarDialog(t, t.picks[0], null) }],
  draw(t) { rubber(t.picks, S.hover); markPicks(t.picks); }
};
async function polarDialog(t, base, bs) {
  const id = peekId();
  const v = await form(bs ? 'رصد قطبي من نقطة رجوع' : 'رصد قطبي (انحراف + مسافة)', [
    { k: 'a', label: bs ? 'الزاوية الأفقية من الرجوع (DD.MMSS) مع عقارب الساعة' : 'الانحراف من الشمال (DD.MMSS أو 45 30 20)', type: 'ltr', ph: '45.3020' },
    { type: 'row', items: [{ k: 'd', label: 'المسافة الأفقية', type: 'num' }, { k: 'dz', label: 'فرق المنسوب (اختياري)', type: 'num', value: '0' }] },
    { type: 'row', items: [{ k: 'id', label: 'رقم النقطة', value: id, type: 'ltr' }, { k: 'code', label: 'الكود' }] }
  ], 'حساب وإضافة');
  t.picks = []; refreshTool();
  if (!v) return;
  let A = U.parseAngle(v.a, true); const d = parseFloat(v.d);
  if (isNaN(A) || isNaN(d)) return toast('أدخل الزاوية والمسافة');
  if (bs) A = U.normAng(U.azimuth(base, bs) + A);
  const e = base.x + d * Math.sin(A), n = base.y + d * Math.cos(A);
  snapshot(); const q = addPoint({ id: v.id || nextId(), e, n, z: (base.z || 0) + (parseFloat(v.dz) || 0), code: v.code });
  S.objs.push({ t: 'line', v: [refOf(base), { p: q.id, x: e, y: n }] });
  const m = /^(.*?)(\d+)$/.exec(q.id); if (m) { S.set.prefix = m[1]; S.set.nextId = +m[2] + 1; saveSet(); }
  changed(); showResult('نقطة قطبية', [['رقم النقطة', q.id], ['الانحراف', fA(A)], ['E', fmt(e)], ['N', fmt(n)], ['Z', fmt(q.z)]]);
}
TOOLS.inter = {
  prompt: t => ['الخط الأول: النقطة 1', 'الخط الأول: النقطة 2', 'الخط الثاني: النقطة 1', 'الخط الثاني: النقطة 2'][t.picks.length],
  pick(t, p) {
    t.picks.push(p);
    if (t.picks.length === 4) {
      const [a, b, c, d] = t.picks; const x = U.lineIntersect(a, b, c, d);
      t.done = [...t.picks]; t.picks = [];
      if (!x) return showResult('تقاطع خطين', [['النتيجة', 'الخطان متوازيان']]);
      S.measure = { pt: x };
      showResult('تقاطع خطين', [['E', fmt(x.x)], ['N', fmt(x.y)], ['داخل الخط الأول', x.t >= 0 && x.t <= 1 ? 'نعم' : 'لا (امتداد)'], ['داخل الخط الثاني', x.u >= 0 && x.u <= 1 ? 'نعم' : 'لا (امتداد)']], [{ t: 'إضافة كنقطة', pri: true, fn: () => addPointDialog({ x: x.x, y: x.y }) }]);
    }
    refreshTool();
  },
  draw(t) {
    const P = t.picks;
    if (P.length >= 2) { strokePts([P[0], P[1]]); ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 1.5; ctx.stroke(); }
    if (P.length === 1) rubber(P, S.hover); if (P.length === 3) rubber([P[2]], S.hover);
    if (t.done && !P.length) { const [a, b, c, d] = t.done; strokePts([a, b]); ctx.strokeStyle = '#ffe14d'; ctx.stroke(); strokePts([c, d]); ctx.stroke(); }
    if (S.measure && S.measure.pt) markPicks([S.measure.pt]);
    markPicks(P);
  }
};
TOOLS.divide = {
  prompt: t => t.picks.length ? 'اختر نهاية الخط' : 'اختر بداية الخط المراد تقسيمه',
  async pick(t, p) {
    t.picks.push(p); if (t.picks.length < 2) { refreshTool(); return; }
    const [a, b] = t.picks; t.picks = []; refreshTool();
    const L = U.dist2(a, b);
    const v = await form(`تقسيم خط طوله ${fmt(L)}`, [{ type: 'row', items: [{ k: 'n', label: 'عدد الأجزاء', type: 'num', value: '2' }, { k: 'step', label: 'أو كل مسافة (م)', type: 'num' }] }, { k: 'code', label: 'كود النقط', value: 'DIV' }], 'إنشاء النقط');
    if (!v) return;
    const st = parseFloat(v.step); const ts = [];
    if (st > 0) for (let d = st; d < L - 1e-9; d += st) ts.push(d / L);
    else { const n = Math.max(2, parseInt(v.n) || 2); for (let i = 1; i < n; i++) ts.push(i / n); }
    if (!ts.length) return toast('لا توجد نقط');
    snapshot();
    const hasZ = a.z != null && b.z != null;
    for (const tt of ts) addPoint({ e: a.x + (b.x - a.x) * tt, n: a.y + (b.y - a.y) * tt, z: hasZ ? a.z + (b.z - a.z) * tt : 0, code: v.code });
    changed(); toast(`تم إنشاء ${ts.length} نقطة`);
  },
  draw(t) { rubber(t.picks, S.hover); markPicks(t.picks); }
};
TOOLS.text = {
  prompt: () => 'اضغط مكان النص',
  async pick(t, p) {
    const v = await form('إضافة نص', [{ k: 's', label: 'النص' }, { k: 'h', label: 'حجم النص (بوحدة الرسم)', type: 'num', value: (16 / S.view.s).toPrecision(3) }, { k: 'r', label: 'الدوران (درجات)', type: 'num', value: '0' }], 'إضافة');
    if (!v || !v.s) return;
    snapshot(); S.objs.push({ t: 'text', x: p.x, y: p.y, s: v.s, h: parseFloat(v.h) || 1, rot: (parseFloat(v.r) || 0) * U.RAD }); changed();
  }
};

function setTool(name) {
  if (S.tool && S.tool.name === name && name !== 'select') name = 'select';
  S.tool = { name, picks: [] }; S.measure = null; S.hover = null; S.aim = null; S.selObj = null;
  document.querySelectorAll('.tool[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === name));
  hideResult(); refreshTool();
}
function refreshTool() {
  const t = S.tool; const def = TOOLS[t.name];
  $('#prompt').hidden = false;
  $('#promptTxt').textContent = def.prompt(t) || '';
  const btns = (def.buttons ? def.buttons(t) : []).filter(Boolean);
  if (t.name !== 'select') btns.push({ t: 'إنهاء الأداة', fn: () => setTool('select') });
  const pb = $('#promptBtns'); pb.innerHTML = '';
  for (const b of btns) { const e = document.createElement('button'); e.className = 'btn sm' + (b.pri ? ' pri' : ''); e.textContent = b.t; e.onclick = b.fn; pb.appendChild(e); }
  redraw(); setTimeout(resize, 0);
}
function drawTool() { const t = S.tool; if (!t) return; const d = TOOLS[t.name]; d.draw && d.draw(t); }

async function handleTap(sx, sy) {
  const t = S.tool; const def = TOOLS[t.name];
  if (def.tap) { const r = await def.tap(t, sx, sy); if (r !== false) { refreshTool(); return; } }
  if (def.pick) { const p = pickAt(sx, sy); await def.pick(t, p); refreshTool(); }
}

// ================= التحديد والمعلومات =================
function hitTest(sx, sy) {
  const r = snapR();
  for (const p of S.points) { const [x, y] = w2s(p.e, p.n); if (Math.hypot(x - sx, y - sy) < r) return { pt: p }; }
  let best = null;
  const segD = (P, closed) => { let m = Infinity; const n = P.length; for (let i = 0; i < n - (closed ? 0 : 1); i++) { const a = w2s(P[i].x, P[i].y), b = w2s(P[(i + 1) % n].x, P[(i + 1) % n].y); const c = U.closestOnSeg(a[0], a[1], b[0], b[1], sx, sy); m = Math.min(m, Math.hypot(c.x - sx, c.y - sy)); } return m; };
  S.objs.forEach((o, i) => {
    let d = Infinity;
    if (o.t === 'line') d = segD(o.v.map(res), o.closed);
    else if (o.t === 'area') { const P = o.v.map(res); d = segD(P, true); const [wx, wy] = s2w(sx, sy); if (d > r && inPoly(P, wx, wy)) d = r * 0.9; }
    else if (o.t === 'dim') { const a = res(o.a), b = res(o.b); const L = U.dist2(a, b) || 1; const nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L; d = segD([{ x: a.x + nx * o.off, y: a.y + ny * o.off }, { x: b.x + nx * o.off, y: b.y + ny * o.off }]); }
    else if (o.t === 'text') { const [x, y] = w2s(o.x, o.y); d = Math.hypot(x - sx, y - sy) - 10; }
    if (d < r && (!best || d < best.d)) best = { obj: i, d };
  });
  return best;
}
function inPoly(P, x, y) { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { if (((P[i].y > y) !== (P[j].y > y)) && (x < (P[j].x - P[i].x) * (y - P[i].y) / (P[j].y - P[i].y) + P[i].x)) c = !c; } return c; }

function selectAt(sx, sy) {
  const h = hitTest(sx, sy);
  S.selObj = null;
  if (h && h.pt) return pointSheet(h.pt);
  if (h) {
    S.selObj = h.obj; const o = S.objs[h.obj]; redraw();
    const del = { t: 'مسح', fn: () => { snapshot(); S.objs.splice(h.obj, 1); S.selObj = null; changed(); hideResult(); } };
    if (o.t === 'line') { const P = o.v.map(res); const rows = [['الطول الكلي', fmt(U.polyPerim(P, o.closed))], ['عدد النقط', P.length]]; if (o.closed) rows.push(['المساحة', fmt(Math.abs(U.polyArea(P))) + ' م²']); P.slice(0, -1).forEach((p, i) => { if (i < 12) rows.push([`ضلع ${i + 1}`, fmt(U.dist2(p, P[i + 1])) + '  ' + fA(U.azimuth(p, P[i + 1]))]); }); return showResult('خط توصيل', rows, [del, { t: 'أبعاد الأضلاع', fn: () => { snapshot(); const v = o.v; for (let i = 0; i < v.length - 1 + (o.closed ? 1 : 0); i++) S.objs.push({ t: 'dim', a: v[i], b: v[(i + 1) % v.length], off: 0 }); changed(); } }]); }
    if (o.t === 'area') { const P = o.v.map(res); const a = Math.abs(U.polyArea(P)); return showResult('مساحة', [['المساحة', fmt(a) + ' م²'], ['بالفدان', U.areaUnits(a)], ['المحيط', fmt(U.polyPerim(P))], ['الرؤوس', P.map(p => p.pid ?? '•').join('-')]], [del, { t: 'أبعاد الأضلاع', fn: () => { snapshot(); o.v.forEach((r, i) => S.objs.push({ t: 'dim', a: r, b: o.v[(i + 1) % o.v.length], off: 0 })); changed(); } }]); }
    if (o.t === 'dim') { const a = res(o.a), b = res(o.b); return showResult('بُعد', [['الطول', fmt(U.dist2(a, b))], ['الانحراف', fA(U.azimuth(a, b))]], [del, { t: 'قلب الجهة', fn: () => { snapshot(); o.off = -(o.off || 0) || (12 / S.view.s); changed(); } }]); }
    if (o.t === 'text') return showResult('نص', [['النص', U.esc(o.s)]], [del, { t: 'تعديل', fn: async () => { const v = await form('تعديل نص', [{ k: 's', label: 'النص', value: o.s }]); if (v) { snapshot(); o.s = v.s; changed(); } } }]);
  }
  if (S.D) {
    const [wx, wy] = s2w(sx, sy); const pi = pickPoly(S.D, wx, wy, snapR() / S.view.s);
    if (pi >= 0) {
      const poly = S.D.polys[pi]; const P = []; for (let k = 0; k < poly.p.length; k += 2) P.push({ x: poly.p[k], y: poly.p[k + 1] });
      S.measure = { poly: P, open: !poly.closed }; redraw();
      const rows = [['الطبقة', U.esc(S.D.layers[poly.L].name)], ['الطول', fmt(U.polyPerim(P, poly.closed))]];
      if (poly.closed) { const a = poly.meta && poly.meta.circle ? Math.PI * poly.meta.circle ** 2 : Math.abs(U.polyArea(P)); rows.push(['المساحة', fmt(a) + ' م²']); if (S.set.feddan) rows.push(['بالفدان', U.areaUnits(a)]); }
      if (poly.meta && poly.meta.circle) rows.push(['نصف القطر', fmt(poly.meta.circle)]);
      return showResult('عنصر من اللوحة', rows, [
        { t: 'إخفاء الطبقة', fn: () => { S.D.layers[poly.L].visible = false; hideResult(); redraw(); } },
        poly.closed && { t: 'حفظ كمساحة', fn: () => { snapshot(); S.objs.push({ t: 'area', v: P.map(refOf) }); changed(); hideResult(); } }
      ].filter(Boolean));
    }
  }
  hideResult();
}
TOOLS.select.draw = () => { if (S.measure && S.measure.poly) { strokePts(S.measure.poly, !S.measure.open); ctx.strokeStyle = '#ff4d6d'; ctx.lineWidth = 2.5; ctx.stroke(); } };

function pointSheet(p) {
  S.flash = p.id; redraw();
  sheet(`نقطة ${U.esc(p.id)}`, `
    <div class="row2"><div class="fld"><label>رقم النقطة</label><input id="pId" dir="ltr" value="${U.esc(p.id)}"></div><div class="fld"><label>الكود</label><input id="pC" value="${U.esc(p.code)}"></div></div>
    <div class="row3"><div class="fld"><label>E شرقي</label><input id="pE" dir="ltr" inputmode="decimal" value="${p.e.toFixed(4)}"></div><div class="fld"><label>N شمالي</label><input id="pN" dir="ltr" inputmode="decimal" value="${p.n.toFixed(4)}"></div><div class="fld"><label>Z منسوب</label><input id="pZ" dir="ltr" inputmode="decimal" value="${(+p.z || 0).toFixed(3)}"></div></div>
    <div class="muted">المصدر: ${U.esc(p.src || '')}</div>
    <div class="acts"><button class="btn bad" id="pDel">مسح</button><button class="btn" id="pMv">تحريك بالإصبع</button><button class="btn" id="pZm">تكبير عليها</button><button class="btn pri" id="pSave">حفظ</button></div>`, s => {
    s.querySelector('#pSave').onclick = () => {
      const nid = s.querySelector('#pId').value.trim() || p.id;
      if (nid !== p.id && S.ptMap.has(nid)) return toast('الرقم مستخدم لنقطة أخرى');
      snapshot();
      if (nid !== p.id) { const old = p.id; for (const o of S.objs) for (const r of [o.a, o.b, ...(o.v || [])]) if (r && r.p === old) r.p = nid; p.id = nid; }
      p.e = parseFloat(s.querySelector('#pE').value) || p.e; p.n = parseFloat(s.querySelector('#pN').value) || p.n;
      p.z = parseFloat(s.querySelector('#pZ').value) || 0; p.code = s.querySelector('#pC').value;
      reindex(); closeSheet(); changed(); toast('تم الحفظ');
    };
    s.querySelector('#pDel').onclick = () => { snapshot(); S.points = S.points.filter(q => q !== p); reindex(); closeSheet(); changed(); };
    s.querySelector('#pZm').onclick = () => { closeSheet(); zoomToPoint(p); };
    s.querySelector('#pMv').onclick = () => { closeSheet(); setTool('move'); S.tool.picks = [{ x: p.e, y: p.n, z: p.z, pid: p.id }]; refreshTool(); };
  });
}
function zoomToPoint(p) {
  S.view.cx = p.e; S.view.cy = p.n; if (S.view.s < 5) S.view.s = Math.max(S.view.s, Math.min(W, H) / 40);
  S.flash = p.id; redraw(); setTimeout(() => { if (S.flash === p.id) { S.flash = null; redraw(); } }, 3500);
}

// ================= التفاعل باللمس والماوس =================
const ptrs = new Map(); let G = null;
// أي لمس بإصبعين يلغي الاختيار تماماً (حتى لو المتصفح أرسل pointercancel)
function markMulti() { S.multiAt = Date.now(); if (G) G.multi = true; S.aim = null; S.hover = null; redraw(); }
cv.addEventListener('touchstart', e => { if (e.touches.length > 1) markMulti(); }, { passive: true });
cv.addEventListener('touchmove', e => { if (e.touches.length > 1) markMulti(); }, { passive: true });
cv.addEventListener('touchend', e => { if (e.touches.length >= 1 && G && G.multi) S.multiAt = Date.now(); }, { passive: true });
cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId); S.lastPtr = e.pointerType;
  ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    markMulti();
    G = { type: 'pinch', multi: true, d0: Math.hypot(a.x - b.x, a.y - b.y), m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v0: { ...S.view } };
    S.aim = null; S.hover = null; redraw();
  } else if (ptrs.size === 1) {
    G = { type: 'single', x0: e.offsetX, y0: e.offsetY, lx: e.offsetX, ly: e.offsetY, t0: Date.now(), moved: false, mouse: e.pointerType === 'mouse', btn: e.button };
    if (G.mouse && (e.button === 1 || e.button === 2)) G.type = 'pan';
    if (Date.now() - (S.multiAt || 0) < 350) G.multi = true;
  } else G = { type: 'none' };
});
cv.addEventListener('pointermove', e => {
  const x = e.offsetX, y = e.offsetY;
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x, y });
  const isPick = S.tool && S.tool.name !== 'select';
  if (!G || !ptrs.size) { // ماوس بدون ضغط
    if (e.pointerType === 'mouse') { S.lastPtr = 'mouse'; S.hover = isPick ? pickAt(x, y) : null; showCoords(S.hover || { x: s2w(x, y)[0], y: s2w(x, y)[1] }); redraw(); }
    return;
  }
  if (G.type === 'pinch' && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const v0 = G.v0; const s = v0.s * (d / (G.d0 || 1));
    const wx = v0.cx + (G.m0.x - W / 2) / v0.s, wy = v0.cy - (G.m0.y - H / 2) / v0.s;
    S.view.s = s; S.view.cx = wx - (m.x - W / 2) / s; S.view.cy = wy + (m.y - H / 2) / s; redraw(); return;
  }
  if (G.type === 'pan' || (G.type === 'single')) {
    const mv = Math.hypot(x - G.x0, y - G.y0);
    if (mv > 8) G.moved = true;
    if (G.multi) return;
    if (G.type === 'single' && isPick && !G.mouse) {
      if (G.moved || Date.now() - G.t0 > 250) {
        const off = S.set.aim ? 70 : 0; S.aim = { x, y: y - off, finger: [x, y] };
        S.hover = pickAt(x, y - off); showCoords(S.hover); redraw();
      }
      return;
    }
    if (G.type === 'single' && isPick && G.mouse) { S.hover = pickAt(x, y); showCoords(S.hover); redraw(); return; }
    if (G.moved) { S.view.cx -= (x - G.lx) / S.view.s; S.view.cy += (y - G.ly) / S.view.s; redraw(); }
    G.lx = x; G.ly = y;
  }
});
function endPtr(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (!G) return;
  if (G.type === 'pinch') { if (!ptrs.size) G = null; else G = { type: 'none' }; return; }
  const blocked = G.multi || Date.now() - (S.multiAt || 0) < 350;
  if (blocked) { S.aim = null; }
  if (G.type === 'single' && e.type === 'pointerup' && !blocked) {
    const isPick = S.tool && S.tool.name !== 'select';
    if (S.aim && isPick) {
      const a = S.aim; S.aim = null;
      const def = TOOLS[S.tool.name];
      if (def.tap && S.tool.obj !== undefined && S.tool.obj) handleTap(a.x, a.y);
      else if (def.pick) { const p = pickAt(a.x, a.y); Promise.resolve(def.pick(S.tool, p)).then(refreshTool); }
      else handleTap(a.x, a.y);
    } else if (!G.moved && Date.now() - G.t0 < 700) handleTap(e.offsetX, e.offsetY);
  }
  if (!ptrs.size) { G = null; if (S.lastPtr !== 'mouse') { S.hover = null; } redraw(); }
}
cv.addEventListener('pointerup', endPtr);
cv.addEventListener('pointercancel', endPtr);
cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.offsetX, e.offsetY, e.deltaY < 0 ? 1.18 : 1 / 1.18); }, { passive: false });
cv.addEventListener('contextmenu', e => e.preventDefault());
function showCoords(p) {
  if (!p) return;
  $('#coords').textContent = `E ${fmt(p.x)}   N ${fmt(p.y)}` + (p.z != null && !isNaN(p.z) ? `   Z ${fmt(p.z)}` : '');
}

// ================= فتح الملفات =================
function pickFile(accept) {
  return new Promise(res => {
    const inp = $('#fileIn'); inp.value = ''; inp.accept = accept || '';
    inp.onchange = () => { const f = inp.files[0]; if (!f) return res(null); const r = new FileReader(); r.onload = () => res({ name: f.name, bytes: new Uint8Array(r.result) }); r.readAsArrayBuffer(f); };
    inp.click();
  });
}
async function openAny(f) {
  if (!f) return;
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  const head = String.fromCharCode(...f.bytes.subarray(0, 6));
  if (ext === 'dwg' || /^AC10\d\d/.test(head)) return loadDrawing(f, 'dwg');
  if (ext === 'dxf') return loadDrawing(f, 'dxf');
  if (ext === 'json' || ext === 'masah') return loadProjectFile(f);
  const txt = U.decodeText(f.bytes.subarray(0, 4000));
  if (/^\s*0\s*\r?\n\s*SECTION/.test(txt)) return loadDrawing(f, 'dxf');
  return importPoints(f);
}
async function loadDrawing(f, kind, silent) {
  busy(true, 'جاري فتح اللوحة…');
  try {
    let src;
    if (kind === 'dwg') src = await parseDWG(f.bytes.slice().buffer, t => busy(true, t));
    else { busy(true, 'قراءة DXF…'); await new Promise(r => setTimeout(r, 20)); src = parseDXF(U.decodeText(f.bytes)); }
    busy(true, 'تجهيز الرسم…'); await new Promise(r => setTimeout(r, 20));
    const D = buildDrawing(src);
    if (!D.polys.length && !D.texts.length && !D.dots.length) throw new Error('اللوحة فارغة أو غير مدعومة');
    S.D = D; S.dname = f.name; $('#fileName').textContent = f.name;
    if (!silent) { zoomTo(D.ext); ST.put('drawing', { name: f.name, kind, bytes: f.bytes }); toast(`تم فتح ${f.name} • ${D.polys.length.toLocaleString('en')} عنصر • ${D.layers.length} طبقة`); }
    updateEmpty();
  } catch (e) {
    console.error(e);
    toast('خطأ: ' + (e.message || e), 6000);
    if (kind === 'dwg' && !silent) sheet('تعذر فتح ملف DWG', `<p>${U.esc(e.message || e)}</p><p class="muted">• أول مرة يحتاج التطبيق إنترنت لتحميل محرك DWG.<br>• لو اللوحة بإصدار حديث جداً أو تالفة، احفظها من الأوتوكاد بصيغة DXF أو DWG 2013 وافتحها.</p><div class="acts"><button class="btn pri" data-close>حسناً</button></div>`);
  } finally { busy(false); redraw(); }
}

async function importPoints(f) {
  const text = U.decodeText(f.bytes);
  const fmtName = PT.detectFormat(text, f.name);
  let sdr = null, base = [];
  const ext = S.D ? S.D.ext : null;
  const st = { order: 'NE', csv: 'PNEZD', ang: 'auto', mode: 'add' };
  if (fmtName === 'sdr') { sdr = PT.parseSDR(text); st.order = sdr.headerOrder || 'NE'; }
  const compute = () => {
    if (fmtName === 'sdr') { const sd = PT.parseSDR(text, { angle: st.ang }); const r = sd.finish(st.order); st.computed = r.computed; return r.points; }
    if (fmtName === 'gsi') { const p = PT.parseGSI(text); return st.order === 'EN' ? p : p; }
    return PT.parseCSV(text, st.csv);
  };
  // تخمين الترتيب من اللوحة
  if (ext) {
    if (fmtName === 'sdr') { const p = compute(); if (PT.guessSwap(p, ext)) st.order = st.order === 'NE' ? 'EN' : 'NE'; }
    if (fmtName === 'csv') { const p = compute(); if (PT.guessSwap(p, ext)) st.csv = 'PENZD'; }
  }
  base = compute();
  const s = sheet(`استيراد نقط (${fmtName.toUpperCase()})`, `
    <div class="muted">${U.esc(f.name)}${sdr && sdr.info.length ? ' • ' + U.esc(sdr.info[0]) : ''}</div>
    ${fmtName === 'sdr' || fmtName === 'gsi' ? `<div class="fld"><label>ترتيب الإحداثيات في الملف</label><div class="seg" id="sOrd"><button data-v="NE">N , E (شمالي ثم شرقي)</button><button data-v="EN">E , N (شرقي ثم شمالي)</button></div></div>` : ''}
    ${fmtName === 'sdr' ? `<div class="fld"><label>وحدة الزوايا (للأرصاد الخام)</label><div class="seg" id="sAng"><button data-v="auto">تلقائي</button><button data-v="deg">درجات عشرية</button><button data-v="dms">DD.MMSS</button><button data-v="gon">جراد</button></div></div>` : ''}
    ${fmtName === 'csv' ? `<div class="fld"><label>ترتيب الأعمدة</label><div class="seg" id="sCsv">${['PNEZD', 'PENZD', 'NEZ', 'ENZ', 'PNEZ', 'PENZ', 'PNE', 'PEN'].map(o => `<button data-v="${o}">${o}</button>`).join('')}</div></div>` : ''}
    <div class="fld"><label>معاينة</label><div class="prev" id="sPrev"></div></div>
    <div class="fld"><label>طريقة الإضافة</label><div class="seg" id="sMode"><button data-v="add">إضافة للنقط الحالية</button><button data-v="replace">استبدال كل النقط</button><button data-v="check">كنقط شيك (للمقارنة)</button></div></div>
    <div class="acts"><button class="btn" data-close>إلغاء</button><button class="btn pri" id="sOk">استيراد</button></div>`);
  const upd = () => {
    base = compute();
    const ex = ptsExt(base);
    s.querySelector('#sPrev').textContent = `عدد النقط: ${base.length}${st.computed ? `  (منها ${st.computed} محسوبة من الأرصاد)` : ''}\n` + 'ID          N              E              Z        CODE\n' +
      base.slice(0, 8).map(p => `${String(p.id).padEnd(10)} ${p.n.toFixed(3).padStart(13)} ${p.e.toFixed(3).padStart(13)} ${(+p.z).toFixed(3).padStart(9)}  ${p.code || ''}`).join('\n') +
      (ext && ex ? `\n\n${PT.guessSwap(base, ext) ? '⚠️ النقط تبدو بعيدة عن اللوحة — جرّب عكس الترتيب' : '✓ النقط داخل نطاق اللوحة'}` : '');
    s.querySelectorAll('.seg').forEach(g => g.querySelectorAll('button').forEach(b => {
      const k = { sOrd: 'order', sAng: 'ang', sCsv: 'csv', sMode: 'mode' }[g.id]; b.classList.toggle('on', st[k] === b.dataset.v);
    }));
  };
  s.querySelectorAll('.seg').forEach(g => g.querySelectorAll('button').forEach(b => b.onclick = () => {
    const k = { sOrd: 'order', sAng: 'ang', sCsv: 'csv', sMode: 'mode' }[g.id]; st[k] = b.dataset.v;
    if (k === 'order' && fmtName === 'gsi') { /* GSI: 81=E 82=N ثابت، العكس يدوي */ }
    upd();
  }));
  upd();
  s.querySelector('#sOk').onclick = () => {
    let pts = compute();
    if (fmtName === 'gsi' && st.order === 'EN') pts = pts.map(p => ({ ...p, n: p.e, e: p.n }));
    if (!pts.length) return toast('لم يتم العثور على نقط في الملف');
    snapshot();
    if (st.mode === 'replace') { S.points = []; reindex(); }
    if (st.mode === 'check') { S.checkPts = pts; closeSheet(); checkDialog('file'); return; }
    let upd2 = 0;
    for (const p of pts) { if (S.ptMap.has(String(p.id))) upd2++; addPoint(p); }
    closeSheet(); changed();
    const all = unionExt(S.D ? S.D.ext : null, ptsExt(S.points));
    if (!S.D) zoomTo(ptsExt(S.points)); else { const pe = ptsExt(pts); const [a, b] = w2s(pe.x0, pe.y0), [c, d] = w2s(pe.x1, pe.y1); if (Math.max(a, c) < 0 || Math.min(a, c) > W || Math.max(b, d) < 0 || Math.min(b, d) > H) zoomTo(all); }
    toast(`تم استيراد ${pts.length} نقطة` + (upd2 ? ` (تحديث ${upd2} موجودة)` : ''));
    if (S.D && farFromDrawing(pts)) setTimeout(() => alignHelp(pts), 400);
  };
}

function farFromDrawing(pts) {
  const e = S.D.ext, pe = ptsExt(pts); if (!e || !pe) return false;
  const w = Math.max(e.x1 - e.x0, e.y1 - e.y0, 1);
  const cx = (pe.x0 + pe.x1) / 2, cy = (pe.y0 + pe.y1) / 2;
  return cx < e.x0 - w || cx > e.x1 + w || cy < e.y0 - w || cy > e.y1 + w;
}
async function alignHelp(pts) {
  const m = await menu('النقط بعيدة عن اللوحة', [
    { ic: '🔀', t: 'عكس E و N للنقط', sub: 'لو الملف مكتوب بترتيب مختلف', v: 'swap' },
    { ic: '🎯', t: 'تطبيق النقط على اللوحة بنقطتين', sub: 'لو الرفع بإحداثيات محلية (افتراضية)', v: 'helm' },
    { ic: '⤢', t: 'عرض الكل', sub: 'اللوحة والنقط مع بعض', v: 'all' }
  ]);
  if (!m) return;
  if (m.v === 'swap') { snapshot(); const ids = new Set(pts.map(p => String(p.id))); for (const p of S.points) if (ids.has(String(p.id))) [p.e, p.n] = [p.n, p.e]; changed(); zoomExtents(); if (farFromDrawing(S.points.filter(p => ids.has(String(p.id))))) toast('لسه بعيدة — جرّب التطبيق بنقطتين'); else toast('تمام، النقط اتطابقت على اللوحة'); }
  else if (m.v === 'helm') transformDialog('helmert');
  else { zoomTo(unionExt(S.D.fullExt, ptsExt(S.points))); }
}

// ================= الجدول والطبقات =================
function tableSheet() {
  const s = sheet(`جدول النقط (${S.points.length})`, `
    <div class="row2"><div class="fld"><input id="tQ" placeholder="بحث برقم أو كود…"></div><div class="acts" style="margin:0"><button class="btn sm" id="tAdd">➕ نقطة</button><button class="btn sm bad" id="tClr">مسح الكل</button></div></div>
    <table class="tbl"><thead><tr><th>رقم</th><th>N</th><th>E</th><th>Z</th><th>كود</th></tr></thead><tbody id="tB"></tbody></table><div class="muted" id="tMore"></div>`);
  const fill = () => {
    const q = s.querySelector('#tQ').value.trim().toLowerCase();
    const L = q ? S.points.filter(p => String(p.id).toLowerCase().includes(q) || (p.code || '').toLowerCase().includes(q)) : S.points;
    s.querySelector('#tB').innerHTML = L.slice(0, 400).map(p => `<tr data-id="${U.esc(p.id)}"><td>${U.esc(p.id)}</td><td class="n">${fmt(p.n)}</td><td class="n">${fmt(p.e)}</td><td class="n">${(+p.z || 0).toFixed(2)}</td><td>${U.esc(p.code)}</td></tr>`).join('');
    s.querySelector('#tMore').textContent = L.length > 400 ? `يظهر أول 400 من ${L.length} — استخدم البحث` : '';
    s.querySelectorAll('#tB tr').forEach(tr => tr.onclick = () => { const p = S.ptMap.get(tr.dataset.id); if (p) pointSheet(p); });
  };
  s.querySelector('#tQ').oninput = fill;
  s.querySelector('#tAdd').onclick = () => addPointDialog(null);
  s.querySelector('#tClr').onclick = async () => { if (await confirmBox(`مسح كل النقط (${S.points.length})؟`, 'مسح الكل')) { snapshot(); S.points = []; reindex(); changed(); } };
  fill();
}
function layersSheet() {
  const app = [['pts', 'نقط المساحة'], ['lines', 'خطوط التوصيل'], ['dims', 'الأبعاد'], ['areas', 'المساحات'], ['txt', 'النصوص المضافة'], ['drawing', 'اللوحة (DWG/DXF)'], ['dtext', 'نصوص اللوحة']];
  const lab = [['showIds', 'أرقام النقط'], ['showZ', 'المناسيب'], ['showCode', 'الأكواد'], ['feddan', 'المساحة بالفدان']];
  const D = S.D;
  const s = sheet('الطبقات', `
    <div class="muted">عناصر التطبيق</div>
    ${app.map(([k, t]) => `<label class="chk"><input type="checkbox" data-s="${k}" ${S.show[k] ? 'checked' : ''}> ${t}</label>`).join('')}
    ${lab.map(([k, t]) => `<label class="chk"><input type="checkbox" data-t="${k}" ${S.set[k] ? 'checked' : ''}> ${t}</label>`).join('')}
    ${D ? `<div class="muted" style="margin-top:12px;display:flex;gap:6px;align-items:center">طبقات اللوحة (${D.layers.length}) <span class="grow"></span><button class="btn sm" id="lAll">إظهار الكل</button><button class="btn sm" id="lNone">إخفاء الكل</button></div>
    <div class="fld"><input id="lQ" placeholder="بحث في الطبقات…"></div><div id="lL"></div>` : ''}`);
  s.querySelectorAll('[data-s]').forEach(i => i.onchange = () => { S.show[i.dataset.s] = i.checked; redraw(); });
  s.querySelectorAll('[data-t]').forEach(i => i.onchange = () => { S.set[i.dataset.t] = i.checked; saveSet(); redraw(); });
  if (!D) return;
  const fill = () => {
    const q = (s.querySelector('#lQ').value || '').toLowerCase();
    s.querySelector('#lL').innerHTML = D.layers.map((l, i) => ({ l, i })).filter(({ l }) => !q || l.name.toLowerCase().includes(q)).map(({ l, i }) => `<label class="chk"><input type="checkbox" data-l="${i}" ${l.visible ? 'checked' : ''}><span class="sw" style="background:${l.color}"></span>${U.esc(l.name)}<span class="cnt">${l.count}</span></label>`).join('');
    s.querySelectorAll('[data-l]').forEach(i => i.onchange = () => { D.layers[+i.dataset.l].visible = i.checked; redraw(); });
  };
  s.querySelector('#lQ').oninput = fill;
  s.querySelector('#lAll').onclick = () => { D.layers.forEach(l => l.visible = true); fill(); redraw(); };
  s.querySelector('#lNone').onclick = () => { D.layers.forEach(l => l.visible = false); fill(); redraw(); };
  fill();
}

// ================= المراجعة (الشيك) =================
async function checkDialog(mode) {
  if (!mode) {
    const m = await menu('مراجعة النقط', [
      { ic: '📐', t: 'مقارنة النقط باللوحة', sub: 'أقرب ركن/خط في الـ DWG لكل نقطة', v: 'drawing' },
      { ic: '📄', t: 'مقارنة بملف شيك (SDR/CSV)', sub: 'مطابقة بنفس رقم النقطة وحساب الفروق', v: 'pick' },
      { ic: '♊', t: 'البحث عن النقط المكررة', sub: 'أرقام مكررة أو نقط بنفس المكان', v: 'dup' }
    ]);
    if (!m) return; mode = m.v;
  }
  if (mode === 'pick') {
    const f = await pickFile(); if (!f) return;
    const text = U.decodeText(f.bytes); const k = PT.detectFormat(text, f.name);
    let pts = k === 'sdr' ? PT.parseSDR(text).finish(PT.parseSDR(text).headerOrder || 'NE').points : k === 'gsi' ? PT.parseGSI(text) : PT.parseCSV(text, 'PNEZD');
    S.checkPts = pts; mode = 'file';
  }
  if (!S.points.length && mode !== 'file') return toast('لا توجد نقط');
  const v = await form('إعدادات المراجعة', [{ k: 'tol', label: 'السماحية (متر)', type: 'num', value: S.set.tol ?? '0.05' }, ...(mode === 'drawing' ? [{ k: 'max', label: 'أقصى مسافة بحث (متر)', type: 'num', value: '2' }] : [])], 'مراجعة');
  if (!v) return;
  const tol = parseFloat(v.tol) || 0.05; S.set.tol = tol; saveSet();
  let rows = [], head = [], csv = [];
  if (mode === 'drawing') {
    if (!S.D) return toast('افتح لوحة أولاً');
    const mx = parseFloat(v.max) || 2;
    head = ['رقم', 'أقرب ركن', 'أقرب خط', 'ΔE', 'ΔN'];
    for (const p of S.points) {
      const s1 = snapQuery(S.D, p.e, p.n, mx, new Set(['end', 'node', 'ins', 'cen', 'int']));
      const s2 = snapQuery(S.D, p.e, p.n, mx, new Set(['near']));
      const d1 = s1 ? s1.d : null, d2 = s2 ? s2.d : null;
      const best = Math.min(d1 ?? Infinity, d2 ?? Infinity);
      rows.push({ id: p.id, bad: !(best <= tol), cells: [p.id, d1 != null ? fmt(d1) : '—', d2 != null ? fmt(d2) : '—', s1 ? fmt(p.e - s1.x) : '—', s1 ? fmt(p.n - s1.y) : '—'] });
    }
  } else if (mode === 'file') {
    const C = S.checkPts || [];
    head = ['رقم', 'ΔE', 'ΔN', 'ΔZ', 'المسافة'];
    for (const c of C) {
      const p = S.ptMap.get(String(c.id));
      if (!p) { rows.push({ id: c.id, bad: true, cells: [c.id, '—', '—', '—', 'غير موجودة'] }); continue; }
      const dE = c.e - p.e, dN = c.n - p.n, dZ = (c.z || 0) - (p.z || 0); const d = Math.hypot(dE, dN);
      rows.push({ id: c.id, bad: d > tol || Math.abs(dZ) > tol, cells: [c.id, fmt(dE), fmt(dN), fmt(dZ), fmt(d)] });
    }
  } else if (mode === 'dup') {
    head = ['رقم', 'مع النقطة', 'المسافة', 'السبب', ''];
    const seen = new Map();
    for (const p of S.points) { const k = String(p.id); if (seen.has(k)) rows.push({ id: k, bad: true, cells: [k, k, '—', 'رقم مكرر', ''] }); seen.set(k, p); }
    const grid = new Map(); const cs = Math.max(tol, 1e-4);
    for (const p of S.points) {
      const i = Math.floor(p.e / cs), j = Math.floor(p.n / cs);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of grid.get((i + a) + ',' + (j + b)) || []) {
        const d = Math.hypot(p.e - q.e, p.n - q.n); if (d <= tol) rows.push({ id: p.id, bad: true, cells: [p.id, q.id, fmt(d), 'نفس المكان', ''] });
      }
      const k = i + ',' + j; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p);
    }
  }
  const nb = rows.filter(r => r.bad).length;
  csv = [head.join(','), ...rows.map(r => r.cells.join(','))].join('\r\n');
  const s = sheet('نتيجة المراجعة', `<div class="muted">إجمالي: ${rows.length} • خارج السماحية (${tol} م): <b style="color:var(--bad)">${nb}</b> • مطابقة: <b style="color:var(--ok)">${rows.length - nb}</b></div>
    <div class="acts" style="justify-content:flex-start"><button class="btn sm" id="cOnly">إظهار المخالف فقط</button><button class="btn sm" id="cExp">تصدير التقرير</button>${mode === 'file' ? '<button class="btn sm" id="cAdd">إضافة نقط الشيك للرسم</button>' : ''}</div>
    <table class="tbl"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody id="cB"></tbody></table>`);
  let only = false;
  const fill = () => {
    s.querySelector('#cB').innerHTML = rows.filter(r => !only || r.bad).slice(0, 1000).map(r => `<tr class="${r.bad ? 'bad' : 'ok'}" data-id="${U.esc(r.id)}">${r.cells.map((c, i) => `<td class="${i ? 'n' : ''}">${U.esc(c)}</td>`).join('')}</tr>`).join('');
    s.querySelectorAll('#cB tr').forEach(tr => tr.onclick = () => { const p = S.ptMap.get(tr.dataset.id) || (S.checkPts || []).find(q => String(q.id) === tr.dataset.id); if (p) { closeSheet(); zoomToPoint(p); } });
  };
  s.querySelector('#cOnly').onclick = () => { only = !only; fill(); };
  s.querySelector('#cExp').onclick = () => exportData('check-report.csv', '﻿' + csv, 'text/csv');
  const ca = s.querySelector('#cAdd');
  if (ca) ca.onclick = () => { snapshot(); for (const c of S.checkPts) addPoint({ ...c, id: 'CHK-' + c.id, src: 'check' }); closeSheet(); changed(); toast('تمت إضافة نقط الشيك (برتقالي)'); };
  fill();
}

// ================= التحويل =================
async function transformDialog(direct) {
  const m = direct ? { v: direct } : await menu('تحويل النقط', [
    { ic: '↔️', t: 'إزاحة كل النقط', sub: 'ΔE ، ΔN ، ΔZ', v: 'shift' },
    { ic: '🎯', t: 'تحويل بنقطتين (تطبيق على اللوحة)', sub: 'إزاحة + دوران (+ مقياس اختياري)', v: 'helmert' },
    { ic: '🔀', t: 'تبديل E و N لكل النقط', sub: 'لو الإحداثيات اتعكست', v: 'swap' },
    { ic: '🔢', t: 'إعادة ترقيم النقط', sub: 'إضافة رقم أو بادئة', v: 'renum' }
  ]);
  if (!m) return;
  if (m.v === 'swap') { snapshot(); for (const p of S.points) [p.e, p.n] = [p.n, p.e]; changed(); zoomExtents(); return toast('تم التبديل'); }
  if (m.v === 'shift') {
    const v = await form('إزاحة النقط', [{ type: 'row', items: [{ k: 'e', label: 'ΔE', type: 'num', value: '0' }, { k: 'n', label: 'ΔN', type: 'num', value: '0' }, { k: 'z', label: 'ΔZ', type: 'num', value: '0' }] }]);
    if (!v) return; snapshot(); const de = +v.e || 0, dn = +v.n || 0, dz = +v.z || 0;
    for (const p of S.points) { p.e += de; p.n += dn; p.z = (+p.z || 0) + dz; } changed(); return toast('تمت الإزاحة');
  }
  if (m.v === 'renum') {
    const v = await form('إعادة ترقيم', [{ k: 'pre', label: 'بادئة تضاف للأرقام', value: '' }, { k: 'add', label: 'رقم يضاف للأرقام الرقمية', type: 'num', value: '0' }]);
    if (!v) return; snapshot(); const add = parseInt(v.add) || 0; const map = new Map();
    for (const p of S.points) { const old = p.id; let nid = /^\d+$/.test(old) && add ? String(+old + add) : old; nid = v.pre + nid; map.set(old, nid); p.id = nid; }
    for (const o of S.objs) for (const r of [o.a, o.b, ...(o.v || [])]) if (r && r.p != null && map.has(r.p)) r.p = map.get(r.p);
    reindex(); changed(); return toast('تمت إعادة الترقيم');
  }
  // Helmert نقطتين
  const st = { a: '', b: '', ta: null, tb: null, scale: false };
  const open = async () => {
    const v = await form('تحويل بنقطتين', [
      { type: 'row', items: [{ k: 'a', label: 'رقم النقطة الأولى (من نقطك)', value: st.a, type: 'ltr' }, { k: 'b', label: 'رقم النقطة الثانية', value: st.b, type: 'ltr' }] },
      { type: 'row', items: [{ k: 'tae', label: 'الهدف 1: E', value: st.ta ? st.ta.x.toFixed(4) : '', type: 'num' }, { k: 'tan', label: 'الهدف 1: N', value: st.ta ? st.ta.y.toFixed(4) : '', type: 'num' }] },
      { type: 'row', items: [{ k: 'tbe', label: 'الهدف 2: E', value: st.tb ? st.tb.x.toFixed(4) : '', type: 'num' }, { k: 'tbn', label: 'الهدف 2: N', value: st.tb ? st.tb.y.toFixed(4) : '', type: 'num' }] },
      { k: 'scale', label: 'السماح بتغيير المقياس', type: 'checkbox', value: st.scale }
    ], 'تطبيق', `<div class="acts" style="justify-content:flex-start"><button class="btn sm" id="pkA">اختيار الهدف 1 من اللوحة</button><button class="btn sm" id="pkB">اختيار الهدف 2 من اللوحة</button></div>`);
    return v;
  };
  // ربط أزرار الاختيار
  const loop = async () => {
    const pr = open();
    const s = $('#sheet');
    const bind = (id, key) => { const b = s.querySelector(id); if (b) b.onclick = async () => {
      s.querySelectorAll('[data-k]').forEach(i => { if (i.dataset.k === 'a') st.a = i.value; if (i.dataset.k === 'b') st.b = i.value; if (i.dataset.k === 'scale') st.scale = i.checked; });
      closeSheet(); st[key] = await pickOnce(key === 'ta' ? 'اختر مكان الهدف 1 على اللوحة' : 'اختر مكان الهدف 2 على اللوحة'); loop();
    }; };
    bind('#pkA', 'ta'); bind('#pkB', 'tb');
    const v = await pr; if (!v) return;
    const A = S.ptMap.get(v.a), B = S.ptMap.get(v.b);
    const ta = { x: +v.tae, y: +v.tan }, tb = { x: +v.tbe, y: +v.tbn };
    if (!A || !B || [ta.x, ta.y, tb.x, tb.y].some(isNaN)) return toast('بيانات ناقصة');
    const a = { x: A.e, y: A.n }, b = { x: B.e, y: B.n };
    const rot = Math.atan2(tb.y - ta.y, tb.x - ta.x) - Math.atan2(b.y - a.y, b.x - a.x);
    const sc = v.scale ? U.dist2(ta, tb) / (U.dist2(a, b) || 1) : 1;
    const c = Math.cos(rot) * sc, sn = Math.sin(rot) * sc;
    snapshot();
    for (const p of S.points) { const x = p.e - a.x, y = p.n - a.y; p.e = ta.x + c * x - sn * y; p.n = ta.y + sn * x + c * y; }
    changed();
    showResult('تم التحويل', [['الدوران', fA(U.normAng(rot))], ['المقياس', sc.toFixed(6)], ['خطأ النقطة 2', fmt(Math.hypot(B.e - tb.x, B.n - tb.y))]]);
  };
  loop();
}
function pickOnce(promptTxt) {
  return new Promise(res => {
    const prev = S.tool ? S.tool.name : 'select';
    TOOLS._once = { prompt: () => promptTxt, pick(t, p) { setTool(prev); res(p); }, draw() { } };
    setTool('_once');
  });
}

// ================= التصدير =================
async function exportData(name, data, mime) {
  if (!N.hasPlugin()) { N.saveFile(name, data, mime); return; }
  const m = await menu('حفظ الملف: ' + name, [{ ic: '📥', t: 'حفظ في التنزيلات', sub: 'Download/Masah', v: 'save' }, { ic: '📤', t: 'مشاركة', sub: 'واتساب، درايف، إيميل…', v: 'share' }]);
  if (!m) return;
  try { const r = await N.saveFile(name, data, mime, m.v); if (m.v === 'save') toast('تم الحفظ: ' + (r && r.path || 'Download/Masah/' + name), 4000); }
  catch (e) { toast('فشل الحفظ: ' + (e.message || e)); }
}
function baseName() { return (S.dname || 'masah').replace(/\.[^.]+$/, ''); }
async function exportMenu() {
  const m = await menu('تصدير', [
    { ic: '📄', t: 'النقط CSV', sub: `${S.set.csv} (يتغير من الإعدادات)`, v: 'csv' },
    { ic: '📡', t: 'النقط SDR33', sub: 'لرفعها على جهاز التوتال', v: 'sdr' },
    { ic: '📐', t: 'DXF — النقط والرسومات المضافة', sub: 'تفتح على الأوتوكاد', v: 'dxf' },
    S.D && { ic: '🗺️', t: 'DXF — اللوحة كاملة + النقط', sub: 'كل الطبقات الظاهرة', v: 'dxfall' },
    { ic: '📊', t: 'تقرير القياسات والمساحات CSV', v: 'rep' },
    { ic: '🗂️', t: 'حفظ المشروع كامل (JSON)', sub: 'للنسخ الاحتياطي أو فتحه على جهاز آخر', v: 'proj' }
  ].filter(Boolean));
  if (!m) return;
  const bn = baseName();
  if (m.v === 'csv') return exportData(bn + '-points.csv', PT.toCSV(S.points, S.set.csv, S.set.dec), 'text/csv');
  if (m.v === 'sdr') return exportData(bn + '-points.sdr', PT.toSDR(S.points), 'text/plain');
  if (m.v === 'dxf' || m.v === 'dxfall') return exportData(bn + (m.v === 'dxfall' ? '-full' : '-survey') + '.dxf', buildDXF(m.v === 'dxfall'), 'application/dxf');
  if (m.v === 'proj') return exportData(bn + '.masah.json', JSON.stringify({ app: 'masah', v: 1, points: S.points, objs: S.objs, dname: S.dname }), 'application/json');
  if (m.v === 'rep') {
    const L = ['النوع,القيمة,التفاصيل'];
    S.objs.forEach(o => {
      if (o.t === 'area') { const P = o.v.map(res); const a = Math.abs(U.polyArea(P)); L.push(`مساحة,${a.toFixed(3)},${U.areaUnits(a)} | محيط ${U.polyPerim(P).toFixed(3)} | ${P.map(p => p.pid ?? '').join('-')}`); }
      else if (o.t === 'dim') { const a = res(o.a), b = res(o.b); L.push(`بعد,${U.dist2(a, b).toFixed(3)},${a.pid ?? ''}-${b.pid ?? ''}`); }
      else if (o.t === 'line') { const P = o.v.map(res); L.push(`خط,${U.polyPerim(P, o.closed).toFixed(3)},${P.map(p => p.pid ?? '').join('-')}`); }
    });
    return exportData(bn + '-report.csv', '﻿' + L.join('\r\n'), 'text/csv');
  }
}
function buildDXF(withDrawing) {
  const geo = { lines: [], texts: [], points: [] }; const layers = new Map();
  const lay = (n, c) => { if (!layers.has(n)) layers.set(n, { name: n, color: c }); return n; };
  const hexToAci = h => { const m = { '#ff0000': 1, '#ffff00': 2, '#00ff00': 3, '#00ffff': 4, '#0000ff': 5, '#ff00ff': 6, '#ffffff': 7, '#808080': 8, '#c0c0c0': 9 }; return m[h] || 7; };
  if (withDrawing && S.D) {
    for (const p of S.D.polys) { const L = S.D.layers[p.L]; if (!L.visible) continue; const pts = []; for (let k = 0; k < p.p.length; k += 2) pts.push({ x: p.p[k], y: p.p[k + 1] }); geo.lines.push({ layer: lay(L.name, hexToAci(L.color)), pts, closed: p.closed }); }
    for (const t of S.D.texts) { const L = S.D.layers[t.L]; if (!L.visible) continue; geo.texts.push({ layer: lay(L.name, hexToAci(L.color)), x: t.x, y: t.y, h: t.h, rot: t.rot, s: t.s }); }
  }
  const th = Math.max(0.1, (S.set.labelPx / S.view.s));
  for (const p of S.points) {
    geo.points.push({ layer: lay('SV_POINTS', 1), x: p.e, y: p.n, z: p.z });
    geo.texts.push({ layer: lay('SV_PNT_NO', 4), x: p.e + th * 0.4, y: p.n + th * 0.2, h: th, s: p.id });
    geo.texts.push({ layer: lay('SV_PNT_Z', 3), x: p.e + th * 0.4, y: p.n - th * 1.1, h: th * 0.8, s: (+p.z || 0).toFixed(2) });
    if (p.code) geo.texts.push({ layer: lay('SV_PNT_CODE', 2), x: p.e + th * 0.4, y: p.n - th * 2.2, h: th * 0.8, s: p.code });
  }
  for (const o of S.objs) {
    if (o.t === 'line') geo.lines.push({ layer: lay('SV_LINES', 2), pts: o.v.map(res), closed: o.closed });
    if (o.t === 'area') { const P = o.v.map(res); const a = Math.abs(U.polyArea(P)); const c = U.centroid(P); geo.lines.push({ layer: lay('SV_AREAS', 4), pts: P, closed: true }); geo.texts.push({ layer: 'SV_AREAS', x: c.x, y: c.y, h: th * 1.2, s: a.toFixed(2) + ' m2' }); }
    if (o.t === 'text') geo.texts.push({ layer: lay('SV_TEXT', 7), x: o.x, y: o.y, h: o.h, rot: o.rot, s: o.s });
    if (o.t === 'dim') {
      const a = res(o.a), b = res(o.b); const L = U.dist2(a, b) || 1; const nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L; const off = o.off || 0;
      const A = { x: a.x + nx * off, y: a.y + ny * off }, B = { x: b.x + nx * off, y: b.y + ny * off };
      lay('SV_DIMS', 5); geo.lines.push({ layer: 'SV_DIMS', pts: [A, B] });
      if (off) { geo.lines.push({ layer: 'SV_DIMS', pts: [a, A] }); geo.lines.push({ layer: 'SV_DIMS', pts: [b, B] }); }
      let r = Math.atan2(B.y - A.y, B.x - A.x); if (r > Math.PI / 2 || r < -Math.PI / 2) r += Math.PI;
      geo.texts.push({ layer: 'SV_DIMS', x: (A.x + B.x) / 2 + nx * th * 0.3, y: (A.y + B.y) / 2 + ny * th * 0.3, h: th, rot: r, s: L.toFixed(S.set.dec) });
    }
  }
  return PT.toDXF(geo, [...layers.values()]);
}

async function loadProjectFile(f) {
  try {
    const j = JSON.parse(U.decodeText(f.bytes));
    if (!j.points) throw new Error('ملف غير صحيح');
    snapshot(); S.points = j.points; S.objs = j.objs || []; reindex(); changed(); zoomExtents(); toast('تم فتح المشروع');
  } catch (e) { toast('خطأ: ' + e.message); }
}

// ================= الإعدادات =================
async function settingsSheet() {
  const upd = await UP.apkUpdateAvailable();
  const inst = UP.installedBuild();
  const s = sheet('الإعدادات', `
    ${upd ? `<div class="menu" style="margin-bottom:10px"><button id="apkUp" style="border-color:var(--bad)">🆕 <span>تحديث التطبيق متاح (بناء ${upd.n})<small>اضغط للتنزيل والتثبيت</small></span></button></div>` : ''}
    <div class="row2">
      <div class="fld"><label>عدد العلامات العشرية</label><select data-k="dec">${[0, 1, 2, 3, 4].map(n => `<option ${S.set.dec == n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="fld"><label>صيغة الزوايا</label><select data-k="ang"><option value="dms" ${S.set.ang === 'dms' ? 'selected' : ''}>درجات دقائق ثواني</option><option value="deg" ${S.set.ang === 'deg' ? 'selected' : ''}>درجات عشرية</option><option value="gon" ${S.set.ang === 'gon' ? 'selected' : ''}>جراد</option></select></div>
      <div class="fld"><label>ترتيب تصدير CSV</label><select data-k="csv">${['PNEZD', 'PENZD', 'NEZ', 'ENZ'].map(o => `<option ${S.set.csv === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
      <div class="fld"><label>حجم خط الأرقام</label><select data-k="labelPx">${[10, 12, 14, 16, 18].map(o => `<option ${S.set.labelPx == o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
      <div class="fld"><label>حجم علامة النقطة</label><select data-k="ptSize">${[3, 4, 5, 7, 9].map(o => `<option ${S.set.ptSize == o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
      <div class="fld"><label>الرقم التالي للنقط</label><input data-k="nextId" dir="ltr" inputmode="numeric" value="${S.set.nextId}"></div>
    </div>
    <label class="chk"><input type="checkbox" data-k="light" ${S.set.light ? 'checked' : ''}> خلفية بيضاء</label>
    <label class="chk"><input type="checkbox" data-k="aim" ${S.set.aim ? 'checked' : ''}> مؤشر التصويب فوق الإصبع (عند السحب)</label>
    <div class="menu" style="margin-top:12px">
      <button id="stWeb">🔄 <span>التحقق من تحديث المحتوى<small>الإصدار ${U.esc(window.APP_VERSION)}</small></span></button>
      <button id="stApk">📦 <span>التحقق من تحديث التطبيق (APK)<small>${inst ? 'البناء المثبت: ' + inst.n : 'نسخة الويب'}</small></span></button>
      <button id="stNew">🧹 <span>مشروع جديد<small>مسح النقط والرسومات (اللوحة تبقى)</small></span></button>
      <button id="stClose">🗙 <span>إغلاق اللوحة</span></button>
      <button id="stHelp">❓ <span>دليل الأوامر</span></button>
    </div>
    <p class="muted" style="text-align:center;margin-top:14px">مساح DWG • تم عمل التطبيق بواسطة Mahmoud A Zarzoura</p>`);
  s.querySelectorAll('[data-k]').forEach(i => i.onchange = () => {
    const k = i.dataset.k; let v = i.type === 'checkbox' ? i.checked : i.value;
    if (['dec', 'labelPx', 'ptSize', 'nextId'].includes(k)) v = +v || 0;
    S.set[k] = v; saveSet(); applyTheme(); redraw();
  });
  const ap = s.querySelector('#apkUp'); if (ap) ap.onclick = () => UP.doInstallApk(upd.url, toast);
  s.querySelector('#stWeb').onclick = () => UP.checkWeb(true, toast);
  s.querySelector('#stApk').onclick = async () => { if (!N.isNative()) return toast('هذه نسخة الويب — حمّل الـ APK من صفحة الإصدارات'); const u = await UP.apkUpdateAvailable(); if (u) UP.doInstallApk(u.url, toast); else toast('✓ التطبيق على أحدث بناء'); };
  s.querySelector('#stNew').onclick = async () => { closeSheet(); if (await confirmBox('مسح كل النقط والخطوط والأبعاد والمساحات؟', 'مسح')) { snapshot(); S.points = []; S.objs = []; reindex(); S.set.nextId = 1; S.set.prefix = ''; saveSet(); changed(); } };
  s.querySelector('#stClose').onclick = () => { closeSheet(); S.D = null; S.dname = ''; $('#fileName').textContent = ''; ST.del('drawing'); updateEmpty(); redraw(); };
  s.querySelector('#stHelp').onclick = helpSheet;
}
function applyTheme() { document.documentElement.classList.toggle('light', !!S.set.light); }
function snapSheet() {
  const all = [['pnt', 'نقط المساحة'], ['end', 'نهاية (Endpoint)'], ['mid', 'منتصف (Midpoint)'], ['cen', 'مركز (Center)'], ['int', 'تقاطع (Intersection)'], ['quad', 'ربع دائرة (Quadrant)'], ['node', 'نقطة (Node)'], ['ins', 'إدراج (Insert)'], ['near', 'أقرب (Nearest)']];
  const s = sheet('الالتقاط (OSNAP)', `<label class="chk"><input type="checkbox" id="snOn" ${S.set.snapOn ? 'checked' : ''}> <b>تشغيل الالتقاط</b></label>
    ${all.map(([k, t]) => `<label class="chk"><input type="checkbox" data-m="${k}" ${S.set.snapModes.includes(k) ? 'checked' : ''}> ${t}</label>`).join('')}`);
  s.querySelector('#snOn').onchange = e => { S.set.snapOn = e.target.checked; saveSet(); snapBadge(); };
  s.querySelectorAll('[data-m]').forEach(i => i.onchange = () => { S.set.snapModes = [...s.querySelectorAll('[data-m]:checked')].map(x => x.dataset.m); saveSet(); snapBadge(); });
}
function snapBadge() {
  $('#snapBadge').textContent = S.set.snapOn ? '🧲 OSNAP' : 'OSNAP OFF';
  document.querySelector('[data-act=snap]').classList.toggle('off-snap', !S.set.snapOn);
}
function helpSheet() {
  sheet('دليل الأوامر', `<div class="prev" style="max-height:none;white-space:pre-wrap">dist 1 5        مسافة وانحراف بين نقطتين (أو di / inv)
line 1 2 3 4    توصيل نقط بالترتيب (أضف c للإغلاق)
area 1 2 3 4    مساحة قطعة بأرقام النقط
angle 1 2 3     زاوية رأسها النقطة 2
dim 1 2 [إزاحة] بُعد بين نقطتين
pt E N [Z] [كود] إضافة نقطة بالإحداثيات
move 5 E N      نقل نقطة لإحداثيات جديدة
ren 5 105       تغيير رقم نقطة
del 5           مسح نقطة
find 12         البحث عن نقطة (أو f)
ze              عرض الكل
u / redo        تراجع / إعادة
يمكن كتابة إحداثي بدل رقم نقطة: 1000.5,2000.25 (E,N)</div>
<p class="muted">اللمس: إصبع للنقر، إصبعين للتكبير والتحريك. عند السحب بإصبع واحد أثناء أي أداة يظهر مؤشر تصويب فوق الإصبع لدقة الالتقاط، وعند رفع الإصبع يتم الاختيار.</p>`);
}

// ================= سطر الأوامر =================
function refTok(t) {
  if (/^-?[\d.]+,-?[\d.]+$/.test(t)) { const [x, y] = t.split(',').map(Number); return { x, y }; }
  const p = S.ptMap.get(t); return p ? { x: p.e, y: p.n, z: p.z, pid: p.id } : null;
}
function runCmd(line) {
  const tk = line.trim().split(/\s+/).filter(Boolean); if (!tk.length) return;
  const c = tk[0].toLowerCase(); const args = tk.slice(1);
  const refs = () => { const r = []; for (const a of args) { if (a.toLowerCase() === 'c') continue; const q = refTok(a); if (!q) { toast('نقطة غير موجودة: ' + a); return null; } r.push(q); } return r; };
  try {
    if (['dist', 'di', 'inv'].includes(c)) { const r = refs(); if (!r || r.length < 2) return; distResult(r[0], r[1]); S.measure = { a: r[0], b: r[1] }; redraw(); }
    else if (c === 'line' || c === 'l') { const r = refs(); if (!r || r.length < 2) return; snapshot(); S.objs.push({ t: 'line', v: r.map(refOf), closed: args.some(a => a.toLowerCase() === 'c') }); changed(); toast('تم التوصيل'); }
    else if (c === 'area' || c === 'aa') { const r = refs(); if (!r || r.length < 3) return; areaResult(r); S.measure = { poly: r }; redraw(); }
    else if (c === 'angle' || c === 'an') { const r = refs(); if (!r || r.length < 3) return; const t = { picks: [] }; TOOLS.angle.pick(t, r[0]); TOOLS.angle.pick(t, r[1]); TOOLS.angle.pick(t, r[2]); redraw(); }
    else if (c === 'dim') { const r = refTok(args[0]), q = refTok(args[1]); if (!r || !q) return toast('نقطة غير موجودة'); snapshot(); S.objs.push({ t: 'dim', a: refOf(r), b: refOf(q), off: parseFloat(args[2]) || 0 }); changed(); }
    else if (c === 'pt' || c === 'p') { const e = parseFloat(args[0]), n = parseFloat(args[1]); if (isNaN(e) || isNaN(n)) return toast('pt E N [Z] [كود]'); snapshot(); const q = addPoint({ e, n, z: parseFloat(args[2]) || 0, code: args.slice(3).join(' ') }); changed(); toast('نقطة ' + q.id); }
    else if (c === 'move') { const p = S.ptMap.get(args[0]); if (!p) return toast('نقطة غير موجودة'); snapshot(); p.e = parseFloat(args[1]); p.n = parseFloat(args[2]); if (args[3]) p.z = parseFloat(args[3]); changed(); }
    else if (c === 'ren') { const p = S.ptMap.get(args[0]); if (!p || !args[1] || S.ptMap.has(args[1])) return toast('تعذر'); snapshot(); for (const o of S.objs) for (const r of [o.a, o.b, ...(o.v || [])]) if (r && r.p === p.id) r.p = args[1]; p.id = args[1]; reindex(); changed(); }
    else if (c === 'del') { const p = S.ptMap.get(args[0]); if (!p) return toast('نقطة غير موجودة'); snapshot(); S.points = S.points.filter(q => q !== p); reindex(); changed(); }
    else if (c === 'find' || c === 'f') { const p = S.ptMap.get(args[0]); if (!p) return toast('نقطة غير موجودة'); zoomToPoint(p); }
    else if (c === 'ze' || (c === 'zoom' || c === 'z')) zoomExtents();
    else if (c === 'u' || c === 'undo') undo();
    else if (c === 'redo') redoF();
    else if (c === 'help' || c === '?') helpSheet();
    else toast('أمر غير معروف — اكتب help');
  } catch (e) { toast('خطأ: ' + e.message); }
}

// ================= الأزرار =================
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-tool],[data-act]'); if (!b || b.closest('#sheet')) return;
  if (b.dataset.tool) return setTool(b.dataset.tool);
  const a = b.dataset.act;
  if (a === 'menu-open') {
    const m = await menu('فتح', [{ ic: '📐', t: 'فتح لوحة DWG / DXF', v: 'dwg' }, { ic: '📍', t: 'استيراد نقط SDR / GSI / CSV / TXT', v: 'pts' }, { ic: '🗂️', t: 'فتح مشروع محفوظ (JSON)', v: 'proj' }]);
    if (m) openAny(await pickFile());
  }
  else if (a === 'open-dwg' || a === 'import-pts') openAny(await pickFile());
  else if (a === 'table') tableSheet();
  else if (a === 'layers') layersSheet();
  else if (a === 'menu-export') exportMenu();
  else if (a === 'settings') settingsSheet();
  else if (a === 'refresh') UP.checkWeb(true, toast);
  else if (a === 'zoom-in') zoomAt(W / 2, H / 2, 1.4);
  else if (a === 'zoom-out') zoomAt(W / 2, H / 2, 1 / 1.4);
  else if (a === 'zoom-ext') zoomExtents();
  else if (a === 'undo') undo();
  else if (a === 'redo') redoF();
  else if (a === 'check') checkDialog();
  else if (a === 'transform') transformDialog();
  else if (a === 'snap') snapSheet();
  else if (a === 'find') { const v = await form('بحث عن نقطة', [{ k: 'id', label: 'رقم النقطة', type: 'ltr' }], 'بحث'); if (v) runCmd('find ' + v.id); }
  else if (a === 'cmd') { const cb = $('#cmdbar'); cb.hidden = !cb.hidden; if (!cb.hidden) $('#cmd').focus(); resize(); }
});
$('#cmdGo').onclick = () => { runCmd($('#cmd').value); $('#cmd').value = ''; };
$('#cmd').addEventListener('keydown', e => { if (e.key === 'Enter') { runCmd($('#cmd').value); $('#cmd').value = ''; } });
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (e.key === 'Escape') { if (!$('#sheetWrap').hidden) closeSheet(); else setTool('select'); }
  else if (e.key === 'Enter') { const d = TOOLS[S.tool.name]; d.enter && d.enter(S.tool); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'z') undo();
  else if ((e.ctrlKey || e.metaKey) && e.key === 'y') redoF();
});
window.addEventListener('resize', resize);

// ================= التشغيل =================
async function checkIncoming() { const f = await N.getPendingFile(); if (f) openAny(f); }
async function init() {
  applyTheme(); resize(); setTool('select'); snapBadge(); updateEmpty();
  const pr = await ST.get('project');
  if (pr && pr.points) { S.points = pr.points; S.objs = pr.objs || []; reindex(); }
  const dr = await ST.get('drawing');
  const incoming = await N.getPendingFile();
  document.documentElement.classList.add('q-ready');
  if (dr && dr.bytes && !(incoming && /\.(dwg|dxf)$/i.test(incoming.name))) {
    await loadDrawing({ name: dr.name, bytes: dr.bytes instanceof Uint8Array ? dr.bytes : new Uint8Array(dr.bytes) }, dr.kind, true);
  }
  zoomExtents(); updateEmpty();
  if (incoming) openAny(incoming);
  N.onFileOpened(checkIncoming);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIncoming(); });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => { });
  setTimeout(() => UP.checkWeb(false, toast), 1500);
  setTimeout(async () => { const u = await UP.apkUpdateAvailable(); if (u) { $('#apkDot').hidden = false; toast('🆕 يوجد تحديث جديد للتطبيق — من الإعدادات ⚙️', 4500); } }, 3000);
}
window.__masah = S; // للتشخيص
init();
