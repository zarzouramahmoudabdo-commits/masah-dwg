// مساح DWG — التطبيق الرئيسي
import * as U from './util.js';
import { parseDXF } from './dxf.js';
import { parseDWGAsync as parseDWG, warmup } from './dwg.js';
import { buildDrawing, snapQuery, pickPoly, segsNear, segsInBox } from './drawing.js';
import * as PT from './points.js';
import * as N from './native.js';
import * as ST from './store.js';
import * as UP from './update.js';
import * as GEO from './geo.js';
import Delaunator from './lib/delaunator.js';

const $ = s => document.querySelector(s);
const cv = $('#cv'); let ctx = cv.getContext('2d');
// طبقة مخزنة للرسم الثابت (اللوحة والنقط والقياسات) عشان حركة المؤشر والتحريك يبقوا خفاف
const BUF = { c: document.createElement('canvas'), ok: false, v: null, ms: 0 }; BUF.g = BUF.c.getContext('2d');
let needBase = true;
const DEF = {
  dec: 3, ang: 'dms', csv: 'PNEZD', showIds: true, showZ: false, showCode: false, ptSize: 5, light: false,
  aim: true, snapOn: true, snapModes: ['pnt', 'end', 'mid', 'cen', 'int', 'node', 'ins', 'quad', 'near'],
  feddan: true, labelPx: 12, prefix: '', nextId: 1,
  ptShape: 'crossCircle', ptColor: '', lblColor: '', codeColors: false,
  dotShape: 'dot', dotSize: 6, dotColor: '', dotUnit: 'px', crs: 'auto', awake: false
};
function loadSet() { try { return JSON.parse(localStorage.getItem('masah_set') || '{}'); } catch { return {}; } }
const S = {
  D: null, dname: '', points: [], objs: [], view: { cx: 0, cy: 0, s: 1 }, tool: null,
  set: { ...DEF, ...loadSet() }, show: { drawing: true, pts: true, lines: true, dims: true, areas: true, txt: true, dtext: true },
  undo: [], redo: [], hover: null, aim: null, flash: null, ptMap: new Map(), measure: null,
  pid: null, crs: null, gps: null
};
if (S.set.ptSize < 5 && !localStorage.getItem('masah_v2')) { S.set.ptSize = 6; }
try { localStorage.setItem('masah_v2', '1'); } catch { }
const saveSet = () => { try { localStorage.setItem('masah_set', JSON.stringify(S.set)); } catch { } };
let W = 0, H = 0, DPR = 1, dirty = false;
const fmt = v => U.fmtN(v, S.set.dec);
const fA = r => U.fmtAng(r, S.set.ang);

// ================= أدوات عامة للواجهة =================
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }
function busy(on, txt) { $('#busy').hidden = !on; if (txt) $('#busyTxt').textContent = txt; }
function redraw() { needBase = true; S._fast = false; if (!dirty) { dirty = true; requestAnimationFrame(render); } }
// تحديث المؤشر/الأداة بس فوق الرسم المخزن
function redrawOv() { if (!dirty) { dirty = true; requestAnimationFrame(render); } }
// تحريك وتكبير سريع بالصورة المخزنة، والرسم الكامل بعد ما الإصبع يقف
function redrawView() {
  if (BUF.ok && BUF.ms > 18) { S._fast = true; clearTimeout(S._ft); S._ft = setTimeout(() => { S._fast = false; redraw(); }, 160); if (!dirty) { dirty = true; requestAnimationFrame(render); } }
  else redraw();
}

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
function confirmBox(msg, ok = 'نعم', no = 'لا', title = 'تأكيد') {
  return new Promise(res => {
    const s = sheet(title, `<p>${msg}</p><div class="acts"><button class="btn" id="cNo">${no}</button><button class="btn bad" id="cYes">${ok}</button></div>`);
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
  const r = $('#result'); if (S._xbtn) { btns = btns.concat(S._xbtn); S._xbtn = null; }
  r.innerHTML = `<h4><span class="rx" data-x>✕</span>${title}</h4><table>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table><div class="rb">${btns.map((b, i) => `<button class="btn sm ${b.pri ? 'pri' : ''}" data-i="${i}">${b.t}</button>`).join('')}<button class="btn sm" data-copy>📋 البيانات</button></div>`;
  r.hidden = false;
  r.querySelectorAll('[data-i]').forEach(b => b.onclick = () => btns[+b.dataset.i].fn());
  r.querySelectorAll('[data-x]').forEach(x => x.onclick = hideResult);
  r.querySelector('[data-copy]').onclick = () => {
    const txt = title + '\n' + rows.map(([a, b]) => a + ': ' + String(b).replace(/<[^>]+>/g, '')).join('\n');
    navigator.clipboard?.writeText(txt).then(() => toast('تم النسخ')).catch(() => toast('تعذر النسخ'));
  };
}
function hideResult() { $('#result').hidden = true; S.measure = null; redraw(); }

// ================= العرض والإحداثيات =================
function resize() {
  const r = cv.getBoundingClientRect(); DPR = window.devicePixelRatio || 1;
  const nw = Math.round(r.width * DPR), nh = Math.round(r.height * DPR);
  if (nw === cv.width && nh === cv.height && W === r.width && H === r.height) return redrawOv();
  W = r.width; H = r.height; cv.width = nw; cv.height = nh; redraw();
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
let zeT = 0;
function zoomExtents() {
  if (S.D && S.show.drawing && S.points.length && farFromDrawing(S.points) && Date.now() - zeT > 5000) {
    zeT = Date.now(); zoomTo(S.D.ext); toast('النقط بعيدة عن اللوحة — اضغط ⤢ تاني تشوف الكل', 3500); return;
  }
  zeT = 0; zoomTo(unionExt(S.D && S.show.drawing ? S.D.ext : null, ptsExt(S.points)));
}
function zoomAnim() {
  const T = S._zt; if (!T) { S._za = false; return; }
  const V = S.view, r = T.s / V.s;
  if (Math.abs(Math.log(r)) < 0.004) { V.s = T.s; if (!G || G.type !== 'pinch') S._zt = null; }
  else V.s = V.s * Math.pow(r, 0.38);
  V.cx = T.wx - (T.mx - W / 2) / V.s; V.cy = T.wy + (T.my - H / 2) / V.s; redrawView();
  if (S._zt) requestAnimationFrame(zoomAnim); else S._za = false;
}
function zoomAt(sx, sy, f) {
  const [wx, wy] = s2w(sx, sy); S.view.s *= f;
  S.view.cx = wx - (sx - W / 2) / S.view.s; S.view.cy = wy + (sy - H / 2) / S.view.s; redrawView();
}

// ================= المراجع والنقط =================
function reindex() { S.ptMap = new Map(S.points.map(p => [String(p.id), p])); syncAdopted(); }
// نقط POINT اللي اتحولت لنقط مساحة: بنخفي الأصلية ورقمها عشان ما تتكررش
function syncAdopted() {
  const D = S.D; if (!D) return; if (D._ad) for (const o of D._ad) o.ad = false; D._ad = [];
  for (const q of S.points) {
    if (q.di == null) continue; const d = D.dots[q.di];
    if (d && Math.abs(d.x - q.dx) < 0.001 && Math.abs(d.y - q.dy) < 0.001) { d.ad = true; D._ad.push(d); if (q.ti != null) { const t = D.texts[q.ti]; if (t) { t.ad = true; D._ad.push(t); } } }
  }
}
function dotText(d) { let b = null, bd = 0.15; for (const t of S.D.texts) { if (Math.abs(t.x - d.x) > bd || Math.abs(t.y - d.y) > bd) continue; const s = String(t.s).trim(); if (!/^[A-Za-z0-9_\-+.\/]{1,12}$/.test(s)) continue; const dd = Math.hypot(t.x - d.x, t.y - d.y); if (dd < bd) { bd = dd; b = t; } } return b; }
function adoptDot(d) {
  const D = S.D, t = dotText(d); let id = t ? String(t.s).trim() : null; if (!id || S.ptMap.has(id)) id = nextId();
  const q = { id, e: d.x, n: d.y, z: d.z || 0, code: 'POINT', src: 'dwg', di: D.dots.indexOf(d), dx: d.x, dy: d.y }; if (t) q.ti = D.texts.indexOf(t);
  S.points.push(q); S.ptMap.set(String(id), q); return q;
}
function autoAdopt() {
  const D = S.D; if (!D || !D.dots.length) return; S.set.adDone = S.set.adDone || {}; const key = S.pid || S.dname || '';
  if (S.set.adDone[key]) return; if (S.points.some(q => q.di != null)) { S.set.adDone[key] = 1; saveSet(); return; }
  const L = D.dots.filter(d => !d.ad && D.layers[d.L].visible); if (!L.length || L.length > 600) return;
  const nt = d => { const t = dotText(d); const v = t ? parseFloat(t.s) : NaN; return isFinite(v) ? v : 1e9; }; L.sort((a, b) => nt(a) - nt(b));
  for (const d of L) adoptDot(d); S.set.adDone[key] = 1; saveSet(); reindex(); changed();
  toast(`اللوحة فيها ${L.length} نقطة — اتعرفت كنقط مساحة بأرقامها (تظهر في جدول النقط)`, 4500);
}
function addManualPt(x, y) {
  snapshot(); const id = nextId(); const q = { id, e: x, n: y, z: 0, code: 'MANUAL', src: 'يدوي' }; S.points.push(q); S.ptMap.set(String(id), q); reindex(); changed(); S.flash = [{ x, y }]; redraw(); setTimeout(() => { S.flash = null; redrawOv && redrawOv(); }, 2500); toast(`اتضافت نقطة ${id} — هتلاقيها في «جدول النقط»`, 3000); return q;
}
function refOf(p) { return p.pid != null ? { p: String(p.pid), x: p.x, y: p.y, z: p.z } : { x: p.x, y: p.y, z: p.z }; }
function res(r) {
  if (r.p != null) { const q = S.ptMap.get(r.p); if (q) return { x: q.e, y: q.n, z: q.z, pid: q.id }; }
  return { x: r.x, y: r.y, z: r.z };
}
function seqStart() {
  if (!S.points.length) { S.set.prefix = ''; return 1; }
  const pre = S.set.prefix || ''; let mx = 0;
  for (const p of S.points) { const id = String(p.id); if (id.startsWith(pre)) { const r = id.slice(pre.length); if (/^\d+$/.test(r) && +r > mx) mx = +r; } }
  return mx + 1;
}
function peekId() { let n = seqStart(); while (S.ptMap.has((S.set.prefix || '') + n)) n++; return (S.set.prefix || '') + n; }
function nextId() { const id = peekId(); S.set.nextId = (+id.slice((S.set.prefix || '').length) || 0) + 1; saveSet(); return id; }
function addPoint(p) {
  const id = String(p.id ?? nextId());
  const ex = S.ptMap.get(id);
  if (ex) { Object.assign(ex, { n: p.n, e: p.e, z: p.z ?? ex.z, code: p.code ?? ex.code }); return ex; }
  const q = { id, n: +p.n, e: +p.e, z: +(p.z || 0), code: p.code || '', src: p.src || 'user' };
  S.points.push(q); S.ptMap.set(id, q); return q;
}
// حالة العرض (فلتر/إخفاء/طبقات) داخل التراجع: زرار الرجوع يرجّع أي حاجة اتعملت
function viewState() {
  const D = S.D;
  return { filt: S.filt || null, show: { ...S.show }, hc: [...(S.hideCodes || [])], lay: D ? D.layers.map(l => (l.visible ? 1 : 0)) : null,
    set: { showIds: S.set.showIds, showZ: S.set.showZ, showCode: S.set.showCode }, fhA: D ? D.texts.reduce((a, t, i) => (t.fhA ? (a.push(i), a) : a), []) : [] };
}
const viewSig = v => JSON.stringify(v);
function restoreView(v) {
  if (!v) return; const D = S.D;
  if (D && (v.filt || null) !== (S.filt || null)) { clearFilt(); if (v.filt) { try { applyFilt(v.filt, true); } catch (_) { } } }
  S.show = { ...S.show, ...v.show }; S.hideCodes = new Set(v.hc || []); Object.assign(S.set, v.set || {});
  if (D) {
    if (v.lay) D.layers.forEach((l, i) => { if (v.lay[i] != null) l.visible = !!v.lay[i]; });
    const A = new Set(v.fhA || []); D.texts.forEach((t, i) => { if (t.fhA && !A.has(i)) { t.fh = false; delete t.fhA; } else if (A.has(i)) { t.fh = true; t.fhA = true; } });
  }
  try { syncShowUI && syncShowUI(); } catch (_) { }
}
function syncUndo() { try { const u = document.querySelector('#topTools [data-act=undo]'), r = document.querySelector('#topTools [data-act=redo]'); if (u) u.classList.toggle('dis', !S.undo.length); if (r) r.classList.toggle('dis', !S.redo.length); } catch (_) { } }
const stateJS = (v) => JSON.stringify({ p: S.points, o: S.objs, g: S.gone || [], r: S.relay || {}, v: v || viewState() });
function snapshot() {
  const js = stateJS(); S.undo.push(js);
  const cap = Math.max(8, Math.min(80, Math.floor(40e6 / (js.length * 2 + 1))));
  while (S.undo.length > cap) S.undo.shift();
  S.redo.length = 0; syncUndo();
}
function restore(js) { const o = JSON.parse(js); S.points = o.p; S.objs = o.o; S.gone = o.g || []; S.relay = o.r || {}; applyGone(); reindex(); restoreView(o.v); changed(false); redraw(); syncUndo(); }
function undo() { if (!S.undo.length) return toast('لا يوجد ما يمكن التراجع عنه'); S.redo.push(stateJS()); restore(S.undo.pop()); toast('تم التراجع'); }
function redoF() { if (!S.redo.length) return toast('لا يوجد'); S.undo.push(stateJS()); restore(S.redo.pop()); toast('تمت الإعادة'); }
function changed(snap = true) {
  S.hover = null; S.flash = null; S.chk = null; BUF.ok = false; clearTimeout(S._ft); S._fast = false;
  updateEmpty(); redraw(); syncUndo();
  saveProjectSoon();
}
function updateEmpty() { $('#empty').style.display = (S.D || S.points.length || S.objs.length || (typeof VQ !== 'undefined' && VQ.map)) ? 'none' : 'flex'; }

// ================= الالتقاط =================
const snapR = () => (S.lastPtr === 'mouse' ? 14 : 26);
// نصف قطر مغناطيس الالتقاط (المؤشر بيلزق في التقاطعات/النقط) — قابل للضبط
const magR = () => +S.set.snapPx || 12;
function pickAt(sx, sy) {
  const [wx, wy] = s2w(sx, sy); const r = magR() / S.view.s;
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
    // مقاطع رسوماتك (خطوط، أوفسيت، دواير...) القريبة من الإصبع
    const mine = [];
    for (const o of S.objs) {
      if (modes.has('end')) {
        const refs = o.v ? o.v : [o.a, o.b, o.t === 'circle' ? o.c : null].filter(r => r && (r.p != null || r.x != null));
        for (const rf of refs) { const q = res(rf); if (!q) continue; const d = Math.hypot(q.x - wx, q.y - wy); if (d < r && (!best || d < best.d)) best = { ...q, k: o.t === 'circle' && rf === o.c ? 'cen' : 'end', d }; }
      }
      const g = objGeom(o); if (!g || g.pts.length < 2) continue;
      const P = g.pts, n = g.closed ? P.length : P.length - 1;
      for (let i = 0; i < n; i++) {
        const A = P[i], B = P[(i + 1) % P.length];
        const c = segClosest(A, B, wx, wy); const d = Math.hypot(c.x - wx, c.y - wy);
        if (d <= r * 1.5) mine.push({ A, B, d, x: c.x, y: c.y, curve: !!g.circle });
        if (modes.has('mid') && !g.circle) { const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2, dm = Math.hypot(mx - wx, my - wy); if (dm < r && (!best || dm < best.d)) best = { x: mx, y: my, k: 'mid', d: dm }; }
      }
    }
    if (best && best.k === 'end') return best;
    // تقاطع رسوماتك مع بعض ومع خطوط اللوحة
    if (modes.has('int') && mine.length) {
      const segs = mine.slice(0, 60);
      if (S.D && S.show.drawing) { const GS = S.D.grid && S.D.grid.S; if (GS) for (const nr of segsNear(S.D, wx, wy, r * 1.5).slice(0, 80)) { const k = nr.s * 4; segs.push({ A: { x: GS[k], y: GS[k + 1] }, B: { x: GS[k + 2], y: GS[k + 3] }, dw: true }); } }
      for (let i = 0; i < mine.length && i < 60; i++) for (let j = i + 1; j < segs.length; j++) {
        const q = segX(segs[i].A, segs[i].B, segs[j].A, segs[j].B); if (!q) continue;
        const d = Math.hypot(q.x - wx, q.y - wy);
        if (d < r && (!best || best.k !== 'int' || d < best.d)) best = { x: q.x, y: q.y, k: 'int', d };
      }
    }
    if (best && (best.k === 'int' || best.k === 'cen')) return best;
    if (S.D && S.show.drawing) { const s2 = snapQuery(S.D, wx, wy, r, modes); if (s2 && (!best || s2.k !== 'near' || s2.d < best.d)) return s2; }
    if (best) return best;
    if (modes.has('near') && mine.length) { mine.sort((a, b) => a.d - b.d); if (mine[0].d <= r) return { x: mine[0].x, y: mine[0].y, k: 'near', d: mine[0].d }; }
  }
  return { x: wx, y: wy, k: null };
}

function segClosest(A, B, x, y) { const dx = B.x - A.x, dy = B.y - A.y, L = dx * dx + dy * dy; let t = L ? ((x - A.x) * dx + (y - A.y) * dy) / L : 0; t = Math.max(0, Math.min(1, t)); return { x: A.x + t * dx, y: A.y + t * dy }; }
function segX(A, B, C, D) {
  const r1x = B.x - A.x, r1y = B.y - A.y, r2x = D.x - C.x, r2y = D.y - C.y, den = r1x * r2y - r1y * r2x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((C.x - A.x) * r2y - (C.y - A.y) * r2x) / den, u = ((C.x - A.x) * r1y - (C.y - A.y) * r1x) / den;
  const e = 1e-9; if (t < -e || t > 1 + e || u < -e || u > 1 + e) return null;
  return { x: A.x + t * r1x, y: A.y + t * r1y };
}

// ================= الرسم =================
function render() {
  dirty = false;
  try { render1(); } catch (e) { console.warn('render', e); needBase = true; ctx = cv.getContext('2d'); }
}
function render1() {
  if (S._pp) { const [px, py] = S._pp; S._pp = null; S.hover = pickAt(px, py); showCoords(S.hover); }
  const V = S.view, light = S.set.light;
  const main = ctx;
  if (S._fast && BUF.ok && V.s / BUF.v.s < 1.6 && V.s / BUF.v.s > 0.62) {
    const B = BUF.v, k = V.s / B.s, hw = W / 2, hh = H / 2;
    const tx = hw + (B.cx - V.cx) * V.s - hw * k, ty = hh - (B.cy - V.cy) * V.s - hh * k;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = light ? '#ffffff' : '#14181e'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.setTransform(k, 0, 0, k, tx * DPR, ty * DPR); ctx.drawImage(BUF.c, 0, 0);
  } else {
    const key = `${V.cx},${V.s},${V.cy},${W},${H},${DPR}`;
    if (needBase || !BUF.ok || BUF.key !== key) {
      if (BUF.c.width !== cv.width || BUF.c.height !== cv.height) { BUF.c.width = cv.width; BUF.c.height = cv.height; }
      const t0 = performance.now(); ctx = BUF.g;
      try { renderBase(); } finally { ctx = main; }
      BUF.ms = performance.now() - t0; BUF.ok = true; BUF.key = key; BUF.v = { cx: V.cx, cy: V.cy, s: V.s }; needBase = false;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(BUF.c, 0, 0);
  }
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  drawTool();
  drawGps();
  drawSnap();
  drawFlash();
}
function renderBase() {
  const light = S.set.light;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = light ? '#ffffff' : '#14181e'; ctx.fillRect(0, 0, W, H);
  drawVQ();
  const V = S.view; const D = S.D;
  const adj = c => light ? (c === '#ffffff' ? '#000000' : c === '#ffff00' ? '#b59a00' : c) : (c === '#000000' ? '#ffffff' : c);
  if (D && S.show.drawing) {
    ctx.lineWidth = 1; ctx.lineJoin = 'round';
    const vx0 = V.cx - W / 2 / V.s, vx1 = V.cx + W / 2 / V.s, vy0 = V.cy - H / 2 / V.s, vy1 = V.cy + H / 2 / V.s;
    const minSz = 0.6 / V.s, s = V.s, hw = W / 2, hh = H / 2, cx = V.cx, cy = V.cy;
    const M = 4000, bx0 = -M, by0 = -M, bx1 = W + M, by1 = H + M;
    if (D.fills && D.fills.length) {
      const fw = (x) => hw + (x - cx) * s, fy = (y) => hh - (y - cy) * s;
      let lastC = null, lastA = -1;
      for (const f of D.fills) {
        if (!D.layers[f.L].visible) continue;
        const b = f.bb; if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
        if (b[2] - b[0] < minSz && b[3] - b[1] < minSz) continue;
        const col = adj(f.c); const al = f.op ? 1 : f.solid ? 0.6 : 0.28;
        if (col !== lastC) { ctx.fillStyle = lastC = col; } if (al !== lastA) { ctx.globalAlpha = lastA = al; }
        ctx.beginPath();
        for (const a of f.loops) { ctx.moveTo(fw(a[0]), fy(a[1])); for (let k = 2; k < a.length; k += 2) ctx.lineTo(fw(a[k]), fy(a[k + 1])); ctx.closePath(); }
        ctx.fill('evenodd');
      }
      ctx.globalAlpha = 1;
    }
    // بلوكات متبسّطة: افتح تفاصيلها لما تتقرّب عليها
    if (D.lazy && D.lazy.length && D.expand) {
      S._lzF = (S._lzF || 0) + 1; let alive = 0;
      for (const it of D.lazy) {
        const b = it.bb; const big = !(b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) && Math.max(b[2] - b[0], b[3] - b[1]) * s > 90 && D.layers[it.li].visible;
        if (big) { if (!it.polys) { if (alive >= 40) { it.bp.lz = false; continue; } try { D.expand(it); } catch (_) { it.polys = []; it.fills = []; } } it.t = S._lzF; it.bp.lz = true; alive++; }
        else it.bp.lz = false;
      }
      if (S._lzN === undefined) S._lzN = 0;
      // تحرير الذاكرة: نسيب آخر 30 بلوك مفتوح بس
      const open = D.lazy.filter(it => it.polys); if (open.length > 30) { open.sort((x, y) => (x.t || 0) - (y.t || 0)); for (let i = 0; i < open.length - 30; i++) { if (open[i].t === S._lzF) continue; open[i].polys = null; open[i].fills = null; open[i].bp.lz = false; } }
    }
    for (const g of D.groups.values()) {
      if (!D.layers[g.L].visible) continue;
      ctx.strokeStyle = adj(g.c); ctx.beginPath();
      for (const p of g.items) {
        if (p.gone || p.fh || p.lz) continue;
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
    if (D.lazy && D.lazy.length) {
      let lc = null; ctx.lineWidth = 1;
      for (const it of D.lazy) {
        if (!it.bp.lz || !it.polys) continue;
        for (const f of it.fills || []) {
          if (!D.layers[f.L].visible) continue; const b = f.bb; if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
          ctx.globalAlpha = f.op ? 1 : f.solid ? 0.6 : 0.28; ctx.fillStyle = adj(f.c); ctx.beginPath();
          for (const a of f.loops) { ctx.moveTo(hw + (a[0] - cx) * s, hh - (a[1] - cy) * s); for (let k = 2; k < a.length; k += 2) ctx.lineTo(hw + (a[k] - cx) * s, hh - (a[k + 1] - cy) * s); ctx.closePath(); }
          ctx.fill('evenodd');
        }
        ctx.globalAlpha = 1;
        for (const p of it.polys) {
          if (!D.layers[p.L].visible) continue; const b = p.bb; if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
          if (b[2] - b[0] < minSz && b[3] - b[1] < minSz) continue;
          const col = adj(p.c); if (col !== lc) { ctx.stroke(); ctx.beginPath(); ctx.strokeStyle = lc = col; }
          const a = p.p, n = a.length; ctx.moveTo(hw + (a[0] - cx) * s, hh - (a[1] - cy) * s);
          for (let k = 2; k < n; k += 2) ctx.lineTo(hw + (a[k] - cx) * s, hh - (a[k + 1] - cy) * s);
          if (p.closed && n > 4) ctx.closePath();
        }
        ctx.stroke(); ctx.beginPath(); lc = null;
      }
    }
    if (S.show.dots !== false && D.dots.length) {
      const st = S.set; let r = st.dotUnit === 'm' ? st.dotSize / 2 * V.s : st.dotSize / 2;
      r = Math.max(1.2, Math.min(r, 250)); const fixed = st.dotColor;
      // تجميع النقط حسب اللون في مسار واحد (أسرع بكتير في اللوح الكبيرة)
      const s0 = V.s, hw = W / 2, hh = H / 2, cx0 = V.cx, cy0 = V.cy, vis = [];
      for (const d of D.dots) {
        if (d.fh || d.ad || !D.layers[d.L].visible) continue; const x = hw + (d.x - cx0) * s0, y = hh - (d.y - cy0) * s0;
        if (x < -r || y < -r || x > W + r || y > H + r) continue; vis.push(d, x, y);
      }
      const n = vis.length / 3;
      if (n > 1500 || r < 2.5) {
        const by = new Map(); const q = Math.max(1, r * 0.9);
        for (let i = 0; i < vis.length; i += 3) { const c = fixed || adj(vis[i].c); let a = by.get(c); if (!a) by.set(c, a = []); a.push(vis[i + 1], vis[i + 2]); }
        for (const [c, a] of by) { ctx.fillStyle = c; ctx.beginPath(); for (let i = 0; i < a.length; i += 2) ctx.rect(a[i] - q / 2, a[i + 1] - q / 2, q, q); ctx.fill(); }
      } else for (let i = 0; i < vis.length; i += 3) drawMark(st.dotShape, vis[i + 1], vis[i + 2], r, fixed || adj(vis[i].c), 1.3);
    }
    if (S.show.dtext) drawTexts(D, adj);
  }
  drawObjs(adj);
  drawContours();
  if (S.show.pts) drawPoints();
  drawChk();
}

// أشكال علامات النقط
const SHAPES = [['dot', '●'], ['square', '■'], ['sqo', '□'], ['circle', '○'], ['dotCircle', '◉'], ['tri', '△'], ['x', '✕'], ['cross', '+'], ['crossCircle', '⊕']];
function drawMark(shape, x, y, r, color, lw = 1.5, g = ctx) {
  g.strokeStyle = color; g.fillStyle = color; g.lineWidth = lw; g.beginPath();
  switch (shape) {
    case 'dot': g.arc(x, y, r * 0.55, 0, U.PI2); g.fill(); return;
    case 'square': g.fillRect(x - r * 0.55, y - r * 0.55, r * 1.1, r * 1.1); return;
    case 'sqo': g.rect(x - r * 0.7, y - r * 0.7, r * 1.4, r * 1.4); break;
    case 'circle': g.arc(x, y, r * 0.75, 0, U.PI2); break;
    case 'dotCircle': g.arc(x, y, r * 0.8, 0, U.PI2); g.stroke(); g.beginPath(); g.arc(x, y, Math.max(1.2, r * 0.28), 0, U.PI2); g.fill(); return;
    case 'tri': g.moveTo(x, y - r); g.lineTo(x + r * 0.87, y + r * 0.5); g.lineTo(x - r * 0.87, y + r * 0.5); g.closePath(); break;
    case 'x': { const k = r * 0.75; g.moveTo(x - k, y - k); g.lineTo(x + k, y + k); g.moveTo(x + k, y - k); g.lineTo(x - k, y + k); break; }
    case 'cross': g.moveTo(x - r, y); g.lineTo(x + r, y); g.moveTo(x, y - r); g.lineTo(x, y + r); break;
    default: g.moveTo(x - r, y); g.lineTo(x + r, y); g.moveTo(x, y - r); g.lineTo(x, y + r); g.moveTo(x + r * 0.55, y); g.arc(x, y, r * 0.55, 0, U.PI2);
  }
  g.stroke();
}
const CODE_PAL = ['#ff5a5f', '#ffd166', '#5ad17a', '#7fd1ff', '#c38bff', '#ff9f1c', '#2ec4b6', '#f15bb5', '#a3e635', '#60a5fa'];
function codeColor(c) { let h = 0; for (const ch of String(c)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return CODE_PAL[h % CODE_PAL.length]; }

function drawTexts(D, adj) {
  const s = S.view.s; ctx.textBaseline = 'alphabetic'; ctx.direction = 'ltr'; let lastC = null, lastF = null;
  const tiny = new Map();
  for (const t of D.texts) {
    const hp = t.h * s; if (hp < 0.35 || hp > 3000) continue;
    if (t.fh || t.ad || !D.layers[t.L].visible) continue;
    const [x, y] = w2s(t.x, t.y);
    const R = hp * Math.max(4, t.s.length) * 0.8;
    if (x < -R || y < -R || x > W + R || y > H + R) continue;
    if (hp < 3) {
      // نص صغير جدًا: بنرسمه خط رفيع بطول النص (زي برامج الCAD) بدل ما يختفي
      const fc = adj(t.c); let arr = tiny.get(fc); if (!arr) tiny.set(fc, arr = []);
      const lines = t.s.split('\n'); const lh = hp * 1.35, cs = Math.cos(-(t.rot || 0)), sn = Math.sin(-(t.rot || 0));
      const y0 = t.ay === 1 ? hp : t.ay === .5 ? hp / 2 - (lines.length - 1) * lh / 2 : -(lines.length - 1) * lh;
      for (let i = 0; i < lines.length; i++) {
        const len = Math.max(1.5, lines[i].length * hp * 0.55); const dx = -len * (t.ax || 0), dy = y0 + i * lh - hp * 0.3;
        arr.push(x + dx * cs - dy * sn, y + dx * sn + dy * cs, x + (dx + len) * cs - dy * sn, y + (dx + len) * sn + dy * cs);
      }
      continue;
    }
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.translate(x, y); if (t.rot) ctx.rotate(-t.rot);
    const fc = adj(t.c); if (fc !== lastC) { ctx.fillStyle = lastC = fc; }
    const fn = `${hp.toFixed(1)}px sans-serif`; if (fn !== lastF) { ctx.font = lastF = fn; }
    const lines = t.s.split('\n'); const lh = hp * 1.35;
    let y0 = t.ay === 1 ? hp : t.ay === .5 ? hp / 2 - (lines.length - 1) * lh / 2 : -(lines.length - 1) * lh;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i]; let dx = 0;
      if (t.ax) dx = -ctx.measureText(ln).width * t.ax;
      ctx.fillText(ln, dx, y0 + i * lh);
    }
  }
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (tiny.size) { ctx.lineWidth = Math.max(1, Math.min(2, 0.9)); ctx.globalAlpha = 0.75; for (const [c, arr] of tiny) { ctx.strokeStyle = c; ctx.beginPath(); for (let k = 0; k < arr.length; k += 4) { ctx.moveTo(arr[k], arr[k + 1]); ctx.lineTo(arr[k + 2], arr[k + 3]); } ctx.stroke(); } ctx.globalAlpha = 1; }
}

// ================= الكنتور =================
function contourBuild(iv, major) {
  let L = S.points.filter(p => isFinite(parseFloat(p.z)));
  const nz = L.filter(p => +p.z !== 0); if (nz.length >= 3) L = nz;
  if (L.length < 3) return { err: 'محتاج 3 نقط على الأقل ليها منسوب Z' };
  const ox = L[0].e, oy = L[0].n; const T = vqTIN(L.map(p => ({ x: p.e, y: p.n, z: +p.z })), ox, oy, true, 0);
  const segs = [], X = T.X, Y = T.Y, Z = T.Z;
  for (let t = 0; t < T.m; t++) {
    const a = T.tr[3 * t], b = T.tr[3 * t + 1], c = T.tr[3 * t + 2]; const za = Z[a], zb = Z[b], zc = Z[c];
    const k0 = Math.ceil(Math.min(za, zb, zc) / iv - 1e-9), k1 = Math.floor(Math.max(za, zb, zc) / iv + 1e-9);
    for (let k = k0; k <= k1; k++) {
      const lv = k * iv, pts = [];
      for (const [i, j] of [[a, b], [b, c], [c, a]]) { const zi = Z[i], zj = Z[j]; if ((zi < lv) !== (zj < lv)) { const f = (lv - zi) / (zj - zi); pts.push(X[i] + f * (X[j] - X[i]) + ox, Y[i] + f * (Y[j] - Y[i]) + oy); } }
      if (pts.length >= 4) { segs.push(pts[0], pts[1], pts[2], pts[3], k); if (segs.length > 2500000) return { err: 'الفاصل صغير جدًا (كنتورات كتير) — كبّره' }; }
    }
  }
  return { segs: new Float64Array(segs), iv, major, n: segs.length / 5, zmin: Math.min(...L.map(p => +p.z)), zmax: Math.max(...L.map(p => +p.z)), np: L.length };
}
function contourSet(iv, major) {
  const c = contourBuild(iv, major); if (c.err) { toast(c.err, 4000); return false; }
  S.cont = c; redraw(); return c;
}
function drawContours() {
  const C = S.cont; if (!C || !C.n) return; const sg = C.segs, vs = S.view.s, light = S.set.light;
  const vx0 = S.view.cx - W / 2 / vs, vx1 = S.view.cx + W / 2 / vs, vy0 = S.view.cy - H / 2 / vs, vy1 = S.view.cy + H / 2 / vs;
  ctx.save(); ctx.lineJoin = 'round';
  for (const mj of [false, true]) {
    ctx.beginPath(); ctx.strokeStyle = mj ? (light ? '#8a5a00' : '#e0a040') : (light ? '#b08850' : '#8a6a3c'); ctx.lineWidth = mj ? 1.6 : 0.8;
    for (let i = 0; i < sg.length; i += 5) {
      const isM = C.major > 0 && sg[i + 4] % C.major === 0; if (isM !== mj) continue;
      if ((sg[i] < vx0 && sg[i + 2] < vx0) || (sg[i] > vx1 && sg[i + 2] > vx1) || (sg[i + 1] < vy0 && sg[i + 3] < vy0) || (sg[i + 1] > vy1 && sg[i + 3] > vy1)) continue;
      const [x1, y1] = w2s(sg[i], sg[i + 1]), [x2, y2] = w2s(sg[i + 2], sg[i + 3]); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  }
  if (C.major > 0) {
    ctx.font = '11px sans-serif'; ctx.textBaseline = 'middle'; ctx.direction = 'ltr'; ctx.fillStyle = light ? '#6b4300' : '#ffd08a'; const seen = new Set(); let nl = 0;
    for (let i = 0; i < sg.length && nl < 60; i += 5) {
      if (sg[i + 4] % C.major !== 0) continue; const mx = (sg[i] + sg[i + 2]) / 2, my = (sg[i + 1] + sg[i + 3]) / 2; if (mx < vx0 || mx > vx1 || my < vy0 || my > vy1) continue;
      const [x, y] = w2s(mx, my); const key = sg[i + 4] + ':' + Math.floor(x / 180) + ',' + Math.floor(y / 180); if (seen.has(key)) continue; seen.add(key); nl++;
      ctx.fillText((sg[i + 4] * C.iv).toFixed(C.iv < 1 ? 2 : 1), x + 2, y - 6);
    }
  }
  ctx.restore();
}
async function contourDialog() {
  const withZ = S.points.filter(p => isFinite(parseFloat(p.z)) && +p.z !== 0).length;
  if (withZ < 3) return toast('محتاج 3 نقط على الأقل ليها منسوب Z (نقط المناسيب)', 4000);
  const v = await form('خطوط الكنتور', [{ k: 'iv', label: 'الفاصل بين الخطوط (متر)', type: 'num', value: S.contPar ? S.contPar.iv : '0.5' }, { k: 'mj', label: 'خط رئيسي (بالأرقام) كل كام خط — 0 بدون', type: 'num', value: S.contPar ? S.contPar.major : '5' }], 'ارسم');
  if (!v) return; const iv = parseFloat(v.iv); if (!(iv > 0)) return toast('الفاصل لازم يكون أكبر من صفر');
  const mj = Math.max(0, Math.round(parseFloat(v.mj) || 0)); const c = contourSet(iv, mj);
  if (c) { S.contPar = { iv, major: mj }; changed(); toast(`رسمت ${c.n.toLocaleString('en')} جزء كنتور من ${c.np} نقطة (من ${c.zmin.toFixed(2)} إلى ${c.zmax.toFixed(2)})`, 4500); }
}
function contourClear() { S.cont = null; S.contPar = null; redraw(); changed(); }
function drawChk() {
  const K = S.chk; if (!K || !K.on || !K.rows.length) return;
  const vs = S.view.s, rr = Math.max(7, Math.min(16, vs * 0.8)); ctx.save(); ctx.lineWidth = 2; ctx.font = `${Math.max(9, Math.min(12, rr))}px sans-serif`; ctx.textBaseline = 'middle'; ctx.direction = 'ltr';
  for (const q of K.rows) {
    const [x, y] = w2s(q.e, q.n); if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;
    const col = q.bad ? '#ff3b3b' : '#2ecc71'; ctx.strokeStyle = col; ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(x, y, rr, 0, 6.2832); ctx.stroke();
    const [x2, y2] = w2s(q.ce, q.cn); if (Math.hypot(x2 - x, y2 - y) > 3) { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke(); ctx.beginPath(); ctx.arc(x2, y2, 2.5, 0, 6.2832); ctx.fill(); }
    if (vs > 4) ctx.fillText((q.d * 1000).toFixed(0) + 'mm', x + rr + 3, y + rr * 0.9);
  }
  ctx.restore();
}
function drawPoints() {
  const vs = S.view.s; const sz = Math.max(2.5, Math.min(S.set.ptSize, vs * 0.6)); const lp = Math.min(S.set.labelPx, vs * 0.5); const light = S.set.light;
  const noLbl = lp < 6;
  ctx.font = `${lp}px sans-serif`; ctx.textBaseline = 'middle'; ctx.direction = 'ltr';
  const many = S.points.length > 3000 && S.view.s < 0.5; const occ = new Set();
  for (const p of S.points) {
    if (S.hideCodes && S.hideCodes.has(p.code)) continue;
    const [x, y] = w2s(p.e, p.n);
    if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;
    const sel = S.flash && S.flash === p.id;
    const col = sel ? '#ff4d6d' : p.col ? p.col : p.src === 'check' ? '#ff9f1c' : (S.set.codeColors && p.code) ? codeColor(p.code) : (S.set.ptColor || (light ? '#d00000' : '#ff5a5f'));
    drawMark(S.set.ptShape, x, y, sel ? sz * 1.4 : sz, col, sel ? 2.5 : 1.5);
    if (many || noLbl) continue;
    // منع تراكب الأرقام: لو في رقم تاني قريب على الشاشة نخفي ده (بيظهر لما تقرّب)
    if (!sel) { const gk = Math.floor(x / (lp * 4.2)) + ',' + Math.floor(y / (lp * 1.6)); if (occ.has(gk)) continue; occ.add(gk); }
    let ly = y - lp * 0.6;
    ctx.font = `${lp}px sans-serif`; ctx.textBaseline = 'middle'; ctx.direction = 'ltr';
    ctx.fillStyle = S.set.lblColor || (light ? '#003a8c' : '#7fd1ff');
    if (S.set.showIds) { ctx.fillText(p.id, x + sz + 3, ly); ly += lp * 1.15; }
    ctx.fillStyle = light ? '#1b6e20' : '#9be564';
    if (S.set.showZ && !(p.src === 'dwg' && !(+p.z))) { ctx.fillText((+p.z || 0).toFixed(S.set.dec > 2 ? 2 : S.set.dec), x + sz + 3, ly); ly += lp * 1.15; }
    ctx.fillStyle = light ? '#7a4a00' : '#ffd166';
    if (S.set.showCode && p.code && !(p.src === 'dwg' && p.code === 'POINT')) ctx.fillText(p.code, x + sz + 3, ly);
  }
}

function strokePts(pts, closed) {
  ctx.beginPath();
  pts.forEach((p, i) => { const [x, y] = w2s(p.x, p.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  if (closed) ctx.closePath();
}
function drawObjs(adj) {
  S._adj = adj;
  for (let i = 0; i < S.objs.length; i++) drawObj(S.objs[i], S.selObj === i ? '#ff4d6d' : null);
}
const DASHES = { dash: [9, 5], dot: [2, 5], dd: [11, 4, 2, 4] };
const setDash = (o) => ctx.setLineDash(o && o.dash && DASHES[o.dash] ? DASHES[o.dash] : []);
// color: لون إجباري (تحديد/معاينة) أو null للون الافتراضي
function drawObj(o, color) {
  const light = S.set.light, lineC = color || (light ? '#c77700' : '#ffd166'), dimC = color || (light ? '#0057b8' : '#8ecbff'), lw = color ? 2.4 : 1.8;
  if (o.t === 'area' && S.show.areas) {
    const P = o.v.map(res); strokePts(P, true);
    ctx.fillStyle = light ? 'rgba(0,140,120,.12)' : 'rgba(47,179,154,.16)'; ctx.fill();
    ctx.strokeStyle = color || '#2fb39a'; ctx.lineWidth = color ? 2.5 : 1.6; ctx.stroke();
    const c = U.centroid(P); const [x, y] = w2s(c.x, c.y); const a = Math.abs(U.polyArea(P));
    ctx.font = `bold ${S.set.labelPx + 1}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.direction = 'rtl';
    ctx.fillStyle = light ? '#005f50' : '#bff5ea';
    ctx.fillText(`${fmt(a)} م²`, x, y);
    if (S.set.feddan) { ctx.font = `${S.set.labelPx}px sans-serif`; ctx.fillText(U.areaUnits(a), x, y + S.set.labelPx + 3); }
    ctx.textAlign = 'start'; ctx.direction = 'ltr';
  } else if (o.t === 'line' && S.show.lines && !(o.ofs && S.show.offs === false)) {
    const P = o.v.map(res); strokePts(P, o.closed); ctx.strokeStyle = !color && o.col ? (S._adj ? S._adj(o.col) : o.col) : lineC; ctx.lineWidth = o.col && !color ? 1.2 : lw; setDash(o); ctx.stroke(); ctx.setLineDash([]);
  } else if (o.t === 'circle' && S.show.lines) {
    const c = res(o.c); const [x, y] = w2s(c.x, c.y); ctx.beginPath(); ctx.arc(x, y, Math.max(0.5, o.r * S.view.s), 0, U.PI2); ctx.strokeStyle = !color && o.col ? o.col : lineC; ctx.lineWidth = lw; setDash(o); ctx.stroke(); ctx.setLineDash([]);
  } else if (o.t === 'arc' && S.show.lines) {
    const g = objGeom(o); strokePts(g.pts, false); ctx.strokeStyle = !color && o.col ? o.col : lineC; ctx.lineWidth = lw; setDash(o); ctx.stroke(); ctx.setLineDash([]);
  } else if (o.t === 'dim' && S.show.dims) {
    drawDim(res(o.a), res(o.b), o.off || 0, dimC);
  } else if (o.t === 'ldim' && S.show.dims) {
    const a = res(o.a), b = res(o.b), c = o.c;
    if (o.dir === 'h') drawDimRaw(a, b, { x: a.x, y: c.y }, { x: b.x, y: c.y }, fmt(Math.abs(b.x - a.x)), dimC);
    else drawDimRaw(a, b, { x: c.x, y: a.y }, { x: c.x, y: b.y }, fmt(Math.abs(b.y - a.y)), dimC);
  } else if (o.t === 'adim' && S.show.dims) {
    drawADim(o.v.map(res), dimC);
  } else if (o.t === 'rdim' && S.show.dims) {
    const c = o.c, e = { x: c.x + o.r * Math.cos(o.ang), y: c.y + o.r * Math.sin(o.ang) };
    const s0 = o.dia ? { x: c.x - o.r * Math.cos(o.ang), y: c.y - o.r * Math.sin(o.ang) } : c;
    drawDimRaw(s0, e, s0, e, (o.dia ? '⌀ ' : 'R ') + fmt(o.dia ? o.r * 2 : o.r), dimC, !o.dia);
  } else if (o.t === 'text' && S.show.txt) {
    const [x, y] = w2s(o.x, o.y); const hp = o.h * S.view.s;
    if (hp > 2000 || hp < 3.5) return;
    ctx.save(); ctx.translate(x, y); ctx.rotate(-(o.rot || 0)); ctx.font = `${hp}px sans-serif`; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color || (light ? '#222' : '#ffffff'); ctx.direction = 'rtl'; ctx.textAlign = 'right';
    ctx.fillText(o.s, 0, 0); ctx.restore(); ctx.textAlign = 'start';
  }
}
function drawADim(V, color) {
  const [p1, o, p2] = V.map(q => w2s(q.x, q.y));
  const a1 = Math.atan2(p1[1] - o[1], p1[0] - o[0]); let d = Math.atan2(p2[1] - o[1], p2[0] - o[0]) - a1;
  while (d > Math.PI) d -= U.PI2; while (d <= -Math.PI) d += U.PI2;
  const r = Math.max(18, Math.min(70, 0.45 * Math.min(Math.hypot(p1[0] - o[0], p1[1] - o[1]), Math.hypot(p2[0] - o[0], p2[1] - o[1]))));
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.moveTo(o[0], o[1]); ctx.lineTo(p1[0], p1[1]); ctx.moveTo(o[0], o[1]); ctx.lineTo(p2[0], p2[1]); ctx.stroke();
  ctx.beginPath(); ctx.arc(o[0], o[1], r, a1, a1 + d, d < 0); ctx.stroke();
  const am = a1 + d / 2, w = V;
  const cw = U.normAng(U.azimuth(w[1], w[2]) - U.azimuth(w[1], w[0])); const inner = cw > Math.PI ? U.PI2 - cw : cw;
  const fsA = Math.min(S.set.labelPx, r * 0.9); if (fsA < 5) return;
  ctx.font = `bold ${fsA.toFixed(1)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.direction = 'ltr';
  ctx.fillText(fA(inner), o[0] + (r + 22) * Math.cos(am), o[1] + (r + 12) * Math.sin(am)); ctx.textAlign = 'start';
}
function drawDim(a, b, off, color) {
  const L = U.dist2(a, b); if (L < 1e-9) return;
  const nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
  drawDimRaw(a, b, { x: a.x + nx * off, y: a.y + ny * off }, { x: b.x + nx * off, y: b.y + ny * off }, fmt(L), color);
}
// a,b: نقط القياس • A,B: طرفي خط البعد • oneArrow: سهم عند B بس (نصف قطر)
function drawDimRaw(a, b, A, B, txt, color, oneArrow) {
  const [ax, ay] = w2s(a.x, a.y), [bx, by] = w2s(b.x, b.y), [Ax, Ay] = w2s(A.x, A.y), [Bx, By] = w2s(B.x, B.y);
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.2; ctx.beginPath();
  for (const [px, py, qx, qy] of [[ax, ay, Ax, Ay], [bx, by, Bx, By]]) {
    const l = Math.hypot(qx - px, qy - py); if (l > 2) { ctx.moveTo(px, py); ctx.lineTo(qx + (qx - px) / l * 5, qy + (qy - py) / l * 5); }
  }
  ctx.moveTo(Ax, Ay); ctx.lineTo(Bx, By); ctx.stroke();
  const sx = Bx - Ax, sy = By - Ay; const sl = Math.hypot(sx, sy) || 1; const dx = sx / sl, dy = sy / sl; const as = Math.max(2, Math.min(8, sl / 4));
  for (const [px, py, d] of oneArrow ? [[Bx, By, -1]] : [[Ax, Ay, 1], [Bx, By, -1]]) {
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + d * dx * as - dy * as * 0.3, py + d * dy * as + dx * as * 0.3); ctx.lineTo(px + d * dx * as + dy * as * 0.3, py + d * dy * as - dx * as * 0.3); ctx.closePath(); ctx.fill();
  }
  let ang = Math.atan2(dy, dx); if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
  ctx.save(); ctx.translate((Ax + Bx) / 2, (Ay + By) / 2); ctx.rotate(ang);
  const fs = Math.min(S.set.labelPx, sl / (String(txt).length * 0.62 + 1));
  if (fs < 5) { ctx.restore(); return; }
  ctx.font = `bold ${fs.toFixed(1)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.direction = 'ltr';
  const tw = ctx.measureText(txt).width;
  ctx.fillStyle = S.set.light ? 'rgba(255,255,255,.8)' : 'rgba(20,24,30,.75)'; ctx.fillRect(-tw / 2 - 2, -fs - 4, tw + 4, fs + 2);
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
  const hint = S.tool && TOOLS[S.tool.name] && TOOLS[S.tool.name].hint ? TOOLS[S.tool.name].hint(S.tool) : null;
  if (hint && !h.k) { ctx.font = 'bold 12px sans-serif'; ctx.fillStyle = '#ffe14d'; ctx.direction = 'rtl'; ctx.textBaseline = 'top'; ctx.fillText(hint, x - 10, y + 12); ctx.direction = 'ltr'; return; }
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
  ctx.fillText(hint ? hint : SNAP_NAMES[h.k] + (h.pid != null ? ' ' + h.pid : ''), x - 10, y + 10); ctx.direction = 'ltr';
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
    else { const d = dotAt(p.x, p.y); if (d) { rows.unshift(['نقطة من اللوحة (POINT)', S.D.layers[d.L].name]); if (d.z) rows.push(['Z (منسوب)', fmt(d.z)]); } }
    if (p.k) rows.push(['نوع الالتقاط', SNAP_NAMES[p.k]]);
    showResult('إحداثيات', rows, p.pid == null ? [{ t: 'إضافة كنقطة', pri: true, fn: () => addPointDialog(p) }] : []);
  },
  draw() { if (S.measure && S.measure.pt) markPicks([S.measure.pt]); }
};
function dotAt(x, y) {
  const D = S.D; if (!D || !D.dots.length) return null; let b = null, bd = 0.03;
  for (const d of D.dots) { if (d.fh || d.ad || !D.layers[d.L].visible) continue; const dd = Math.hypot(d.x - x, d.y - y); if (dd < bd) { bd = dd; b = d; } }
  return b;
}
function ptNear(x, y) { let b = null, bd = 0.03; for (const q of S.points) { const dd = Math.hypot(q.e - x, q.n - y); if (dd < bd) { bd = dd; b = q; } } return b; }
TOOLS.addpt = {
  prompt: () => 'اضغط مكان النقطة الجديدة (مع الالتقاط) أو أدخل الإحداثيات',
  pick(t, p) {
    const ex = p.pid != null ? S.ptMap.get(String(p.pid)) : ptNear(p.x, p.y);
    if (ex) { S.flash = [{ x: ex.e, y: ex.n }]; redraw(); toast(`النقطة ${ex.id} موجودة هنا (E ${fmt(ex.e)} • N ${fmt(ex.n)}) — مش هتتكرر`, 3500); return; }
    const d = dotAt(p.x, p.y);
    if (d) { snapshot(); const q = adoptDot(d); reindex(); changed(); S.flash = [{ x: q.e, y: q.n }]; redraw(); toast(`النقطة دي من اللوحة — اتحولت لنقطة ${q.id} (من غير تكرار)`, 3500); return; }
    addPointDialog(p);
  },
  buttons: () => [{ t: 'إدخال إحداثيات', pri: true, fn: () => addPointDialog(null) }]
};
async function addPointDialog(p) {
  const id = peekId();
  if (!p && S.view) { const c = s2w(W / 2, H / 2); p = { x: c[0], y: c[1] }; }
  const v = await form('نقطة جديدة', [
    { type: 'row', items: [{ k: 'id', label: 'رقم النقطة', value: id, type: 'ltr' }, { k: 'code', label: 'الكود / الوصف', value: p && p.dwg ? 'POINT' : '' }] },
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
TOOLS.zdist = {
  hint: t => !t.src ? 'اختر الخط أو القوس' : !t.a ? 'اختر نقطة البداية' : 'اختر نقطة النهاية',
  prompt: t => !t.src ? 'اضغط على الخط أو القوس أو الدايرة اللي عليه النقطتين' : !t.a ? 'اضغط نقطة البداية (اللي عليها منسوب)' : 'اضغط نقطة النهاية',
  pick(t, p) {
    if (!t.src) { const [sx, sy] = tapXY(p); const g = geomAt(sx, sy); if (!g) return toast('اضغط على خط أو قوس أو دايرة'); t.src = g; t.path = zdPath(g); return; }
    const q = zdProj(t.path, p); if (!q) return toast('مش عارف أحط النقطة على الخط');
    const z0 = (p.k === 'pnt' && isFinite(parseFloat(p.z)) && +p.z !== 0) ? +p.z : zdNear(q.x, q.y);
    const pt = { ...q, z: z0, from: p.k === 'pnt' ? 'من النقطة' : (z0 != null ? 'من اللوحة' : null) };
    if (!t.a) { t.a = pt; refreshTool(); return; }
    t.b = pt; zdDo(t);
  },
  buttons: t => [t.src && { t: 'إلغاء الاختيار', fn: () => { t.src = t.a = t.b = null; refreshTool(); } }],
  draw(t) {
    if (t.src) { strokePts(t.src.pts, t.src.closed); ctx.strokeStyle = '#ff4d6d'; ctx.lineWidth = 2.5; ctx.stroke(); }
    markPicks([t.a, t.b].filter(Boolean));
  }
};
function zdPath(g) {
  const P = g.pts.filter((q, i) => !i || U.dist2(g.pts[i - 1], q) > 1e-9); const closed = g.closed && P.length > 2;
  if (closed && U.dist2(P[0], P[P.length - 1]) < 1e-9) P.pop();
  const Q = closed ? [...P, P[0]] : P; const cum = [0]; for (let i = 1; i < Q.length; i++) cum.push(cum[i - 1] + U.dist2(Q[i - 1], Q[i]));
  return { Q, cum, L: cum[cum.length - 1], closed, circle: g.circle || null };
}
function zdProj(path, p) {
  let best = null; const Q = path.Q;
  for (let i = 0; i < Q.length - 1; i++) { const c = segClosest(Q[i], Q[i + 1], p.x, p.y); const d = Math.hypot(c.x - p.x, c.y - p.y); if (!best || d < best.d) best = { d, x: c.x, y: c.y, s: path.cum[i] + Math.hypot(c.x - Q[i].x, c.y - Q[i].y) }; }
  return best;
}
function zdPos(path, s) {
  const Q = path.Q, cum = path.cum; s = Math.max(0, Math.min(path.L, s));
  let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
  const seg = cum[i] - cum[i - 1] || 1, f = (s - cum[i - 1]) / seg; return { x: Q[i - 1].x + (Q[i].x - Q[i - 1].x) * f, y: Q[i - 1].y + (Q[i].y - Q[i - 1].y) * f };
}
function zdNear(x, y) {
  const D = S.D; if (!D) return null; let best = null, bd = 1.5;
  for (const d of D.dots) { if (!d.z) continue; const dd = Math.hypot(d.x - x, d.y - y); if (dd < Math.min(bd, 0.3)) { bd = dd; best = d.z; } }
  if (best != null) return best;
  for (const t of D.texts) {
    const m = String(t.s).replace(/[+\s]/g, '').match(/^[-]?\d{1,4}\.\d{1,4}$/); if (!m) continue; const v = parseFloat(m[0]); if (!isFinite(v)) continue;
    const dd = Math.hypot(t.x - x, t.y - y); if (dd < bd) { bd = dd; best = v; }
  }
  return best;
}
async function zdDo(t) {
  const { path, a, b } = t; const L = path.L; let sa = a.s, sb = b.s; let len = Math.abs(sb - sa); const flipTxt = path.closed ? 'الاتجاه التاني (اللف حوالين الدايرة)' : null;
  if (len < 1e-6) { t.a = t.b = null; return toast('النقطتين على نفس المكان'); }
  const fz = z => z != null ? String(+(+z).toFixed(3)) : '';
  const v = await form(`توزيع مناسيب — المسافة بين النقطتين ${fmt(len)} م`, [
    { type: 'row', items: [{ k: 'za', label: 'منسوب البداية' + (a.from ? ' (' + a.from + ')' : ''), type: 'num', value: fz(a.z) }, { k: 'zb', label: 'منسوب النهاية' + (b.from ? ' (' + b.from + ')' : ''), type: 'num', value: fz(b.z) }] },
    { type: 'row', items: [{ k: 'step', label: 'نقطة كل (م)', type: 'num', value: String(S.set.zdStep || 5) }, { k: 'n', label: 'أو عدد الأجزاء', type: 'num' }] },
    { k: 'ends', label: 'تضمين نقطتي البداية والنهاية؟', type: 'select', value: '0', options: [['0', 'لأ (النقط اللي في النص بس)'], ['1', 'أيوه']] },
    ...(flipTxt ? [{ k: 'flip', label: 'الاتجاه', type: 'select', value: '0', options: [['0', 'الأقصر بين النقطتين'], ['1', flipTxt]] }] : []),
    { k: 'code', label: 'كود النقط', value: 'LVL' }], 'إنشاء النقط');
  if (!v) { t.a = t.b = null; refreshTool(); return; }
  const za = parseFloat(v.za), zb = parseFloat(v.zb); if (!isFinite(za) || !isFinite(zb)) { toast('اكتب منسوب البداية والنهاية'); t.a = t.b = null; refreshTool(); return; }
  // المسار بين النقطتين (مع الدوران على الدايرة)
  let lo = Math.min(sa, sb), hi = Math.max(sa, sb), rev = sa > sb; const segs = [];
  const short = hi - lo, other = L - short;
  if (path.closed && (v.flip === '1') !== (other < short)) { // الاتجاه عبر نقطة البداية
    segs.push([hi, L], [0, lo]); len = other; rev = sa < sb;
  } else segs.push([lo, hi]);
  const at = d => { // d من أول نقطة اتجاه a→b
    const dd = rev ? len - d : d; let rem = dd; for (const [x0, x1] of segs) { const w = x1 - x0; if (rem <= w + 1e-9) return zdPos(path, x0 + rem); rem -= w; } return zdPos(path, segs[segs.length - 1][1]);
  };
  const st = parseFloat(v.step), nn = parseInt(v.n); const ds = [];
  if (nn >= 2) { for (let i = 1; i < nn; i++) ds.push(len * i / nn); }
  else if (st > 0) { S.set.zdStep = st; saveSet(); for (let d = st; d < len - 1e-9; d += st) ds.push(d); }
  else { toast('اكتب مسافة أو عدد أجزاء'); t.a = t.b = null; refreshTool(); return; }
  if (v.ends === '1') { ds.unshift(0); ds.push(len); }
  if (!ds.length) { toast('مفيش نقط تتعمل بالمسافة دي'); t.a = t.b = null; refreshTool(); return; }
  if (ds.length > 2000) { toast('عدد النقط كبير جدًا — كبّر المسافة'); t.a = t.b = null; refreshTool(); return; }
  snapshot(); let first = null;
  for (const d of ds) { const q = at(d); const z = za + (zb - za) * (d / len); const pp = addPoint({ e: q.x, n: q.y, z: +z.toFixed(4), code: v.code || 'LVL' }); if (!first) first = pp; }
  changed(); toast(`اتعملت ${ds.length} نقطة بمناسيب من ${za.toFixed(3)} إلى ${zb.toFixed(3)} (فرق ${(zb - za).toFixed(3)} على ${fmt(len)} م)`, 5000);
  t.src = t.a = t.b = null; refreshTool();
}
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
  hideResult(); refreshTool(); catSync();
  const d = TOOLS[name]; if (d && d.start) setTimeout(() => d.start(S.tool), 50);
}
function refreshTool() {
  const t = S.tool; const def = TOOLS[t.name];
  $('#prompt').hidden = false;
  const sel = t.name === 'select';
  $('#promptTxt').textContent = sel ? '' : (def.prompt(t) || '');
  const btns = (def.buttons ? def.buttons(t) : []).filter(Boolean);
  if (!sel) btns.push({ t: '✕ إنهاء', fn: () => setTool('select') });
  $('#pTool').hidden = sel && !btns.length;
  const pb = $('#promptBtns'); pb.innerHTML = '';
  for (const b of btns) { const e = document.createElement('button'); e.className = 'btn sm' + (b.pri ? ' pri' : ''); e.textContent = b.t; e.onclick = b.fn; pb.appendChild(e); }
  redrawOv(); setTimeout(resize, 0);
}
function drawTool() { const t = S.tool; if (!t) return; const d = TOOLS[t.name]; d.draw && d.draw(t); }

// مكان الضغطة الفعلي (قبل الالتقاط) — لاختيار العناصر
function tapXY(p) { return S.tapXY && Date.now() - S.tapXY[2] < 1500 ? [S.tapXY[0], S.tapXY[1]] : w2s(p.x, p.y); }
async function handleTap(sx, sy) {
  S.tapXY = [sx, sy, Date.now()];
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
    else if (o.t === 'circle') { const c = res(o.c); const [x, y] = w2s(c.x, c.y); d = Math.abs(Math.hypot(x - sx, y - sy) - o.r * S.view.s); }
    else if (o.t === 'arc') d = segD(objGeom(o).pts, false);
    else if (o.t === 'ldim') { const a = res(o.a), b = res(o.b), c = o.c; d = o.dir === 'h' ? segD([{ x: a.x, y: c.y }, { x: b.x, y: c.y }]) : segD([{ x: c.x, y: a.y }, { x: c.x, y: b.y }]); }
    else if (o.t === 'adim') { const q = o.v.map(res); d = Math.min(segD([q[1], q[0]]), segD([q[1], q[2]])); }
    else if (o.t === 'rdim') { const c = o.c; d = segD([o.dia ? { x: c.x - o.r * Math.cos(o.ang), y: c.y - o.r * Math.sin(o.ang) } : c, { x: c.x + o.r * Math.cos(o.ang), y: c.y + o.r * Math.sin(o.ang) }]); }
    if (d < r && (!best || d < best.d)) best = { obj: i, d };
  });
  return best;
}
function inPoly(P, x, y) { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { if (((P[i].y > y) !== (P[j].y > y)) && (x < (P[j].x - P[i].x) * (y - P[i].y) / (P[j].y - P[i].y) + P[i].x)) c = !c; } return c; }

// ===== إجراءات العنصر (لون / نوع خط / حذف / نسخ / نقل / تدوير / مرآة / مقياس / طبقة) =====
const ENT_COLORS = ['#ff4d4d', '#ff9f1c', '#ffd166', '#a7e22e', '#2fb39a', '#4cc9f0', '#4f7cff', '#b66dff', '#ff7ac3', '#ffffff', '#9aa0a6', '#000000'];
function polyAsObj(pi) { const poly = S.D.polys[pi], v = []; for (let k = 0; k < poly.p.length; k += 2) v.push({ x: poly.p[k], y: poly.p[k + 1] }); if (poly.closed && v.length > 2 && U.dist2(v[0], v[v.length - 1]) < 1e-9) v.pop(); return { t: 'line', v, closed: !!poly.closed, col: poly.c, lay: S.D.layers[poly.L] && S.D.layers[poly.L].name }; }
// يرجّع فهرس العنصر كرسمة (لو كان من اللوحة بيتحول لرسمة وتختفي الأصلية)
function entAdopt(src) { if (src.oi != null) return src.oi; snapshot(); return adoptPoly(src.pi); }
function entToolStart(name, src, adopt) {
  hideResult(); setTool('select'); setTool(name);
  if (adopt) { const oi = entAdopt(src); S.tool.oi = oi; S.tool.src = S.objs[oi]; S.selObj = oi; changed(false); }
  else { S.tool.oi = src.oi != null ? src.oi : -1; S.tool.src = src.oi != null ? S.objs[src.oi] : polyAsObj(src.pi); S.selObj = src.oi != null ? src.oi : null; }
  refreshTool(); redraw();
}
function entButtons(src) {
  const isObj = src.oi != null, o = isObj ? S.objs[src.oi] : null, drawish = !isObj || ['line', 'circle', 'arc'].includes(o.t);
  const B = [];
  if (drawish) {
    B.push({ t: '🎨 لون', fn: () => sheet('اللون', `<div class="swg">${ENT_COLORS.map(c => `<button class="sw" data-c="${c}" style="background:${c}"></button>`).join('')}</div><div class="acts"><button class="btn" data-c="">لون اللوحة الأصلي</button></div>`, sh => sh.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { const c = b.dataset.c; closeSheet(); const oi = entAdopt(src); if (isObj) snapshot(); if (c) S.objs[oi].col = c; else delete S.objs[oi].col; changed(); hideResult(); toast('اتغير اللون'); })) });
    B.push({ t: '➖ نوع الخط', fn: () => sheet('نوع الخط', `<div class="acts" style="flex-direction:column">${[['', '───── متصل'], ['dash', '– – – – متقطع'], ['dot', '· · · · · نقطي'], ['dd', '–·–·– شرطة ونقطة']].map(([k, t]) => `<button class="btn" data-d="${k}" style="direction:ltr;text-align:center">${t}</button>`).join('')}</div>`, sh => sh.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { const d = b.dataset.d; closeSheet(); const oi = entAdopt(src); if (isObj) snapshot(); if (d) S.objs[oi].dash = d; else delete S.objs[oi].dash; changed(); hideResult(); toast('اتغير نوع الخط'); })) });
  }
  B.push({ t: '🗑 حذف', fn: () => { snapshot(); if (isObj) { S.objs.splice(src.oi, 1); S.selObj = null; } else { S.gone = S.gone || []; S.gone.push(src.pi); S.D.polys[src.pi].gone = true; } changed(); hideResult(); toast('اتحذف — «تراجع» يرجعه'); } });
  B.push({ t: '📍 نقطة هنا', fn: () => { const w = S._tapW; if (!w) return toast('اضغط على اللوحة الأول'); hideResult(); addManualPt(w.x, w.y); } });
  B.push({ t: '⧉ نسخ', fn: () => entToolStart('copy', src, false) });
  B.push({ t: '✥ نقل', fn: () => entToolStart('moveo', src, true) });
  B.push({ t: '⟳ تدوير', fn: () => entToolStart('rotate', src, true) });
  B.push({ t: '⇋ مرآة', fn: () => entToolStart('mirror', src, false) });
  B.push({ t: '⤡ مقياس', fn: () => entToolStart('scale', src, true) });
  if (!isObj && S.D) B.push({ t: '🗂 تغيير الطبقة', fn: () => {
    const L = S.D.layers.map((l, i) => [i, l.name]); const draw = (f, sh) => { const m = L.filter(x => !f || x[1].toLowerCase().includes(f.toLowerCase())).slice(0, 60); sh.querySelector('#lyl').innerHTML = m.map(([i, n]) => `<button class="btn" data-l="${i}" style="direction:ltr;text-align:left;width:100%;margin:2px 0">${U.esc(n)}</button>`).join('') || '<p class="muted">مفيش</p>'; sh.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { const li = +b.dataset.l; closeSheet(); snapshot(); S.relay = S.relay || {}; const poly = S.D.polys[src.pi]; if (poly.L0 === undefined) poly.L0 = poly.L; S.relay[src.pi] = li; poly.L = li; changed(); hideResult(); toast('اتنقل للطبقة ' + S.D.layers[li].name); }); };
    sheet('نقل لطبقة', `<input id="lyf" placeholder="ابحث باسم الطبقة…" dir="ltr" style="width:100%;margin-bottom:6px"><div id="lyl" style="max-height:50vh;overflow:auto"></div>`, sh => { draw('', sh); sh.querySelector('#lyf').oninput = e => draw(e.target.value, sh); });
  } });
  return B;
}
function selectAt(sx, sy) {
  S._xbtn = null; try { const w = s2w(sx, sy); S._tapW = { x: w[0], y: w[1] }; } catch (_) { S._tapW = null; }
  const h = hitTest(sx, sy);
  S.selObj = null;
  if (h && h.pt) return pointSheet(h.pt);
  if (h) {
    S.selObj = h.obj; const o = S.objs[h.obj]; redraw(); S._xbtn = entButtons({ oi: h.obj }); setTimeout(() => { S._xbtn = null; }, 0);
    const del = { t: 'مسح', fn: () => { snapshot(); S.objs.splice(h.obj, 1); S.selObj = null; changed(); hideResult(); } };
    if (o.t === 'line') { const P = o.v.map(res); const rows = [['الطول الكلي', fmt(U.polyPerim(P, o.closed))], ['عدد النقط', P.length]]; if (o.closed) rows.push(['المساحة', fmt(Math.abs(U.polyArea(P))) + ' م²']); P.slice(0, -1).forEach((p, i) => { if (i < 12) rows.push([`ضلع ${i + 1}`, fmt(U.dist2(p, P[i + 1])) + '  ' + fA(U.azimuth(p, P[i + 1]))]); }); return showResult('خط توصيل', rows, [del, { t: 'أبعاد الأضلاع', fn: () => { snapshot(); const v = o.v; for (let i = 0; i < v.length - 1 + (o.closed ? 1 : 0); i++) S.objs.push({ t: 'dim', a: v[i], b: v[(i + 1) % v.length], off: 0 }); changed(); } }]); }
    if (o.t === 'area') { const P = o.v.map(res); const a = Math.abs(U.polyArea(P)); return showResult('مساحة', [['المساحة', fmt(a) + ' م²'], ['بالفدان', U.areaUnits(a)], ['المحيط', fmt(U.polyPerim(P))], ['الرؤوس', P.map(p => p.pid ?? '•').join('-')]], [del, { t: 'أبعاد الأضلاع', fn: () => { snapshot(); o.v.forEach((r, i) => S.objs.push({ t: 'dim', a: r, b: o.v[(i + 1) % o.v.length], off: 0 })); changed(); } }]); }
    if (o.t === 'dim') { const a = res(o.a), b = res(o.b); return showResult('بُعد', [['الطول', fmt(U.dist2(a, b))], ['الانحراف', fA(U.azimuth(a, b))]], [del, { t: 'قلب الجهة', fn: () => { snapshot(); o.off = -(o.off || 0) || (12 / S.view.s); changed(); } }]); }
    if (o.t === 'circle') { const r = o.r; return showResult('دائرة', [['نصف القطر', fmt(r)], ['القطر', fmt(2 * r)], ['المحيط', fmt(U.PI2 * r)], ['المساحة', fmt(Math.PI * r * r) + ' م²']], [del]); }
    if (o.t === 'arc') { const g = objGeom(o); const ai = g.arc; return showResult('قوس', ai ? [['نصف القطر', fmt(ai.r)], ['طول القوس', fmt(Math.abs(ai.sw) * ai.r)], ['الزاوية المركزية', fA(Math.abs(ai.sw))], ['الوتر', fmt(U.dist2(g.pts[0], g.pts[g.pts.length - 1]))]] : [['', '—']], [del]); }
    if (o.t === 'ldim') { const a = res(o.a), b = res(o.b); return showResult(o.dir === 'h' ? 'بعد أفقي' : 'بعد رأسي', [['القيمة', fmt(o.dir === 'h' ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y))], ['المسافة المائلة', fmt(U.dist2(a, b))]], [del]); }
    if (o.t === 'adim') { const q = o.v.map(res); const cw = U.normAng(U.azimuth(q[1], q[2]) - U.azimuth(q[1], q[0])); return showResult('بعد زاوي', [['الزاوية', fA(cw > Math.PI ? U.PI2 - cw : cw)]], [del]); }
    if (o.t === 'rdim') return showResult(o.dia ? 'القطر' : 'نصف القطر', [['القيمة', fmt(o.dia ? 2 * o.r : o.r)]], [del]);
    if (o.t === 'text') return showResult('نص', [['النص', U.esc(o.s)]], [del, { t: 'تعديل', fn: async () => { const v = await form('تعديل نص', [{ k: 's', label: 'النص', value: o.s }]); if (v) { snapshot(); o.s = v.s; changed(); } } }]);
  }
  // نقطة POINT جوه اللوحة (زي ما برامج الكاد بتعرفها): اضغط عليها تطلعلك كنقطة
  if (S.D && S.show.drawing !== false && S.show.dots !== false) {
    const rr = snapR() * 1.2; let bd = null, bdd = 1e9;
    for (const d of S.D.dots) { if (d.fh || d.ad || !S.D.layers[d.L].visible) continue; const [x, y] = w2s(d.x, d.y); const dd = Math.hypot(x - sx, y - sy); if (dd < rr && dd < bdd) { bdd = dd; bd = d; } }
    if (bd) {
      S.flash = [{ x: bd.x, y: bd.y }]; redraw();
      const rows = [['النوع', 'نقطة (POINT)'], ['الطبقة', U.esc(S.D.layers[bd.L].name)], ['E', bd.x.toFixed(3)], ['N', bd.y.toFixed(3)], ['Z', bd.z ? bd.z.toFixed(3) : '-']];
      return showResult('نقطة من اللوحة', rows, [
        { t: '📍 حوّلها لنقطة مساحة', pri: true, fn: () => { snapshot(); const q = adoptDot(bd); reindex(); changed(); S.flash = null; hideResult(); toast(`اتحولت لنقطة ${q.id} — دلوقتي تقدر تعدلها وتغير لونها وتنقلها`, 3500); pointSheet(q); } },
        { t: '🎨 لون / تعديل', fn: () => { snapshot(); const q = adoptDot(bd); reindex(); changed(); S.flash = null; hideResult(); pointSheet(q); } },
        { t: '📋 نسخ الإحداثي', fn: () => { try { navigator.clipboard.writeText(`${bd.x.toFixed(3)},${bd.y.toFixed(3)}${bd.z ? ',' + bd.z.toFixed(3) : ''}`); toast('اتنسخ'); } catch (_) { } } },
        { t: 'إخفاء الطبقة', fn: () => { S.D.layers[bd.L].visible = false; hideResult(); redraw(); } }
      ]);
    }
  }
  if (S.D) {
    const [wx, wy] = s2w(sx, sy); const pi = pickPoly(S.D, wx, wy, snapR() / S.view.s);
    if (pi >= 0) {
      const poly = S.D.polys[pi]; const P = []; for (let k = 0; k < poly.p.length; k += 2) P.push({ x: poly.p[k], y: poly.p[k + 1] });
      S.measure = { poly: P, open: !poly.closed }; redraw();
      const rows = [['الطبقة', U.esc(S.D.layers[poly.L].name)], ['الطول', fmt(U.polyPerim(P, poly.closed))]];
      if (poly.closed) { const a = poly.meta && poly.meta.circle ? Math.PI * poly.meta.circle ** 2 : Math.abs(U.polyArea(P)); rows.push(['المساحة', fmt(a) + ' م²']); if (S.set.feddan) rows.push(['بالفدان', U.areaUnits(a)]); }
      if (poly.meta && poly.meta.circle) rows.push(['نصف القطر', fmt(poly.meta.circle)]);
      S._xbtn = entButtons({ pi }); setTimeout(() => { S._xbtn = null; }, 0);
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
    <div class="fld"><label>ملاحظة</label><textarea id="pNote" rows="2">${U.esc(p.note || '')}</textarea></div>
    <div class="phs" id="pPhs">${(p.ph || []).map((u, i) => `<img src="${u}" data-i="${i}">`).join('')}<button class="btn" id="pPh">📷 صورة</button></div>
    <div class="muted">المصدر: ${U.esc(p.src || '')}</div>
    <div class="acts"><button class="btn bad" id="pDel">مسح</button><button class="btn" id="pMv">تحريك بالإصبع</button><button class="btn" id="pCol">🎨 لون</button><button class="btn" id="pZm">تكبير عليها</button><button class="btn" id="pNav">🧭 توجيه GPS</button><button class="btn pri" id="pSave">حفظ</button></div>`, s => {
    s.querySelector('#pCol').onclick = () => sheet('لون النقطة', `<div class="swg">${ENT_COLORS.map(c => `<button class="sw" data-c="${c}" style="background:${c}"></button>`).join('')}</div><div class="acts"><button class="btn" data-c="">اللون الافتراضي</button></div>`, sh => sh.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { const c = b.dataset.c; closeSheet(); snapshot(); if (c) p.col = c; else delete p.col; changed(); redraw(); toast('اتغير لون النقطة'); }));
    s.querySelector('#pSave').onclick = () => {
      const nid = s.querySelector('#pId').value.trim() || p.id;
      if (nid !== p.id && S.ptMap.has(nid)) return toast('الرقم مستخدم لنقطة أخرى');
      snapshot();
      if (nid !== p.id) { const old = p.id; for (const o of S.objs) for (const r of [o.a, o.b, o.c, ...(o.v || [])]) if (r && r.p === old) r.p = nid; p.id = nid; }
      p.e = parseFloat(s.querySelector('#pE').value) || p.e; p.n = parseFloat(s.querySelector('#pN').value) || p.n;
      p.z = parseFloat(s.querySelector('#pZ').value) || 0; p.code = s.querySelector('#pC').value; p.note = s.querySelector('#pNote').value.trim() || undefined;
      reindex(); closeSheet(); changed(); toast('تم الحفظ');
    };
    s.querySelector('#pDel').onclick = () => { snapshot(); S.points = S.points.filter(q => q !== p); reindex(); closeSheet(); changed(); };
    s.querySelector('#pZm').onclick = () => { closeSheet(); zoomToPoint(p); };
    s.querySelector('#pPh').onclick = async () => { const f = await pickImage(); if (!f) return; try { const u = await shrinkImage(f); snapshot(); p.ph = [...(p.ph || []), u]; changed(); pointSheet(p); toast('تم حفظ الصورة'); } catch { toast('تعذر قراءة الصورة'); } };
    s.querySelectorAll('#pPhs img').forEach(im => im.onclick = () => { const i = +im.dataset.i; const v = sheet(`صورة النقطة ${U.esc(p.id)}`, `<img src="${p.ph[i]}" style="width:100%;border-radius:10px"><div class="acts"><button class="btn bad" id="phDel">مسح الصورة</button><button class="btn" id="phShare">مشاركة</button><button class="btn pri" id="phBack">رجوع</button></div>`); v.querySelector('#phBack').onclick = () => pointSheet(p); v.querySelector('#phShare').onclick = () => exportData(`point-${p.id}-${i + 1}.jpg`, U.bytesFromB64(p.ph[i].split(',')[1]), 'image/jpeg'); v.querySelector('#phDel').onclick = () => { snapshot(); p.ph.splice(i, 1); if (!p.ph.length) delete p.ph; changed(); pointSheet(p); }; });
    s.querySelector('#pNav').onclick = () => { closeSheet(); gpsGuide({ x: p.e, y: p.n, id: p.id }); };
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
cv.addEventListener('pointerdown', e => { S._zt = null;
  // أول إصبع (primary) = بداية لمسة جديدة: امسح أي أصابع عالقة من لمسة قبلها (ده كان بيخلي اللوحة متتحركش بعد الزوم)
  if (e.isPrimary) { ptrs.clear(); G = null; } else { const now = Date.now(); for (const [id, q] of [...ptrs]) if (now - (q.t || 0) > 3000) ptrs.delete(id); }
  try { cv.setPointerCapture(e.pointerId); } catch (_) { } S.lastPtr = e.pointerType;
  ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY, t: Date.now() });
  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    markMulti();
    S._zt = null;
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
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x, y, t: Date.now() });
  const isPick = S.tool && S.tool.name !== 'select';
  if (!G || !ptrs.size) { // ماوس بدون ضغط
    if (e.pointerType === 'mouse') { S.lastPtr = 'mouse'; if (isPick) S._pp = [x, y]; else { S.hover = null; showCoords({ x: s2w(x, y)[0], y: s2w(x, y)[1] }); } redrawOv(); }
    return;
  }
  if (G.type === 'pinch' && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const v0 = G.v0; const s = v0.s * Math.pow(d / (G.d0 || 1), +S.set.zoomGain || 2.1);
    const wx = v0.cx + (G.m0.x - W / 2) / v0.s, wy = v0.cy - (G.m0.y - H / 2) / v0.s;
    S._zt = { s, wx, wy, mx: m.x, my: m.y }; if (!S._za) { S._za = true; requestAnimationFrame(zoomAnim); } return;
  }
  if (G.type === 'pan' || (G.type === 'single')) {
    const mv = Math.hypot(x - G.x0, y - G.y0);
    if (mv > 8) G.moved = true;
    if (G.multi) return;
    if (G.type === 'single' && isPick && !G.mouse) {
      if (G.moved || Date.now() - G.t0 > 250) {
        const off = S.set.aim ? 70 : 0; S.aim = { x, y: y - off, finger: [x, y] };
        S._pp = [x, y - off]; redrawOv();
      }
      return;
    }
    if (G.type === 'single' && isPick && G.mouse) { S._pp = [x, y]; redrawOv(); return; }
    if (G.moved) { NAV.userPan = Date.now(); S.view.cx -= (x - G.lx) / S.view.s; S.view.cy += (y - G.ly) / S.view.s; redrawView(); }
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
      const a = S.aim; S.aim = null; S.tapXY = [a.x, a.y, Date.now()];
      const def = TOOLS[S.tool.name];
      if (def.tap && S.tool.obj !== undefined && S.tool.obj) handleTap(a.x, a.y);
      else if (def.pick) { const p = pickAt(a.x, a.y); Promise.resolve(def.pick(S.tool, p)).then(refreshTool); }
      else handleTap(a.x, a.y);
    } else if (!G.moved && Date.now() - G.t0 < 700) handleTap(e.offsetX, e.offsetY);
  }
  if (!ptrs.size) { G = null; if (S.lastPtr !== 'mouse') { S.hover = null; S._pp = null; } redrawOv(); }
}
cv.addEventListener('pointerup', endPtr);
cv.addEventListener('pointercancel', endPtr);
cv.addEventListener('lostpointercapture', e => { if (ptrs.has(e.pointerId)) endPtr(e); });
window.addEventListener('blur', () => { ptrs.clear(); G = null; S.aim = null; });
cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.offsetX, e.offsetY, e.deltaY < 0 ? 1.4 : 1 / 1.4); }, { passive: false });
cv.addEventListener('contextmenu', e => e.preventDefault());
function showCoords(p) {
  if (!p) return;
  $('#coords').innerHTML = `<span>E</span>${fmt(p.x)}<span>N</span>${fmt(p.y)}` + (p.z != null && !isNaN(p.z) ? `<span>Z</span>${fmt(p.z)}` : '');
}

// ================= فتح الملفات =================
function pickFile(accept) {
  return new Promise(res => {
    const inp = $('#fileIn'); inp.value = ''; inp.accept = accept || '';
    inp.onchange = () => { const f = inp.files[0]; if (!f) return res(null); const r = new FileReader(); r.onload = () => res({ name: f.name, bytes: new Uint8Array(r.result) }); r.readAsArrayBuffer(f); };
    inp.click();
  });
}
function fileKind(f) {
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  const head = String.fromCharCode(...f.bytes.subarray(0, 6));
  if (ext === 'dwg' || /^AC10\d\d/.test(head)) return 'dwg';
  if (ext === 'dxf') return 'dxf';
  if (ext === 'json' || ext === 'masah') return 'json';
  const txt = U.decodeText(f.bytes.subarray(0, 4000));
  if (/^\s*0\s*\r?\n\s*SECTION/.test(txt)) return 'dxf';
  return 'pts';
}
// mode: 'auto' (من القائمة أو فتح بواسطة) | 'attach' (لوحة للمشروع الحالي)
async function openAny(f, mode = 'auto') {
  if (!f) return;
  const k = fileKind(f);
  if (k === 'json') return loadProjectFile(f);
  if (k === 'dwg' || k === 'dxf') {
    if (S.pid && (mode === 'attach' || !S.D)) return attachDrawing(f, k);
    if (S.pid && mode === 'auto') {
      const m = await menu('فتح ' + U.esc(f.name), [{ ic: '🆕', t: 'مشروع جديد باللوحة دي', sub: 'المشروع الحالي يتحفظ في القائمة', v: 'new' }, { ic: '🔁', t: 'استبدال لوحة المشروع الحالي', sub: 'النقط والقياسات تفضل زي ما هي', v: 'rep' }]);
      if (!m) return; if (m.v === 'rep') return attachDrawing(f, k);
    }
    return openDrawingProject(f, k);
  }
  if (!S.pid) { const id = await createProject(f.name.replace(/\.[^.]+$/, ''), null); await openProject(id); }
  return importPoints(f);
}
async function loadDrawing(f, kind, silent, cached) {
  busy(true, 'جاري فتح اللوحة…'); let ok = false;
  try {
    let src = cached || null;
    if (src) { /* من الكاش — أسرع بكتير */ }
    else if (kind === 'dwg') { const t0 = Date.now(); let lastMsg = 'جاري قراءة اللوحة…'; const tick = setInterval(() => busy(true, lastMsg + ' ' + Math.round((Date.now() - t0) / 1000) + ' ث'), 1000); try { src = await parseDWG(f.bytes.slice().buffer, t => { lastMsg = t; busy(true, t); }); } finally { clearInterval(tick); } S.loadSec = Math.round((Date.now() - t0) / 100) / 10; }
    else { busy(true, 'قراءة DXF…'); await new Promise(r => setTimeout(r, 20)); src = parseDXF(U.decodeText(f.bytes)); }
    busy(true, 'تجهيز الرسم…'); await new Promise(r => setTimeout(r, 20));
    globalThis.__MAXV = +S.set.maxV || 3000000;
    const D = buildDrawing(src);
    if (!D.polys.length && !D.texts.length && !D.dots.length) throw new Error('اللوحة فارغة أو غير مدعومة');
    S.D = D; S.dname = f.name; ok = true; S.lastSrc = cached ? null : src; syncAdopted();
    if (!silent) { zoomTo(D.ext); toast(`تم فتح ${f.name} • ${D.polys.length.toLocaleString('en')} عنصر • ${D.layers.length} طبقة`); }
    updateEmpty();
  } catch (e) {
    console.error(e);
    if (e instanceof RangeError || /memory|allocation|OOM/i.test(e.message || '')) e = new Error('اللوحة كبيرة على ذاكرة الموبايل. جرّب تحفظها DXF من غير الطبقات اللي مش محتاجها، أو اقفل التطبيقات التانية وجرّب تاني');
    toast('خطأ: ' + (e.message || e), 6000);
    if (kind === 'dwg' && !silent) sheet('تعذر فتح ملف DWG', `<p>${U.esc(e.message || e)}</p><p class="muted">• أول مرة يحتاج التطبيق إنترنت لتحميل محرك DWG.<br>• لو اللوحة بإصدار حديث جداً أو تالفة، احفظها من الأوتوكاد بصيغة DXF أو DWG 2013 وافتحها.</p><div class="acts"><button class="btn pri" data-close>حسناً</button></div>`);
  } finally { busy(false); redraw(); }
  return ok;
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
    <div class="row2"><div class="fld"><input id="tQ" placeholder="بحث برقم أو كود…"></div><div class="acts" style="margin:0"><button class="btn sm" id="tAdd">➕ نقطة يدوي</button><button class="btn sm" id="tSdr">📡 SDR</button><button class="btn sm bad" id="tClr">مسح الكل</button></div></div>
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
  s.querySelector('#tSdr').onclick = () => { const n = exportSDRNumbered(); if (n) { closeSheet(); toast(`النقط اترقمت 1 لـ ${n} على اللوحة وفي ملف SDR`, 3500); } else toast('مفيش نقط'); };
  s.querySelector('#tClr').onclick = async () => { if (await confirmBox(`مسح كل النقط (${S.points.length})؟`, 'مسح الكل')) { snapshot(); S.points = []; reindex(); changed(); } };
  fill();
}
function layersSheet() {
  const app = [['pts', 'نقط المساحة'], ['dots', 'نقط اللوحة (POINT)'], ['lines', 'خطوط التوصيل'], ['dims', 'الأبعاد'], ['areas', 'المساحات'], ['txt', 'النصوص المضافة'], ['drawing', 'اللوحة (DWG/DXF)'], ['dtext', 'نصوص اللوحة']];
  const lab = [['showIds', 'أرقام النقط'], ['showZ', 'المناسيب'], ['showCode', 'الأكواد'], ['feddan', 'المساحة بالفدان']];
  const D = S.D;
  if (S.show.dots === undefined) S.show.dots = true;
  const s = sheet('الطبقات', `
    <div class="menu" style="margin-bottom:8px"><button id="lSty">🎨 <span>شكل ولون وحجم النقط</span></button></div>
    <div class="muted">عناصر التطبيق</div>
    ${app.map(([k, t]) => `<label class="chk"><input type="checkbox" data-s="${k}" ${S.show[k] ? 'checked' : ''}> ${t}</label>`).join('')}
    ${lab.map(([k, t]) => `<label class="chk"><input type="checkbox" data-t="${k}" ${S.set[k] ? 'checked' : ''}> ${t}</label>`).join('')}
    ${D ? `<div class="muted" style="margin-top:12px;display:flex;gap:6px;align-items:center">طبقات اللوحة (${D.layers.length}) <span class="grow"></span><button class="btn sm" id="lAll">إظهار الكل</button><button class="btn sm" id="lNone">إخفاء الكل</button></div>
    <div class="fld"><input id="lQ" placeholder="بحث في الطبقات…"></div><div id="lL"></div>` : ''}`);
  s.querySelector('#lSty').onclick = styleSheet;
  s.querySelectorAll('[data-s]').forEach(i => i.onchange = () => { S.show[i.dataset.s] = i.checked; redraw(); });
  s.querySelectorAll('[data-t]').forEach(i => i.onchange = () => { S.set[i.dataset.t] = i.checked; saveSet(); redraw(); });
  if (!D) return;
  const fill = () => {
    const q = (s.querySelector('#lQ').value || '').toLowerCase();
    s.querySelector('#lL').innerHTML = D.layers.map((l, i) => ({ l, i })).filter(({ l }) => !q || l.name.toLowerCase().includes(q)).map(({ l, i }) => `<label class="chk"><input type="checkbox" data-l="${i}" ${l.visible ? 'checked' : ''}><span class="sw" style="background:${l.color}"></span>${U.esc(l.name)}<span class="cnt">${l.count}</span></label>`).join('');
    s.querySelectorAll('[data-l]').forEach(i => i.onchange = () => { D.layers[+i.dataset.l].visible = i.checked; redraw(); saveProjectSoon(); });
  };
  s.querySelector('#lQ').oninput = fill;
  s.querySelector('#lAll').onclick = () => { D.layers.forEach(l => l.visible = true); fill(); redraw(); saveProjectSoon(); };
  s.querySelector('#lNone').onclick = () => { D.layers.forEach(l => l.visible = false); fill(); redraw(); saveProjectSoon(); };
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
  const v = await form('إعدادات المراجعة', [{ k: 'tol', label: 'السماحية الأفقية (متر)', type: 'num', value: S.set.tol ?? '0.05' }, ...(mode === 'file' ? [{ k: 'tolZ', label: 'السماحية الرأسية Z (متر) — 0 يعني تجاهل المنسوب', type: 'num', value: S.set.tolZ ?? S.set.tol ?? '0.05' }, { k: 'match', label: 'المطابقة', type: 'select', value: 'id', options: [['id', 'بنفس رقم النقطة'], ['near', 'بأقرب نقطة (لو الأرقام مختلفة)']] }, { k: 'mr', label: 'أقصى مسافة للمطابقة بالأقرب (متر)', type: 'num', value: '1' }] : []), ...(mode === 'drawing' ? [{ k: 'max', label: 'أقصى مسافة بحث (متر)', type: 'num', value: '2' }] : [])], 'مراجعة');
  if (!v) return;
  const tol = parseFloat(v.tol) || 0.05; S.set.tol = tol; const tolZ = v.tolZ !== undefined && v.tolZ !== '' ? Math.max(0, parseFloat(v.tolZ) || 0) : tol; S.set.tolZ = tolZ; saveSet();
  S.chk = null;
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
    head = ['رقم', 'ΔE', 'ΔN', 'ΔZ', 'المسافة', 'الحالة'];
    const near = v.match === 'near', mr = parseFloat(v.mr) || 1, used = new Set(); S.chk = { on: true, rows: [] };
    const fz = x => isFinite(parseFloat(x)) ? parseFloat(x) : null;
    for (const c of C) {
      let p = null;
      if (near) { let bd = mr; for (const q of S.points) { if (q.src === 'check' || used.has(q)) continue; const dd = Math.hypot(q.e - c.e, q.n - c.n); if (dd <= bd) { bd = dd; p = q; } } if (p) used.add(p); }
      else p = S.ptMap.get(String(c.id));
      if (!p) { rows.push({ id: c.id, bad: true, cells: [c.id, '—', '—', '—', '—', 'مفيش نقطة مقابلة'] }); continue; }
      const dE = c.e - p.e, dN = c.n - p.n, zc = fz(c.z), zp = fz(p.z), dZ = zc != null && zp != null ? zc - zp : null; const d = Math.hypot(dE, dN);
      const badH = d > tol, badZ = tolZ > 0 && dZ != null && Math.abs(dZ) > tolZ; const bad = badH || badZ;
      rows.push({ id: p.id, bad, cells: [near && String(c.id) !== String(p.id) ? c.id + '→' + p.id : c.id, fmt(dE), fmt(dN), dZ != null ? fmt(dZ) : '—', fmt(d), bad ? (badH && badZ ? 'أفقي + رأسي' : badH ? 'أفقي' : 'رأسي') : 'تمام'], d, dZ });
      S.chk.rows.push({ id: p.id, e: p.e, n: p.n, ce: c.e, cn: c.n, bad, d, dZ });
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
  let stat = ''; if (mode === 'file') { const ds = rows.filter(r => r.d != null).map(r => r.d); if (ds.length) { const mx = Math.max(...ds), rms = Math.sqrt(ds.reduce((a, b) => a + b * b, 0) / ds.length); stat = `<div class="muted">أكبر فرق أفقي: <b>${fmt(mx)}</b> • RMS: <b>${fmt(rms)}</b> • نسبة المطابقة: <b>${Math.round((rows.length - nb) / rows.length * 100)}%</b></div>`; } if (S.chk) { S.chk.on = true; redraw(); } }
  csv = [head.join(','), ...rows.map(r => r.cells.join(','))].join('\r\n');
  const s = sheet('نتيجة المراجعة', `<div class="muted">إجمالي: ${rows.length} • خارج السماحية (${tol} م): <b style="color:var(--bad)">${nb}</b> • مطابقة: <b style="color:var(--ok)">${rows.length - nb}</b></div>${stat}
    <div class="acts" style="justify-content:flex-start"><button class="btn sm" id="cOnly">إظهار المخالف فقط</button><button class="btn sm" id="cExp">تصدير التقرير</button>${mode === 'file' ? '<button class="btn sm" id="cAdd">إضافة نقط الشيك للرسم</button><button class="btn sm" id="cClr">إخفاء الألوان من اللوحة</button>' : ''}</div>
    <table class="tbl"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody id="cB"></tbody></table>`);
  let only = false;
  const fill = () => {
    s.querySelector('#cB').innerHTML = rows.filter(r => !only || r.bad).slice(0, 1000).map(r => `<tr class="${r.bad ? 'bad' : 'ok'}" data-id="${U.esc(r.id)}">${r.cells.map((c, i) => `<td class="${i ? 'n' : ''}">${U.esc(c)}</td>`).join('')}</tr>`).join('');
    s.querySelectorAll('#cB tr').forEach(tr => tr.onclick = () => { const p = S.ptMap.get(tr.dataset.id) || (S.checkPts || []).find(q => String(q.id) === tr.dataset.id); if (p) { closeSheet(); zoomToPoint(p); } });
  };
  s.querySelector('#cOnly').onclick = () => { only = !only; fill(); };
  s.querySelector('#cExp').onclick = () => exportData('check-report.csv', '﻿' + csv, 'text/csv');
  const cc = s.querySelector('#cClr'); if (cc) cc.onclick = () => { S.chk = null; redraw(); closeSheet(); toast('اتشالت ألوان المراجعة من اللوحة'); };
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
    for (const o of S.objs) for (const r of [o.a, o.b, o.c, ...(o.v || [])]) if (r && r.p != null && map.has(r.p)) r.p = map.get(r.p);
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
function renumberAll() {
  const L = S.points.filter(p => isFinite(+p.e) && isFinite(+p.n)); if (!L.length) return 0;
  const map = new Map(); L.forEach((p, i) => map.set(String(p.id), String(i + 1)));
  for (const o of S.objs) for (const r of [o.a, o.b, o.c, ...(o.v || [])]) if (r && r.p != null && map.has(String(r.p))) r.p = map.get(String(r.p));
  L.forEach((p, i) => { const old = String(p.id), nw = String(i + 1); if (old !== nw) { p.was = p.was || old; if (!p.note) p.note = 'الاسم القديم ' + old; } p.id = nw; });
  S.set.prefix = ''; S.set.nextId = L.length + 1; saveSet(); reindex();
  return L.length;
}
function exportSDRNumbered() {
  if (!S.points.some(p => isFinite(+p.e) && isFinite(+p.n))) return 0;
  snapshot(); const n = renumberAll();
  const st = S.objs.length; S.objs = S.objs.filter(o => !(o.tbl && String(o.tbl).startsWith('pts:')));
  if (S.objs.length !== st) toast('اتشال جدول النقط القديم من اللوحة (أسماؤه اتغيرت) — اطلبه تاني', 4500);
  changed(); redraw();
  const R = S.points.map(p => ({ id: p.id, n: p.n, e: p.e, z: p.z, code: p.code && p.code !== 'MANUAL' && p.code !== 'POINT' ? p.code : '' }));
  exportData(baseName() + '-points.sdr', PT.toSDR(R), 'text/plain'); return n;
}
async function exportData(name, data, mime) {
  if (!N.hasPlugin()) { N.saveFile(name, data, mime); return; }
  const m = await menu('حفظ الملف: ' + name, [{ ic: '📥', t: 'حفظ في التنزيلات', sub: 'Download/Masah', v: 'save' }, { ic: '📤', t: 'مشاركة', sub: 'واتساب، درايف، إيميل…', v: 'share' }]);
  if (!m) return;
  try { const r = await N.saveFile(name, data, mime, m.v); if (m.v === 'save') toast('تم الحفظ: ' + (r && r.path || 'Download/Masah/' + name), 4000); }
  catch (e) { toast('فشل الحفظ: ' + (e.message || e)); }
}
function baseName() { const m = pjMeta(S.pid); return (m && m.name || S.dname || 'masah').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_'); }
async function exportMenu() {
  const m = await menu('تصدير', [
    { ic: '📄', t: 'النقط CSV', sub: `${S.set.csv} (يتغير من الإعدادات)`, v: 'csv' },
    { ic: '📡', t: 'النقط SDR33', sub: 'لرفعها على جهاز التوتال', v: 'sdr' },
    { ic: '📐', t: 'DXF — النقط والرسومات المضافة', sub: 'تفتح على الأوتوكاد', v: 'dxf' },
    S.D && { ic: '🗺️', t: 'DXF — اللوحة كاملة + النقط', sub: 'كل الطبقات الظاهرة', v: 'dxfall' },
    { ic: '📊', t: 'تقرير القياسات والمساحات CSV', v: 'rep' },
    { ic: '🗂️', t: 'حفظ المشروع (JSON)', sub: 'النقط والقياسات — للنسخ الاحتياطي', v: 'proj' },
    S.D && { ic: '📦', t: 'المشروع كامل باللوحة', sub: 'ابعته لزميلك يفتحه على مساح DWG بنفس الشكل', v: 'projfull' },
    S.tool && S.tool.name === 'stake' && S.tool.rows && S.tool.rows.length && { ic: '🎯', t: 'جدول التوقيع CSV', v: 'stake' }
  ].filter(Boolean));
  if (!m) return;
  const bn = baseName();
  if (m.v === 'csv') return exportData(bn + '-points.csv', PT.toCSV(S.points, S.set.csv, S.set.dec), 'text/csv');
  if (m.v === 'sdr') { const n = exportSDRNumbered(); return n ? toast(`النقط اترقمت 1 لـ ${n} على اللوحة وفي الملف`, 3500) : toast('مفيش نقط'); }
  if (m.v === 'dxf' || m.v === 'dxfall') return exportData(bn + (m.v === 'dxfall' ? '-full' : '-survey') + '.dxf', buildDXF(m.v === 'dxfall'), 'application/dxf');
  if (m.v === 'proj') return exportData(bn + '.masah.json', JSON.stringify({ app: 'masah', v: 2, name: bn, points: S.points, objs: S.objs, dname: S.dname, crs: S.crs }), 'application/json');
  if (m.v === 'projfull') { const dw = await ST.get('dwg:' + S.pid); return exportData(bn + '.masah.json', JSON.stringify({ app: 'masah', v: 2, name: bn, points: S.points, objs: S.objs, dname: S.dname, crs: S.crs, drawing: dw ? { name: dw.name, kind: dw.kind, b64: U.b64FromBytes(toU8(dw.bytes)) } : null }), 'application/json'); }
  if (m.v === 'stake') return exportData(bn + '-stakeout.csv', stakeCSV(S.tool), 'text/csv');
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
    if (o.t === 'circle' || o.t === 'arc') { const g = objGeom(o); geo.lines.push({ layer: lay('SV_LINES', 2), pts: g.pts, closed: g.closed }); }
    if (o.t === 'ldim' || o.t === 'rdim' || o.t === 'adim') {
      lay('SV_DIMS', 5); let A, B, txt;
      if (o.t === 'ldim') { const a = res(o.a), b = res(o.b); [A, B] = o.dir === 'h' ? [{ x: a.x, y: o.c.y }, { x: b.x, y: o.c.y }] : [{ x: o.c.x, y: a.y }, { x: o.c.x, y: b.y }]; txt = (o.dir === 'h' ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y)).toFixed(S.set.dec); geo.lines.push({ layer: 'SV_DIMS', pts: [a, A] }, { layer: 'SV_DIMS', pts: [b, B] }); }
      else if (o.t === 'rdim') { const c = o.c; B = { x: c.x + o.r * Math.cos(o.ang), y: c.y + o.r * Math.sin(o.ang) }; A = o.dia ? { x: 2 * c.x - B.x, y: 2 * c.y - B.y } : c; txt = (o.dia ? '%%c' : 'R') + (o.dia ? 2 * o.r : o.r).toFixed(S.set.dec); }
      else { const q = o.v.map(res); A = q[0]; B = q[2]; geo.lines.push({ layer: 'SV_DIMS', pts: [q[0], q[1], q[2]] }); const cw = U.normAng(U.azimuth(q[1], q[2]) - U.azimuth(q[1], q[0])); txt = U.fmtAng(cw > Math.PI ? U.PI2 - cw : cw, 'deg'); }
      if (o.t !== 'adim') geo.lines.push({ layer: 'SV_DIMS', pts: [A, B] });
      geo.texts.push({ layer: 'SV_DIMS', x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 + th * 0.3, h: th, s: txt });
    }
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
    if (j.backup) return restoreBackup(j);
    if (!j.points) throw new Error('ملف غير صحيح');
    let dw = null;
    if (j.drawing && j.drawing.b64) dw = { name: j.drawing.name, kind: j.drawing.kind, bytes: U.bytesFromB64(j.drawing.b64) };
    const id = await createProject(j.name || f.name.replace(/(\.masah)?\.json$/i, ''), dw);
    await ST.put('proj:' + id, { points: j.points, objs: j.objs || [], crs: j.crs || null });
    const m = pjMeta(id); m.pts = j.points.length; m.objs = (j.objs || []).length; await savePJ();
    await openProject(id); toast('تم استيراد المشروع');
  } catch (e) { toast('خطأ: ' + e.message); }
}

// ================= الإعدادات =================
async function settingsSheet() {
  const upd = null;
  const s = sheet('الإعدادات', `
    <div id="apkUpBox"></div>${upd ? `<div class="menu" style="margin-bottom:10px"><button id="apkUp" style="border-color:var(--bad)">🆕 <span>تحديث التطبيق متاح (بناء ${upd.n})<small>اضغط للتنزيل والتثبيت</small></span></button></div>` : ''}
    <div class="row2">
      <div class="fld"><label>عدد العلامات العشرية</label><select data-k="dec">${[0, 1, 2, 3, 4].map(n => `<option ${S.set.dec == n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="fld"><label>صيغة الزوايا</label><select data-k="ang"><option value="dms" ${S.set.ang === 'dms' ? 'selected' : ''}>درجات دقائق ثواني</option><option value="deg" ${S.set.ang === 'deg' ? 'selected' : ''}>درجات عشرية</option><option value="gon" ${S.set.ang === 'gon' ? 'selected' : ''}>جراد</option></select></div>
      <div class="fld"><label>سرعة الزوم بالإصبعين</label><select data-k="zoomGain">${[[1.3, 'هادي'], [1.75, 'متوسط-هادي'], [2.1, 'متوسط (الافتراضي)'], [2.7, 'سريع']].map(o => `<option value="${o[0]}" ${(+S.set.zoomGain || 2.1) === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></div>
      <div class="fld"><label>حد حجم اللوحة (عدد النقط اللي بتتحمّل)</label><select data-k="maxV">${[[3000000, '3 مليون (الافتراضي — أأمن للذاكرة)'], [6000000, '6 مليون'], [12000000, '12 مليون'], [1e12, 'بلا حد (على مسؤوليتك)']].map(o => `<option value="${o[0]}" ${(+S.set.maxV || 3000000) === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select><div class="muted" style="font-size:12px;margin-top:4px">بيسري عند فتح اللوحة الجاية. لو التطبيق قفل أو ظهر خطأ ذاكرة، رجّعه للافتراضي وافتح اللوحة تاني. اللوحة الأصلية ما بتتأثرش.</div></div>
      <div class="fld"><label>قوة لزق المؤشر في التقاطعات والنقط</label><select data-k="snapPx">${[[6, 'خفيف جدًا'], [12, 'خفيف (الافتراضي)'], [18, 'متوسط'], [26, 'قوي (زي زمان)']].map(o => `<option value="${o[0]}" ${(+S.set.snapPx || 12) === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></div>
      <div class="fld"><label>ترتيب تصدير CSV</label><select data-k="csv">${['PNEZD', 'PENZD', 'NEZ', 'ENZ'].map(o => `<option ${S.set.csv === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
      <div class="fld"><label>حجم خط الأرقام</label><select data-k="labelPx">${[10, 12, 14, 16, 18].map(o => `<option ${S.set.labelPx == o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
    </div>
    <label class="chk"><input type="checkbox" id="stSnap" ${S.set.snapOn ? 'checked' : ''}> 🧲 تشغيل الالتقاط (OSNAP)</label>
    <div class="menu" style="margin:6px 0"><button id="stSnapM">🧲 <span>أنواع الالتقاط<small>نهاية / منتصف / تقاطع …</small></span></button></div>
    <label class="chk"><input type="checkbox" data-k="light" ${S.set.light ? 'checked' : ''}> خلفية بيضاء</label>
    <label class="chk"><input type="checkbox" data-k="aim" ${S.set.aim ? 'checked' : ''}> مؤشر التصويب فوق الإصبع (عند السحب)</label>
    <label class="chk"><input type="checkbox" id="stAwake" ${S.set.awake ? 'checked' : ''}> إبقاء الشاشة منورة (للشغل في الموقع)</label>
    <div class="menu" style="margin-top:12px">
      <button id="stGuide" style="border-color:var(--ok)">📖 <span>دليل الاستخدام<small>شرح كل زرار وأداة + بحث سريع</small></span></button>
      <button id="stStyle">🎨 <span>شكل ولون وحجم النقط<small>نقط اللوحة ونقط الرفع</small></span></button>
      <button id="stCrs">🌐 <span>نظام إحداثيات الـ GPS<small>${U.esc(crsName())}</small></span></button>
      <button id="stWeb">🔄 <span>التحقق من تحديث المحتوى</span></button>
      <button id="stApk">📦 <span>التحقق من تحديث التطبيق (APK)</span></button>
      ${S.pid ? `<button id="stNew">🧹 <span>مسح نقط ورسومات المشروع<small>اللوحة تفضل موجودة</small></span></button>
      <button id="stClose">🏠 <span>الرجوع لقائمة المشاريع</span></button>` : ''}
      <button id="stHelp">❓ <span>دليل الأوامر</span></button>
    </div>
    <p class="muted" style="text-align:center;margin-top:14px">تم عمل التطبيق بواسطة Mahmoud A Zarzoura</p>`);
  // فحص تحديث الـ APK في الخلفية من غير ما نأخر فتح الإعدادات
  UP.apkUpdateAvailable().then(u => { const box = s.querySelector('#apkUpBox'); if (!u || !box || !box.isConnected) return;
    box.innerHTML = `<div class="menu" style="margin-bottom:10px"><button id="apkUp" style="border-color:var(--bad)">🆕 <span>تحديث التطبيق متاح (بناء ${u.n})<small>اضغط للتنزيل والتثبيت</small></span></button></div>`;
    box.querySelector('#apkUp').onclick = () => UP.doInstallApk(u.url, toast); }).catch(() => { });
  s.querySelectorAll('[data-k]').forEach(i => i.onchange = () => {
    const k = i.dataset.k; let v = i.type === 'checkbox' ? i.checked : i.value;
    if (['dec', 'labelPx', 'ptSize', 'nextId', 'zoomGain', 'snapPx', 'maxV'].includes(k)) v = +v || 0;
    S.set[k] = v; saveSet(); applyTheme(); redraw();
  });
  const ap = s.querySelector('#apkUp'); if (ap) ap.onclick = () => UP.doInstallApk(upd.url, toast);
  s.querySelector('#stWeb').onclick = () => UP.checkWeb(true, toast);
  s.querySelector('#stApk').onclick = async () => { if (!N.isNative()) return toast('هذه نسخة الويب — حمّل الـ APK من صفحة الإصدارات'); const u = await UP.apkUpdateAvailable(); if (u) UP.doInstallApk(u.url, toast); else toast('✓ التطبيق على أحدث بناء'); };
  s.querySelector('#stStyle').onclick = styleSheet;
  s.querySelector('#stCrs').onclick = () => crsMenu();
  s.querySelector('#stSnap').onchange = e => { S.set.snapOn = e.target.checked; saveSet(); snapBadge(); };
  s.querySelector('#stSnapM').onclick = () => snapSheet();
  s.querySelector('#stAwake').onchange = e => setAwake(e.target.checked);
  if (S.pid) s.querySelector('#stNew').onclick = async () => { closeSheet(); if (await confirmBox('مسح كل النقط والخطوط والأبعاد والمساحات؟', 'مسح')) { snapshot(); S.points = []; S.objs = []; reindex(); S.set.nextId = 1; S.set.prefix = ''; saveSet(); changed(); } };
  if (S.pid) s.querySelector('#stClose').onclick = () => { closeSheet(); goHome(); };
  s.querySelector('#stHelp').onclick = helpSheet;
  s.querySelector('#stGuide').onclick = () => guideSheet();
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
  const sb = $('#snapBadge'); if (!sb) return; sb.textContent = S.set.snapOn ? '🧲 OSNAP' : '🧲 OFF'; sb.classList.toggle('off', !S.set.snapOn);
  document.querySelector('[data-act=snap]')?.classList.toggle('off-snap', !S.set.snapOn);
}
// ================= دليل الاستخدام =================
const GUIDE = [
  ['الشريط العلوي', [
    ['act|home|🏠|المشاريع|قائمة مشاريعك المحفوظة. افتح مشروع قديم أو ابدأ جديد (كل مشروع بنقطه ولوحته).'],
    ['act|menu-open|📂|فتح|افتح لوحة DWG أو DXF، أو استورد ملف نقط (SDR / GSI / CSV).'],
    ['act|import-pts|📍|نقط|استيراد نقط من ملف، أو إضافة نقطة بالإحداثيات، أو ترقيم وتعديل مجموعة نقط.'],
    ['act|table|📋|الجدول|جدول كل النقط بأرقامها وإحداثياتها، وفيه زرار «نقطة يدوي» و«SDR» وتعديل أي نقطة.'],
    ['act|layers|🗂️|طبقات|إظهار وإخفاء طبقات اللوحة بالاسم.'],
    ['act|menu-export|💾|تصدير|حفظ النقط أو اللوحة بصيغ SDR وCSV وDXF والمشروع كله.'],
    ['act|refresh|🔄|تحديث|يشوف لو فيه نسخة أحدث من التطبيق ويكتبلك رقم النسخة.'],
    ['act|settings|⚙️|الإعدادات|عدد الخانات العشرية وحجم النقط والألوان وسرعة الزوم والسماحية.']
  ]],
  ['المساعد (اكتب أو قول)', [
    ['act|ask|🧠|المساعد|اكتب أي أمر بالعربي. أمثلة: «اعمل جدول للنقط»، «صدر SDR للنقط»، «افسّت كل الاكسات متر»، «اعمل كنتور كل 0.5»، «امسح الكنتور»، «هات احداثي A مع 1».'],
    ['act|askv|🎤|المساعد بالصوت|نفس المساعد لكن بالصوت. اضغط وقول الأمر.'],
    ['act|cmd|⌨️|أوامر|شريط الأوامر السريعة المختصرة (dist, area, pt, move…).']
  ]],
  ['التحديد', [
    ['tool|select|👆|تحديد / الكيان|اضغط على أي عنصر أو نقطة تشوف بياناتها (إحداثي، طول، طبقة) وأزرار الإجراءات تحت.']
  ]],
  ['الرسم', [
    ['tool|seg|╱|خط|اضغط نقطتين لرسم خط.'],
    ['tool|line|〰️|خط متعدد|اضغط عدة نقط ورا بعض، ويقفل بزرار الإنهاء.'],
    ['tool|rect|▭|مستطيل|اضغط ركنين متقابلين.'],
    ['tool|circle|◯|دائرة|اضغط المركز وبعدين نقطة على الدائرة.'],
    ['tool|arc3|◠|قوس|قوس بثلاث نقط.'],
    ['tool|text|🅰|نص|اكتب نص وحطه في مكان على اللوحة.'],
    ['tool|divide|⋯|تقسيم|تقسيم خط لأجزاء متساوية بنقط.'],
    ['tool|addpt|➕|نقطة / نقطة يدوي|اضغط على اللوحة لتسجيل نقطة جديدة بإحداثي المكان. بتترقم تلقائي بعد آخر رقم وتظهر في الجدول.']
  ]],
  ['التحرير', [
    ['tool|offset|⫽|إزاحة Offset|ينسخ خط موازي بمسافة تحددها.'],
    ['tool|trim|✂️|قص Trim|قص الجزء الزايد من خط عند خط تاني.'],
    ['tool|extend|↦|مد Extend|مد خط لحد خط تاني.'],
    ['tool|fillet|⌐|ركن Fillet|عمل ركن بين خطين.'],
    ['tool|erase|🗑️|حذف|مسح عنصر (التراجع يرجّعه).'],
    ['tool|copy|⧉|نسخ|نسخ عنصر لمكان تاني.'],
    ['tool|moveo|✥|نقل|نقل عنصر من مكان لمكان.'],
    ['tool|rotate|⟳|تدوير|تدوير عنصر حوالين نقطة.'],
    ['tool|mirror|⇋|مرآة|عكس عنصر حوالين خط.'],
    ['tool|scale|⤡|مقياس|تكبير أو تصغير عنصر.'],
    ['tool|move|📍|تحريك نقطة|حرّك نقطة مساحة هي ورقمها لمكان تاني.'],
    ['act|undo|↶|تراجع|يرجّع آخر عملية (ممكن أكتر من مرة).'],
    ['act|redo|↷|إعادة|يعيد اللي رجعت عنه.']
  ]],
  ['القياس', [
    ['tool|dist|📏|المسافة|اضغط نقطتين تشوف المسافة والانحراف والفرق في E وN.'],
    ['tool|chain|📐|مستمر|قياس متتابع بين عدة نقط مع المجموع.'],
    ['tool|area|⬠|المساحة|اضغط أركان القطعة تشوف المساحة والمحيط.'],
    ['tool|angle|∠|الزاوية|ثلاث نقط، والزاوية عند الوسطى.'],
    ['tool|id|⌖|الإحداثي|اضغط أي مكان تشوف إحداثيه E وN (وZ لو موجود).'],
    ['tool|perp|⊥|إزاحة عمودية|مسافة النقطة عن الخط بشكل عمودي.'],
    ['tool|inter|✕|تقاطع|يطلّع نقطة تقاطع خطين.']
  ]],
  ['المقاسات (الأبعاد)', [
    ['tool|dim|↗|محاذاة|بُعد مائل بين نقطتين.'],
    ['tool|dimlin|↔|خطي|بُعد أفقي أو رأسي.'],
    ['tool|dimang|∡|زاوي|بُعد زاوية.'],
    ['tool|dimrad|◔|نصف القطر|نصف قطر دائرة أو قوس.'],
    ['tool|dimdia|⌀|القطر|قطر الدائرة.']
  ]],
  ['الطبقات', [
    ['act|layers|📚|قائمة الطبقات|كل طبقات اللوحة، تشغّل وتطفّي.'],
    ['tool|layoff|💡|إيقاف طبقة|اضغط على عنصر تطفّي طبقته.'],
    ['tool|layiso|🎯|عزل طبقة|اضغط على عنصر تخلّي طبقته بس ظاهرة.'],
    ['act|layon|🌕|تشغيل الكل|يرجّع كل الطبقات.'],
    ['act|layprev|↩️|الطبقة السابقة|يرجّع الحالة السابقة للطبقات.'],
    ['act|laytpl|🧩|قوالب الطبقات|احفظ الطبقات الظاهرة والمخفية كقالب بالاسم، وطبّقه على أي لوحة تانية بضغطة.'],
    ['act|style|🎨|شكل النقط|شكل النقط ولونها وحجم الأرقام وإظهار الكود والمنسوب.']
  ]],
  ['المساحة والتوقيع', [
    ['act|gps|📡|موقعي GPS|يعرض موقعك على اللوحة (بعد تحويله للحزام المناسب).'],
    ['act|gpsnav|🎯|توقيع GPS|اختار نقطة وهيوجّهك بالاتجاه والمسافة لحد ما توصلها.'],
    ['tool|gpsline|🛤️|GPS على خط|التوقيع على خط أو محور وتعرف بعدك عنه.'],
    ['tool|zdist|📶|توزيع مناسيب|اضغط خط أو قوس أو دايرة، وبعدين نقطة البداية ونقطة النهاية. المنسوب بيتاخد من النقطة أو من رقم جنبها في اللوحة أو تكتبه، وتختار نقطة كل كام متر أو عدد أجزاء، وبيتوزع المنسوب بالتساوي.'],
    ['tool|stake|📋|اختار نقط تظهرلك في جدول توقيع (مسافة وانحراف).'],
    ['tool|split|🔪|فرز وتقسيم|تقسيم قطعة أرض لمساحات محددة.'],
    ['tool|report|🧾|كشف تحديد|كشف بإحداثيات وأطوال حدود قطعة.'],
    ['act|vq|⛰️|كميات بين رفعين|حجم القطع والردم بين رفعين (سطحين) مع تقرير PDF.'],
    ['act|contour|〰️|خطوط كنتور|ارسم كنتور من نقط المناسيب (Z) بفاصل تحدده، والرئيسي عليه رقم المنسوب.'],
    ['act|qty|🧮|جدول الكميات|لكل طبقة: عدد العناصر والطول الكلي والمساحة وعدد النقط، وتصدير CSV.'],
    ['act|asb|📋|تقرير المنفذ|تقرير As-Built بالفروق بين المصمم والمنفذ.'],
    ['tool|vol|📐|حفر وردم بمنسوب|حجم الحفر والردم لمنسوب نهائي تحدده.'],
    ['act|crsconv|🌐|تحويل الأحزمة|تحويل إحداثيات بين الحزام الأحمر والبنفسجي والأزرق وUTM وWGS84.'],
    ['tool|polar|🧭|قطبي|نقطة جديدة بزاوية ومسافة من نقطة معروفة.'],
    ['act|check|✅|مراجعة|قارن ملف شيك من التوتال بالنقط المصممة: فرق E وN وZ وسماحية، وبتتلوّن على اللوحة أخضر وأحمر.'],
    ['act|transform|🔁|تحويل|إزاحة كل النقط، أو تدوير وإزاحة بنقطتين، أو تبديل E وN، أو إعادة ترقيم.'],
    ['act|find|🔍|بحث|دوّر على نقطة برقمها وروح عليها.']
  ]],
  ['المزيد', [
    ['act|snap|🧲|الالتقاط|تشغيل وإيقاف الالتقاط على الأركان والمنتصفات والتقاطعات.'],
    ['act|zoom-ext|⤢|عرض الكل|يضبط الزوم على اللوحة كلها.'],
    ['act|diag|🩺|تشخيص اللوحة|تقرير بأنواع العناصر في اللوحة وإيه اللي مش مدعوم، تنسخه وتبعته لو جزء من اللوحة مش ظاهر.'],
    ['act|backup|🛟|نسخة احتياطية|ملف فيه كل مشاريعك. احفظه كل فترة، وتقدر ترجّعه لو الموبايل اتغيّر.'],
    ['act|help|❓|أوامر الشريط|قايمة أوامر الكتابة السريعة.']
  ]]
];
// ================= جدول الكميات =================
function qtyRows() {
  const D = S.D; if (!D) return null; const R = D.layers.map((l, i) => ({ i, name: l.name, vis: l.visible, n: 0, len: 0, nc: 0, area: 0, dots: 0, txt: 0 }));
  for (const po of D.polys) {
    const r = R[po.L]; if (!r) continue; const p = po.p; let len = 0, ar = 0; const m = p.length / 2;
    for (let k = 0; k < m - 1; k++) len += Math.hypot(p[2 * k + 2] - p[2 * k], p[2 * k + 3] - p[2 * k + 1]);
    if (po.closed && m > 2) { len += Math.hypot(p[0] - p[2 * m - 2], p[1] - p[2 * m - 1]); for (let k = 0; k < m; k++) { const j = (k + 1) % m; ar += p[2 * k] * p[2 * j + 1] - p[2 * j] * p[2 * k + 1]; } r.nc++; r.area += Math.abs(ar) / 2; }
    r.n++; r.len += len;
  }
  for (const d of D.dots) if (R[d.L]) R[d.L].dots++;
  for (const t of D.texts) if (R[t.L]) R[t.L].txt++;
  return R.filter(r => r.n || r.dots || r.txt);
}
function qtySheet(onlyVis = true) {
  const R0 = qtyRows(); if (!R0) return toast('افتح لوحة أولاً');
  const R = R0.filter(r => !onlyVis || r.vis); const f = (x, d = 2) => x.toLocaleString('en', { minimumFractionDigits: d, maximumFractionDigits: d });
  const tot = R.reduce((a, r) => ({ n: a.n + r.n, len: a.len + r.len, nc: a.nc + r.nc, area: a.area + r.area, dots: a.dots + r.dots }), { n: 0, len: 0, nc: 0, area: 0, dots: 0 });
  const csv = '﻿الطبقة,عدد العناصر,الطول الكلي,عدد المغلقة,المساحة,نقط\r\n' + R.map(r => [JSON.stringify(r.name), r.n, r.len.toFixed(3), r.nc, r.area.toFixed(3), r.dots].join(',')).join('\r\n');
  const s = sheet('جدول الكميات', `<div class="muted">الأطوال والمساحات بوحدة اللوحة (غالبًا متر). ${onlyVis ? 'الطبقات الظاهرة فقط.' : 'كل الطبقات.'}</div>
    <div class="acts" style="justify-content:flex-start"><button class="btn sm" id="qAll">${onlyVis ? 'كل الطبقات' : 'الظاهرة فقط'}</button><button class="btn sm" id="qExp">تصدير CSV</button></div>
    <table class="tbl"><thead><tr><th>الطبقة</th><th>عدد</th><th>الطول</th><th>مغلقة</th><th>المساحة</th><th>نقط</th></tr></thead><tbody>${R.map(r => `<tr><td>${U.esc(r.name)}</td><td class="n">${r.n}</td><td class="n">${f(r.len)}</td><td class="n">${r.nc}</td><td class="n">${f(r.area)}</td><td class="n">${r.dots}</td></tr>`).join('')}<tr style="font-weight:bold"><td>الإجمالي</td><td class="n">${tot.n}</td><td class="n">${f(tot.len)}</td><td class="n">${tot.nc}</td><td class="n">${f(tot.area)}</td><td class="n">${tot.dots}</td></tr></tbody></table>`);
  s.querySelector('#qAll').onclick = () => qtySheet(!onlyVis);
  s.querySelector('#qExp').onclick = () => exportData(baseName() + '-quantities.csv', csv, 'text/csv');
}
// ================= قوالب الطبقات =================
async function layerTplMenu() {
  const D = S.D; if (!D) return toast('افتح لوحة أولاً');
  const T = S.set.layTpl || {}; const names = Object.keys(T);
  const m = await menu('قوالب الطبقات', [{ ic: '💾', t: 'احفظ ترتيب الطبقات الحالي كقالب', sub: 'الظاهر والمخفي بالاسم', v: 'save' }, ...names.map(n => ({ ic: '📂', t: 'طبّق: ' + n, sub: T[n].on.length + ' ظاهرة / ' + T[n].off.length + ' مخفية', v: 'a:' + n })), ...(names.length ? [{ ic: '🗑️', t: 'امسح كل القوالب', v: 'clr' }] : [])]);
  if (!m) return;
  if (m.v === 'save') {
    const v = await form('اسم القالب', [{ k: 'n', label: 'الاسم', type: 'ltr', value: 'قالب ' + (names.length + 1) }], 'احفظ'); if (!v || !v.n.trim()) return;
    T[v.n.trim()] = { on: D.layers.filter(l => l.visible).map(l => l.name), off: D.layers.filter(l => !l.visible).map(l => l.name) }; S.set.layTpl = T; saveSet(); toast('اتحفظ القالب «' + v.n.trim() + '»');
  } else if (m.v === 'clr') { S.set.layTpl = {}; saveSet(); toast('اتمسحت القوالب'); }
  else if (m.v.startsWith('a:')) {
    const t = T[m.v.slice(2)]; if (!t) return; const on = new Set(t.on), off = new Set(t.off); let ch = 0;
    for (const l of D.layers) { const want = on.has(l.name) ? true : off.has(l.name) ? false : l.visible; if (want !== l.visible) { l.visible = want; ch++; } }
    redraw(); toast(`اتطبّق القالب — اتغيّرت ${ch} طبقة`);
  }
}
// ================= تشخيص اللوحة =================
function diagSheet() {
  const D = S.D; if (!D) return toast('افتح لوحة أولاً');
  const T = Object.entries(D.types || {}).sort((a, b) => b[1][0] - a[1][0]);
  const unsup = T.filter(([, v]) => v[1] > 0);
  const off = D.layers.filter(l => !l.visible).length;
  const rows = [['الملف', S.dname || '—'], ['عناصر مرسومة', D.polys.length.toLocaleString('en')], ['نقط رسم (رؤوس)', Math.round(D.verts).toLocaleString('en')], ['نصوص', D.texts.length.toLocaleString('en')], ['نقط POINT', D.dots.length], ['طبقات', D.layers.length + ' (مخفي منها ' + off + ')'], ['بلوكات تقيلة', D.heavy ? D.heavy.shown + ' من ' + D.heavy.n + ' ظاهرة' : 'مفيش'], ['اتقص بسبب السقف', D.truncated || 0], ['بلوكات اتبسّطت لمستطيل', D.boxed || 0]];
  { let x0 = 1e300, y0 = 1e300, x1 = -1e300, y1 = -1e300; for (const p of D.polys) { const b = p.bb; if (!b) continue; if (b[0] < x0) x0 = b[0]; if (b[1] < y0) y0 = b[1]; if (b[2] > x1) x1 = b[2]; if (b[3] > y1) y1 = b[3]; } { const hl = D.layers.filter(l => !l.visible && l.count); if (hl.length) rows.push(['طبقات مطفية فيها عناصر', hl.map(l => l.name.split('$0$').pop() + ':' + l.count).join(' • ').slice(0, 200)]); } if (S.loadSec) rows.push(['وقت قراءة الملف', S.loadSec + ' ثانية']); if (x1 >= x0) rows.push(['حدود كل العناصر', `${Math.round(x0)},${Math.round(y0)} → ${Math.round(x1)},${Math.round(y1)}`]); if (D.ext) rows.push(['امتداد العرض', JSON.stringify(D.ext).slice(0, 80)]); }
  if (D.srcTop) rows.push(['أنواع المستوى الأول', Object.entries(D.srcTop).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => k + ':' + v).join(' ')]);
  if (D.srcInfo) rows.push(['بلوكات/ليآوت/xref', `${D.srcInfo.blocks} / ${D.srcInfo.layouts} / ${D.srcInfo.xref.length ? D.srcInfo.xref.join(',') : 'لا'}`], ['مفاتيح الملف', D.srcInfo.srcKeys]);
  rows.push(['أنواع (من العرض)', T.slice(0, 14).map(([k, v]) => k + ':' + v[0] + (v[1] ? '/' + v[1] : '')).join(' ') || 'فاضي']);
  const rep = rows.map(r => r.join(': ')).join('\n') + '\n\nأنواع العناصر (النوع: العدد / غير مدعوم):\n' + T.map(([k, v]) => `${k}: ${v[0]}${v[1] ? ' / ' + v[1] + ' غير مدعوم' : ''}`).join('\n') + (D.unsupS ? '\n\nعينات خام لأنواع غير مدعومة:\n' + Object.entries(D.unsupS).map(([t, j]) => t + ': ' + j).join('\n') : '');
  const s = sheet('تشخيص اللوحة', `<table class="tbl"><tbody>${rows.map(r => `<tr><td>${r[0]}</td><td class="n">${U.esc(String(r[1]))}</td></tr>`).join('')}</tbody></table>
    <h4 style="margin:10px 0 4px">عناصر مش بيرسمها التطبيق</h4>${unsup.length ? `<div class="muted">${unsup.map(([k, v]) => `<b>${k}</b> × ${v[1]}`).join(' • ')}</div>` : '<div class="muted">مفيش — كل الأنواع اللي في اللوحة مدعومة</div>'}
    <div class="acts" style="justify-content:flex-start;margin-top:10px"><button class="btn sm pri" id="dgCp">📋 انسخ التقرير</button></div>
    <div class="muted" style="margin-top:6px">انسخ التقرير وابعته في الشات عشان نعرف ليه جزء من اللوحة مش ظاهر.</div>`);
  s.querySelector('#dgCp').onclick = async () => { try { await navigator.clipboard.writeText(rep); toast('اتنسخ — الصقه في الشات'); } catch (_) { toast('تعذر النسخ — صوّر الشاشة'); } };
}
function guideRun(kind, id) {
  closeSheet();
  setTimeout(() => {
    if (kind === 'tool') return setTool(id);
    const b = document.createElement('button'); b.dataset.act = id; b.style.display = 'none'; document.body.appendChild(b); b.click(); b.remove();
  }, 80);
}
function guideSheet(q = '') {
  const nz = t => String(t).replace(/[ً-ْ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
  const s = sheet('📖 دليل الاستخدام', `<div class="fld"><input id="gq" placeholder="🔎 دوّر على أداة أو شيء عايز تعمله…" value="${U.esc(q)}"></div>
    <div class="muted" style="margin:4px 0 8px">اضغط «جرّبها» يفتح الأداة، وفي الأدوات اللي على اللوحة اتبع التلميح اللي بيظهر تحت.</div><div id="gl"></div>`);
  const draw = () => {
    const f = nz(s.querySelector('#gq').value.trim()); let h = '';
    for (const [sec, items] of GUIDE) {
      const L = items.filter(it => { const [, , , t, d] = it[0].split('|'); return !f || nz(sec + ' ' + t + ' ' + d).includes(f); });
      if (!L.length) continue;
      h += `<h4 style="margin:12px 0 6px">${sec}</h4>` + L.map(it => { const [k, id, ic, t, d] = it[0].split('|'); return `<div class="menu" style="margin-bottom:6px"><button data-k="${k}" data-i="${id}" style="align-items:flex-start;text-align:right"><span style="font-size:20px">${ic}</span><span><b>${t}</b><br><span class="muted">${d}</span></span><span class="btn sm" style="margin-inline-start:auto">جرّبها</span></button></div>`; }).join('');
    }
    s.querySelector('#gl').innerHTML = h || '<div class="muted">مفيش نتيجة — جرّب كلمة تانية (مثلاً: كنتور، مسافة، تصدير)</div>';
    s.querySelectorAll('#gl button').forEach(b => b.onclick = () => guideRun(b.dataset.k, b.dataset.i));
  };
  s.querySelector('#gq').oninput = draw; draw();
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
    else if (c === 'ren') { const p = S.ptMap.get(args[0]); if (!p || !args[1] || S.ptMap.has(args[1])) return toast('تعذر'); snapshot(); for (const o of S.objs) for (const r of [o.a, o.b, o.c, ...(o.v || [])]) if (r && r.p === p.id) r.p = args[1]; p.id = args[1]; reindex(); changed(); }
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
    if (m) openAny(await pickFile(), m.v === 'dwg' ? 'auto' : 'auto');
  }
  else if (a === 'open-dwg') openAny(await pickFile(), 'attach');
  else if (a === 'import-pts') ptsMenu();
  else if (a === 'home') goHome();
  else if (a === 'layon') layOn();
  else if (a === 'layprev') layPrev();
  else if (a === 'style') styleSheet();
  else if (a === 'help') helpSheet();
  else if (a === 'guide') guideSheet();
  else if (a === 'qty') qtySheet();
  else if (a === 'diag') diagSheet();
  else if (a === 'laytpl') layerTplMenu();
  else if (a === 'crsconv') crsConvert();
  else if (a === 'gpsnav') navMenu();
  else if (a === 'vq') vqOpen();
  else if (a === 'contour') contourDialog();
  else if (a === 'asb') asbReport();
  else if (a === 'ask') askAxes();
  else if (a === 'askv') { if (!S.D) return toast('افتح لوحة الأول'); voiceAsk().then(t => { if (t) askAxes(t); }); }
  else if (a === 'backup') backupAll();
  else if (a === 'restore') { const f = await pickFile(); if (f) loadProjectFile(f); }
  else if (a === 'gps') gpsButton();
  else if (a === 'table') tableSheet();
  else if (a === 'layers') layersSheet();
  else if (a === 'menu-export') exportMenu();
  else if (a === 'settings') settingsSheet();
  else if (a === 'refresh') UP.checkWeb(true, toast);
  else if (a === 'zoom-in') zoomAt(W / 2, H / 2, 2);
  else if (a === 'zoom-out') zoomAt(W / 2, H / 2, 1 / 2);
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

// ================= أدوات الرسم والتعديل (زي الأوتوكاد) =================
function circ3(a, b, c) {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y)); if (Math.abs(d) < 1e-12) return null;
  const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d, y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { x, y, r: Math.hypot(a.x - x, a.y - y) };
}
function arcInfo(a, b, c) {
  const C = circ3(a, b, c); if (!C) return null;
  const t0 = Math.atan2(a.y - C.y, a.x - C.x), t1 = Math.atan2(b.y - C.y, b.x - C.x), t2 = Math.atan2(c.y - C.y, c.x - C.x);
  const sw = U.normAng(t1 - t0) < U.normAng(t2 - t0) ? U.normAng(t2 - t0) : -U.normAng(t0 - t2);
  return { ...C, a0: t0, sw };
}
function arcPtsW(ai, n = 48) { const o = []; for (let i = 0; i <= n; i++) { const a = ai.a0 + ai.sw * i / n; o.push({ x: ai.x + ai.r * Math.cos(a), y: ai.y + ai.r * Math.sin(a) }); } return o; }
function circlePts(c, r, n = 72) { const o = []; for (let i = 0; i < n; i++) { const a = i / n * U.PI2; o.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) }); } return o; }
function objGeom(o) {
  if (o.t === 'line') return { pts: o.v.map(res), closed: !!o.closed };
  if (o.t === 'area') return { pts: o.v.map(res), closed: true };
  if (o.t === 'circle') { const c = res(o.c); return { pts: circlePts(c, o.r), closed: true, circle: { x: c.x, y: c.y, r: o.r } }; }
  if (o.t === 'arc') { const [a, b, c] = o.v.map(res); const ai = arcInfo(a, b, c); return ai ? { pts: arcPtsW(ai), closed: false, arc: ai, circle: ai } : { pts: [a, c], closed: false }; }
  return null;
}
// الشكل اللي تحت الإصبع: من رسوماتك أو من اللوحة
function geomAt(sx, sy) {
  const h = hitTest(sx, sy);
  if (h && h.obj != null) { const g = objGeom(S.objs[h.obj]); if (g) return { ...g, oi: h.obj }; }
  if (S.D) {
    const [wx, wy] = s2w(sx, sy); const pi = pickPoly(S.D, wx, wy, snapR() / S.view.s);
    if (pi >= 0) {
      const poly = S.D.polys[pi]; const P = []; for (let k = 0; k < poly.p.length; k += 2) P.push({ x: poly.p[k], y: poly.p[k + 1] });
      const g = { pts: P, closed: poly.closed, dwg: true };
      if (poly.meta && poly.meta.circle) { const c = P.reduce((a, q) => ({ x: a.x + q.x / P.length, y: a.y + q.y / P.length }), { x: 0, y: 0 }); g.circle = { x: c.x, y: c.y, r: poly.meta.circle }; }
      else if (!poly.closed && P.length > 6) { const C = circ3(P[0], P[P.length >> 1], P[P.length - 1]); if (C && P.every(q => Math.abs(Math.hypot(q.x - C.x, q.y - C.y) - C.r) < C.r * 0.01)) g.circle = C; }
      return g;
    }
  }
  return null;
}
function offsetPts(P, closed, d) {
  const Q = []; for (const p of P) if (!Q.length || U.dist2(Q[Q.length - 1], p) > 1e-9) Q.push(p);
  if (closed && Q.length > 2 && U.dist2(Q[0], Q[Q.length - 1]) < 1e-9) Q.pop();
  const n = Q.length; if (n < 2) return null;
  const m = closed ? n : n - 1, segs = [];
  for (let i = 0; i < m; i++) { const a = Q[i], b = Q[(i + 1) % n], L = U.dist2(a, b); const nx = -(b.y - a.y) / L * d, ny = (b.x - a.x) / L * d; segs.push([{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }]); }
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = closed ? segs[(i - 1 + m) % m] : segs[i - 1], next = closed ? segs[i % m] : segs[i];
    if (!prev) { out.push(next[0]); continue; } if (!next) { out.push(prev[1]); continue; }
    const x = U.lineIntersect(prev[0], prev[1], next[0], next[1]);
    out.push(!x || U.dist2(x, prev[1]) > Math.abs(d) * 20 ? prev[1] : { x: x.x, y: x.y });
  }
  return out;
}
function offsetGeom(g, d, side) {
  if (g.circle && (g.closed || !g.arc)) {
    if (g.closed) { const r = g.circle.r + (Math.hypot(side.x - g.circle.x, side.y - g.circle.y) > g.circle.r ? d : -d); return r > 0 ? { t: 'circle', c: { x: g.circle.x, y: g.circle.y }, r } : null; }
  }
  const P = g.pts; let best = Infinity, sg = 1;
  for (let i = 0; i < P.length - (g.closed ? 0 : 1); i++) {
    const a = P[i], b = P[(i + 1) % P.length]; const c = U.closestOnSeg(a.x, a.y, b.x, b.y, side.x, side.y); const dd = Math.hypot(c.x - side.x, c.y - side.y);
    if (dd < best) { best = dd; sg = ((b.x - a.x) * (side.y - a.y) - (b.y - a.y) * (side.x - a.x)) >= 0 ? 1 : -1; }
  }
  const out = offsetPts(P, g.closed, d * sg); if (!out) return null;
  return { t: 'line', v: out, closed: g.closed };
}
TOOLS.offset = {
  prompt: t => !t.d ? 'اكتب مسافة الإزاحة' : !t.src ? `اضغط على الخط (أو الدائرة) اللي عايز تعمله إزاحة ${fmt(t.d)} م` : 'اضغط في الناحية اللي عايز الإزاحة فيها',
  start: t => { if (!t.d) offsetAsk(t); },
  pick(t, p) {
    if (!t.d) return offsetAsk(t);
    if (!t.src) { const [sx, sy] = tapXY(p); const g = geomAt(sx, sy); if (!g) return toast('اضغط على خط أو دائرة'); t.src = g; return; }
    const o = offsetGeom(t.src, t.d, p); if (!o) return toast('تعذر عمل الإزاحة');
    snapshot(); S.objs.push(o); changed(); t.src = null; toast('✓ تم — اختار خط تاني لنفس المسافة');
  },
  buttons: t => [{ t: t.d ? `المسافة ${fmt(t.d)} ✏️` : 'المسافة', pri: !t.d, fn: () => offsetAsk(t) }, t.src && { t: 'إلغاء الاختيار', fn: () => { t.src = null; refreshTool(); } }],
  draw(t) {
    if (!t.src) return;
    strokePts(t.src.pts, t.src.closed); ctx.strokeStyle = '#ff4d6d'; ctx.lineWidth = 2.5; ctx.stroke();
    if (S.hover && t.d) { const g = offsetGeom(t.src, t.d, S.hover); if (g) { ctx.setLineDash([7, 5]); drawObj(g, '#ffe14d'); ctx.setLineDash([]); } }
  }
};
async function offsetAsk(t) {
  const v = await form('مسافة الإزاحة (Offset)', [{ k: 'd', label: 'المسافة بالمتر', type: 'num', value: String(t.d || S.set.offD || 1) }], 'تمام');
  const d = parseFloat(v && v.d); if (d > 0) { t.d = d; S.set.offD = d; saveSet(); } refreshTool();
}
TOOLS.seg = {
  prompt: t => t.last ? `النقطة التالية${t.len ? ' — آخر طول ' + fmt(t.len) : ''}` : 'اختر بداية الخط',
  pick(t, p) { if (!t.last) { t.last = p; return; } snapshot(); S.objs.push({ t: 'line', v: [refOf(t.last), refOf(p)] }); t.len = U.dist2(t.last, p); t.last = p; changed(); },
  buttons: t => [t.last && { t: 'بطول وانحراف', pri: true, fn: async () => {
    const v = await form('الضلع التالي', [{ type: 'row', items: [{ k: 'l', label: 'الطول (م)', type: 'num' }, { k: 'a', label: 'الانحراف من الشمال (DD.MMSS)', type: 'ltr' }] }], 'رسم');
    const L = parseFloat(v && v.l), A = v && U.parseAngle(v.a, true); if (!(L > 0) || isNaN(A)) return;
    TOOLS.seg.pick(S.tool, { x: t.last.x + L * Math.sin(A), y: t.last.y + L * Math.cos(A) }); refreshTool();
  } }, t.last && { t: 'إنهاء ✓', fn: () => { t.last = null; refreshTool(); } }],
  enter: t => { t.last = null; },
  draw(t) { if (t.last) { rubber([t.last], S.hover); markPicks([t.last]); } }
};
TOOLS.rect = {
  prompt: t => t.picks.length ? 'اختر الركن المقابل' : 'اختر أول ركن للمستطيل',
  pick(t, p) {
    t.picks.push(p); if (t.picks.length < 2) return;
    const [a, b] = t.picks; t.picks = []; snapshot();
    S.objs.push({ t: 'line', closed: true, v: [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }] }); changed();
    showResult('مستطيل', [['العرض', fmt(Math.abs(b.x - a.x))], ['الطول', fmt(Math.abs(b.y - a.y))], ['المساحة', fmt(Math.abs((b.x - a.x) * (b.y - a.y))) + ' م²']]);
  },
  draw(t) { if (t.picks.length && S.hover) { const a = t.picks[0], b = S.hover; ctx.setLineDash([6, 4]); drawObj({ t: 'line', closed: true, v: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }] }, '#ffe14d'); ctx.setLineDash([]); } markPicks(t.picks); }
};
TOOLS.circle = {
  prompt: t => t.picks.length ? 'اضغط نقطة على المحيط (أو اكتب نصف القطر)' : 'اختر مركز الدائرة',
  pick(t, p) { if (!t.picks.length) { t.picks.push(p); return; } addCircle(t.picks[0], U.dist2(t.picks[0], p)); t.picks = []; },
  buttons: t => [t.picks.length && { t: 'اكتب نصف القطر', pri: true, fn: async () => { const v = await form('نصف القطر', [{ k: 'r', label: 'نصف القطر (م)', type: 'num' }]); const r = parseFloat(v && v.r); if (r > 0) { addCircle(t.picks[0], r); t.picks = []; } refreshTool(); } }],
  draw(t) { if (t.picks.length && S.hover) { ctx.setLineDash([6, 4]); drawObj({ t: 'circle', c: t.picks[0], r: U.dist2(t.picks[0], S.hover) }, '#ffe14d'); ctx.setLineDash([]); } markPicks(t.picks); }
};
function addCircle(c, r) { if (!(r > 0)) return; snapshot(); S.objs.push({ t: 'circle', c: refOf(c), r }); changed(); toast(`دائرة نق ${fmt(r)} • المساحة ${fmt(Math.PI * r * r)} م²`); }
TOOLS.arc3 = {
  prompt: t => ['اختر بداية القوس', 'اختر نقطة على القوس', 'اختر نهاية القوس'][t.picks.length],
  pick(t, p) {
    t.picks.push(p); if (t.picks.length < 3) return;
    const ai = arcInfo(...t.picks); if (!ai) { t.picks = []; return toast('النقط على خط واحد'); }
    snapshot(); S.objs.push({ t: 'arc', v: t.picks.map(refOf) }); t.picks = []; changed();
    showResult('قوس', [['نصف القطر', fmt(ai.r)], ['طول القوس', fmt(Math.abs(ai.sw) * ai.r)], ['الزاوية المركزية', fA(Math.abs(ai.sw))]]);
  },
  draw(t) { if (t.picks.length === 2 && S.hover) { const ai = arcInfo(t.picks[0], t.picks[1], S.hover); if (ai) { ctx.setLineDash([6, 4]); strokePts(arcPtsW(ai)); ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]); } } else rubber(t.picks, S.hover); markPicks(t.picks); }
};
TOOLS.chain = {
  prompt: t => t.picks.length < 2 ? (t.picks.length ? 'اختر النقطة التالية' : 'اختر أول نقطة') : `آخر ضلع ${fmt(U.dist2(t.picks[t.picks.length - 2], t.picks[t.picks.length - 1]))} • المجموع ${fmt(U.polyPerim(t.picks, false))}`,
  pick(t, p) { t.picks.push(p); },
  buttons: t => [t.picks.length >= 2 && { t: 'النتيجة', pri: true, fn: () => chainResult(t) }, t.picks.length && { t: 'رجوع ↶', fn: () => { t.picks.pop(); refreshTool(); } }, t.picks.length && { t: 'جديد', fn: () => { t.picks = []; hideResult(); refreshTool(); } }],
  draw(t) {
    rubber(t.picks, S.hover); markPicks(t.picks);
    ctx.font = `bold ${S.set.labelPx}px sans-serif`; ctx.fillStyle = '#ffe14d'; ctx.textAlign = 'center'; ctx.direction = 'ltr';
    for (let i = 1; i < t.picks.length; i++) { const a = t.picks[i - 1], b = t.picks[i]; const [x, y] = w2s((a.x + b.x) / 2, (a.y + b.y) / 2); ctx.fillText(fmt(U.dist2(a, b)), x, y - 6); }
    ctx.textAlign = 'start';
  }
};
function chainResult(t) {
  const P = [...t.picks]; const rows = [['المجموع', `<b>${fmt(U.polyPerim(P, false))}</b>`]];
  for (let i = 1; i < P.length && i <= 30; i++) rows.push([`ضلع ${i}${P[i - 1].pid != null ? ` (${P[i - 1].pid}→${P[i].pid ?? '•'})` : ''}`, fmt(U.dist2(P[i - 1], P[i])) + '  ' + fA(U.azimuth(P[i - 1], P[i]))]);
  showResult('قياس مستمر', rows, [{ t: 'حفظ كخط', pri: true, fn: () => { snapshot(); S.objs.push({ t: 'line', v: P.map(refOf) }); changed(); hideResult(); } }, { t: 'أبعاد الأضلاع', fn: () => { snapshot(); for (let i = 1; i < P.length; i++) S.objs.push({ t: 'dim', a: refOf(P[i - 1]), b: refOf(P[i]), off: 0 }); changed(); } }]);
}
function ldimDir(a, b, c) {
  if (c.x > Math.min(a.x, b.x) && c.x < Math.max(a.x, b.x)) return 'h';
  if (c.y > Math.min(a.y, b.y) && c.y < Math.max(a.y, b.y)) return 'v';
  return Math.abs(c.y - (a.y + b.y) / 2) > Math.abs(c.x - (a.x + b.x) / 2) ? 'h' : 'v';
}
TOOLS.dimlin = {
  prompt: t => ['اختر النقطة الأولى', 'اختر النقطة الثانية', 'حدد مكان البعد (فوق/تحت = أفقي • يمين/شمال = رأسي)'][t.picks.length],
  pick(t, p) { t.picks.push(p); if (t.picks.length === 3) { const [a, b, c] = t.picks; snapshot(); S.objs.push({ t: 'ldim', a: refOf(a), b: refOf(b), c: { x: c.x, y: c.y }, dir: ldimDir(a, b, c) }); t.picks = []; changed(); } },
  draw(t) { if (t.picks.length === 2 && S.hover) { const [a, b] = t.picks; drawObj({ t: 'ldim', a, b, c: S.hover, dir: ldimDir(a, b, S.hover) }, '#ffe14d'); } else rubber(t.picks, S.hover); markPicks(t.picks); }
};
TOOLS.dimang = {
  prompt: t => ['اختر نقطة على الضلع الأول', 'اختر رأس الزاوية', 'اختر نقطة على الضلع التاني'][t.picks.length],
  pick(t, p) { t.picks.push(p); if (t.picks.length === 3) { snapshot(); S.objs.push({ t: 'adim', v: t.picks.map(refOf) }); t.picks = []; changed(); } },
  draw(t) { if (t.picks.length === 2 && S.hover) drawADim([t.picks[0], t.picks[1], S.hover], '#ffe14d'); else rubber(t.picks, S.hover); markPicks(t.picks); }
};
function rdimTool(dia) {
  return {
    prompt: () => `اضغط على دائرة أو قوس (من رسوماتك أو من اللوحة) لعرض ${dia ? 'القطر' : 'نصف القطر'}`,
    pick(t, p) {
      const [sx, sy] = tapXY(p); const g = geomAt(sx, sy); if (!g || !g.circle) return toast('اضغط على دائرة أو قوس');
      const c = g.circle; snapshot(); S.objs.push({ t: 'rdim', c: { x: c.x, y: c.y }, r: c.r, ang: Math.atan2(p.y - c.y, p.x - c.x), dia }); changed();
      toast(`${dia ? 'القطر' : 'نصف القطر'} = ${fmt(dia ? 2 * c.r : c.r)}`);
    }
  };
}
TOOLS.dimrad = rdimTool(false); TOOLS.dimdia = rdimTool(true);

// نقل/نسخ/تدوير/مرآة/مقياس للعناصر المرسومة
function mapRef(r, f) { const q = res(r); const m = f(q); return { x: m.x, y: m.y, z: q.z }; }
function xformObj(o, f, sc = 1, rot = 0) {
  const n = JSON.parse(JSON.stringify(o));
  for (const k of ['a', 'b', 'c']) if (o[k] && typeof o[k] === 'object') n[k] = mapRef(o[k], f);
  if (o.v) n.v = o.v.map(r => mapRef(r, f));
  if (o.t === 'circle' || o.t === 'rdim') n.r = o.r * Math.abs(sc);
  if (o.t === 'rdim') n.ang = o.ang + rot;
  if (o.t === 'text') { const m = f({ x: o.x, y: o.y }); n.x = m.x; n.y = m.y; n.h = o.h * Math.abs(sc); n.rot = (o.rot || 0) + rot; }
  if (o.t === 'dim') n.off = (o.off || 0) * sc;
  return n;
}
function pickObjAt(t, p, allowDwg) {
  const [sx, sy] = tapXY(p); const h = hitTest(sx, sy);
  if (h && h.obj != null) { t.oi = h.obj; t.src = S.objs[h.obj]; S.selObj = h.obj; return true; }
  if (allowDwg) { const g = geomAt(sx, sy); if (g && g.dwg) { t.oi = -1; t.src = g.circle && g.closed ? { t: 'circle', c: { x: g.circle.x, y: g.circle.y }, r: g.circle.r } : { t: 'line', v: g.pts.map(q => ({ x: q.x, y: q.y })), closed: g.closed }; return true; } }
  toast(h && h.pt ? 'للنقط استخدم «تحريك نقطة»' : allowDwg ? 'اضغط على عنصر' : 'اضغط على عنصر من اللي رسمته (عناصر اللوحة الأصلية تتنسخ بس)'); return false;
}
function endObj(t) { t.oi = null; t.src = null; t.picks = []; S.selObj = null; }
function ghost(t, f, sc, rot) { if (t.src && f) { ctx.globalAlpha = 0.85; drawObj(xformObj(t.src, f, sc, rot), '#ffe14d'); ctx.globalAlpha = 1; } }
const shift = (a, b) => q => ({ x: q.x + b.x - a.x, y: q.y + b.y - a.y });
const rotF = (c, th) => q => { const dx = q.x - c.x, dy = q.y - c.y; return { x: c.x + dx * Math.cos(th) - dy * Math.sin(th), y: c.y + dx * Math.sin(th) + dy * Math.cos(th) }; };
const sclF = (c, k) => q => ({ x: c.x + (q.x - c.x) * k, y: c.y + (q.y - c.y) * k });
function mirF(a, b) { const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1; return q => { const t = ((q.x - a.x) * dx + (q.y - a.y) * dy) / L2; const px = a.x + t * dx, py = a.y + t * dy; return { x: 2 * px - q.x, y: 2 * py - q.y }; }; }
TOOLS.moveo = {
  prompt: t => t.src == null ? 'اضغط على العنصر اللي عايز تنقله' : !t.picks.length ? 'اختر نقطة الأساس' : 'اختر المكان الجديد',
  pick(t, p) {
    if (t.src == null) return void pickObjAt(t, p, false);
    if (!t.picks.length) { t.picks.push(p); return; }
    snapshot(); S.objs[t.oi] = xformObj(t.src, shift(t.picks[0], p)); endObj(t); changed(); toast('تم النقل');
  },
  draw(t) { if (t.picks.length && S.hover) { rubber(t.picks, S.hover); ghost(t, shift(t.picks[0], S.hover)); } markPicks(t.picks); }
};
TOOLS.copy = {
  prompt: t => t.src == null ? 'اضغط على العنصر اللي عايز تنسخه (من رسوماتك أو من اللوحة)' : !t.picks.length ? 'اختر نقطة الأساس' : 'اختر مكان النسخة (تقدر تكرر)',
  pick(t, p) {
    if (t.src == null) return void pickObjAt(t, p, true);
    if (!t.picks.length) { t.picks.push(p); return; }
    snapshot(); S.objs.push(xformObj(t.src, shift(t.picks[0], p))); changed(); toast('تم النسخ — اختار مكان تاني أو «إنهاء»');
  },
  buttons: t => [t.src != null && { t: 'عنصر جديد', fn: () => { endObj(t); refreshTool(); } }],
  draw(t) { if (t.picks.length && S.hover) { rubber(t.picks, S.hover); ghost(t, shift(t.picks[0], S.hover)); } markPicks(t.picks); }
};
TOOLS.rotate = {
  prompt: t => t.src == null ? 'اضغط على العنصر اللي عايز تدوّره' : !t.picks.length ? 'اختر مركز الدوران' : 'حرّك لتحديد الزاوية واضغط، أو اكتب الزاوية',
  pick(t, p) {
    if (t.src == null) return void pickObjAt(t, p, false);
    if (!t.picks.length) { t.picks.push(p); return; }
    const c = t.picks[0]; rotDo(t, Math.atan2(p.y - c.y, p.x - c.x));
  },
  buttons: t => [t.picks.length && { t: 'اكتب الزاوية', pri: true, fn: async () => { const v = await form('زاوية التدوير', [{ k: 'a', label: 'بالدرجات (موجب = عكس عقارب الساعة)', type: 'num' }]); const a = parseFloat(v && v.a); if (!isNaN(a)) rotDo(t, a * U.RAD); refreshTool(); } }],
  draw(t) { if (t.picks.length && S.hover) { const c = t.picks[0]; rubber(t.picks, S.hover); const th = Math.atan2(S.hover.y - c.y, S.hover.x - c.x); ghost(t, rotF(c, th), 1, th); } markPicks(t.picks); }
};
function rotDo(t, th) { snapshot(); S.objs[t.oi] = xformObj(t.src, rotF(t.picks[0], th), 1, th); endObj(t); changed(); toast('تم التدوير ' + fA(U.normAng(th))); }
TOOLS.scale = {
  prompt: t => t.src == null ? 'اضغط على العنصر اللي عايز تغيّر مقياسه' : !t.picks.length ? 'اختر نقطة الأساس' : '',
  pick(t, p) {
    if (t.src == null) return void pickObjAt(t, p, false);
    t.picks.push(p); refreshTool();
    form('معامل المقياس', [{ k: 'k', label: 'المعامل (2 = الضعف، 0.5 = النص)', type: 'num', value: '2' }]).then(v => {
      const k = parseFloat(v && v.k); if (k > 0) { snapshot(); S.objs[t.oi] = xformObj(t.src, sclF(t.picks[0], k), k); changed(); toast('تم'); } endObj(t); refreshTool();
    });
  },
  draw(t) { markPicks(t.picks); }
};
TOOLS.mirror = {
  prompt: t => t.src == null ? 'اضغط على العنصر اللي عايز تعمله مرآة' : !t.picks.length ? 'اختر أول نقطة على خط المرآة' : 'اختر النقطة التانية على خط المرآة',
  pick(t, p) {
    if (t.src == null) return void pickObjAt(t, p, true);
    if (!t.picks.length) { t.picks.push(p); return; }
    const oi = t.oi; snapshot(); S.objs.push(xformObj(t.src, mirF(t.picks[0], p))); endObj(t); changed();
    if (oi >= 0) showResult('مرآة', [['', 'تم عمل نسخة معكوسة']], [{ t: 'مسح الأصل', fn: () => { snapshot(); S.objs.splice(oi, 1); changed(); hideResult(); } }]);
  },
  draw(t) { if (t.picks.length && S.hover) { rubber(t.picks, S.hover); if (U.dist2(t.picks[0], S.hover) > 1e-9) ghost(t, mirF(t.picks[0], S.hover)); } markPicks(t.picks); }
};

// أدوات الطبقات
function layPush() { if (!S.D) return false; (S.layHist = S.layHist || []).push(S.D.layers.map(l => l.visible)); if (S.layHist.length > 30) S.layHist.shift(); return true; }
function layAt(p) { const [sx, sy] = tapXY(p); const [wx, wy] = s2w(sx, sy); const pi = S.D ? pickPoly(S.D, wx, wy, snapR() / S.view.s) : -1; return pi >= 0 ? S.D.polys[pi].L : -1; }
TOOLS.layoff = {
  prompt: () => 'اضغط على أي عنصر في اللوحة لإيقاف طبقته',
  pick(t, p) { const L = layAt(p); if (L < 0) return toast('اضغط على عنصر من اللوحة'); layPush(); S.D.layers[L].visible = false; redraw(); saveProjectSoon(); toast('تم إيقاف ' + S.D.layers[L].name); }
};
TOOLS.layiso = {
  prompt: () => 'اضغط على عنصر — هتفضل طبقته لوحدها ظاهرة',
  pick(t, p) { const L = layAt(p); if (L < 0) return toast('اضغط على عنصر من اللوحة'); layPush(); S.D.layers.forEach((l, i) => l.visible = i === L); redraw(); saveProjectSoon(); toast('عزل ' + S.D.layers[L].name); setTool('select'); }
};
function layOn() { if (!layPush()) return toast('مفيش لوحة'); clearFilt(); S.D.layers.forEach(l => l.visible = true); redraw(); saveProjectSoon(); toast('كل الطبقات ظاهرة'); }
function layPrev() { const h = S.layHist && S.layHist.pop(); if (!h || !S.D) return toast('مفيش حالة سابقة'); S.D.layers.forEach((l, i) => l.visible = h[i] ?? l.visible); redraw(); saveProjectSoon(); }

// ================= القوائم السفلية (زي برامج الكاد) =================
const CATS = [
  { k: 'select', ic: '👆', t: 'تحديد', tool: 'select' },
  { k: 'draw', ic: '✏️', t: 'رسم', items: [['tool', 'seg', '╱', 'خط'], ['tool', 'line', '〰️', 'خط متعدد'], ['tool', 'rect', '▭', 'مستطيل'], ['tool', 'circle', '◯', 'دائرة'], ['tool', 'arc3', '◠', 'قوس'], ['tool', 'text', '🅰', 'نص'], ['tool', 'divide', '⋯', 'تقسيم'], ['tool', 'addpt', '➕', 'نقطة']] },
  { k: 'edit', ic: '📝', t: 'تحرير', items: [['tool', 'offset', '⫽', 'إزاحة Offset'], ['tool', 'trim', '✂️', 'قص Trim'], ['tool', 'extend', '↦', 'مد Extend'], ['tool', 'fillet', '⌐', 'ركن Fillet'], ['tool', 'erase', '🗑️', 'حذف'], ['tool', 'copy', '⧉', 'نسخ'], ['tool', 'moveo', '✥', 'نقل'], ['tool', 'rotate', '⟳', 'تدوير'], ['tool', 'mirror', '⇋', 'مرآة'], ['tool', 'scale', '⤡', 'مقياس'], ['tool', 'move', '📍', 'تحريك نقطة'], ['act', 'undo', '↶', 'تراجع'], ['act', 'redo', '↷', 'إعادة']] },
  { k: 'measure', ic: '📏', t: 'قياس', items: [['act', 'ask', '🧠', 'المساعد'], ['act', 'askv', '🎤', 'المساعد بالصوت'], ['tool', 'dist', '📏', 'المسافة'], ['tool', 'chain', '📐', 'مستمر'], ['tool', 'area', '⬠', 'المساحة'], ['tool', 'angle', '∠', 'الزاوية'], ['tool', 'id', '⌖', 'الإحداثي'], ['tool', 'addpt', '➕', 'نقطة يدوي'], ['tool', 'select', '👆', 'الكيان'], ['tool', 'perp', '⊥', 'إزاحة عمودية'], ['tool', 'inter', '✕', 'تقاطع']] },
  { k: 'dim', ic: '↔️', t: 'البعد', items: [['tool', 'dim', '↗', 'محاذاة'], ['tool', 'dimlin', '↔', 'خطي'], ['tool', 'dimang', '∡', 'زاوي'], ['tool', 'dimrad', '◔', 'نصف القطر'], ['tool', 'dimdia', '⌀', 'القطر']] },
  { k: 'layer', ic: '🗂️', t: 'طبقة', items: [['act', 'layers', '📚', 'قائمة الطبقات'], ['tool', 'layoff', '💡', 'إيقاف طبقة'], ['tool', 'layiso', '🎯', 'عزل طبقة'], ['act', 'layon', '🌕', 'تشغيل الكل'], ['act', 'layprev', '↩️', 'الطبقة السابقة'], ['act', 'laytpl', '🧩', 'قوالب الطبقات'], ['act', 'style', '🎨', 'شكل النقط']] },
  { k: 'survey', ic: '📍', t: 'مساحة', items: [['act', 'ask', '🧠', 'المساعد'], ['act', 'askv', '🎤', 'المساعد بالصوت'], ['act', 'gps', '📡', 'موقعي GPS'], ['act', 'gpsnav', '🎯', 'توقيع GPS'], ['tool', 'gpsline', '🛤️', 'GPS على خط'], ['tool', 'addpt', '➕', 'نقطة يدوي'], ['tool', 'stake', '📋', 'توقيع بجدول'], ['tool', 'zdist', '📶', 'توزيع مناسيب'], ['tool', 'split', '🔪', 'فرز وتقسيم'], ['tool', 'report', '🧾', 'كشف تحديد'], ['act', 'vq', '⛰️', 'كميات بين رفعين'], ['act', 'contour', '〰️', 'خطوط كنتور'], ['act', 'qty', '🧮', 'جدول الكميات'], ['act', 'asb', '📋', 'تقرير المنفذ'], ['tool', 'vol', '📐', 'حفر وردم بمنسوب'], ['act', 'crsconv', '🌐', 'تحويل الأحزمة'], ['tool', 'polar', '🧭', 'قطبي'], ['act', 'import-pts', '📥', 'النقط'], ['act', 'table', '📋', 'الجدول'], ['act', 'check', '✅', 'مراجعة'], ['act', 'transform', '🔁', 'تحويل'], ['act', 'find', '🔍', 'بحث']] },
  { k: 'more', ic: '⋯', t: 'المزيد', items: [['act', 'snap', '🧲', 'الالتقاط'], ['act', 'cmd', '⌨️', 'أوامر'], ['act', 'zoom-ext', '⤢', 'عرض الكل'], ['act', 'menu-export', '💾', 'تصدير'], ['act', 'backup', '🛟', 'نسخة احتياطية'], ['act', 'guide', '📖', 'دليل الاستخدام'], ['act', 'diag', '🩺', 'تشخيص اللوحة'], ['act', 'help', '❓', 'أوامر الشريط']] }
];
let openCat = null;
function renderCats() {
  $('#cats').innerHTML = CATS.map(c => `<button class="cat" data-cat="${c.k}"><b>${c.ic}</b>${c.t}</button>`).join('');
  $('#cats').querySelectorAll('[data-cat]').forEach(b => b.onclick = () => {
    const c = CATS.find(x => x.k === b.dataset.cat);
    if (c.tool) { closePanel(); setTool(c.tool); return; }
    if (openCat === c.k) return closePanel();
    openCat = c.k; const pn = $('#panel');
    pn.innerHTML = c.items.map(([kind, k, ic, t]) => `<button class="pit" ${kind === 'tool' ? `data-tool="${k}"` : `data-act="${k}"`}><b>${ic}</b><span>${t}</span></button>`).join('');
    pn.hidden = false; catSync();
  });
  catSync();
}
function closePanel() { openCat = null; $('#panel').hidden = true; catSync(); }
function catSync() {
  const cur = S.tool && S.tool.name;
  document.querySelectorAll('#cats .cat').forEach(b => {
    const c = CATS.find(x => x.k === b.dataset.cat);
    const has = c.tool ? cur === c.tool : (cur !== 'select' && c.items.some(i => i[0] === 'tool' && i[1] === cur));
    b.classList.toggle('on', has || openCat === c.k);
    if (c.k === 'survey') b.classList.toggle('gps-on', !!S.gps);
  });
  document.querySelectorAll('#panel [data-tool],#quick [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === cur));
  const pn = $('#panel'); if (pn) pn.style.bottom = ($('#cats').offsetHeight || 60) + 'px';
}
$('#panel').addEventListener('click', e => { if (e.target.closest('[data-tool],[data-act]')) setTimeout(closePanel, 0); });
cv.addEventListener('pointerdown', () => { if (openCat) closePanel(); });

// ================= أوامر ثابتة (ضغطة مطولة تثبّت/تشيل) =================
const itemInfo = (kind, k) => { for (const c of CATS) if (c.items) { const it = c.items.find(i => i[0] === kind && i[1] === k); if (it) return it; } return null; };
function renderQuick() {
  const q = $('#quick'); if (!q) return; const L = (S.set.quick || []).filter(([kd, k]) => itemInfo(kd, k));
  q.hidden = !L.length;
  q.innerHTML = L.map(([kd, k]) => { const it = itemInfo(kd, k); return `<button ${kd === 'tool' ? `data-tool="${k}"` : `data-act="${k}"`} data-q="1" title="${it[3]}"><b>${it[2]}</b></button>`; }).join('');
  catSync();
}
function flyTo(srcEl, dstRect, done) {
  try {
    const r = srcEl.getBoundingClientRect(), c = srcEl.cloneNode(true); c.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;z-index:99;margin:0;pointer-events:none;transition:transform .45s cubic-bezier(.2,.8,.2,1),opacity .45s;`;
    document.body.appendChild(c); const dx = dstRect.left + dstRect.width / 2 - (r.left + r.width / 2), dy = dstRect.top + dstRect.height / 2 - (r.top + r.height / 2);
    requestAnimationFrame(() => { c.style.transform = `translate(${dx}px,${dy}px) scale(.55)`; c.style.opacity = '.7'; });
    setTimeout(() => { c.remove(); done && done(); }, 470);
  } catch (_) { done && done(); }
}
async function pinToggle(el, kind, k) {
  const it = itemInfo(kind, k); if (!it) return; const Q = (S.set.quick || []).slice(), i = Q.findIndex(x => x[0] === kind && x[1] === k);
  if (i >= 0) {
    if (!(await confirmBox(`إزالة «${it[3]}» من الأوامر الثابتة؟`, 'إزالة الأمر الثابت', 'إلغاء', 'تنبيه'))) return;
    Q.splice(i, 1); S.set.quick = Q; saveSet(); renderQuick(); toast('اتشال من الأوامر الثابتة'); return;
  }
  if (Q.length >= 8) { toast('الحد الأقصى 8 أوامر ثابتة — شيل واحد الأول'); return; }
  if (!(await confirmBox(`تثبيت «${it[3]}» كأمر ثابت؟ هيفضل ظاهر على شمال الشاشة تحت أزرار الزوم، وتشيله بضغطة مطولة عليه.`, 'تثبيت كأمر ثابت', 'إلغاء', 'تنبيه'))) return;
  Q.push([kind, k]); S.set.quick = Q; saveSet(); const q = $('#quick'); q.hidden = false;
  const before = q.lastElementChild; const slot = { left: 8, top: (before ? before.getBoundingClientRect().bottom + 6 : q.getBoundingClientRect().top), width: 40, height: 40 };
  closePanel(); flyTo(el, slot, renderQuick); toast('اتثبت ✓');
}
(function () {
  let tm = null, fired = false;
  const hook = (root) => root.addEventListener('pointerdown', e => {
    const b = e.target.closest('.pit,#quick button'); if (!b) return; fired = false; clearTimeout(tm);
    const kind = b.dataset.tool ? 'tool' : 'act', k = b.dataset.tool || b.dataset.act, sx = e.clientX, sy = e.clientY;
    const mv = ev => { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 12) { clearTimeout(tm); } };
    document.addEventListener('pointermove', mv, { once: false });
    const up = () => { clearTimeout(tm); document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up); };
    document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    tm = setTimeout(() => { fired = true; try { navigator.vibrate && navigator.vibrate(18); } catch (_) { } pinToggle(b, kind, k); }, 520);
  });
  hook($('#panel')); hook($('#quick'));
  document.addEventListener('click', e => { if (fired && e.target.closest('.pit,#quick button')) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
  document.addEventListener('contextmenu', e => { if (e.target.closest('.pit,#quick button')) e.preventDefault(); });
})();
// ================= التشغيل =================
async function checkIncoming() { const f = await N.getPendingFile(); if (f) openAny(f); }
async function init() {
  renderCats(); renderQuick(); applyTheme(); resize(); setTool('select'); snapBadge(); updateEmpty();
  await loadPJ(); renderQuick();
  await migrateOld();
  const incoming = await N.getPendingFile();
  showHome();
  document.documentElement.classList.add('q-ready');
  if (incoming) openAny(incoming);
  N.onFileOpened(checkIncoming);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (S.pid) saveProject(false); }
    else { checkIncoming(); if (S.set.awake) setAwake(true, true); }
  });
  window.addEventListener('pagehide', () => { if (S.pid) saveProject(false); });
  if (S.set.awake) setAwake(true, true);
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch { }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => { });
  setTimeout(() => UP.checkWeb(false, toast), 1500);
  setTimeout(() => { if (PJ.some(p => p.kind === 'dwg')) warmup(); }, 2500);
  setTimeout(async () => { const u = await UP.apkUpdateAvailable(); if (u) { $('#apkDot').hidden = false; $('#apkDot2').hidden = false; toast('🆕 يوجد تحديث جديد للتطبيق — من الإعدادات ⚙️', 4500); } }, 3000);
}

// زرار الرجوع في الموبايل
window.__masahBack = () => {
  if (!$('#sheetWrap').hidden) { closeSheet(); return true; }
  if (!$('#result').hidden) { hideResult(); return true; }
  if ($('#navCard') && !$('#navCard').hidden) { navClose(); return true; }
  if (S.tool && S.tool.name !== 'select') { setTool('select'); return true; }
  if (S.pid) { goHome(); return true; }
  return false;
};


// ================= قص • مد • Fillet =================
// خطوط اللوحة اللي اتعدلت بتتحول لرسوماتك وتختفي من اللوحة
function applyGone() { if (!S.D) return; const g = new Set(S.gone || []), R = S.relay || {}; S.D.polys.forEach((p, i) => { p.gone = g.has(i); if (p.L0 === undefined) { if (R[i] == null) return; p.L0 = p.L; } p.L = R[i] != null && S.D.layers[R[i]] ? R[i] : p.L0; }); }
function adoptPoly(pi) {
  const poly = S.D.polys[pi]; const v = []; for (let k = 0; k < poly.p.length; k += 2) v.push({ x: poly.p[k], y: poly.p[k + 1] });
  if (poly.closed && v.length > 2 && U.dist2(v[0], v[v.length - 1]) < 1e-9) v.pop();
  S.gone = S.gone || []; S.gone.push(pi); poly.gone = true;
  S.objs.push({ t: 'line', v, closed: !!poly.closed, col: poly.c, lay: S.D.layers[poly.L] && S.D.layers[poly.L].name });
  return S.objs.length - 1;
}
// الكيان اللي تحت الإصبع كهدف تعديل: {oi} لرسوماتك أو {pi} لخط من اللوحة
function editTarget(sx, sy) {
  const h = hitTest(sx, sy);
  if (h && h.obj != null && ['line', 'circle', 'arc'].includes(S.objs[h.obj].t)) return { oi: h.obj };
  if (S.D && S.show.drawing) { const [wx, wy] = s2w(sx, sy); const pi = pickPoly(S.D, wx, wy, snapR() / S.view.s); if (pi >= 0) return { pi }; }
  return null;
}
function ensureObj(tg) { return tg.oi != null ? tg.oi : adoptPoly(tg.pi); }
function cumLen(P, closed) { const c = [0]; const n = closed ? P.length : P.length - 1; for (let i = 0; i < n; i++) c.push(c[i] + U.dist2(P[i], P[(i + 1) % P.length])); return c; }
function closestS(P, closed, q) {
  const c = cumLen(P, closed); let best = { d: Infinity };
  for (let i = 0; i < c.length - 1; i++) { const a = P[i], b = P[(i + 1) % P.length]; const L = c[i + 1] - c[i]; const cp = U.closestOnSeg(a.x, a.y, b.x, b.y, q.x, q.y); const d = Math.hypot(cp.x - q.x, cp.y - q.y); if (d < best.d) best = { d, s: c[i] + (L ? U.dist2(a, cp) : 0), i, x: cp.x, y: cp.y }; }
  return best;
}
function ptAtS(P, closed, c, s) {
  const n = c.length - 1;
  for (let i = 0; i < n; i++) if (s <= c[i + 1] + 1e-9 || i === n - 1) { const a = P[i], b = P[(i + 1) % P.length], L = c[i + 1] - c[i]; const t = L ? Math.max(0, Math.min(1, (s - c[i]) / L)) : 0; return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, i }; }
  return P[P.length - 1];
}
function slice(P, closed, c, s0, s1) { // من s0 لـ s1 (مع اللف للمقفول)
  const tot = c[c.length - 1]; const out = [ptAtS(P, closed, c, s0)];
  const push = q => { if (U.dist2(out[out.length - 1], q) > 1e-9) out.push({ x: q.x, y: q.y }); };
  if (s1 >= s0) { for (let i = 1; i < c.length - 1; i++) if (c[i] > s0 && c[i] < s1) push(P[i % P.length]); }
  else { for (let i = 1; i < c.length; i++) if (c[i] > s0) push(P[i % P.length]); for (let i = 1; i < c.length - 1; i++) if (c[i] < s1) push(P[i]); }
  push(ptAtS(P, closed, c, s1 >= s0 ? s1 : s1)); return out;
}
// الحدود (لكل الكيانات ما عدا الهدف) داخل مستطيل
function bounds(x0, y0, x1, y1, skipOi) {
  const segs = [], circs = [];
  S.objs.forEach((o, i) => {
    if (i === skipOi) return;
    if (o.t === 'circle') { const c = res(o.c); if (c.x + o.r >= x0 && c.x - o.r <= x1 && c.y + o.r >= y0 && c.y - o.r <= y1) circs.push({ x: c.x, y: c.y, r: o.r }); return; }
    if (o.t === 'arc') { const g = objGeom(o); if (g && g.arc) { circs.push({ x: g.arc.x, y: g.arc.y, r: g.arc.r, arc: g.arc }); return; } }
    let P = null, cl = false;
    if (o.t === 'line' || o.t === 'area') { P = o.v.map(res); cl = o.t === 'area' || !!o.closed; }
    if (!P) return;
    for (let k = 0; k < P.length - (cl ? 0 : 1); k++) { const A = P[k], B = P[(k + 1) % P.length]; if (Math.max(A.x, B.x) < x0 || Math.min(A.x, B.x) > x1 || Math.max(A.y, B.y) < y0 || Math.min(A.y, B.y) > y1) continue; segs.push({ A, B }); }
  });
  if (S.D && S.show.drawing) for (const q of segsInBox(S.D, x0, y0, x1, y1)) segs.push(q);
  return { segs, circs };
}
function inArc(ai, x, y) { let u = Math.atan2(y - ai.y, x - ai.x) - ai.a0; if (ai.sw >= 0) { u = U.normAng(u); return u <= ai.sw + 1e-9; } u = U.normAng(-u); return u <= -ai.sw + 1e-9; }
// تقاطع مقطع AB (t في [0,1]) مع دائرة
function segCirc(A, B, c, seg = true) {
  const dx = B.x - A.x, dy = B.y - A.y, fx = A.x - c.x, fy = A.y - c.y;
  const a = dx * dx + dy * dy, b = 2 * (fx * dx + fy * dy), cc = fx * fx + fy * fy - c.r * c.r; const D = b * b - 4 * a * cc;
  if (D < 0 || !a) return []; const r = Math.sqrt(D), out = [];
  for (const t of [(-b - r) / (2 * a), (-b + r) / (2 * a)]) { if (seg && (t < -1e-9 || t > 1 + 1e-9)) continue; const x = A.x + t * dx, y = A.y + t * dy; if (c.arc && !inArc(c.arc, x, y)) continue; out.push({ t, x, y }); }
  return out;
}
function segXT(A, B, C, D) { // t على AB، والتقاطع لازم يكون جوه CD
  const r1x = B.x - A.x, r1y = B.y - A.y, r2x = D.x - C.x, r2y = D.y - C.y, den = r1x * r2y - r1y * r2x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((C.x - A.x) * r2y - (C.y - A.y) * r2x) / den, u = ((C.x - A.x) * r1y - (C.y - A.y) * r1x) / den;
  if (u < -1e-9 || u > 1 + 1e-9) return null; return { t, x: A.x + t * r1x, y: A.y + t * r1y };
}
function lineObjPts(o) { return o.v.map(res); }

TOOLS.trim = {
  prompt: () => 'اضغط على الجزء اللي عايز تقصه (بيتقص لحد أقرب خطين بيقطعوه)',
  pick(t, p) {
    const [sx, sy] = tapXY(p); const tg = editTarget(sx, sy); if (!tg) return toast('اضغط على خط أو دائرة');
    const q = { x: s2w(sx, sy)[0], y: s2w(sx, sy)[1] };
    // الهندسة قبل التحويل
    let o = tg.oi != null ? S.objs[tg.oi] : null;
    if (o && (o.t === 'circle' || o.t === 'arc')) return trimCurve(tg.oi, q);
    const P = o ? lineObjPts(o) : (() => { const poly = S.D.polys[tg.pi], v = []; for (let k = 0; k < poly.p.length; k += 2) v.push({ x: poly.p[k], y: poly.p[k + 1] }); if (poly.closed && v.length > 2 && U.dist2(v[0], v[v.length - 1]) < 1e-9) v.pop(); return v; })();
    const closed = o ? !!o.closed : !!S.D.polys[tg.pi].closed;
    if (P.length < 2) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const a of P) { x0 = Math.min(x0, a.x); y0 = Math.min(y0, a.y); x1 = Math.max(x1, a.x); y1 = Math.max(y1, a.y); }
    const pad = Math.max(x1 - x0, y1 - y0) * 0.01 + 1e-6;
    const B = bounds(x0 - pad, y0 - pad, x1 + pad, y1 + pad, tg.oi);
    if (tg.pi != null) B.segs = B.segs.filter(sg => sg.pi !== tg.pi);
    const c = cumLen(P, closed), cuts = [];
    for (let i = 0; i < c.length - 1; i++) {
      const A = P[i], Bp = P[(i + 1) % P.length], L = c[i + 1] - c[i]; if (!L) continue;
      for (const sg of B.segs) { const r = segXT(A, Bp, sg.A, sg.B); if (r && r.t >= -1e-9 && r.t <= 1 + 1e-9) cuts.push(c[i] + r.t * L); }
      for (const ci of B.circs) for (const r of segCirc(A, Bp, ci)) cuts.push(c[i] + r.t * L);
    }
    const tot = c[c.length - 1], st = closestS(P, closed, q).s, eps = tot * 1e-7 + 1e-7;
    const below = cuts.filter(s => s < st - eps), above = cuts.filter(s => s > st + eps);
    if (closed && cuts.length < 2) return toast('الشكل المقفول محتاج خطين بيقطعوه');
    snapshot();
    const oi = ensureObj(tg); const base = S.objs[oi]; const keep = { col: base.col, lay: base.lay };
    let pieces = [];
    if (!closed) {
      const lo = below.length ? Math.max(...below) : null, hi = above.length ? Math.min(...above) : null;
      if (lo != null && lo > eps) pieces.push(slice(P, false, c, 0, lo));
      if (hi != null && hi < tot - eps) pieces.push(slice(P, false, c, hi, tot));
    } else {
      const lo = below.length ? Math.max(...below) : Math.max(...cuts), hi = above.length ? Math.min(...above) : Math.min(...cuts);
      pieces.push(slice(P, true, c, hi, lo));
    }
    S.objs.splice(oi, 1, ...pieces.filter(v => v.length >= 2).map(v => ({ t: 'line', v, ...keep })));
    S.selObj = null; changed(); toast(pieces.length ? '✂️ تم القص' : 'اتمسح الخط كله (مفيش حاجة بتقطعه)');
  },
  draw() { }
};
function trimCurve(oi, q) {
  const o = S.objs[oi], g = objGeom(o); const C = g.circle || g.arc;
  const B = bounds(C.x - C.r * 1.01, C.y - C.r * 1.01, C.x + C.r * 1.01, C.y + C.r * 1.01, oi);
  const angs = [];
  for (const sg of B.segs) for (const r of segCirc(sg.A, sg.B, { x: C.x, y: C.y, r: C.r })) angs.push(Math.atan2(r.y - C.y, r.x - C.x));
  for (const ci of B.circs) { // دائرة × دائرة
    const d = Math.hypot(ci.x - C.x, ci.y - C.y); if (d < 1e-9 || d > C.r + ci.r || d < Math.abs(C.r - ci.r)) continue;
    const a = (C.r * C.r - ci.r * ci.r + d * d) / (2 * d), h = Math.sqrt(Math.max(0, C.r * C.r - a * a));
    const mx = C.x + a * (ci.x - C.x) / d, my = C.y + a * (ci.y - C.y) / d;
    for (const s of [1, -1]) { const x = mx + s * h * (ci.y - C.y) / d, y = my - s * h * (ci.x - C.x) / d; if (ci.arc && !inArc(ci.arc, x, y)) continue; angs.push(Math.atan2(y - C.y, x - C.x)); }
  }
  const tq = Math.atan2(q.y - C.y, q.x - C.x);
  const mk = (a0, sw) => { const p = a => ({ x: C.x + C.r * Math.cos(a), y: C.y + C.r * Math.sin(a) }); return { t: 'arc', v: [p(a0), p(a0 + sw / 2), p(a0 + sw)], col: o.col }; };
  snapshot();
  if (o.t === 'circle') {
    if (angs.length < 2) { S.undo.pop(); return toast('الدائرة محتاجة خطين بيقطعوها'); }
    const us = angs.map(a => U.normAng(a - tq)); const hi = Math.min(...us), lo = Math.max(...us);
    S.objs.splice(oi, 1, mk(tq + hi, lo - hi));
  } else {
    const ai = g.arc, dir = ai.sw >= 0 ? 1 : -1, span = Math.abs(ai.sw);
    const u = a => U.normAng((a - ai.a0) * dir); const uq = u(tq);
    const cuts = angs.map(u).filter(x => x > 1e-9 && x < span - 1e-9);
    const lo = cuts.filter(x => x < uq), hi = cuts.filter(x => x > uq);
    const L = lo.length ? Math.max(...lo) : null, H = hi.length ? Math.min(...hi) : null;
    const out = []; if (L != null) out.push(mk(ai.a0, dir * L)); if (H != null) out.push(mk(ai.a0 + dir * H, dir * (span - H)));
    S.objs.splice(oi, 1, ...out);
  }
  S.selObj = null; changed(); toast('✂️ تم القص');
}

TOOLS.extend = {
  prompt: () => 'اضغط قرب طرف الخط اللي عايز تمده (بيتمد لحد أول خط يقابله)',
  pick(t, p) {
    const [sx, sy] = tapXY(p); const tg = editTarget(sx, sy); if (!tg) return toast('اضغط على خط');
    if (tg.oi != null && S.objs[tg.oi].t !== 'line') return toast('المد للخطوط بس');
    const q = { x: s2w(sx, sy)[0], y: s2w(sx, sy)[1] };
    const P = tg.oi != null ? lineObjPts(S.objs[tg.oi]) : (() => { const poly = S.D.polys[tg.pi], v = []; for (let k = 0; k < poly.p.length; k += 2) v.push({ x: poly.p[k], y: poly.p[k + 1] }); return v; })();
    const closed = tg.oi != null ? !!S.objs[tg.oi].closed : S.D.polys[tg.pi].closed;
    if (closed || P.length < 2) return toast('الخط مقفول — مينفعش يتمد');
    const c = cumLen(P, false), st = closestS(P, false, q).s, atStart = st < c[c.length - 1] / 2;
    const E = atStart ? P[0] : P[P.length - 1], F = atStart ? P[1] : P[P.length - 2];
    const L0 = U.dist2(F, E); if (!L0) return; const ux = (E.x - F.x) / L0, uy = (E.y - F.y) / L0;
    const ext = S.D && S.D.fullExt; const maxL = Math.max(1000, ext ? Math.hypot(ext.x1 - ext.x0, ext.y1 - ext.y0) * 2 : 0, ...S.points.map(p => Math.hypot(p.e - E.x, p.n - E.y)));
    const step = Math.max(maxL / 40, 1);
    let hit = null;
    for (let s0 = 0; s0 < maxL && !hit; s0 += step) {
      const A = { x: E.x + ux * s0, y: E.y + uy * s0 }, Bq = { x: E.x + ux * (s0 + step), y: E.y + uy * (s0 + step) };
      const Bd = bounds(Math.min(A.x, Bq.x) - 1e-6, Math.min(A.y, Bq.y) - 1e-6, Math.max(A.x, Bq.x) + 1e-6, Math.max(A.y, Bq.y) + 1e-6, tg.oi);
      if (tg.pi != null) Bd.segs = Bd.segs.filter(sg => sg.pi !== tg.pi);
      const R = { x: E.x + ux * maxL, y: E.y + uy * maxL };
      let best = null;
      for (const sg of Bd.segs) { const r = segXT(E, R, sg.A, sg.B); if (r && r.t * maxL > 1e-6 && (!best || r.t < best.t)) best = r; }
      for (const ci of Bd.circs) for (const r of segCirc(E, R, ci)) if (r.t * maxL > 1e-6 && (!best || r.t < best.t)) best = r;
      if (best && best.t * maxL <= s0 + step + 1e-6) hit = best;
    }
    if (!hit) return toast('مفيش خط قدامه يتمد له');
    snapshot(); const oi = ensureObj(tg); const o = S.objs[oi];
    if (atStart) o.v[0] = { x: hit.x, y: hit.y }; else o.v[o.v.length - 1] = { x: hit.x, y: hit.y };
    changed(); toast(`↦ اتمد ${fmt(hit.t * maxL)} م`);
  },
  draw() { }
};

TOOLS.fillet = {
  prompt: t => t.r == null ? 'اكتب نصف القطر (0 = ركن حاد)' : !t.a ? `اختر الخط الأول (نصف القطر ${fmt(t.r)})` : 'اختر الخط التاني',
  start: t => { t.r = S.set.filR ?? 0; },
  pick(t, p) {
    const [sx, sy] = tapXY(p); const tg = editTarget(sx, sy); if (!tg) return toast('اضغط على خط');
    if (tg.oi != null && S.objs[tg.oi].t !== 'line') return toast('للخطوط بس');
    const q = { x: s2w(sx, sy)[0], y: s2w(sx, sy)[1] };
    const P = tg.oi != null ? lineObjPts(S.objs[tg.oi]) : (() => { const poly = S.D.polys[tg.pi], v = []; for (let k = 0; k < poly.p.length; k += 2) v.push({ x: poly.p[k], y: poly.p[k + 1] }); return v; })();
    const closed = tg.oi != null ? !!S.objs[tg.oi].closed : S.D.polys[tg.pi].closed;
    const cs = closestS(P, closed, q); const i = cs.i; const A = P[i], B = P[(i + 1) % P.length];
    const pick = { tg, i, A, B, q: { x: cs.x, y: cs.y }, closed, n: P.length };
    if (!t.a) { t.a = pick; return; }
    const a = t.a; t.a = null;
    if ((a.tg.oi != null && a.tg.oi === tg.oi) || (a.tg.pi != null && a.tg.pi === tg.pi)) return toast('اختار خطين مختلفين');
    if (a.closed || closed) return toast('الخطوط المقفولة مش مدعومة في الـ Fillet');
    const X = U.lineIntersect(a.A, a.B, pick.A, pick.B); if (!X) return toast('الخطين متوازيين');
    const u1 = norm(a.q, X), u2 = norm(pick.q, X); if (!u1 || !u2) return toast('اضغط بعيد شوية عن نقطة التقاطع');
    let T1 = X, T2 = X, arc = null;
    if (t.r > 0) {
      const phi = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y))); if (phi < 1e-6 || Math.PI - phi < 1e-6) return toast('الزاوية مش مناسبة');
      const k = t.r / Math.tan(phi / 2); T1 = { x: X.x + u1.x * k, y: X.y + u1.y * k }; T2 = { x: X.x + u2.x * k, y: X.y + u2.y * k };
      const bx = u1.x + u2.x, by = u1.y + u2.y, bl = Math.hypot(bx, by), dc = t.r / Math.sin(phi / 2);
      const Cc = { x: X.x + bx / bl * dc, y: X.y + by / bl * dc }; const mx = X.x - Cc.x, my = X.y - Cc.y, ml = Math.hypot(mx, my);
      arc = { t: 'arc', v: [T1, { x: Cc.x + mx / ml * t.r, y: Cc.y + my / ml * t.r }, T2] };
    }
    snapshot();
    // تحويل خطوط اللوحة الأول (الترتيب مهم عشان الفهارس)
    const o1 = ensureObj(a.tg), o2 = ensureObj(tg);
    setEnd(S.objs[o1], a, T1); setEnd(S.objs[o2], pick, T2);
    if (arc) S.objs.push(arc);
    changed(); toast('✓ تم');
  },
  buttons: t => [{ t: `نصف القطر ${fmt(t.r ?? 0)} ✏️`, fn: async () => { const v = await form('نصف قطر الـ Fillet', [{ k: 'r', label: 'نصف القطر بالمتر (0 = ركن حاد)', type: 'num', value: String(t.r ?? 0) }]); const r = parseFloat(v && v.r); if (r >= 0) { t.r = r; S.set.filR = r; saveSet(); } refreshTool(); } }],
  draw(t) { if (t.a) { ctx.strokeStyle = '#ff4d6d'; ctx.lineWidth = 3; const [x1, y1] = w2s(t.a.A.x, t.a.A.y), [x2, y2] = w2s(t.a.B.x, t.a.B.y); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); } }
};
function norm(p, X) { const dx = p.x - X.x, dy = p.y - X.y, L = Math.hypot(dx, dy); return L < 1e-9 ? null : { x: dx / L, y: dy / L }; }
// يحرك طرف الخط عند المقطع المختار لنقطة T مع الاحتفاظ بالجزء اللي اتضغط عليه
function setEnd(o, pk, T) {
  const P = o.v; const i = pk.i, A = pk.A, B = pk.B;
  const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy || 1;
  const tc = ((pk.q.x - A.x) * dx + (pk.q.y - A.y) * dy) / L2, tT = ((T.x - A.x) * dx + (T.y - A.y) * dy) / L2;
  if (tT >= tc) o.v = [...P.slice(0, i + 1), { x: T.x, y: T.y }];
  else o.v = [{ x: T.x, y: T.y }, ...P.slice(i + 1)];
}

// ================= اختيار شكل مقفول (للفرز والكشف) =================
function polyAt(sx, sy) {
  const h = hitTest(sx, sy);
  if (h && h.obj != null) { const o = S.objs[h.obj]; if (o.t === 'area' || (o.t === 'line' && o.closed && o.v.length > 2)) return { P: o.v.map(res), oi: h.obj }; }
  if (S.D && S.show.drawing) {
    const [wx, wy] = s2w(sx, sy); const pi = pickPoly(S.D, wx, wy, snapR() / S.view.s);
    if (pi >= 0) { const poly = S.D.polys[pi]; const v = []; for (let k = 0; k < poly.p.length; k += 2) v.push({ x: poly.p[k], y: poly.p[k + 1] }); if (v.length > 2 && U.dist2(v[0], v[v.length - 1]) < 1e-6) v.pop(); if (poly.closed || v.length > 2 && U.dist2(v[0], v[v.length - 1]) < 1e-6) return { P: v }; }
  }
  return null;
}
const FED = U.FEDDAN, QIR = FED / 24, SAHM = QIR / 24;
const aU = a => `${fmt(a)} م² (${U.areaUnits(a)})`;
// قص مضلع بنصف مستوى: يحتفظ بالنقط اللي n·p <= c
function clipHalf(P, nx, ny, c) {
  const out = []; const n = P.length;
  for (let i = 0; i < n; i++) {
    const A = P[i], B = P[(i + 1) % n], da = nx * A.x + ny * A.y - c, db = nx * B.x + ny * B.y - c;
    if (da <= 0) out.push(A);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) { const t = da / (da - db); out.push({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t }); }
  }
  return out;
}
const pArea = P => P.length < 3 ? 0 : Math.abs(U.polyArea(P));
// الأجزاء اللي الخط n·p = c بيقطعها جوه المضلع
function chords(P, nx, ny, c) {
  const ux = -ny, uy = nx, xs = []; const n = P.length;
  for (let i = 0; i < n; i++) {
    const A = P[i], B = P[(i + 1) % n], da = nx * A.x + ny * A.y - c, db = nx * B.x + ny * B.y - c;
    if ((da < 0) !== (db < 0)) { const t = da / (da - db); const q = { x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t }; xs.push({ q, s: q.x * ux + q.y * uy }); }
  }
  xs.sort((a, b) => a.s - b.s); const out = [];
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i].q, xs[i + 1].q]);
  return out;
}
function bisect(f, lo, hi, target, it = 80) { let flo = f(lo) - target; for (let i = 0; i < it; i++) { const m = (lo + hi) / 2, fm = f(m) - target; if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else hi = m; } return (lo + hi) / 2; }

// ================= الفرز والتقسيم =================
TOOLS.split = {
  prompt: t => !t.P ? 'اضغط على حدود القطعة اللي عايز تقسمها' : t.mode === 'par' ? 'اضغط على الضلع اللي خط التقسيم هيبقى موازي له' : !t.Q ? 'اختر النقطة الثابتة اللي خط التقسيم هيعدي بيها' : 'اضغط جوه الجزء اللي عايزه ياخد المساحة المطلوبة',
  async pick(t, p) {
    if (!t.P) {
      const [sx, sy] = tapXY(p); const g = polyAt(sx, sy); if (!g) return toast('اضغط على خط شكل مقفول (قطعة)');
      t.P = g.P; t.oi = g.oi; const A = pArea(t.P);
      const v = await form(`تقسيم قطعة مساحتها ${aU(A)}`, [
        { k: 'mode', label: 'طريقة التقسيم', type: 'select', value: 'par', options: [['par', 'خط موازي لضلع'], ['pt', 'خط بيعدي بنقطة ثابتة']] },
        { k: 'n', label: 'عدد قطع متساوية (سيبها 1 لو هتكتب مساحة)', type: 'num', value: '1' },
        { type: 'row', items: [{ k: 'f', label: 'فدان', type: 'num' }, { k: 'q', label: 'قيراط', type: 'num' }, { k: 's', label: 'سهم', type: 'num' }] },
        { k: 'm', label: 'أو المساحة بالمتر المربع', type: 'num' }], 'التالي');
      if (!v) { t.P = null; return; }
      const n = Math.max(1, parseInt(v.n) || 1);
      const target = (parseFloat(v.f) || 0) * FED + (parseFloat(v.q) || 0) * QIR + (parseFloat(v.s) || 0) * SAHM + (parseFloat(v.m) || 0);
      if (n === 1 && !(target > 0 && target < A)) { t.P = null; return toast('اكتب مساحة أقل من مساحة القطعة'); }
      t.mode = v.mode; t.n = n; t.target = n > 1 ? A / n : target;
      if (n > 1 && t.mode === 'pt') { t.mode = 'par'; toast('التقسيم لقطع متساوية بيبقى موازي لضلع'); }
      return;
    }
    if (t.mode === 'par') {
      const P = t.P; let bi = 0, bd = Infinity;
      for (let i = 0; i < P.length; i++) { const A = P[i], B = P[(i + 1) % P.length]; const c = U.closestOnSeg(A.x, A.y, B.x, B.y, p.x, p.y); const d = Math.hypot(c.x - p.x, c.y - p.y); if (d < bd) { bd = d; bi = i; } }
      const A = P[bi], B = P[(bi + 1) % P.length], L = U.dist2(A, B); let nx = -(B.y - A.y) / L, ny = (B.x - A.x) / L;
      const cen = U.centroid(P); if (nx * (cen.x - A.x) + ny * (cen.y - A.y) < 0) { nx = -nx; ny = -ny; }
      // h = n·(p-A) ≥ 0 جوه القطعة؛ نحتفظ بـ h <= d → clipHalf بـ n و c = n·A + d
      const c0 = nx * A.x + ny * A.y; const hs = P.map(q => nx * q.x + ny * q.y - c0); const hmin = Math.min(...hs), hmax = Math.max(...hs);
      const f = d => pArea(clipHalf(P, nx, ny, c0 + d));
      const ds = []; for (let k = 1; k <= (t.n > 1 ? t.n - 1 : 1); k++) ds.push(bisect(f, hmin, hmax, t.target * k));
      return splitFinish(t, ds.map(d => ({ nx, ny, c: c0 + d })));
    }
    if (!t.Q) { t.Q = { x: p.x, y: p.y }; return; }
    const P = t.P, Q = t.Q, Sd = p;
    const g = th => { const nx = -Math.sin(th), ny = Math.cos(th); return { nx: -nx, ny: -ny, c: -(nx * Q.x + ny * Q.y) }; }; // نحتفظ بـ n·(p-Q) >= 0
    const f = th => { const h = g(th); return pArea(clipHalf(P, h.nx, h.ny, h.c)); };
    const N = 720, roots = []; let prev = f(0) - t.target;
    for (let i = 1; i <= N; i++) { const th = i / N * U.PI2, cur = f(th) - t.target; if ((cur < 0) !== (prev < 0)) roots.push(bisect(f, (i - 1) / N * U.PI2, th, t.target)); prev = cur; }
    if (!roots.length) { t.Q = null; return toast('مينفعش من النقطة دي — جرّب نقطة تانية'); }
    const ok = roots.find(th => { const h = g(th); const piece = clipHalf(P, h.nx, h.ny, h.c); return h.nx * Sd.x + h.ny * Sd.y - h.c <= 0 && inPoly(piece, Sd.x, Sd.y); }) ?? roots[0];
    return splitFinish(t, [g(ok)]);
  },
  buttons: t => [t.P && { t: 'قطعة تانية', fn: () => { t.P = t.Q = null; refreshTool(); } }],
  draw(t) {
    if (t.P) { strokePts(t.P, true); ctx.strokeStyle = '#ff4d6d'; ctx.lineWidth = 2.5; ctx.stroke(); }
    if (t.Q) markPicks([t.Q]);
  }
};
function splitFinish(t, lines) {
  const P = t.P; snapshot();
  const pieces = []; let prevH = null;
  for (const h of lines) { let pc = clipHalf(P, h.nx, h.ny, h.c); if (prevH) pc = clipHalf(pc, -prevH.nx, -prevH.ny, -prevH.c); pieces.push(pc); prevH = h; }
  let rest = P; for (const h of lines.slice(-1)) rest = clipHalf(P, -h.nx, -h.ny, -h.c); pieces.push(rest);
  const rows = []; const segs = [];
  lines.forEach(h => { for (const [a, b] of chords(P, h.nx, h.ny, h.c)) { segs.push([a, b]); S.objs.push({ t: 'line', v: [a, b], col: '#ff6b6b' }); } });
  if (t.oi != null && S.objs[t.oi] && S.objs[t.oi].t === 'area') S.objs.splice(t.oi, 1);
  pieces.forEach((pc, i) => { if (pc.length > 2) { S.objs.push({ t: 'area', v: pc.map(q => ({ x: q.x, y: q.y })) }); rows.push([`القطعة ${i + 1}`, aU(pArea(pc))]); } });
  segs.forEach((s, i) => rows.push([`خط التقسيم ${segs.length > 1 ? i + 1 : ''}`, `طول ${fmt(U.dist2(s[0], s[1]))} م`], ['  من', `E ${fmt(s[0].x)}  N ${fmt(s[0].y)}`], ['  إلى', `E ${fmt(s[1].x)}  N ${fmt(s[1].y)}`]));
  changed(); showResult('نتيجة التقسيم', rows);
  t.P = t.Q = null; t.oi = null;
}

// ================= كشف تحديد =================
TOOLS.report = {
  prompt: () => 'اضغط على حدود القطعة اللي عايز كشف تحديد ليها',
  async pick(t, p) { const [sx, sy] = tapXY(p); const g = polyAt(sx, sy); if (!g) return toast('اضغط على خط شكل مقفول'); await makeReport(g.P); },
  draw() { }
};
function reportCanvas(P0) {
  // ترتيب مع عقارب الساعة، والبداية من الركن الشمالي الغربي
  let P = P0.map(q => ({ x: q.x, y: q.y })); if (U.polyArea(P) > 0) P.reverse();
  let si = 0; P.forEach((q, i) => { if (q.y - q.x > P[si].y - P[si].x) si = i; }); P = [...P.slice(si), ...P.slice(0, si)];
  const names = P.map((q, i) => { const pt = S.points.find(s => Math.abs(s.e - q.x) < 0.005 && Math.abs(s.n - q.y) < 0.005); return pt ? String(pt.id) : String(i + 1); });
  const W = 1240, H = 1754, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#111'; g.direction = 'rtl'; g.textAlign = 'center';
  g.font = 'bold 46px sans-serif'; g.fillText('كشف تحديد', W / 2, 80);
  g.font = '24px sans-serif'; const m = pjMeta(S.pid); g.fillText(`${m ? m.name : ''} • ${new Date().toLocaleDateString('ar-EG')}`, W / 2, 122);
  g.strokeStyle = '#111'; g.lineWidth = 2; g.strokeRect(40, 150, W - 80, 700);
  // الرسم
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of P) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
  const sc = Math.min((W - 300) / (x1 - x0 || 1), 560 / (y1 - y0 || 1)); const ox = W / 2 - (x0 + x1) / 2 * sc, oy = 500 + (y0 + y1) / 2 * sc;
  const T = q => [ox + q.x * sc, oy - q.y * sc];
  g.beginPath(); P.forEach((q, i) => { const [x, y] = T(q); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.fillStyle = 'rgba(47,179,154,.12)'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#0b6b5a'; g.stroke();
  const cen = U.centroid(P); const [cx, cy] = T(cen);
  g.font = '20px sans-serif'; g.fillStyle = '#c0392b';
  P.forEach((q, i) => { const r = P[(i + 1) % P.length]; const [ax, ay] = T(q), [bx, by] = T(r); const mx = (ax + bx) / 2, my = (ay + by) / 2; let a = Math.atan2(by - ay, bx - ax); if (a > Math.PI / 2 || a < -Math.PI / 2) a += Math.PI; g.save(); g.translate(mx, my); g.rotate(a); g.fillText(fmt(U.dist2(q, r)), 0, -8); g.restore(); });
  g.font = 'bold 22px sans-serif'; g.fillStyle = '#111';
  P.forEach((q, i) => { const [x, y] = T(q); g.beginPath(); g.arc(x, y, 6, 0, U.PI2); g.fill(); const dx = x - cx, dy = y - cy, L = Math.hypot(dx, dy) || 1; g.fillText(names[i], x + dx / L * 24, y + dy / L * 24 + 8); });
  g.font = 'bold 26px sans-serif'; g.fillStyle = '#0b6b5a'; const A = pArea(P); g.fillText(`${fmt(A)} م²`, cx, cy + 8);
  // سهم الشمال
  g.fillStyle = '#111'; g.beginPath(); g.moveTo(110, 190); g.lineTo(95, 240); g.lineTo(110, 230); g.lineTo(125, 240); g.closePath(); g.fill(); g.font = 'bold 24px sans-serif'; g.fillText('N', 110, 268);
  // جدول الإحداثيات
  let y = 905; g.font = 'bold 26px sans-serif'; g.textAlign = 'right'; g.fillText('إحداثيات الأركان', W - 60, y); y += 20;
  const cols = [W - 60, W - 260, W - 560, W - 860]; const row = (cells, bold) => { g.font = (bold ? 'bold ' : '') + '22px sans-serif'; cells.forEach((c, i) => { g.textAlign = 'right'; g.fillText(c, cols[i], y + 30); }); g.strokeStyle = '#bbb'; g.lineWidth = 1; g.beginPath(); g.moveTo(60, y + 42); g.lineTo(W - 60, y + 42); g.stroke(); y += 42; };
  const n = P.length, many = n > 14;
  row(['النقطة', 'E شرقي', 'N شمالي', 'الضلع التالي'], true);
  P.forEach((q, i) => { if (y > H - 260) return; const r = P[(i + 1) % n]; row([names[i], fmt(q.x), fmt(q.y), `${names[i]}←${names[(i + 1) % n]}  ${fmt(U.dist2(q, r))} م  \u2066${fA(U.azimuth(q, r))}\u2069`]); });
  if (y > H - 260 && many) { g.font = '18px sans-serif'; g.fillText('(باقي الأركان في ملف CSV)', W - 60, y + 26); y += 30; }
  y += 30; g.font = 'bold 28px sans-serif'; g.textAlign = 'right'; g.fillStyle = '#0b6b5a';
  g.fillText(`المساحة: ${fmt(A)} م²  =  ${U.areaUnits(A)}`, W - 60, y + 20);
  g.fillStyle = '#111'; g.font = '22px sans-serif'; g.fillText(`المحيط: ${fmt(U.polyPerim(P, true))} م    •    عدد الأركان: ${n}`, W - 60, y + 62);
  g.font = '18px sans-serif'; g.textAlign = 'center'; g.fillStyle = '#777'; g.direction = 'ltr'; g.fillText('Masah DWG — Mahmoud A Zarzoura', W / 2, H - 40);
  return cv;
}
function jpegPDF(jpg, w, h) {
  const enc = s => new TextEncoder().encode(s); const parts = []; const offs = []; let len = 0;
  const add = b => { parts.push(b); len += b.length; };
  add(enc('%PDF-1.4\n'));
  const obj = (n, body) => { offs[n] = len; add(enc(`${n} 0 obj\n`)); for (const b of body) add(typeof b === 'string' ? enc(b) : b); add(enc('\nendobj\n')); };
  const PW = 595.28, PH = 841.89, cs = `q ${PW} 0 0 ${PH} 0 0 cm /Im0 Do Q`;
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>']);
  obj(3, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`]);
  obj(4, [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream']);
  obj(5, [`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`]);
  const xref = len; let x = `xref\n0 6\n0000000000 65535 f \n`; for (let i = 1; i <= 5; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
  add(enc(x + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`));
  const out = new Uint8Array(len); let o = 0; for (const b of parts) { out.set(b, o); o += b.length; } return out;
}
async function makeReport(P) {
  const cv = reportCanvas(P);
  const m = await menu('كشف تحديد', [{ ic: '📄', t: 'PDF', sub: 'للطباعة', v: 'pdf' }, { ic: '🖼️', t: 'صورة', sub: 'للواتساب', v: 'png' }, { ic: '📊', t: 'جدول CSV', v: 'csv' }]);
  if (!m) return;
  const bn = baseName() + '-كشف-تحديد';
  if (m.v === 'csv') { let Q = P.map(q => ({ x: q.x, y: q.y })); const s = 'Point,E,N\n' + Q.map((q, i) => `${i + 1},${q.x.toFixed(3)},${q.y.toFixed(3)}`).join('\n') + `\nArea m2,${pArea(Q).toFixed(3)}\n`; return exportData(bn + '.csv', '﻿' + s, 'text/csv'); }
  const url = cv.toDataURL(m.v === 'pdf' ? 'image/jpeg' : 'image/png', 0.92); const bytes = U.bytesFromB64(url.split(',')[1]);
  if (m.v === 'png') return exportData(bn + '.png', bytes, 'image/png');
  return exportData(bn + '.pdf', jpegPDF(bytes, cv.width, cv.height), 'application/pdf');
}

// ================= تحويل الإحداثيات بين الأحزمة =================
async function crsConvert() {
  const opts = Object.entries(GEO.CRS).map(([k, c]) => [k, c.t]);
  const v = await form('تحويل الإحداثيات', [
    { k: 'from', label: 'من نظام', type: 'select', value: S.crs || 'red', options: opts },
    { k: 'to', label: 'إلى نظام', type: 'select', value: 'utm36', options: opts },
    { k: 'how', label: 'هعمل إيه بالنتيجة', type: 'select', value: 'csv', options: [['csv', 'تصدير ملف CSV بالإحداثيات الجديدة'], ['apply', 'تحويل نقط ورسومات المشروع نفسه']] }], 'تحويل');
  if (!v || v.from === v.to) return;
  if (!S.points.length && v.how === 'csv') return toast('مفيش نقط');
  const cv = (x, y) => { const ll = GEO.unproject(x, y, v.from); const r = GEO.project(ll.lat, ll.lon, v.to); return { x: r.e, y: r.n }; };
  if (v.how === 'csv') {
    const rows = S.points.map(p => { const q = cv(p.e, p.n); return `${p.id},${q.x.toFixed(3)},${q.y.toFixed(3)},${(+p.z || 0).toFixed(3)},${p.code || ''}`; });
    return exportData(`${baseName()}-${v.to}.csv`, 'P,E,N,Z,Code\n' + rows.join('\n'), 'text/csv');
  }
  if (!(await confirmBox('هيتم تغيير إحداثيات كل النقط والرسومات المضافة (اللوحة نفسها مش هتتحرك). تقدر ترجع بالتراجع. نكمل؟', 'تحويل'))) return;
  snapshot();
  for (const p of S.points) { const q = cv(p.e, p.n); p.e = q.x; p.n = q.y; }
  const walk = o => { if (!o || typeof o !== 'object') return; if (Array.isArray(o)) return o.forEach(walk); if (typeof o.x === 'number' && typeof o.y === 'number' && o.p == null) { const q = cv(o.x, o.y); o.x = q.x; o.y = q.y; } for (const k of ['a', 'b', 'c', 'v']) if (o[k]) walk(o[k]); };
  S.objs.forEach(walk); S.crs = v.to; reindex(); changed(); zoomExtents();
  toast('تم التحويل — الدقة حوالي متر بسبب معاملات التحويل التقريبية', 5000);
}

// ================= الميزانية وحساب الحفر والردم =================
function delaunay(pts) {
  const n = pts.length; if (n < 3) return [];
  let mx = 0, my = 0; for (const p of pts) { mx += p.x; my += p.y; } mx /= n; my /= n;
  const X = pts.map(p => p.x - mx), Y = pts.map(p => p.y - my);
  let r = 0; for (let i = 0; i < n; i++) r = Math.max(r, Math.abs(X[i]), Math.abs(Y[i])); r = r * 20 + 1;
  X.push(-r, r, 0); Y.push(-r, -r, r);
  let tris = [mkT(n, n + 1, n + 2)];
  function mkT(a, b, c) { const ax = X[a], ay = Y[a], bx = X[b], by = Y[b], cx = X[c], cy = Y[c]; const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by)); const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d, uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d; return { a, b, c, x: ux, y: uy, r2: (ax - ux) ** 2 + (ay - uy) ** 2 }; }
  for (let i = 0; i < n; i++) {
    const px = X[i], py = Y[i], bad = [], keep = [];
    for (const t of tris) ((px - t.x) ** 2 + (py - t.y) ** 2 < t.r2 ? bad : keep).push(t);
    const ed = new Map(); const k = (a, b) => a < b ? a + ',' + b : b + ',' + a;
    for (const t of bad) for (const [a, b] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]]) { const kk = k(a, b); if (ed.has(kk)) ed.set(kk, null); else ed.set(kk, [a, b]); }
    tris = keep; for (const e of ed.values()) if (e) tris.push(mkT(e[0], e[1], i));
  }
  return tris.filter(t => t.a < n && t.b < n && t.c < n).map(t => [t.a, t.b, t.c]);
}
// حجم الجزء الموجب من h فوق مثلث (h خطي)
function triVol(P, h) {
  const poly = []; for (let i = 0; i < 3; i++) { const j = (i + 1) % 3; if (h[i] >= 0) poly.push([P[i].x, P[i].y, h[i]]); if ((h[i] < 0) !== (h[j] < 0)) { const t = h[i] / (h[i] - h[j]); poly.push([P[i].x + (P[j].x - P[i].x) * t, P[i].y + (P[j].y - P[i].y) * t, 0]); } }
  let v = 0; for (let i = 1; i + 1 < poly.length; i++) { const a = poly[0], b = poly[i], c = poly[i + 1]; const ar = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2; v += ar * (a[2] + b[2] + c[2]) / 3; }
  return v;
}
TOOLS.vol = {
  prompt: () => 'اضغط على حدود المنطقة، أو اختار «كل النقط»',
  async pick(t, p) { const [sx, sy] = tapXY(p); const g = polyAt(sx, sy); if (!g) return toast('اضغط على خط شكل مقفول'); await volCalc(g.P); },
  buttons: () => [{ t: 'كل النقط', pri: true, fn: () => volCalc(null) }],
  draw() { }
};
async function volCalc(B) {
  const zs = S.points.filter(p => p.z != null && !isNaN(+p.z));
  const avg = zs.length ? zs.reduce((a, p) => a + +p.z, 0) / zs.length : 0;
  const v = await form('حساب الحفر والردم', [
    { k: 'lvl', label: 'منسوب التصميم (التسوية)', type: 'num', value: (S.set.volL ?? avg).toFixed(3) },
    { k: 'z0', label: 'تجاهل النقط اللي منسوبها صفر', type: 'checkbox', value: true }], 'احسب');
  if (!v) return;
  const L = parseFloat(v.lvl); if (isNaN(L)) return; S.set.volL = L; saveSet();
  let pts = zs.filter(p => !(v.z0 && +p.z === 0)).map(p => ({ x: p.e, y: p.n, z: +p.z }));
  if (B) { const bb = B; pts = pts.filter(p => inPoly(bb, p.x, p.y)); }
  if (pts.length < 3) return toast('محتاج 3 نقط على الأقل ليها منسوب');
  if (pts.length > 6000) return toast('عدد النقط كبير قوي (أكتر من 6000)');
  busy(true, 'جاري الحساب…'); await new Promise(r => setTimeout(r, 30));
  const T = delaunay(pts); let cut = 0, fill = 0, area = 0;
  for (const [a, b, c] of T) {
    const P = [pts[a], pts[b], pts[c]];
    if (B) { const cx = (P[0].x + P[1].x + P[2].x) / 3, cy = (P[0].y + P[1].y + P[2].y) / 3; if (!inPoly(B, cx, cy)) continue; }
    const h = P.map(q => q.z - L); cut += triVol(P, h); fill += triVol(P, h.map(x => -x)); area += Math.abs(U.polyArea(P));
  }
  busy(false);
  const z = pts.map(p => p.z);
  showResult('الحفر والردم', [['عدد النقط', String(pts.length)], ['أعلى / أقل منسوب', `${fmt(Math.max(...z))} / ${fmt(Math.min(...z))}`], ['متوسط المنسوب', fmt(z.reduce((a, b) => a + b, 0) / z.length)], ['منسوب التصميم', fmt(L)], ['المساحة', `${fmt(area)} م²`], ['🔻 حفر', `${fmt(cut)} م³`], ['🔺 ردم', `${fmt(fill)} م³`], ['الصافي', Math.abs(cut - fill) < 0.01 ? 'متعادل' : `${fmt(Math.abs(cut - fill))} م³ ${cut > fill ? 'زيادة حفر' : 'زيادة ردم'}`]]);
}

// ================= كميات بين رفعين (سطح لسطح — TIN مع TIN بالظبط) =================
// الطريقة: سطح مثلثات لكل رفع، وتقاطع كل مثلث من الأول مع كل مثلث من التاني (+ الحدود)
// جوه كل قطعة السطحين خطيين فالفرق خطي ← حجم الحفر والردم بالظبط من غير تقريب شبكة
const VQ = { A: null, B: null, opt: { z0: true, trim: false, trimK: 0, bnd: 'auto', base: 'B' }, bnd: null, map: null, res: null };
function vqClean(raw, z0) {
  const m = new Map(); let noZ = 0, dup = 0;
  for (const p of raw) {
    const x = +p.e, y = +p.n, z = +p.z;
    if (!isFinite(x) || !isFinite(y)) continue;
    if (!isFinite(z) || (z0 && z === 0)) { noZ++; continue; }
    const k = Math.round(x * 1000) + ',' + Math.round(y * 1000);
    const o = m.get(k); if (o) { o.z = (o.z * o.n + z) / (o.n + 1); o.n++; dup++; } else m.set(k, { x, y, z, n: 1, id: p.id });
  }
  return { pts: [...m.values()], noZ, dup };
}
// سطح مثلثات + قص المثلثات الطويلة على الأطراف
function vqTIN(pts, ox, oy, trimOn, trimK) {
  const n = pts.length; const X = new Float64Array(n), Y = new Float64Array(n), Z = new Float64Array(n);
  const co = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) { X[i] = pts[i].x - ox; Y[i] = pts[i].y - oy; Z[i] = pts[i].z; co[2 * i] = X[i]; co[2 * i + 1] = Y[i]; }
  const d = new Delaunator(co); const T = d.triangles, HE = d.halfedges, nt = T.length / 3;
  const el = (a, b) => Math.hypot(X[a] - X[b], Y[a] - Y[b]);
  const L = []; for (let e = 0; e < T.length; e++) if (HE[e] < e) L.push(el(T[e], T[e % 3 === 2 ? e - 2 : e + 1]));
  L.sort((a, b) => a - b); const med = L.length ? L[L.length >> 1] : 1;
  const alive = new Uint8Array(nt).fill(1);
  for (let t = 0; t < nt; t++) { const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2]; const ar = (X[b] - X[a]) * (Y[c] - Y[a]) - (X[c] - X[a]) * (Y[b] - Y[a]); if (Math.abs(ar) < 1e-9) alive[t] = 0; }
  const lim = trimOn ? (trimK > 0 ? trimK : Math.max(med * 10, L[Math.floor(L.length * 0.995)] || 0)) : Infinity;
  let trimmed = 0;
  if (isFinite(lim)) {
    const q = []; for (let e = 0; e < T.length; e++) if (HE[e] === -1) q.push((e / 3) | 0);
    while (q.length) {
      const t = q.pop(); if (!alive[t]) continue;
      const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
      let open = false; for (let k = 0; k < 3; k++) { const o = HE[3 * t + k]; if (o === -1 || !alive[(o / 3) | 0]) open = true; }
      if (!open || Math.max(el(a, b), el(b, c), el(c, a)) <= lim) continue;
      alive[t] = 0; trimmed++;
      for (let k = 0; k < 3; k++) { const o = HE[3 * t + k]; if (o !== -1 && alive[(o / 3) | 0]) q.push((o / 3) | 0); }
    }
  }
  const tri = []; for (let t = 0; t < nt; t++) if (alive[t]) tri.push(T[3 * t], T[3 * t + 1], T[3 * t + 2]);
  const tr = new Uint32Array(tri), m = tr.length / 3;
  // معادلة المستوى لكل مثلث z = a x + b y + c
  const PL = new Float64Array(m * 3), BB = new Float64Array(m * 4); let area = 0;
  for (let t = 0; t < m; t++) {
    const i = tr[3 * t], j = tr[3 * t + 1], k = tr[3 * t + 2];
    const x1 = X[j] - X[i], y1 = Y[j] - Y[i], z1 = Z[j] - Z[i], x2 = X[k] - X[i], y2 = Y[k] - Y[i], z2 = Z[k] - Z[i];
    const den = x1 * y2 - x2 * y1; const a = (z1 * y2 - z2 * y1) / den, b = (x1 * z2 - x2 * z1) / den;
    PL[3 * t] = a; PL[3 * t + 1] = b; PL[3 * t + 2] = Z[i] - a * X[i] - b * Y[i];
    BB[4 * t] = Math.min(X[i], X[j], X[k]); BB[4 * t + 1] = Math.min(Y[i], Y[j], Y[k]); BB[4 * t + 2] = Math.max(X[i], X[j], X[k]); BB[4 * t + 3] = Math.max(Y[i], Y[j], Y[k]);
    area += Math.abs(den) / 2;
  }
  return { X, Y, Z, tr, m, PL, BB, med, lim, trimmed, area, n };
}
// قص مضلع محدب بمثلث (أي اتجاه)
function vqClip(P, ax, ay, bx, by, cx, cy) {
  const s = ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) > 0 ? 1 : -1;
  const E = [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]];
  let out = P;
  for (const [px, py, qx, qy] of E) {
    if (out.length < 6) return [];
    const inp = out; out = [];
    const ex = qx - px, ey = qy - py; const side = (x, y) => s * (ex * (y - py) - ey * (x - px));
    const k = inp.length;
    for (let i = 0; i < k; i += 2) {
      const x1 = inp[i], y1 = inp[i + 1], j = (i + 2) % k, x2 = inp[j], y2 = inp[j + 1];
      const d1 = side(x1, y1), d2 = side(x2, y2);
      if (d1 >= -1e-12) out.push(x1, y1);
      if ((d1 >= -1e-12) !== (d2 >= -1e-12)) { const t = d1 / (d1 - d2); out.push(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t); }
    }
  }
  return out.length >= 6 ? out : [];
}
// حجم ومساحة الجزء الموجب من h الخطي فوق مثلث
function vqTriVA(x0, y0, h0, x1, y1, h1, x2, y2, h2) {
  const P = [[x0, y0, h0], [x1, y1, h1], [x2, y2, h2]], poly = [];
  for (let i = 0; i < 3; i++) { const a = P[i], b = P[(i + 1) % 3]; if (a[2] >= 0) poly.push(a); if ((a[2] < 0) !== (b[2] < 0)) { const t = a[2] / (a[2] - b[2]); poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0]); } }
  let v = 0, ar = 0;
  for (let i = 1; i + 1 < poly.length; i++) { const a = poly[0], b = poly[i], c = poly[i + 1]; const s = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2; ar += s; v += s * (a[2] + b[2] + c[2]) / 3; }
  return [v, ar];
}
// تقسيم مضلع الحدود لمثلثات (ear clipping)
function vqEar(P) {
  const n = P.length; if (n < 3) return [];
  let ar = 0; for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; ar += a.x * b.y - b.x * a.y; }
  const idx = [...Array(n).keys()]; if (ar < 0) idx.reverse();
  const out = []; let guard = 0;
  const cr = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  while (idx.length > 3 && guard++ < n * n) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = P[idx[(i + idx.length - 1) % idx.length]], b = P[idx[i]], c = P[idx[(i + 1) % idx.length]];
      if (cr(a, b, c) <= 1e-12) continue;
      let inside = false;
      for (const j of idx) { const p = P[j]; if (p === a || p === b || p === c) continue; if (cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0) { inside = true; break; } }
      if (inside) continue;
      out.push([a, b, c]); idx.splice(i, 1); cut = true; break;
    }
    if (!cut) break;
  }
  if (idx.length === 3) out.push(idx.map(i => P[i]));
  return out;
}
// الحساب نفسه
function vqCompute(A, B, opt, bnd) {
  let ox = 0, oy = 0; for (const p of A.pts) { ox += p.x; oy += p.y; } ox /= A.pts.length; oy /= A.pts.length;
  ox = Math.round(ox); oy = Math.round(oy);
  const tA = vqTIN(A.pts, ox, oy, opt.trim, opt.trimK);
  const tB = B.flat == null ? vqTIN(B.pts, ox, oy, opt.trim, opt.trimK) : null;
  // الحدود
  let BT = null;
  if (bnd && bnd.length > 2) BT = vqEar(bnd.map(p => ({ x: p.x - ox, y: p.y - oy }))).map(([a, b, c]) => ({ a, b, c, bb: [Math.min(a.x, b.x, c.x), Math.min(a.y, b.y, c.y), Math.max(a.x, b.x, c.x), Math.max(a.y, b.y, c.y)] }));
  // فهرس مكاني لمثلثات الرفع التاني
  let cs = 1, H = null;
  if (tB) {
    cs = Math.max(tB.med * 2, 0.05); H = new Map();
    for (let t = 0; t < tB.m; t++) { const b = tB.BB.subarray(4 * t, 4 * t + 4); for (let i = Math.floor(b[0] / cs); i <= Math.floor(b[2] / cs); i++) for (let j = Math.floor(b[1] / cs); j <= Math.floor(b[3] / cs); j++) { const k = i * 1048576 + j; let l = H.get(k); if (!l) H.set(k, l = []); l.push(t); } }
  }
  const stamp = tB ? new Int32Array(tB.m).fill(-1) : null;
  const R = { cutV: 0, fillV: 0, cutA: 0, fillA: 0, area: 0, zA: 0, zB: 0, zAmin: Infinity, zAmax: -Infinity, zBmin: Infinity, zBmax: -Infinity, dmax: 0, dmin: 0, cells: 0 };
  const cells = [];
  const doPoly = (P, pa, pb) => {
    const k = P.length / 2;
    const za = [], zb = [], d = [];
    for (let i = 0; i < k; i++) {
      const x = P[2 * i], y = P[2 * i + 1];
      const a = tA.PL[3 * pa] * x + tA.PL[3 * pa + 1] * y + tA.PL[3 * pa + 2];
      const b = tB ? tB.PL[3 * pb] * x + tB.PL[3 * pb + 1] * y + tB.PL[3 * pb + 2] : B.flat;
      za.push(a); zb.push(b); d.push(b - a);
      if (a < R.zAmin) R.zAmin = a; if (a > R.zAmax) R.zAmax = a; if (b < R.zBmin) R.zBmin = b; if (b > R.zBmax) R.zBmax = b;
      if (b - a > R.dmax) R.dmax = b - a; if (b - a < R.dmin) R.dmin = b - a;
    }
    let ar = 0, dsum = 0;
    for (let i = 1; i + 1 < k; i++) {
      const x0 = P[0], y0 = P[1], x1 = P[2 * i], y1 = P[2 * i + 1], x2 = P[2 * i + 2], y2 = P[2 * i + 3];
      const s = Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) / 2; if (s < 1e-12) continue;
      ar += s; R.zA += s * (za[0] + za[i] + za[i + 1]) / 3; R.zB += s * (zb[0] + zb[i] + zb[i + 1]) / 3;
      const f = vqTriVA(x0, y0, d[0], x1, y1, d[i], x2, y2, d[i + 1]), c = vqTriVA(x0, y0, -d[0], x1, y1, -d[i], x2, y2, -d[i + 1]);
      R.fillV += f[0]; R.fillA += f[1]; R.cutV += c[0]; R.cutA += c[1];
      dsum += s * (d[0] + d[i] + d[i + 1]) / 3;
    }
    if (ar <= 0) return;
    R.area += ar; R.cells++;
    if (cells.length < 120000) cells.push({ P: Float64Array.from(P), d: dsum / ar });
  };
  const withBnd = (P, pa, pb, bb) => {
    if (!BT) return doPoly(P, pa, pb);
    for (const t of BT) {
      if (t.bb[0] > bb[2] || t.bb[2] < bb[0] || t.bb[1] > bb[3] || t.bb[3] < bb[1]) continue;
      const Q = vqClip(P, t.a.x, t.a.y, t.b.x, t.b.y, t.c.x, t.c.y); if (Q.length) doPoly(Q, pa, pb);
    }
  };
  for (let t = 0; t < tA.m; t++) {
    const i = tA.tr[3 * t], j = tA.tr[3 * t + 1], k = tA.tr[3 * t + 2];
    const P = [tA.X[i], tA.Y[i], tA.X[j], tA.Y[j], tA.X[k], tA.Y[k]], bb = tA.BB.subarray(4 * t, 4 * t + 4);
    if (!tB) { withBnd(P, t, -1, bb); continue; }
    for (let ii = Math.floor(bb[0] / cs); ii <= Math.floor(bb[2] / cs); ii++) for (let jj = Math.floor(bb[1] / cs); jj <= Math.floor(bb[3] / cs); jj++) {
      const l = H.get(ii * 1048576 + jj); if (!l) continue;
      for (const u of l) {
        if (stamp[u] === t) continue; stamp[u] = t;
        const b = tB.BB; if (b[4 * u] > bb[2] || b[4 * u + 2] < bb[0] || b[4 * u + 1] > bb[3] || b[4 * u + 3] < bb[1]) continue;
        const a2 = tB.tr[3 * u], b2 = tB.tr[3 * u + 1], c2 = tB.tr[3 * u + 2];
        const Q = vqClip(P, tB.X[a2], tB.Y[a2], tB.X[b2], tB.Y[b2], tB.X[c2], tB.Y[c2]);
        if (Q.length) { const qb = [Infinity, Infinity, -Infinity, -Infinity]; for (let q = 0; q < Q.length; q += 2) { if (Q[q] < qb[0]) qb[0] = Q[q]; if (Q[q] > qb[2]) qb[2] = Q[q]; if (Q[q + 1] < qb[1]) qb[1] = Q[q + 1]; if (Q[q + 1] > qb[3]) qb[3] = Q[q + 1]; } withBnd(Q, t, u, qb); }
      }
    }
  }
  if (R.area > 0) { R.zA /= R.area; R.zB /= R.area; }
  R.net = R.fillV - R.cutV; R.tA = tA; R.tB = tB; R.ox = ox; R.oy = oy; R.cellsList = cells;
  return R;
}
// قراءة ملف رفع
async function vqLoadFile(ref) {
  const f = await pickFile('.sdr,.gsi,.csv,.txt,.xyz,.pts,.asc,.dat,*/*'); if (!f) return null;
  const text = U.decodeText(f.bytes), fmtName = PT.detectFormat(text, f.name);
  let raw = [], order = 'NE';
  const rd = ord => {
    if (fmtName === 'sdr') { const sd = PT.parseSDR(text); return sd.finish(ord || sd.headerOrder || 'NE').points; }
    if (fmtName === 'gsi') { const p = PT.parseGSI(text); return ord === 'EN' ? p.map(q => ({ ...q, n: q.e, e: q.n })) : p; }
    let best = []; for (const o of ['PNEZD', 'PENZD', 'PNEZ', 'PENZ', 'NEZ', 'ENZ']) { const p = PT.parseCSV(text, o); const zc = p.filter(q => +q.z).length; if (zc > best.zc || best.zc == null) { best = p; best.zc = zc; best.o = o; } if (zc === p.length && p.length) break; }
    return best;
  };
  raw = rd();
  if (fmtName === 'sdr') { const sd = PT.parseSDR(text); order = sd.headerOrder || 'NE'; }
  // تخمين ترتيب N/E من المرجع (الرفع التاني أو اللوحة أو نقط المشروع)
  const refE = ref ? { x0: ref.bb[0], y0: ref.bb[1], x1: ref.bb[2], y1: ref.bb[3] } : (S.D ? S.D.ext : (S.points.length ? ptsExt(S.points) : null));
  let swapped = false;
  if (refE && PT.guessSwap(raw, refE)) { raw = raw.map(q => ({ ...q, n: q.e, e: q.n })); swapped = true; }
  return { name: f.name, fmt: fmtName, raw, swapped };
}
function vqSurf(name, raw, z0) {
  const c = vqClean(raw, z0); const P = c.pts;
  if (P.length < 3) return { err: `«${name}» فيه ${P.length} نقطة بس ليها منسوب — محتاج 3 على الأقل` };
  const bb = [Infinity, Infinity, -Infinity, -Infinity]; let zmin = Infinity, zmax = -Infinity;
  for (const p of P) { if (p.x < bb[0]) bb[0] = p.x; if (p.x > bb[2]) bb[2] = p.x; if (p.y < bb[1]) bb[1] = p.y; if (p.y > bb[3]) bb[3] = p.y; if (p.z < zmin) zmin = p.z; if (p.z > zmax) zmax = p.z; }
  return { name, raw, pts: P, noZ: c.noZ, dup: c.dup, bb, zmin, zmax };
}
const vqDesc = s => !s ? '<span class="muted">لسه ماختارتش</span>' : s.flat != null ? `منسوب ثابت <b dir="ltr">${fmt(s.flat)}</b>` : `<b>${U.esc(s.name)}</b><br><span class="muted" dir="rtl">${s.pts.length} نقطة • المناسيب من ${fmt(s.zmin)} لـ ${fmt(s.zmax)}${s.noZ ? ` • ${s.noZ} من غير منسوب اتشالت` : ''}${s.dup ? ` • ${s.dup} مكررة اتدمجت` : ''}${s.swapped ? ' • اتعكس N/E تلقائي' : ''}</span>`;
async function vqPick(which) {
  const isB = which === 'B';
  const items = [{ ic: '📄', t: 'ملف رفع', sub: 'SDR / GSI / CSV / TXT', v: 'file' }, { ic: '📍', t: 'نقط المشروع', sub: `${S.points.filter(p => isFinite(+p.z) && +p.z !== 0).length} نقطة ليها منسوب`, v: 'proj' }];
  if (S.points.some(p => p.code)) items.push({ ic: '🏷️', t: 'نقط المشروع بكود معين', v: 'code' });
  if (isB) items.push({ ic: '📏', t: 'منسوب تصميم ثابت', sub: 'تسوية على منسوب واحد', v: 'flat' });
  const m = await menu(isB ? 'الرفع التاني (بعد الردم / الحفر)' : 'الرفع الأول (الأرض الطبيعية)', items); if (!m) return;
  const other = isB ? VQ.A : VQ.B;
  if (m.v === 'file') {
    const r = await vqLoadFile(other && other.bb ? other : null); if (!r) return;
    const s = vqSurf(r.name, r.raw, VQ.opt.z0); if (s.err) return toast(s.err, 5000);
    s.swapped = r.swapped; s.fmt = r.fmt; VQ[which] = s;
  } else if (m.v === 'proj' || m.v === 'code') {
    let pts = S.points;
    if (m.v === 'code') { const codes = [...new Set(S.points.map(p => p.code).filter(Boolean))]; const c = await menu('اختار الكود', codes.slice(0, 40).map(c => ({ t: c, sub: `${S.points.filter(p => p.code === c).length} نقطة`, v: c }))); if (!c) return; pts = pts.filter(p => p.code === c.v); }
    const s = vqSurf(m.v === 'code' ? 'نقط كود ' + pts[0].code : 'نقط المشروع', pts, VQ.opt.z0); if (s.err) return toast(s.err, 5000); VQ[which] = s;
  } else if (m.v === 'flat') {
    const av = VQ.A ? (VQ.A.zmin + VQ.A.zmax) / 2 : 0;
    const v = await form('منسوب التصميم', [{ k: 'l', label: 'المنسوب', type: 'num', value: (S.set.volL ?? av).toFixed(3) }], 'تمام'); if (!v) return;
    const L = parseFloat(v.l); if (!isFinite(L)) return; S.set.volL = L; saveSet(); VQ.B = { flat: L, name: 'منسوب ' + fmt(L) };
  }
}
function vqSwapNE(which) { const s = VQ[which]; if (!s || s.flat != null) return; const n = vqSurf(s.name, s.raw.map(q => ({ ...q, n: q.e, e: q.n })), VQ.opt.z0); n.swapped = !s.swapped; VQ[which] = n; }
function vqOpen() {
  const o = VQ.opt;
  const s = sheet('⛰️ كميات بين رفعين', `
    <div class="muted" style="margin-bottom:8px">حفر وردم بين رفع الأرض الطبيعية ورفع بعد الشغل — سطح مثلثات لكل رفع والفرق بينهم بالظبط</div>
    <div class="fld"><label>١) الرفع الأول — الأرض الطبيعية (قبل)</label><div class="vqs" id="vqA">${vqDesc(VQ.A)}</div><div class="row2"><button class="btn" id="vqPA">${VQ.A ? 'تغيير' : 'اختار'}</button><button class="btn" id="vqSA" ${VQ.A && VQ.A.flat == null ? '' : 'disabled'}>⇄ عكس N/E</button></div></div>
    <div class="fld"><label>٢) الرفع التاني — بعد الردم أو الحفر</label><div class="vqs" id="vqB">${vqDesc(VQ.B)}</div><div class="row2"><button class="btn" id="vqPB">${VQ.B ? 'تغيير' : 'اختار'}</button><button class="btn" id="vqSB" ${VQ.B && VQ.B.flat == null ? '' : 'disabled'}>⇄ عكس N/E</button></div><div style="margin-top:8px;display:flex;gap:6px;align-items:center"><span style="white-space:nowrap">📏 أو منسوب تصميم:</span><input id="vqFL" type="number" inputmode="decimal" step="any" placeholder="مثلاً 55" value="${VQ.B && VQ.B.flat != null ? VQ.B.flat : ''}" style="flex:1"></div></div>
    <div class="fld"><label>حدود الحساب</label><div class="seg" id="vqBn"><button data-v="auto">المنطقة المشتركة (تلقائي)</button><button data-v="draw">حدود من اللوحة</button></div></div>
    <div class="fld"><label><input type="checkbox" id="vqTr" ${o.trim ? 'checked' : ''}> قص المثلثات الطويلة على أطراف الرفع</label><input id="vqTk" type="number" inputmode="decimal" placeholder="أقصى طول ضلع (م) — فاضي = تلقائي" value="${o.trimK || ''}"></div>
    <div class="fld"><label><input type="checkbox" id="vqZ0" ${o.z0 ? 'checked' : ''}> تجاهل النقط اللي منسوبها صفر</label></div>
    <div class="acts"><button class="btn" data-close>إلغاء</button><button class="btn pri" id="vqGo">احسب الكميات</button></div>`);
  const seg = () => s.querySelectorAll('#vqBn button').forEach(b => b.classList.toggle('on', o.bnd === b.dataset.v));
  s.querySelectorAll('#vqBn button').forEach(b => b.onclick = () => { o.bnd = b.dataset.v; seg(); }); seg();
  const rd = () => { { const fv = s.querySelector('#vqFL').value.trim(), L = parseFloat(fv); if (fv !== '' && isFinite(L)) { if (!(VQ.B && VQ.B.flat === L)) { VQ.B = { flat: L, name: 'منسوب ' + fmt(L) }; S.set.volL = L; saveSet(); } } else if (fv === '' && VQ.B && VQ.B.flat != null) VQ.B = null; } o.trim = s.querySelector('#vqTr').checked; o.trimK = parseFloat(s.querySelector('#vqTk').value) || 0; const z0 = s.querySelector('#vqZ0').checked; if (z0 !== o.z0) { o.z0 = z0; for (const w of ['A', 'B']) { const q = VQ[w]; if (q && q.raw) { const n = vqSurf(q.name, q.raw, z0); if (!n.err) { n.swapped = q.swapped; VQ[w] = n; } } } } };
  s.querySelector('#vqPA').onclick = async () => { rd(); await vqPick('A'); vqOpen(); };
  s.querySelector('#vqFL').oninput = () => { rd(); s.querySelector('#vqB').innerHTML = vqDesc(VQ.B); };
  s.querySelector('#vqPB').onclick = async () => { rd(); await vqPick('B'); vqOpen(); };
  s.querySelector('#vqSA').onclick = () => { rd(); vqSwapNE('A'); vqOpen(); };
  s.querySelector('#vqSB').onclick = () => { rd(); vqSwapNE('B'); vqOpen(); };
  s.querySelector('#vqGo').onclick = () => {
    rd();
    if (!VQ.A) return toast('اختار الرفع الأول');
    if (!VQ.B) return toast('اختار الرفع التاني');
    closeSheet();
    if (o.bnd === 'draw') { setTool('vqbnd'); return; }
    vqRun(null);
  };
}
TOOLS.vqbnd = {
  prompt: () => 'اضغط على شكل مقفول (حدود الأرض) في اللوحة',
  async pick(t, p) { const [sx, sy] = tapXY(p); const g = polyAt(sx, sy); if (!g) return toast('اضغط على خط شكل مقفول'); setTool('select'); vqRun(g.P); },
  buttons: () => [{ t: 'من غير حدود', fn: () => { setTool('select'); vqRun(null); } }],
  draw() { }
};
async function vqRun(bnd) {
  const A = VQ.A, B = VQ.B;
  if (B.flat == null) {
    const ov = !(A.bb[0] > B.bb[2] || A.bb[2] < B.bb[0] || A.bb[1] > B.bb[3] || A.bb[3] < B.bb[1]);
    if (!ov) return toast('الرفعين مش فوق بعض — جرّب «⇄ عكس N/E» لواحد منهم أو اتأكد إنهم نفس نظام الإحداثيات', 6000);
  }
  busy(true, 'بنعمل أسطح المثلثات ونحسب…'); await new Promise(r => setTimeout(r, 40));
  let R; const t0 = performance.now();
  try { R = vqCompute(A, B, VQ.opt, bnd); } catch (e) { busy(false); console.error(e); return toast('حصل خطأ في الحساب: ' + e.message, 6000); }
  busy(false); R.ms = Math.round(performance.now() - t0);
  if (!(R.area > 0)) return toast('مفيش منطقة مشتركة بين الرفعين' + (bnd ? ' جوه الحدود' : ''), 5000);
  VQ.res = R; VQ.bnd = bnd; VQ.map = { cells: R.cellsList, ox: R.ox, oy: R.oy, dmax: Math.max(Math.abs(R.dmin), Math.abs(R.dmax), 0.01) };
  // زووم على المنطقة
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const c of R.cellsList) for (let i = 0; i < c.P.length; i += 2) { if (c.P[i] < x0) x0 = c.P[i]; if (c.P[i] > x1) x1 = c.P[i]; if (c.P[i + 1] < y0) y0 = c.P[i + 1]; if (c.P[i + 1] > y1) y1 = c.P[i + 1]; }
  if (isFinite(x0)) zoomTo({ x0: x0 + R.ox, y0: y0 + R.oy, x1: x1 + R.ox, y1: y1 + R.oy }, 0.12);
  updateEmpty(); redraw(); vqShow();
}
// منسوب التعادل: الحفر = الردم (بالتنصيف)
function vqBalance() {
  const A = VQ.A, opt = { ...VQ.opt }; let lo = A.zmin, hi = A.zmax, R = null;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; R = vqCompute(A, { flat: m }, opt, VQ.bnd); if (R.net > 0) hi = m; else lo = m; if (hi - lo < 0.0002) break; }
  return { L: (lo + hi) / 2, R };
}
function vqRows() {
  const R = VQ.res, A = VQ.A, B = VQ.B;
  const net = R.net;
  return [
    ['الرفع الأول', `${U.esc(A.name)} (${A.pts.length} نقطة)`],
    ['الرفع التاني', B.flat != null ? `منسوب ثابت ${fmt(B.flat)}` : `${U.esc(B.name)} (${B.pts.length} نقطة)`],
    ['مساحة الحساب', aU(R.area)],
    ['متوسط منسوب الأرض الطبيعية', fmt(R.zA)],
    ['متوسط المنسوب بعد', fmt(R.zB)],
    ['مناسيب الطبيعية', `من ${fmt(R.zAmin)} لـ ${fmt(R.zAmax)}`],
    ['مناسيب بعد', `من ${fmt(R.zBmin)} لـ ${fmt(R.zBmax)}`],
    ['🔺 ردم', `<b>${fmt(R.fillV)} م³</b> على ${fmt(R.fillA)} م²`],
    ['🔻 حفر', `<b>${fmt(R.cutV)} م³</b> على ${fmt(R.cutA)} م²`],
    ['الصافي', Math.abs(net) < 0.005 ? 'متعادل' : `<b>${fmt(Math.abs(net))} م³</b> ${net > 0 ? 'زيادة ردم' : 'زيادة حفر'}`],
    ['متوسط السُمك', `${fmt(Math.abs(net) / R.area * 100)} سم ${net >= 0 ? 'ردم' : 'حفر'}`],
    ['أقصى ردم', `${fmt(Math.max(0, R.dmax))} م`], ['أقصى حفر', `${fmt(Math.max(0, -R.dmin))} م`],
    ['مثلثات', `${R.tA.m}${R.tB ? ' + ' + R.tB.m : ''} • ${R.cells.toLocaleString('en')} قطعة • ${R.ms} ms`],
    ...((R.tA.trimmed || (R.tB && R.tB.trimmed)) ? [['أطراف اتقصت', `${R.tA.trimmed + (R.tB ? R.tB.trimmed : 0)} مثلث أطول من ${fmt(Math.min(R.tA.lim, R.tB ? R.tB.lim : Infinity))} م`]] : [])
  ];
}
function vqShow() {
  showResult('⛰️ كميات الحفر والردم', vqRows(), [
    { t: '📄 تقرير', pri: true, fn: vqReport },
    { t: '⚙️ تعديل', fn: () => { hideResult(); vqOpen(); } },
    { t: '⚖️ منسوب التعادل', fn: async () => {
      busy(true, 'بنحسب منسوب التعادل…'); await new Promise(r => setTimeout(r, 30)); const b = vqBalance(); busy(false);
      const L = Math.round(b.L * 1000) / 1000;
      showResult('⚖️ منسوب التعادل', [['المنسوب', `<b>${fmt(L)}</b>`], ['يعني', 'لو سويت الأرض على المنسوب ده، الحفر يساوي الردم'], ['الحفر = الردم', `${fmt(b.R.cutV)} م³`], ['المساحة', aU(b.R.area)]],
        [{ t: 'احسب عليه', pri: true, fn: () => { VQ.B = { flat: L, name: 'منسوب ' + fmt(L) }; S.set.volL = L; saveSet(); vqRun(VQ.bnd); } }, { t: '↩ رجوع', fn: vqShow }]);
    } },
    { t: VQ.map ? '🗺️ إخفاء الخريطة' : '🗺️ إظهار الخريطة', fn: () => { if (VQ.map) { VQ.mapOff = VQ.map; VQ.map = null; } else { VQ.map = VQ.mapOff; } redraw(); vqShow(); } }
  ]);
}
// خريطة ملونة: أحمر حفر، أزرق ردم
function vqColor(d, m) {
  const t = Math.min(1, Math.abs(d) / m); if (Math.abs(d) < 0.005) return 'rgba(160,160,160,0.35)';
  return d > 0 ? `rgba(${Math.round(90 - 60 * t)},${Math.round(160 - 40 * t)},255,${0.25 + 0.5 * t})` : `rgba(255,${Math.round(150 - 120 * t)},${Math.round(120 - 100 * t)},${0.25 + 0.5 * t})`;
}
function drawVQ() {
  const M = VQ.map; if (!M) return;
  const s = S.view.s, cx = W / 2 - S.view.cx * s, cy = H / 2 + S.view.cy * s;
  for (const c of M.cells) {
    const P = c.P; ctx.fillStyle = vqColor(c.d, M.dmax); ctx.beginPath();
    for (let i = 0; i < P.length; i += 2) { const x = cx + (P[i] + M.ox) * s, y = cy - (P[i + 1] + M.oy) * s; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.closePath(); ctx.fill();
  }
  if (VQ.bnd) { ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2; ctx.beginPath(); VQ.bnd.forEach((p, i) => { const [x, y] = w2s(p.x, p.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.stroke(); }
}
// تقرير صورة/PDF
function vqCanvas() {
  const R = VQ.res, M = VQ.map || VQ.mapOff, cw = 1240, chh = 1754, c = document.createElement('canvas'); c.width = cw; c.height = chh; const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cw, chh); g.fillStyle = '#111'; g.direction = 'rtl'; g.textAlign = 'right';
  g.font = 'bold 46px sans-serif'; g.fillText('حساب كميات الحفر والردم', cw - 70, 100);
  g.font = '26px sans-serif'; g.fillStyle = '#555'; g.fillText(`${baseName()} — ${new Date().toLocaleDateString('ar-EG')}`, cw - 70, 145);
  // الخريطة
  const mx = 70, my = 180, mw = cw - 140, mh = 760; g.strokeStyle = '#ccc'; g.strokeRect(mx, my, mw, mh);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of M.cells) for (let i = 0; i < q.P.length; i += 2) { x0 = Math.min(x0, q.P[i]); x1 = Math.max(x1, q.P[i]); y0 = Math.min(y0, q.P[i + 1]); y1 = Math.max(y1, q.P[i + 1]); }
  const k = Math.min((mw - 40) / (x1 - x0 || 1), (mh - 40) / (y1 - y0 || 1)), ux = mx + mw / 2 - (x0 + x1) / 2 * k, uy = my + mh / 2 + (y0 + y1) / 2 * k;
  for (const q of M.cells) { g.fillStyle = vqColor(q.d, M.dmax).replace(/,[\d.]+\)$/, ',0.9)'); g.beginPath(); for (let i = 0; i < q.P.length; i += 2) { const X = ux + q.P[i] * k, Y = uy - q.P[i + 1] * k; i ? g.lineTo(X, Y) : g.moveTo(X, Y); } g.closePath(); g.fill(); }
  g.direction = 'ltr'; g.textAlign = 'left'; g.font = '22px sans-serif';
  [['#2b7bff', 'Fill'], ['#ff3a2a', 'Cut']].forEach(([col, t], i) => { g.fillStyle = col; g.fillRect(mx + 20, my + 20 + i * 36, 26, 26); g.fillStyle = '#222'; g.fillText(t, mx + 56, my + 41 + i * 36); });
  // الجدول
  g.direction = 'rtl'; g.textAlign = 'right'; let y = my + mh + 70;
  for (const [a, b] of vqRows()) {
    g.fillStyle = '#333'; g.font = '28px sans-serif'; g.fillText(a, cw - 80, y);
    g.font = 'bold 28px sans-serif'; g.fillStyle = '#000'; g.textAlign = 'left'; g.direction = 'rtl'; g.fillText(String(b).replace(/<[^>]+>/g, '').replace(/[⁦⁩]/g, ''), 80, y); g.textAlign = 'right';
    g.strokeStyle = '#e5e5e5'; g.beginPath(); g.moveTo(70, y + 16); g.lineTo(cw - 70, y + 16); g.stroke(); y += 50;
  }
  g.direction = 'ltr'; g.textAlign = 'left'; g.font = '20px sans-serif'; g.fillStyle = '#888'; g.fillText('TIN-to-TIN exact prismoidal volume — Masah DWG', 70, chh - 50);
  return c;
}
async function vqReport() {
  const m = await menu('تقرير الكميات', [{ ic: '📄', t: 'PDF', sub: 'للطباعة', v: 'pdf' }, { ic: '🖼️', t: 'صورة', sub: 'للواتساب', v: 'png' }, { ic: '📊', t: 'CSV', sub: 'الأرقام في جدول', v: 'csv' }]); if (!m) return;
  const bn = baseName() + '-كميات';
  if (m.v === 'csv') { const s = vqRows().map(([a, b]) => `"${a}","${String(b).replace(/<[^>]+>/g, '').replace(/[⁦⁩]/g, '')}"`).join('\r\n'); return exportData(bn + '.csv', '﻿' + s, 'text/csv'); }
  const cv2 = vqCanvas(); const url = cv2.toDataURL(m.v === 'pdf' ? 'image/jpeg' : 'image/png', 0.92); const bytes = U.bytesFromB64(url.split(',')[1]);
  if (m.v === 'png') return exportData(bn + '.png', bytes, 'image/png');
  return exportData(bn + '.pdf', jpegPDF(bytes, cv2.width, cv2.height), 'application/pdf');
}

// ================= توجيه GPS لخط =================
TOOLS.gpsline = {
  prompt: () => 'اضغط على الخط اللي عايز تمشي عليه بالـ GPS',
  pick(t, p) { const [sx, sy] = tapXY(p); const g = geomAt(sx, sy); if (!g) return toast('اضغط على خط'); setTool('select'); gpsGuide({ line: g.pts, closed: !!g.closed, id: 'الخط' }); },
  draw() { }
};
function lineInfo(g) {
  const L = g.target.line, pos = { x: g.pos.e, y: g.pos.n }; const cs = closestS(L, g.target.closed, pos);
  const A = L[cs.i], B = L[(cs.i + 1) % L.length]; const cr = (B.x - A.x) * (pos.y - A.y) - (B.y - A.y) * (pos.x - A.x);
  return { d: cs.d, s: cs.s, side: cr > 0 ? 'يسار الخط' : 'يمين الخط', foot: { x: cs.x, y: cs.y }, tot: cumLen(L, g.target.closed).slice(-1)[0] };
}

// ================= صور النقط =================
function pickImage() {
  return new Promise(r => { const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'environment'); i.onchange = () => r(i.files && i.files[0]); i.click(); });
}
async function shrinkImage(file, max = 1280) {
  const url = URL.createObjectURL(file);
  try { const img = await new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = url; });
    const k = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.72);
  } finally { URL.revokeObjectURL(url); }
}

// ================= نسخة احتياطية لكل المشاريع =================
async function backupAll() {
  if (!PJ.length) return toast('مفيش مشاريع');
  if (S.pid) await saveProject(false);
  busy(true, 'تجهيز النسخة الاحتياطية…');
  try {
    const projects = [];
    for (const m of PJ) {
      const pr = (await ST.get('proj:' + m.id)) || {}; const dw = await ST.get('dwg:' + m.id);
      projects.push({ meta: m, proj: pr, drawing: dw && dw.bytes ? { name: dw.name, kind: dw.kind, b64: U.b64FromBytes(toU8(dw.bytes)) } : null });
    }
    const d = new Date(), stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    busy(false);
    await exportData(`masah-backup-${stamp}.masah.json`, JSON.stringify({ app: 'masah', backup: 1, date: Date.now(), projects }), 'application/json');
    S.set.lastBackup = Date.now(); saveSet();
  } catch (e) { busy(false); toast('فشل: ' + (e.message || e)); }
}
async function restoreBackup(j) {
  busy(true, 'استرجاع المشاريع…'); let n = 0, skip = 0;
  try {
    for (const it of j.projects || []) {
      const m0 = it.meta || {};
      if (PJ.some(p => p.name === m0.name && p.created === m0.created)) { skip++; continue; }
      const dw = it.drawing && it.drawing.b64 ? { name: it.drawing.name, kind: it.drawing.kind, bytes: U.bytesFromB64(it.drawing.b64) } : null;
      const id = await createProject(m0.name || 'مشروع', dw);
      await ST.put('proj:' + id, it.proj || { points: [], objs: [] });
      const m = pjMeta(id); Object.assign(m, { pts: m0.pts || 0, objs: m0.objs || 0, thumb: m0.thumb, created: m0.created || m.created, opened: m0.opened || m.opened }); n++;
    }
    PJ.sort((a, b) => (b.opened || 0) - (a.opened || 0)); await savePJ();
  } finally { busy(false); }
  renderHome(); toast(`تم استرجاع ${n} مشروع${skip ? ` • ${skip} موجودين أصلاً` : ''}`, 4000);
}


// ================= شاشة التوقيع بالـ GPS =================
const NAV = { head: null, src: '', last: 0, arrived: false, userPan: 0 };
function compassStart() {
  if (NAV.on) return; NAV.on = true;
  const h = e => {
    let hd = null;
    if (e.webkitCompassHeading != null) hd = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) hd = 360 - e.alpha;
    if (hd == null) return;
    const so = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    NAV.head = (hd + so + 360) % 360; NAV.src = 'compass'; NAV.t = Date.now();
    if (Date.now() - NAV.last > 120) { NAV.last = Date.now(); navUpdate(); }
  };
  if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', h);
  else window.addEventListener('deviceorientation', h);
}
async function navMenu() {
  const m = await menu('🎯 توقيع بالـ GPS', [
    { ic: '⌨️', t: 'إدخال إحداثي يدوي', sub: 'تكتب E و N', v: 'man' },
    { ic: '📍', t: 'نقطة من المشروع', sub: 'برقم النقطة', v: 'id' },
    { ic: '👆', t: 'اختار مكان من اللوحة', sub: 'تدوس على نقطة أو تقاطع', v: 'tap' },
    S.gps && S.gps.target && { ic: '✖️', t: 'إلغاء التوجيه', v: 'off' }].filter(Boolean));
  if (!m) return;
  if (m.v === 'man') {
    const v = await form('إحداثي التوقيع', [{ type: 'row', items: [{ k: 'e', label: 'E شرقي', type: 'num', value: S.set.navE || '' }, { k: 'n', label: 'N شمالي', type: 'num', value: S.set.navN || '' }] }, { k: 'nm', label: 'اسم (اختياري)', type: 'text' }, { k: 'add', label: 'أضفها كنقطة في المشروع', type: 'checkbox', value: false }], 'ابدأ التوجيه');
    if (!v) return; const e = parseFloat(v.e), n = parseFloat(v.n); if (isNaN(e) || isNaN(n)) return toast('اكتب E و N');
    S.set.navE = v.e; S.set.navN = v.n; saveSet();
    let id = (v.nm || '').trim() || 'إحداثي';
    if (v.add) { snapshot(); id = (v.nm || '').trim() || nextId(); S.points.push({ id, e, n, z: 0, code: 'STAKE', src: 'يدوي' }); reindex(); changed(); }
    gpsGuide({ x: e, y: n, id });
  } else if (m.v === 'id') {
    const v = await form('نقطة التوقيع', [{ k: 'id', label: 'رقم النقطة', type: 'ltr' }], 'ابدأ التوجيه'); if (!v) return;
    const p = S.ptMap.get(v.id.trim()); if (!p) return toast('النقطة مش موجودة'); gpsGuide({ x: p.e, y: p.n, id: p.id });
  } else if (m.v === 'tap') setTool('navpick');
  else navClose();
}
TOOLS.navpick = {
  prompt: () => 'اضغط على المكان اللي عايز توقّعه (بيلقط النقط والتقاطعات)',
  pick(t, p) { const pt = S.points.find(q => Math.abs(q.e - p.x) < 1e-6 && Math.abs(q.n - p.y) < 1e-6); setTool('select'); gpsGuide({ x: p.x, y: p.y, id: pt ? pt.id : (p.k ? 'نقطة ملقوطة' : 'نقطة من اللوحة') }); },
  draw() { }
};
function navOpen() {
  compassStart();
  let el = $('#navCard');
  if (!el) {
    el = document.createElement('div'); el.id = 'navCard';
    el.innerHTML = `<div class="nv-top"><div class="nv-t" id="nvT"></div><button id="nvX" title="إغلاق">✕</button></div>
      <div class="nv-mid"><div class="nv-arr" id="nvArr"><svg viewBox="0 0 100 100"><path d="M50 6 L80 86 L50 70 L20 86 Z"/></svg></div>
      <div class="nv-info"><div class="nv-d" id="nvD">—</div><div class="nv-dir" id="nvDir"></div><div class="nv-acc" id="nvAcc"></div></div></div>
      <div class="nv-btns"><button id="nvFit">🗺️ أنا والهدف</button><button id="nvRec">⏺ سجّل هنا</button><button id="nvNext">التالية ⏭</button><button id="nvVoice" title="توجيه صوتي">🔇</button></div>`;
    $('#stage').appendChild(el);
    el.querySelector('#nvX').onclick = navClose;
    el.querySelector('#nvFit').onclick = () => { NAV.userPan = 0; navFit(true); };
    el.querySelector('#nvRec').onclick = () => gpsRecord();
    el.querySelector('#nvNext').onclick = navNext; el.querySelector('#nvVoice').onclick = voiceToggle; syncVoiceBtn();
  }
  el.hidden = false; NAV.arrived = false; NAV.userPan = 0; navUpdate(); navFit(true);
}
function navClose() { const el = $('#navCard'); if (el) el.hidden = true; if (S.gps) { S.gps.target = null; gpsBadge(); } redraw(); }
function navNext() {
  const t = S.gps && S.gps.target; if (!t || t.line) return;
  if (t.list) { const i = (t.li || 0) + 1; if (i >= t.list.length) return toast('✓ خلصت كل النقط'); const p = t.list[i]; return gpsGuide({ x: p.x, y: p.y, id: p.id, list: t.list, li: i }); }
  const ids = S.points.map(p => p.id); let i = ids.indexOf(t.id);
  const p = S.points[i >= 0 ? i + 1 : 0]; if (!p) return toast('مفيش نقطة بعدها');
  gpsGuide({ x: p.e, y: p.n, id: p.id });
}
// الخريطة تبيّن موقعي والهدف مع بعض
function navFit(force) {
  const g = S.gps; if (!g || !g.target || !g.pos) return;
  if (!force && (NAV.userPan && Date.now() - NAV.userPan < 15000)) return;
  const T = g.target.line ? lineInfo(g).foot : { x: g.target.x, y: g.target.y };
  const card = $('#navCard'), ch = card && !card.hidden ? card.offsetHeight + 20 : 0;
  const dx = Math.abs(T.x - g.pos.e), dy = Math.abs(T.y - g.pos.n), m = Math.max(4, (g.fix && g.fix.acc) || 4);
  const s = Math.min((W - 80) / (dx + 2 * m), (H - ch - 80) / (dy + 2 * m));
  S.view.s = Math.min(Math.max(s, 0.02), 400); S.view.cx = (T.x + g.pos.e) / 2; S.view.cy = (T.y + g.pos.n) / 2 - ch / 2 / S.view.s;
  redraw();
}
function navUpdate() {
  const el = $('#navCard'), g = S.gps; if (!el || el.hidden || !g || !g.target) return;
  const t = g.target; $('#gpsBadge').hidden = true;
  $('#nvT').innerHTML = t.line ? `🛤️ ${U.esc(t.id || 'خط')}` : `🎯 ${U.esc(t.id || '')}${t.list ? ` <small>(${(t.li || 0) + 1}/${t.list.length})</small>` : ''} <small dir="ltr">E ${fmt(t.x)}  N ${fmt(t.y)}</small>`;
  if (!g.pos) { $('#nvD').textContent = '…'; $('#nvDir').textContent = g.err || 'مستني إشارة GPS'; $('#nvAcc').textContent = ''; return; }
  // اتجاه الحركة لو مفيش بوصلة
  if (NAV.src !== 'compass' || Date.now() - (NAV.t || 0) > 5000) { if (g.fix && g.fix.head != null && !isNaN(g.fix.head)) { NAV.head = g.fix.head; NAV.src = 'gps'; } }
  let T, dist, extra = '';
  if (t.line) { const li = lineInfo(g); T = li.foot; dist = li.d; extra = `${li.side} • من البداية ${fmt(li.s)} م`; }
  else { T = { x: t.x, y: t.y }; dist = Math.hypot(T.x - g.pos.e, T.y - g.pos.n); }
  const dE = T.x - g.pos.e, dN = T.y - g.pos.n, brg = (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360;
  const acc = g.fix ? g.fix.acc : 0, hd = NAV.head;
  const rot = hd != null ? brg - hd : brg;
  $('#nvArr').style.transform = `rotate(${rot}deg)`;
  $('#nvArr').classList.toggle('north', hd == null);
  $('#nvD').textContent = dist < 100 ? dist.toFixed(2) + ' م' : dist < 10000 ? dist.toFixed(0) + ' م' : (dist / 1000).toFixed(2) + ' كم';
  let dir;
  if (hd != null) { const a = (rot) * Math.PI / 180, fw = dist * Math.cos(a), rt = dist * Math.sin(a); dir = `${fw >= 0 ? '⬆ قدّام' : '⬇ ورا'} ${Math.abs(fw).toFixed(2)} م  •  ${rt >= 0 ? '➡ يمين' : '⬅ شمال'} ${Math.abs(rt).toFixed(2)} م`; }
  else dir = `${dE >= 0 ? 'شرق' : 'غرب'} ${Math.abs(dE).toFixed(2)} م  •  ${dN >= 0 ? 'شمال' : 'جنوب'} ${Math.abs(dN).toFixed(2)} م`;
  $('#nvDir').textContent = dir + (extra ? '\n' + extra : '');
  $('#nvAcc').textContent = `دقة الـ GPS ±${acc.toFixed(1)} م • ${hd == null ? 'السهم بيشاور على الشمال للأعلى (مفيش بوصلة)' : NAV.src === 'compass' ? 'بالبوصلة — امسك الموبايل مفرود' : 'باتجاه مشيك'}`;
  const near = dist <= Math.max(0.5, Math.min(acc, 3));
  el.classList.toggle('ok', near);
  if (near && !NAV.arrived) { NAV.arrived = true; try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch { } $('#nvD').textContent += ' ✓ وصلت'; }
  if (!near && dist > Math.max(2, acc) * 1.5) NAV.arrived = false;
  if (near) $('#nvD').textContent = $('#nvD').textContent.replace(/( ✓ وصلت)?$/, ' ✓ وصلت');
}


// ================= مساعد المحاور (A-1 في فيلا 266) =================
const normLbl = s => String(s).trim().toUpperCase().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/^0+(?=\d)/, '');
const LBL_RE = /^([A-Z]{1,2}'?|\d{1,3}[A-Z]?'?|[A-Z]\d{1,2})$/;
function buildAxes() {
  const D = S.D; if (!D) return null; if (D._axes) return D._axes;
  const t0 = performance.now();
  // دواير المحاور
  const circ = [];
  const smallC = []; D.polys.forEach((q, i) => { if (q.meta && q.meta.circle && q.meta.circle <= 0.05) { const a = q.p, n = a.length / 2; let x = 0, y = 0; for (let k = 0; k < a.length; k += 2) { x += a[k]; y += a[k + 1]; } smallC.push({ i, x: x / n, y: y / n, r: q.meta.circle }); return; } if (q.meta && q.meta.circle && q.meta.circle > 0.05) { const a = q.p, n = a.length / 2; let x = 0, y = 0; for (let k = 0; k < a.length; k += 2) { x += a[k]; y += a[k + 1]; } circ.push({ i, x: x / n, y: y / n, r: q.meta.circle }); } });
  const cs = Math.max(1, ...circ.slice(0, 1).map(c => c.r * 4)); const cg = new Map(); const ck = (x, y) => Math.floor(x / cs) * 2097152 + Math.floor(y / cs);
  for (const c of circ) { const k = ck(c.x, c.y); let a = cg.get(k); if (!a) cg.set(k, a = []); a.push(c); }
  const near = (x, y, f) => { const i0 = Math.floor(x / cs), j0 = Math.floor(y / cs); for (let i = i0 - 1; i <= i0 + 1; i++) for (let j = j0 - 1; j <= j0 + 1; j++) for (const c of cg.get(i * 2097152 + j) || []) f(c); };
  // أكبر نص قصير جوه كل دايرة = اسم المحور
  for (const t of D.texts) {
    const s = t.s.trim(); if (s.length > 4 || !LBL_RE.test(s.toUpperCase())) continue;
    near(t.x, t.y, c => { if (Math.hypot(c.x - t.x, c.y - t.y) < c.r * 1.3 && t.h < c.r * 2.2 && (!c.t || t.h > c.t.h)) c.t = t; });
  }
  const bub = circ.filter(c => c.t);
  // الخط الخارج من كل دايرة
  const axes = []; const G = D.grid, SG = G.S;
  for (const c of bub) {
    let best = null;
    for (const n of segsNear(D, c.x, c.y, c.r * 1.8)) {
      const pi = G.SP[n.s]; if (pi === c.i) continue; const P0 = D.polys[pi]; if (P0.meta && P0.meta.circle) continue;
      const k = n.s * 4, A = { x: SG[k], y: SG[k + 1] }, B = { x: SG[k + 2], y: SG[k + 3] };
      const dA = Math.hypot(A.x - c.x, A.y - c.y), dB = Math.hypot(B.x - c.x, B.y - c.y);
      const [Pn, Pf, dn] = dA < dB ? [A, B, dA] : [B, A, dB]; const len = U.dist2(A, B);
      if (dn > c.r * 1.8 || dn < c.r * 0.5 || len < c.r * 6) continue;
      // لازم يكون اتجاهه طالع من المركز
      const ux = (Pf.x - Pn.x) / len, uy = (Pf.y - Pn.y) / len, vx = Pn.x - c.x, vy = Pn.y - c.y; const off = Math.abs(vx * uy - vy * ux);
      if (off > c.r * 0.35) continue;
      if (!best || len > best.len) best = { A: Pn, B: Pf, len, pi };
    }
    if (best) axes.push({ lbl: normLbl(c.t.s), A: best.A, B: best.B, pi: best.pi, cx: c.x, cy: c.y, bL: D.polys[c.i].L, tL: c.t.L, lL: D.polys[best.pi].L });
  }
  // دمج المحور اللي ليه دايرتين (نفس الخط)
  const seen = new Set(), out = [];
  for (const a of axes) { if (seen.has(a.pi + '|' + a.lbl)) continue; seen.add(a.pi + '|' + a.lbl); out.push(a); }
  const by = new Map(); for (const a of out) { let l = by.get(a.lbl); if (!l) by.set(a.lbl, l = []); l.push(a); }
  // تجميع المحاور لشبكات (كل مبنى/فيلا ليه شبكة): المحاور اللي بتقطع بعض = نفس الشبكة
  const par = out.map((_, i) => i); const fnd = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  const gc = Math.max(5, ...out.slice(0, 1).map(a => U.dist2(a.A, a.B))); const hg = new Map();
  out.forEach((a, i) => { a.bb = [Math.min(a.A.x, a.B.x), Math.min(a.A.y, a.B.y), Math.max(a.A.x, a.B.x), Math.max(a.A.y, a.B.y)];
    for (let x = Math.floor(a.bb[0] / gc); x <= Math.floor(a.bb[2] / gc); x++) for (let y = Math.floor(a.bb[1] / gc); y <= Math.floor(a.bb[3] / gc); y++) { const k = x * 2097152 + y; let l = hg.get(k); if (!l) hg.set(k, l = []); l.push(i); } });
  for (const l of hg.values()) for (let x = 0; x < l.length; x++) for (let y = x + 1; y < l.length; y++) { const i = l[x], j = l[y]; if (fnd(i) === fnd(j)) continue; const a = out[i], b = out[j]; if (a.bb[2] < b.bb[0] || b.bb[2] < a.bb[0] || a.bb[3] < b.bb[1] || b.bb[3] < a.bb[1]) continue; const ux = a.B.x - a.A.x, uy = a.B.y - a.A.y, vx = b.B.x - b.A.x, vy = b.B.y - b.A.y, cs = Math.abs(ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1); if (cs > 0.07) continue; if (axisX(a, b)) par[fnd(i)] = fnd(j); }
  const grids = new Map(); out.forEach((a, i) => { const r = fnd(i); a.g = r; let g = grids.get(r); if (!g) grids.set(r, g = { bb: [...a.bb] }); else { g.bb[0] = Math.min(g.bb[0], a.bb[0]); g.bb[1] = Math.min(g.bb[1], a.bb[1]); g.bb[2] = Math.max(g.bb[2], a.bb[2]); g.bb[3] = Math.max(g.bb[3], a.bb[3]); } });
  D._axes = { list: out, by, grids, bub, circ: circ.concat(smallC), ms: Math.round(performance.now() - t0), nb: bub.length };
  return D._axes;
}
function axisX(a, b) { // تقاطع محورين على الجزء المرسوم
  const r1x = a.B.x - a.A.x, r1y = a.B.y - a.A.y, r2x = b.B.x - b.A.x, r2y = b.B.y - b.A.y, den = r1x * r2y - r1y * r2x;
  if (Math.abs(den) < 1e-9 * Math.hypot(r1x, r1y) * Math.hypot(r2x, r2y)) return null;
  const t = ((b.A.x - a.A.x) * r2y - (b.A.y - a.A.y) * r2x) / den, u = ((b.A.x - a.A.x) * r1y - (b.A.y - a.A.y) * r1x) / den;
  if (t < -0.03 || t > 1.03 || u < -0.03 || u > 1.03) return null;
  return { x: a.A.x + t * r1x, y: a.A.y + t * r1y };
}
// كل تقاطعات A-1 في اللوحة
function gridHits(l1, l2) {
  const X = buildAxes(); if (!X) return [];
  const A = X.by.get(normLbl(l1)) || [], B = X.by.get(normLbl(l2)) || [], out = [];
  for (const a of A) for (const b of B) { if (a.g !== b.g) continue; const p = axisX(a, b); if (p) out.push({ ...p, g: a.g, a, b }); }
  // إزالة التكرار
  return out.filter((p, i) => out.findIndex(q => Math.hypot(q.x - p.x, q.y - p.y) < 0.01) === i);
}
function zoneAnchors(z) { const n = normLbl(z); return S.D.texts.filter(t => normLbl(t.s) === n).map(t => ({ x: t.x, y: t.y, h: t.h })); }
// يحل مرجع زي A-1 لنقطة واحدة: جوه الفيلا/المنطقة لو مكتوبة، وإلا الأقرب لنص الشاشة
// المسافة من نقطة لحدود شبكة
const gridDist = (g, a) => Math.hypot(Math.max(g.bb[0] - a.x, 0, a.x - g.bb[2]), Math.max(g.bb[1] - a.y, 0, a.y - g.bb[3]));
// يختار شبكة واحدة (فيلا/مبنى) فيها كل المراجع، الأقرب لرقم الفيلا أو لنص الشاشة
// يختار مبنى (شبكة) واحد: الأقرب لرقم الفيلا، أو لنص الشاشة لو مفيش رقم
function pickGrid(labels, zone) {
  const X = buildAxes();
  const has = (g, l) => (X.by.get(l) || []).some(a => a.g === g);
  let anchors = zone ? zoneAnchors(zone) : null;
  if (zone && !anchors.length) return { err: `مش لاقي «${zone}» مكتوبة في اللوحة` };
  if (!anchors) anchors = [{ x: S.view.cx, y: S.view.cy, h: 1 }];
  const miss = labels.find(l => !X.by.has(l)); if (miss) return { err: `مفيش محور اسمه ${miss} في اللوحة` };
  // الأولوية للرقم الأكبر خط (رقم الفيلا في الماستر بلان)، وبعدين الأقرب
  const hmax = Math.max(...anchors.map(a => a.h || 0));
  const cand = zone ? [...X.grids.keys()] : [...X.grids.keys()].filter(g => labels.every(l => has(g, l)));
  if (!cand.length) return { err: 'المحاور دي مش موجودة مع بعض في مبنى واحد' };
  let best = null;
  for (const a of anchors) for (const g of cand) { const d = gridDist(X.grids.get(g), a) + (hmax - (a.h || 0)) * 8; if (!best || d < best.d) best = { d, g, a }; }
  const G = X.grids.get(best.g);
  if (zone && labels.some(l => !has(best.g, l))) {
    const labs = [...new Set(X.list.filter(a => a.g === best.g).map(a => a.lbl))];
    const num = labs.filter(l => /^\d/.test(l)).sort(lblCmp), let_ = labs.filter(l => !/^\d/.test(l)).sort(lblCmp);
    const rng = l => l.length > 2 ? l[0] + '…' + l[l.length - 1] : l.join(' ، ');
    return { err: `مبنى ${zone} مفيهوش ${labels.filter(l => !has(best.g, l)).join(' و ')}`, labs: '⁦' + [rng(num), rng(let_)].filter(Boolean).join('   |   ') + '⁩', near: G };
  }
  return { g: best.g, G, a: best.a, far: gridDist(G, best.a), n: zone ? 1 : [...X.grids.keys()].filter(g => labels.every(l => has(g, l))).length };
}
const lblCmp = (a, b) => { const na = /^\d/.test(a), nb = /^\d/.test(b); if (na && nb) return parseFloat(a) - parseFloat(b) || (a < b ? -1 : 1); return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0); };
const isNumL = l => /^\d/.test(l);
const axU = a => { const ux = a.B.x - a.A.x, uy = a.B.y - a.A.y, L = Math.hypot(ux, uy) || 1; return { ux: ux / L, uy: uy / L, nx: uy / L, ny: -ux / L }; };
const axSd = (a, x, y) => { const u = axU(a); return (x - a.A.x) * u.nx + (y - a.A.y) * u.ny; };
const axMid = a => ({ x: (a.A.x + a.B.x) / 2, y: (a.A.y + a.B.y) / 2 });
// تقاطع خطين بعد إزاحتهم
function offX(a, oa, b, ob) {
  const u = axU(a), v = axU(b);
  const p = { x: a.A.x + u.nx * oa, y: a.A.y + u.ny * oa }, q = { x: b.A.x + v.nx * ob, y: b.A.y + v.ny * ob };
  const den = u.ux * v.uy - u.uy * v.ux; if (Math.abs(den) < 1e-9) return null;
  const t = ((q.x - p.x) * v.uy - (q.y - p.y) * v.ux) / den;
  return { x: p.x + t * u.ux, y: p.y + t * u.uy };
}
// اتجاهات الإزاحة الممكنة لمحور: [+1] أو [-1] أو الاتنين لو مش محدد
function offSigns(e, a, g) { const r = offSigns0(e, a, g); return e.off && e.off.flip ? r.map(x => -x) : r; }
function offSigns0(e, a, g) {
  if (!e.off) return [0];
  const X = buildAxes(), G = X.grids.get(g);
  const m0 = axMid(a), inG = l => nearestAx(l, g, m0.x, m0.y);
  const sg = v => v >= 0 ? 1 : -1;
  const o = e.off;
  if (o.dir === 'in' || o.dir === 'out') { const ms = [...new Set(X.list.filter(z => z.g === g).map(z => z.lbl))].map(l => axMid(nearestAx(l, g, m0.x, m0.y))); const c = ms.length ? { x: ms.reduce((t, p) => t + p.x, 0) / ms.length, y: ms.reduce((t, p) => t + p.y, 0) / ms.length } : { x: (G.bb[0] + G.bb[2]) / 2, y: (G.bb[1] + G.bb[3]) / 2 }; const s = sg(axSd(a, c.x, c.y)); return [o.dir === 'in' ? s : -s]; }
  if (o.dir) { const t = inG(o.dir); if (t) { const m = axMid(t); return [sg(axSd(a, m.x, m.y))]; } }
  if (o.sign) {
    const fam = [...new Set(X.list.filter(z => z.g === g && isNumL(z.lbl) === isNumL(a.lbl)).map(z => z.lbl))].sort(lblCmp);
    const i = fam.indexOf(a.lbl), nx = fam[i + 1], pv = fam[i - 1];
    let s = 1;
    if (nx) { const m = axMid(inG(nx)); s = sg(axSd(a, m.x, m.y)); } else if (pv) { const m = axMid(inG(pv)); s = -sg(axSd(a, m.x, m.y)); }
    return [o.sign > 0 ? s : -s];
  }
  return [1, -1];
}
// نقط مرسومة قريبة (POINT في اللوحة + نقط المشروع)
function dotsNear(x, y, r) {
  const out = [];
  for (const d of S.D.dots) if (!d.ad && Math.abs(d.x - x) < r && Math.abs(d.y - y) < r) out.push({ x: d.x, y: d.y });
  for (const p of S.points) if (Math.abs(p.e - x) < r && Math.abs(p.n - y) < r) out.push({ x: p.e, y: p.n, id: p.id });
  return out;
}
// يحول تعبير (محورين + إزاحات) لنقطة/احتمالات
function solvePoint(pt, grid) {
  const [e1, e2] = pt;
  const hs = gridHits(e1.lbl, e2.lbl).filter(p => p.g === grid.g);
  if (!hs.length) return { err: `المحور ${e1.lbl} والمحور ${e2.lbl} مش بيتقابلوا في المبنى ده` };
  const base = hs.sort((p, q) => Math.hypot(p.x - grid.a.x, p.y - grid.a.y) - Math.hypot(q.x - grid.a.x, q.y - grid.a.y))[0];
  if (!e1.off && !e2.off) return { cands: [{ ...base, snap: null }], base };
  const s1 = offSigns(e1, base.a, grid.g), s2 = offSigns(e2, base.b, grid.g);
  const v1 = e1.off ? e1.off.v : 0, v2 = e2.off ? e2.off.v : 0;
  const near = dotsNear(base.x, base.y, Math.max(v1, v2) + 1);
  const tol = 0.08;
  const cands = [];
  for (const a of s1) for (const b of s2) {
    const p = offX(base.a, a * v1, base.b, b * v2); if (!p) continue;
    let snap = null, bd = tol; for (const d of near) { const dd = Math.hypot(d.x - p.x, d.y - p.y); if (dd < bd) { bd = dd; snap = d; } }
    cands.push({ x: p.x, y: p.y, snap, sa: a, sb: b });
  }
  if (!cands.some(k => k.snap) && (!e1.off || !e2.off)) {
    const v = v1 || v2, A = e1.off ? s1 : [1, -1], B = e2.off ? s2 : [1, -1];
    for (const a of A) for (const b of B) { const p = offX(base.a, a * v, base.b, b * v); if (!p) continue; let snap = null, bd = tol; for (const d of near) { const dd = Math.hypot(d.x - p.x, d.y - p.y); if (dd < bd) { bd = dd; snap = d; } } if (snap) cands.push({ x: p.x, y: p.y, snap, sa: a, sb: b, both: v }); }
  }
  cands.sort((p, q) => (q.snap ? 1 : 0) - (p.snap ? 1 : 0));
  return { cands, base };
}
const sideName = (e, a, s, g) => { // وصف ناحية الإزاحة: ناحية B / بره
  if (!e.off || !s) return '';
  const m0 = axMid(a), F = gridFams(g, m0), fam = (isNumL(a.lbl) ? F.nums : F.lets);
  let best = null; for (const f of fam) { if (f.lbl === a.lbl) continue; const m = axMid(f.a), d = axSd(a, m.x, m.y); if (Math.sign(d) === s && (!best || Math.abs(d) < best.d)) best = { l: f.lbl, d: Math.abs(d) }; }
  return best ? `ناحية \u2066${best.l}\u2069` : 'لبره';
};

// ---------- فهم الكلام العامي ----------
const AR = '\\u0621-\\u064A';
const WB = w => new RegExp(`(?<![${AR}A-Za-z])(?:${w})(?![${AR}A-Za-z])`, 'g');
const NUMW = [['حداشر|احداشر', 11], ['اتناشر|اطناشر', 12], ['تلتاشر|تلطاشر', 13], ['اربعتاشر|اربعطاشر', 14], ['خمستاشر|خمسطاشر', 15], ['ستاشر|سطاشر', 16], ['سبعتاشر|سبعطاشر', 17], ['تمنتاشر|تمنطاشر', 18], ['تسعتاشر|تسعطاشر', 19], ['عشرين', 20],
  ['عشرين|عشرون', 20], ['تلاتين|ثلاثين', 30], ['اربعين|اربعون', 40], ['خمسين|خمسون', 50], ['ستين|ستون', 60], ['سبعين|سبعون', 70], ['تمانين|ثمانين', 80], ['تسعين|تسعون', 90], ['ميه|مايه|ماية|مائه|مئه', 100],
  ['واحد|واحده|وحده', 1], ['اتنين|اثنين|اتنان|اثنان', 2], ['تلاته|ثلاثه|تلات|ثلاث', 3], ['اربعه|اربع', 4], ['خمسه|خمس', 5], ['سته', 6], ['سبعه|سبع', 7], ['تمانيه|ثمانيه|تمن|تمان', 8], ['تسعه|تسع', 9], ['عشره|عشر', 10]];
const LETW = [['ايه|اية|اي|ايي|اا|ايا|ei|ay', 'A'], ['ئي|اييي|ee|ايه ?دبل', 'E'], ['بي|بى', 'B'], ['سي|سى', 'C'], ['دي', 'D'], ['اف', 'F'], ['جي', 'G'], ['اتش|اتشن', 'H'], ['ار', 'R'], ['تي', 'T'], ['واي', 'Y'], ['كيه|كاي', 'K'], ['جيه|جاي', 'J'], ['زد|زي', 'Z'], ['بيه', 'P'], ['اس', 'S'], ['دبليو', 'W'], ['كيو', 'Q']];
// ===== تصحيح تقريبي للكلمات: أي كلمة مش معروفة بتتقرّب لأقرب كلمة أمر (غلطة حرف أو حرفين) =====
const KNOWN_W = new Set('ااا ابتدي ابحث ابحثلي ابدا ابعاد ابعت ابعته ابعد ابغي ابقاء ابقي ابيض اتافست اتاكد اتجاه اتجاهات اتجاهلت اتجاهه اتحدثت اتحرك اتحركت اتحسب اتحفظ اتختاروا اتخفت اتخفي اتخلص اتدمجت اتدورت اتراجع اترسم اترسمت اترفع اترقمت اتزاح اتزحزح اتسجل اتسمت اتش اتشال اتشالت اتشن اتصغرت اتضاف اتضافت اتضبطت اتضغط اتطابقت اتظهر اتظهرت اتعاد اتعدل اتعدلت اتعرفت اتعكس اتعكست اتعمل اتعملت اتغطت اتغير اتفتحت اتفهم اتقصت اتقطع اتقفل اتقفلت اتكبرت اتكتب اتكتبت اتكرر اتكلم اتمد اتمسح اتمسحت اتناشر اتنان اتنزل اتنسخ اتنسخت اتنفذ اتنين اتوقف اثبت اثناء اثنان اثنين اجباري اجزاء اجساد اجسام اجعل اجعلها اجمالي احتمالات احتياطيه احجام احداثي احداثيات احداثياتها احداشر احدث احذف احذفها احس احسب احسن احصاء احصائيه احفظ احفظه احفظها احمر احنا اختار اختر اخترتها اخترنا اختصار اختصارات اختصاراتي اختلاف اختيار اختياري اخر اخري اخضر اخفاء اخفض اخفي اخفيها اخفيهم اداه ادخال ادخل ادراج ادوات ادور اذن اراضي اربط اربع اربعتاشر اربعطاشر اربعه اربعون اربعين ارتفاع ارتفاعات ارجع ارسل ارسم ارفع ارقام ارقامها ارقامهم اركان ارمي اري اريد ازاح ازاحات ازاحته ازاحتها ازاحتهم ازاحه ازاله ازاي ازدواج ازرار ازرق ازل ازيل ازيموث اساسي اسال اسامي اساميها استبدال استخدم استر استرجاع استني استوردتها استيراد اسحب اسرع اسطح اسم اسماء اسماءها اسمائها اسمائهم اسمه اسمها اسميها اسود اشاره اشتغل اشكال اشوف اصبع اصبعين اصد اصفر اصلا اصلي اصليه اضافات اضافه اضافيه اضبط اضغط اضف اضفها اطراف اطفي اطفيها اطلب اطلع اطناشر اطول اظبط اظهار اظهر اظهرلي اظهرها اعاده اعتبرتها اعد اعدادات اعرض اعرضلي اعرضها اعكس اعكسها اعلي اعمد اعمده اعمل اعملها اعملي اغلاق اغلاقه افتح افتحها افتراضي افتراضيه افتس افتست افتسط افس افست افسد افسط افسيت افصت افصد افضل افقي اقدر اقرب اقسام اقصر اقصي اقطار اقفل اقفلها اقل اقلب اقلبه اقلبها اقول اكبر اكتب اكتر اكتم اكثر اكرره اكز اكس اكسا اكسات اكساد اكساط اكسب اكسبات اكست اكسد اكسز اكسس اكسسات اكسط اكسل اكسه اكسيس اكشف اكص اكواد ال الا الابعاد الاتجاه الاتجاهين الاتنين الاجزاء الاجمالي الاحتفاظ الاحتمالات الاحتياطي الاحتياطيه الاحداثي الاحداثيات الاحزمه الاختصار الاختصارات الاختيار الاخر الاخره الاخطاء الاخفاء الاخير الاخيره الاداه الادوات الاذونات الارصاد الارض الارقام الاركان الازاحه الازرار الازيموث الاساس الاساسي الاسقف الاسم الاشاره الاصبع الاصدارات الاصل الاصلي الاصليه الاضافه الاضلاع الاطراف الاظهار الاعاده الاعدادات الاعمده الافتراضي الافست الافقيه الاقرب الاقسام الاقطار الاقل الاقي الاكبر الاكسات الاكواد الالتقاط الالوان الامتافست الامر الانحراف الاوامر الاوتوكاد الاوضح الاوفست الاوفسيت الاول الاولويه الاولي الب الباقي الباقين الباقيه البحث البحور البدايه البذره البعد البلوكات البوليلاين البوينت التالي التاليه التاني التانيه التبديل التجميع التحديث التحديد التحقق التحويل التدوير التراجع الترتيب الترقيم التسويه التشغيل التصدير التصميم التصويب التطبيق التطبيقات التعادل التعديلات التفاصيل التفاعل التفاعلي التقاط التقاطع التقاطعات التقاطعين التقريبيه التقرير التقسيم التقطيع التكرار التنزيلات التنفيذ التوتال التوجيه التوصيل التوقيع التولرانس الثابت الثابته الثالثه الثاني الثانيه الجدول الجديد الجديده الجزء الجلسه الجمل الجمله الجهاز الجهه الحاجات الحاله الحالي الحاليه الحجم الحد الحدود الحركه الحروف الحساب الحفر الحفظ الخارج الخارجيه الخام الخانه الخروج الخريطه الخط الخطان الخطوات الخطوط الخطوه الخطي الخطين الخلفيه الدائره الداخل الداخليه الدقه الدليل الدوائر الدواير الدوران الرؤوس الرئيسي الرئيسيه الرجوع الردم الرسم الرسمه الرفع الرفعين الرقم الرقميه الركن الزاويه الزوايا الزوم الس السابقه الساعه السايبه السبب السجل السحب السطحين السفليه السماح السماحيه السماع السناب السهم الشائعه الشاذه الشاش الشاشه الشبكه الشغل الشكل الشمال الشمالي الشيك الصافي الصغيره الصوت الصوتي الصوره الضعف الضغطه الضلع الطبقات الطبقه الطبيعيه الطرف الطرفين الطريقه الطول الطويله الظاهر الظاهره العاديه العامي العثور العدد العرض العشريه العكس العكسي العلامات العلامه العلب العماره العمدان العمود العموديه العناصر العنصر الغاء الغربي الغي الفاصله الفتح الفرز الفرق الفروق الفريده الفست الفعل الفعلي الفقاعات الفلتر الفلل الفهارس الفيلا الفيلات القائمه القالب القدم القديم القريبه القص القطر القطرين القطعه القوائم القوالب القوس القياس القياسات القيت القيمه الكاد الكاش الكامل الكبيره الكتابه الكل الكلام الكلمه الكلي الكليه الكميات الكود الكيان الكيانات الكيبورد اللابل اللف اللمس اللوح اللوحه اللون اللي الليل الليلي المؤشر المائله الماستر المايك المباني المبني المتابعه المتافسته المتافسه المتسجله المتصفح المثلثات المجموع المجموعات المحاور المحتوي المحدده المحسوب المحطه المحور المحوران المحورين المحيط المخالف المختار المخزن المخزنه المخصصه المد المدي المراجع المراجعه المراد المراه المربع المرجع المرسوم المرسومه المركز المركزيه المزيد المساحات المساحه المساعد المسافات المسافه المستطيلات المستوي المسح المشاريع المشتركه المشروع المصدر المضافه المضلع المطلوبه المظهر المعامل المعاينه المفضله المقابل المقاس المقطع المقفول المقفوله المقياس المكان المكرر المكرره الملف الملفات الممكنه المناسيب المنسوب المنطقه المنفذ الموبايل الموج الموجب الموجود الموجوده الموجودين الموضوع الموقع الميزانيه الميزه الميل الناحيه النتيجه النسبه النسخ النسخه النص النصوص النظام النقاط النقط النقطه النقل النهار النهارده النهاري النهايه النوع الهدف الهندسه الوان الوتر الوحدات الوصف الوضع الويب الي اليوم امبارح امتداد امتداده امحي امر امسح امسحه امسحها امسك انا انترنت انتقائي انحدار انحراف انزل انسخ انسي انشئ انشاء انعكاس انفذها انقل انهاء انهم انهي انواع اهه اوامر اوت اوتوكاد اوريني اوف اوفس اوفست اوفسد اوفسط اوفسيت اوفص اوقع اول اولا ايا ايام ايقاف ايقونه ايميل ايه ايي اييي بابلز باتجاه باحداثي باحداثيات بادئ بادئه بارقام بارقامها بازاحه باسم باشا باصبع باصبعين باصدار باقرب باقي بال بالاحداثيات بالارقام بالاسم بالاصبع بالاوامر بالبوصله بالتراجع بالترتيب بالتصميم بالتنصيف بالجزء بالخارج بالداخل بالدرجات بالرقم بالصوت بالصوره بالظبط بالعربي بالفدان بالفعل بالكلام باللمس باللوحه بالمتر بالمحاور بالمسافه بالمقاس بالمواصفات بالنتيجه بالنسبه بالنقاط بالنقط بالهكتار بالونات باي ببادئ ببادئه بتاع بتاعت بتاعتي بتاعه بتتحفظ بتتحول بتتقاطع بتدور بترتيب بتغيير بتفضل بتقدر بتقطع بتقطعه بجدول بجهز بحث بحرف بحور بخطوه بخلاف بدائل بدايه بدل بدلي بدواير بدون بدي بذره برا برامج برتقالي برقم برقمها برنس بره بزاويه بزياده بسبب بسمعك بصيغه بطل بطول بعد بعدد بعده بعدها بعدين بعض بعضها بعيد بعيده بفلل بقت بقي بقيها بكتير بكل بكود بلان بلوك بمثلث بمقدار بملف بمنسوب بناء بنحسب بنسجل بنصف بنط بنعمل بنفس بنفسجي بنقطتين بنقطه بواسطه بوحده بوصله بولي بوينت بوينتات بياخد بيانات بياناتها بيبقي بيت بيتحسب بيتقابلوا بيتقص بيتمد بيختار بيدعم بيرج بيرجع بيسيب بيشاور بيضاء بيعدي بيفتكر بيقطعها بيقطعوه بيقطعوها بيلقط بين بينهم بيه بيها بيوق تاكيد تالفه تاني تانيه تبدو تبديل تبعد تبي تتحرك تتدور تتعكس تتقبل تتنسخ تجاهل تجميع تجهيز تحت تحتاجه تحديث تحديد تحرير تحريك تحفظها تحكم تحويل تحيه تخلص تخمين تدو تدوس تدوير تراجع تراكمي تربيع ترتيب ترجع ترجعله ترقيم ترقيمات ترقيمها تسجيل تسع تسعتاشر تسعطاشر تسعه تسعون تسعين تسميه تسويه تشتغل تشغيل تشوف تشيك تصدير تصغير تصميم تصويب تضاف تطبيق تعبير تعد تعديل تعذر تعليق تعليمات تعمل تعمله تغي تغيير تفتح تفضل تقاطع تقاطعات تقاطعين تقدر تقريب تقريبا تقرير تقسمها تقسيم تقسيمه تقصد تقصه تكبير تكتب تكرار تكرارها تكرر تكرمت تكون تكوين تلات تلاته تلاتين تلتاشر تلطاشر تلقائي تمام تماما تمان تمانين تمانيه تمت تمده تمسح تمشي تمن تمنتاشر تمنطاشر تنبيه تنسخه تنفيذ تنقل تنقله تهشير توتال توجد توجيه توسيط توصيل توق توقيع تولرانس ثابت ثابته ثانيتين ثانيه ثبت ثلاث ثلاثه ثلاثين ثمانين ثمانيه ثواني جاري جاهزه جاي جبلي جدا جداول جدول جديد جديده جراد جرب جرد جريد جزء جلسه جماعي جماعيه جمله جميع جميعا جنب جنبه جنبها جنوب جهاز جهت جهز جهه جوا جوانا جوه جيبلي جيه حاجات حاجه حاد حاله حتي حجم حداشر حدد حدود حديث حذف حرك حركه حروف حساب حسابات حسابيا حسب حسنا حصل حضر حفر حفظ حمرا حمل حوالي حوالين حول خارج خارجي خالص خبي خدني خريطه خطا خطه خطوات خطوط خطوه خطي خطين خطيين خفاف خفيفه خلاص خلال خلص خلصت خلصتش خلف خلفيه خلي خليلي خليه خليها خمس خمستاشر خمسطاشر خمسه خمسون خمسين خيارات دائره داخل داله دايرتين دايره دبل دبليو درايف درجات درجه دقائق دقه دقيقه دلالي دلوقتي دليل دمج دواير دوت دور دوران دورلي دوس دول ديمنشن ذاكره رؤوس رئيس رئيسي راجع راجعلي راس راسها راسي ربط ربع رجع رجعت رجعلي رجعني رجعها رجوع ردم رسم رسمته رسمناه رسمه رسومات رسوماتك رسوماتي رصد رفع رفعين رقم رقمها ركب ركز ركن رمادي رها روح روحلي ريت زائد زاوي زاويه زايد زحزح زرار زوايا زوج زود زوم زون زووم زياده سائر سابق سابقه ساعه سانتي سبع سبعتاشر سبعطاشر سبعه سبعون سبعين ستاشر سته ستون ستين سجل سجلت سدر سريع سطاشر سطح سطر سماحيه سماوي سمحت سمي سناب سنتي سنتيمتر سهم سور سوي سويت سيب سيبلي سيبها سيف شاذه شاش شاشه شبكه شرق شرقي شريط شغال شغل شغلت شغلها شكل شمال شمالي شوف شوفلي شوي شويه شيك شيل شيلها شيلهم شيلي صحيح صحيحه صدر صغر صغرلي صغير صغيره صفحه صفر صليب صناديق صندوق صوت صوتي صور صوره صياغه صيغه ضبط ضرب ضعيفه ضغط ضغطه ضفتها ضلع ضيف ضيفهم طالع طبق طبقات طبقته طبقه طرف طرفي طرفين طريقه طرين طلب طلبته طلع طلعلي طول طوله طولها طويله طير ظاهر ظاهره ظبط ظهر ظهرلي ظهرها عاديه عال عامه عاوز عاوزك عاوزه عاوزين عاوزينك عايز عايزك عايزه عايزين عايزينك عايمه عدا عدد عدل عرض عرضها عرف عزل عشان عشر عشره عشرون عشري عشرين عشريه عقار عقارب عكس علامات علامه علب علبه علي عليه عليها عمارات عماره عمدان عمل عملته عملناه عملي عمليات عمود عمودي عموديه عناصر عند عندي عنصر عنه عها عواميد عوده غامق غرب غطي غلط غير غيرها فاتح فاتعمل فارغه فاضل فاضي فاضيه فالفرق فتح فتحات فتحتها فحص فدان فرز فرق فست فشل فضلك فضي فعل فقاعات فقاقيع فقط فلا فلات فلتر فلتره فلل فهرس فهم فهما فهمت فهمتهاش فهمني فورا فوق فيل فيلا فيلات فيلل فيله فين فيه فيها فيهم قائمه قارن قارنلي قالب قايم قايمه قبل قبله قدام قدامه قدامي قراءات قراءه قرب قريب قريبه قسم قسمه قصدك قصدها قصير قصيره قطبي قطبيه قطر قطرها قطرين قطع قطعه قفل قلب قلته قلل قليله قوالب قوالبي قوس قول قوي قياس قياسات قيراط قيس قيسلي قيمه كاد كافه كام كامر كامل كامله كاميرا كان كانت كانفس كاي كبر كبرلي كبري كبير كبيره كتاب كتابات كتابه كتبته كتبتها كخط كده كذا كرر كشف كفايه كلمه كله كلها كلهم كمان كمحاور كمساحه كميات كنتور كنقط كنقطه كهدف كوبي كود كولمن كون كيه كيو لابل لاحداثي لاحداثيات لاختيار لازق لازم لافست لاقي لاقيلي لاقيها لاول لايقاف لاين لبر لبرا لبراا لبره لبرو لتحديد لتحريكها لتحميل لجو لجوا لجواه لجوه لحد لحدود لحساب لخارج لخط لداخل لدقه لرسوماتك لرفعها لرقم لزميلك لسطح لسه لشبكات لضلع لعرض لعند لغايه لغي لفست لفيلا لقائمه لقدام لقطع لقيت لكل للارصاد للارقام للاعلي للاغلاق للافتراضي للاكسات للاوفست للبرا للبره للتحريك للتربيع للتشخيص للتطبيق للتكبير للتنزيل للتوتال للتوصيل للجدول للجهاز للجوه للخارج للخطوط للداخل للدقه للرسم للرقم للسنتي للشاشه للشغل للطباعه للعناصر للفحص للفرز للقياس للمحاور للمحور للمرجع للمستطيل للمشروع للمقارنه للمقاس للمقفول للموقع للنسخ للنص للنقر للنقط للنقطه للواتساب للواجهه للون لما لمثلثات لمحتواها لمحمود لمحور لمس لمعرفه لنا لنص لنفس لنقط لنقطه لها لهم لواحد لوب لوح لوحات لوحدها لوحه لورا لون ليلي ليه ليها مؤشر مؤقت مئه مائه ماختارتش ماسمعتش ماشي ماعدا مافست ماكتبتش ماكرو ماكروهاتي ماوس ماوفست مايك مايه مباني مبقاش مبقتش مبناه مبني مبو متابعه متاح متافست متافسته متافسه متاكد متاوفست متجمعه متر مترات متربع مترين متزحزح متساويه متسجل متسجله متعادل متعامد متعدد متعدده متعمل متكرر متكرره متوازيان متوازيين متوسط متوصله مثال مثلا مثلث مثلثات محاذاه محاور محاورها محاوير محتاج محتاجك محتاجه محتاجها مححور محدب محدد محدداها محدش محر محرك محسوبه محطه محفوظ محليه محور محورين محوور محيط محيطها مختاراها مختلف مختلفين مخزنه مدبله مدعومه مرات مراجعه مراه مرايه مربع مربعه مرجع مرسوم مرسومه مركز مره مزاح مزاحه مزحزح مزدوجه مساح مساحات مساحتها مساحه مسار مساعد مساعده مسافات مسافه مستخدم مستطيل مستقيم مستقيمه مستمر مستني مستوي مسح مسحه مسحها مسمي مسميات مشاركه مشاريع مشتركه مشروع مشروعي مشيك مضلع مطابقه مطبخ مظبوط مظهر مظهرلكش معادله معاك معامل معاملات معايا معاينه معرفتش معروف معكوس معكوسه معلومات معمول معين مغلق مفتوح مفتوحه مفرد مفرغ مفرغه مفرود مفهمتش مفهوم مفيش مفيهوش مقابل مقارنه مقاس مقاسات مقاطع مقبول مقسم مقسومه مقطع مقفول مقفوله مقياس مقياسه مكان مكانك مكاني مكتوب مكتوبه مكرر مكرره ملاحظه ملحوظه ملخص ملف ملقوطه ملهاش ملونه ملي ممتده ممكن مناسبه مناسيب مناور مناوير منتصف منسوب منسوبها منطقه منظر منفذ منها منهم منوره مهم موازي موافق موجب موجود موجوده موجودين موس موسوعه موضوع موقع موقعك موقعي ميل مينفعش ميه ناحي ناحيا ناحيت ناحيتي ناحيه ناخر ناقص ناقصه نتائج نتيجه نحتفظ نحو نحوه نحيت نحيه نزل نستخدم نسخ نسخه نصف نصل نصوص نضف نضيف نطاق نظام نظف نعم نفذ نفر نفس نفسه نفسها نفسي نقاط نقص نقط نقطت نقطتين نقطك نقطه نقل نكمل نمره نموذج نهائي نهاري نهايه نواحي نود نودز نوع هات هاتش هاتلي هاخد هتتحرك هتتمسح هتفضل هتكتب هذه هعمل هنا هندسه هيبقي هيتم هيطابق هيعدي وابعتها واتساب واحد واحده واختصارات وادوس وارقامها واستخراج واسم واسماءها واضافه واضغط وافتحها واقطار واقف واقفل واقفه والا والابعاد والاحداثيات والاقطار والاكبر والبدايه والتثبيت والتحريك والتعديل والتقارير والتقاطع والتقاطعات والتقسيم والتكبير والخطوط والرجوع والردم والرسم والرسومات والطبقات والعمدان والفرق والفلتر والقياسات والكشف والماوس والمحور والمساحات والمسافه والمعلومات والمقاسات والناحيه والنقط والهدف وانا وانحراف واي وبعدها وبعدين وتاكد وتختفي وترسمها وتصد وتقاطع وتقدر وتقسيم وتكبير وتوق وجر وحجم وحده وحساب وخلي ودايره ودني ودوايرها وديني ورا ورجع وردم وردي ورسومات ورفع ورقم ورني ورنيلي ورين ورينا وريني وسع وسيب وصف وصل وصلت وصلني وضع وطلع وطلعلي وعرض وعكسها وعمدان وعند وقت وقع وقعلي وقف وقفلي وقياساته ولد ولو ولون ومحور ومحورين ومساحه ومسافات ومسافه ومسمياتها ومش ومع ومعاها ومن ونحسب ونختار ونص ونقط وهتتحفظ وهيتحفظ ويعيد ياخد ياريت يبقوا يبقي يتبعت يتحفظ يتغير يتم يتمد يحتاج يحتفظ يحرك يحركها يحل يحول يختار يدوي يرج يرجعها يرجعهم يرسم يسار يساوي يضاف يظهر يعرض يعكس يعمل يعني يفتحه يفضل يقابله يقترح يقطع يقف يكبر يكم يكون يلغي يلمس يمس يمسحها يمسك يمكن يمين ينفذ ينفع يوجد'.split(' '));
const VOC_W = 'افست اوفست متافست محاور محور اكسات نقط نقاط نقطه جدول جداول مقاسات مقاس ابعاد احداثيات احداثي عمدان علب فيلا فيلات مسميات ارقام اسماء تقاطعات امسح اخفي اظهر فلتر تراجع لداخل لخارج داخل خارج مسافه زاويه مساحه هات اعمل ارسم وريني طبقه طبقات الاكسات المحاور النقط الفيلا العمدان العلب المقاسات الابعاد الجدول الاحداثيات الاوفست الشاشه اللوحه سنتيمتر ملف تصدير حفظ احفظ'.split(' ');
function lev(a, b, k) {
  if (Math.abs(a.length - b.length) > k) return k + 1; let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const c = [i]; let mn = i; for (let j = 1; j <= b.length; j++) { const v = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); c.push(v); if (v < mn) mn = v; } if (mn > k) return k + 1; p = c; }
  return p[b.length];
}
function fuzzyFix(q) {
  const nz = w => w.replace(/[\u064b-\u0652\u0640]/g, '').replace(/[إأآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  let ch = false;
  const out = String(q).split(/(\s+)/).map(tok => {
    if (!/^[\u0621-\u064a\u064b-\u0652]{4,}$/.test(tok)) return tok; const w = nz(tok); if (KNOWN_W.has(w) || VOC_W.includes(w)) return tok;
    let pre = '', core = w; const m = w.match(/^(ال|لل|و|ب|ل|ف)(.{4,})$/); const tryW = x => { const k = x.length >= 8 ? 2 : 1; let best = k + 1, bw = []; for (const v of VOC_W) { const d = lev(x, v, k); if (d < best) { best = d; bw = [v]; } else if (d === best && d <= k) bw.push(v); } return best <= k && bw.length === 1 ? bw[0] : null; };
    let r = tryW(w); if (!r && m && !KNOWN_W.has(m[2])) { const r2 = tryW(m[2]); if (r2) r = m[1] + r2; }
    if (r) { ch = true; return r; } return tok;
  }).join('');
  return ch ? out : q;
}
function normCmd(txt) {
  let s = ' ' + String(txt).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٫]/g, '.').replace(/(\d),(\d)/g, '$1.$2')
    .replace(/[ً-ْـ]/g, '').replace(/[إأآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى(?![ء-ي])/g, 'ي').replace(/[–—_]/g, '-').replace(/[«»"]/g, ' ') + ' ';
  s = s.replace(/(?<![ء-ي])(?:ال)?(?:اكص|اكز|اكسس|اكسا|اكسه|احس|محوور|مححور|محر|axis|axes)(?![ء-ي])/gi, ' اكس ')
    .replace(/(?<![ء-ي])(?:ال)?(?:تقاطع|خط|الخط|نقطه تقاطع|تقاطع محور)\s+(?=[A-Za-z]\b|\d|[ء-ي]{1,4}\s+(?:مع|و|في)\s)/g, ' محور ')
    .replace(/(?<![ء-ي])(?:وقع|وقعلي|وقعلى|وقفلي|وقف|طلعلي|طلع لي|هاتلي|هات لي|جيبلي|جبلي|ورينى|ورني|ورنيلي)(?![ء-ي])/g, ' هات ')
    .replace(/(?<![ء-ي])ال(?=فيل[اهة])/g, '');
  s = s.replace(/(?<![ء-ي])(?:ال)?(?:اكساد|اكسز|اكسسات|اكساط|اكسيس)(?![ء-ي])/g, ' اكسات ')
  s = s.replace(/(?<![ء-ي])(?:ال)?(?:اجساد|اجسام|اكسب|اكسبات)(?![ء-ي])/g, ' اكسات ')
    .replace(/(?<![ء-ي])(?:افتست|افتس|افتسط|افسيت|افسد|افصت|اوفسد|افسط|اوفسط|اوفص|افصد|لافست|لقيت|القيت|لفست|الفست|اكست|اكسط|اكسد)(?=\s+(?:(?:كل|جميع)\s+)?(?:ال)?\s*(?:اكس|محاور|محور|محاوير|فيل|\d|[A-Za-z]))/g, ' افست ')
    .replace(/(?<![ء-ي])(?:لجوه|لجواه|لجوا|لجو|جوه|جوا)(?![ء-ي])/g, ' لداخل ')
        .replace(/(?<![ء-ي])(?:نفذلي|نفزلي|نفذلى|نفز|نفذ|نفزه|نفذه|سويلي|اديني|ادينى|عملي)(?![ء-ي])/g, ' اعمل ')
    .replace(/(?<![ء-ي])(?:جيبلي|جيب|جبلي|جبلى|جيبلى|هاتلى)(?![ء-ي])/g, ' هات ')
    .replace(/(?<![ء-ي])(?:لبره|لبرا|لبرو|لبر|لبرة|بره|برا|برة|لبراا|للبره|للبرا)(?![ء-ي])/g, ' لخارج ')
    .replace(/(?<![ء-ي])(?:مش|ما|مبقتش|مبقاش)\s*(?:عايز|عاوز|محتاج|عاوزه|عايزه|عايزين|عاوزين|محتاجه)(?:\s*اشوف)?(?![ء-ي])/g, ' اخفي ')
    .replace(/(?<![ء-ي])(?:عايز|عاوز|عاوزه|عايزه|عايزين|عاوزين|نفسي|محتاج|ممكن|تقدر)\s*(?:ا)?(?:شوف|اشوف|اري|ارى)(?![ء-ي])/g, ' اظهر ')
    .replace(/(?<![ء-ي])(?:ا)?(?:وريني|ورني|ورينا|اوريني)(?![ء-ي])/g, ' اظهر ')
    .replace(/(?<![ء-ي])[وف]?(?:ت|ي|ن|ا)?(?:نضف|نظف|طير|فضي|امحي|امحى|ارمي|تخلص\s*من|اتخلص\s*من|خلص\s*على|خلص\s*من)(?:لي|لنا|ها|هم|ه|لها|لهم)?(?![ء-ي])/g, ' امسح ')
    .replace(/(?<![ء-ي])[وف]?(?:ت|ي|ن|ا)?(?:خبي|استر|غطي)(?:لي|لنا|ها|هم|ه|لها|لهم)?(?![ء-ي])/g, ' اخفي ')
    .replace(/(?<![ء-ي])[وف]?(?:ت|ي|ن|ا)?(?:حضر|جهز|سوي|ركب|كون|ولد|اعملي|عملي|اعملّي)(?:لي|لنا|ها|هم|ه|لها|لهم)?(?![ء-ي])/g, ' اعمل ')
    .replace(/(?<![ء-ي])(?:عاوزك|عايزك|عاوزينك|عايزينك|عاوزين|عايزين|عاوزه|عايزه|عاوز|عايز|ممكن|لو سمحت|من فضلك|يا ريت|ياريت|تقدر|ينفع|محتاجك|محتاج|ابغي|اريد|بدي|لو تكرمت|يا باشا|يا هندسه|يا برنس)(?![ء-ي])/g, ' ')
    .replace(/(?<![ء-ي])(?:ت|ي|ن)?(?:اوفسيت|افسيت|اوفست|افست)(?:لي|لى|لنا|ها|هم|له)?(?![ء-ي])/g, ' افست ')
    .replace(/(?<![ء-ي])[وف]?(?:ت|ي|ن)طلع(?:لي|لى|لنا|ها|هم|له|لها)?(?![ء-ي])/g, ' طلع ')
    .replace(/(?<![ء-ي])(ل)ي(ها|هم|ه)(?![ء-ي])/g, '$1$2');
  s = s.replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])(?![A-Za-z])/g, (m, d, l) => d + ' ' + l).replace(new RegExp(`([${AR}])([A-Za-z0-9+])`, 'g'), '$1 $2').replace(new RegExp(`([A-Za-z0-9+])([${AR}])`, 'g'), '$1 $2');
  return s;
}
function parseCmd(txt) {
  let s = normCmd(txt);
  // رقم المبنى
  let zone = null;
  const zre = new RegExp(`(?<![${AR}A-Za-z])(?:فيلا|فيلل|فلا|فيله|عماره|عمارات|مبني|بلوك|منطقه|قطعه|زون|بيت|عقار|نموذج|بلوك|villa|block|bldg|building|zone|plot|unit|lot)\\s*(?:رقم|نمره|no\\.?|#)?\\s*([A-Za-z]{0,2}\\s?\\d{1,5}[A-Za-z]?)(?![\\d.])`, 'i');
  let zm = s.match(zre) || s.match(/(?:@|#)\s*([A-Za-z]?\d{1,5})/) || s.match(new RegExp(`(?<![${AR}A-Za-z])(?:في|ف|فى|ب|عند)\\s+(\\d{3,5})(?![\\d.])`)) || s.match(/(?<![\d.+-])(\d{3,5})(?![\d.]|\s*(?:م|متر|سم|m|cm)(?![ء-ي]))/);
  if (zm) { zone = zm[1].replace(/\s/g, '').toUpperCase(); s = s.replace(zm[0], ' '); }
  const stake = /وقع|توقيع|اوقع|وديني|خدني|روحلي|stake/i.test(s);
  const wantDist = /مقاس|مسافه|قيس|قيسلي|كام متر|بعد|طول|dist|بين/i.test(s);
  s = s.replace(WB('النقطه دي|المحور دي|دي النقطه|ده|دا|دى'), ' ');
  // الأرقام بالكلام
  for (const [w, n] of NUMW) s = s.replace(WB(`(?:ل|و|ب)?(?:${w})`), m => ' ' + (/^[لوب]/.test(m) && !new RegExp(`^(?:${w})$`).test(m) ? m[0] + ' ' : '') + n + ' ');
  s = s.replace(WB('(?:ب)?كام\\s*(?:متر|م)'), ' كام ');
  // رقم بعد كلمة «محور/اكس» = اسم محور مش مسافة
  s = s.replace(new RegExp(`((?:^|\\s)(?:لل|ال|ل|بال|و)?(?:محور|اكس|axis|grid)\\s+(?:ال\\s*)?)(\\d{1,3}[A-Za-z]?'?)(?![\\d.])`, 'gi'), (m, a, n) => a + '⟦' + n + '⟧ ');
  s = s.replace(new RegExp(`((?:^|\\s)(?:[لب]?(?:ناحيه|ناحيت|ناحيتي|نحيه|نحيت|تحيه|ناحي|ناحيا|نواحي|جهه|جهت|اتجاه)|نحو|نحوه|towards?)\\s*(?:(?:ال)?(?:اكس|محور|axis)\\s*)?(?:ال\\s*)?)(\\d{1,3}[A-Za-z]?'?)(?![\\d.])`, 'gi'), (m, a, n) => a + '⟦' + n + '⟧ ');
  // المسافات
  s = s.replace(/(?<![⟦\d.])(\d+(?:\.\d+)?)\s*(?:سم|سنتي|سنتيمتر|سانتي|cm)(?![ء-يA-Za-z])/gi, (m, v) => ` ${+v / 100}م `);
  s = s.replace(/(?<![⟦\d.])(\d+(?:\.\d+)?)\s*(?:مم|ملي|mm)(?![ء-يA-Za-z])/gi, (m, v) => ` ${+v / 1000}م `);
  s = s.replace(/(?<![⟦\d.])(\d+(?:\.\d+)?)\s*(?:متر|مترات|م|m|meter)\s*(?:و\s*|)(نص|ربع)(?![ء-ي])/gi, (m, v, f) => ` ${+v + (f === 'نص' ? 0.5 : 0.25)}م `);
  s = s.replace(/(?<![⟦\d.])(\d+(?:\.\d+)?)\s*(?:متر|مترات|م|m|meter|meters)(?![ء-يA-Za-z])/gi, (m, v) => ` ${v}م `);
  s = s.replace(WB('مترين\\s*و\\s*نص'), ' 2.5م ').replace(WB('متر\\s*و\\s*نص'), ' 1.5م ').replace(WB('متر\\s*الا\\s*ربع'), ' 0.75م ').replace(WB('مترين'), ' 2م ').replace(WB('(?:نص|نصف)\\s*متر'), ' 0.5م ').replace(WB('ربع\\s*متر'), ' 0.25م ').replace(WB('متر'), ' 1م ');
  // أسماء الحروف بالعربي
  for (const [w, L] of LETW) s = s.replace(WB(`(?:ل|و)?(?:${w})`), m => { const pre = /^[لو]/.test(m) && !new RegExp(`^(?:${w})$`).test(m) ? m[0] + ' ' : ''; return ' ' + pre + L + ' '; });
  // التقطيع
  const toks = []; const R = [
    [/^⟦([^⟧]+)⟧/, m => ({ t: 'L', v: m[1].toUpperCase() })],
    [/^(\d+(?:\.\d+)?)م(?![ء-ي])/, m => ({ t: 'D', v: +m[1] })],
    [/^-\s*(?=\d+(?:\.\d+)?م(?![ء-ي]))/, () => ({ t: 'S', v: -1 })],
    [/^\+/, () => ({ t: 'S', v: 1 })],
    [new RegExp(`^(?:[لب]?(?:ناحيه|ناحيت|ناحيتي|نحيه|نحيت|تحيه|ناحي|ناحيا|نواحي|جهه|جهت|اتجاه)|نحو|نحوه|نحيه|towards?)\\s*(?:(?:ال)?(?:اكس|محور|axis)\\s*)?(?:ال\\s*)?⟦?([A-Za-z]{1,2}'?|\\d{1,3}[A-Za-z]?)⟧?(?![A-Za-z\\d])`, 'i'), m => ({ t: 'R', v: normLbl(m[1]) })],
    [new RegExp(`^(?:جوه|جوا|لجوه|لجوا|للجوه|للداخل|لداخل|داخل|بالداخل|الداخل|ناحيه الداخل|ناحيه جوه|جوانا|inside|inward|in)(?![${AR}A-Za-z])`, 'i'), () => ({ t: 'R', v: 'in' })],
    [new RegExp(`^(?:بره|برا|لبره|لبرا|للبره|للخارج|لخارج|خارج|بالخارج|الخارج|ناحيه الخارج|ناحيه بره|outside|outward|out)(?![${AR}A-Za-z])`, 'i'), () => ({ t: 'R', v: 'out' })],
    [new RegExp(`^(?:زايد|زائد|بزياده|plus)(?![${AR}A-Za-z])`, 'i'), () => ({ t: 'S', v: 1 })],
    [new RegExp(`^(?:ناقص|minus)(?![${AR}A-Za-z])`, 'i'), () => ({ t: 'S', v: -1 })],
    [new RegExp(`^[${AR}]*فس(?:ي)?ت[${AR}]*(?![${AR}A-Za-z])`), () => ({ t: 'O' })],
    [new RegExp(`^(?:[وب]?(?:اوفست|اوف ست|افست|متافست|متاوفست|مافست|ماوفست|متافسته|اوفسيت|مزاح|مزاحه|ازاحه|بازاحه|مزحزح|بعيد|بعيده|offset|off))(?![${AR}A-Za-z])`, 'i'), () => ({ t: 'O' })],
    [new RegExp(`^(?:من|from)(?![${AR}A-Za-z])`, 'i'), () => ({ t: 'F' })],
    [new RegExp(`^(?:الي|لحد|لغايه|حتي|لعند|to|->|→|←|ل)(?![${AR}A-Za-z])`, 'i'), () => ({ t: 'T' })],
    [/^(\d{1,3}(?:\.\d+)?[A-Za-z]?'?)(?![\d.])/, m => ({ t: 'N', v: m[1] })],
    [/^([A-Za-z]{1,2}'?)(?![A-Za-z])/, m => ({ t: 'L', v: m[1].toUpperCase() })],
    [/^[-\/\\×*,،&|]/, () => null], [/^\S+?(?=[-\/\\×*,،&|]|\s|$)/, () => null], [/^\s+/, () => null]];
  let rest = s;
  while (rest.length) { for (const [re, f] of R) { const m = rest.match(re); if (m && m[0].length) { const k = f(m); if (k) toks.push(k); rest = rest.slice(m[0].length); break; } } }
  // تجميع: محور + إزاحته
  const ex = []; let cur = null, pend = null, last = null, groups = [[]];
  const offOf = () => { if (cur && (last === 'L' || last === 'O' || last === 'S' || last === 'D' || last === 'R')) return cur.off || (cur.off = { v: null, sign: 0, dir: null }); return pend || (pend = { v: null, sign: 0, dir: null }); };
  const dLater = i => { for (let j = i + 1; j < toks.length; j++) { if (toks[j].t === 'D') return true; if (toks[j].t === 'L' || toks[j].t === 'N') return false; } return false; };
  for (let ti = 0; ti < toks.length; ti++) { const k = toks[ti];
    if (k.t === 'N' && (last === 'O' || last === 'S') && !dLater(ti) && (offOf().v == null)) { offOf().v = parseFloat(k.v); last = 'D'; continue; }
    if (k.t === 'N' || k.t === 'L') { const l = normLbl(k.v); cur = { lbl: l, off: pend }; pend = null; ex.push(cur); groups[groups.length - 1].push(cur); last = 'L'; continue; }
    if (k.t === 'O') { offOf().kw = true; last = 'O'; continue; }
    if (k.t === 'S') { offOf().sign = k.v; last = 'S'; continue; }
    if (k.t === 'D') { const o = offOf(); if (o.v == null) o.v = k.v; else if (pend == null) { pend = { v: k.v, sign: 0, dir: null }; } last = 'D'; continue; }
    if (k.t === 'R') { const o = cur ? (cur.off || (cur.off = { v: null, sign: 0, dir: null })) : offOf(); o.dir = k.v; last = 'R'; continue; }
    if (k.t === 'F' || k.t === 'T') { if (groups[groups.length - 1].length) groups.push([]); cur = null; last = k.t; continue; }
  }
  // «افست B ... C متر» من غير كلمة ناحية: يبقى أوفست B ناحية C
  if (ex.length === 2 && isNumL(ex[0].lbl) === isNumL(ex[1].lbl) && ex[0].off && !ex[0].off.dir && ex[1].off && !ex[1].off.kw && !ex[1].off.sign && !ex[1].off.dir) {
    ex[0].off.dir = ex[1].lbl; if (ex[0].off.v == null) ex[0].off.v = ex[1].off.v; ex[1].off = null;
  }
  for (const e of ex) if (e.off && e.off.v == null) { e.off.v = 1; e.off.dflt = true; }
  // تكوين النقط: محور حروف + محور أرقام
  const pts = [], singles = [];
  for (const g of groups) { for (let i = 0; i < g.length;) { const a = g[i], b = g[i + 1]; if (b && isNumL(a.lbl) !== isNumL(b.lbl)) { pts.push(isNumL(a.lbl) ? [b, a] : [a, b]); i += 2; } else { singles.push(a); i++; } } }
  return { pts, singles, zone, stake, wantDist, toks };
}
const exName = e => e.lbl + (e.off ? `${e.off.sign < 0 ? '−' : e.off.sign > 0 ? '+' : '±'}${fmtN(e.off.v)}${e.off.dir ? (e.off.dir === 'in' ? ' جوه' : e.off.dir === 'out' ? ' بره' : '→' + e.off.dir) : ''}` : '');
const fmtN = v => String(+(+v).toFixed(3));
const ptName = p => (p[0].off || p[1].off) ? `${exName(p[0])} × ${exName(p[1])}` : `${p[0].lbl}-${p[1].lbl}`;
function axesErr(RR) {
  if (RR.near) { const b = RR.near.bb; S.flash = null; zoomToXY((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, Math.max(b[2] - b[0], b[3] - b[1])); showResult('المحور مش موجود', [['', RR.err], ['المحاور الموجودة', RR.labs]], []); return; }
  toast(RR.err, 4500);
}
const ASK_HELP = '<div class="muted" style="line-height:1.9;margin:4px 0 8px">اكتب بأي طريقة، مثلاً:<br>• هاتلي احداثي A-1 في فيلا 266<br>• ايه متأفست متر مع واحد فيلا 266<br>• سي زايد نص متر مع 3 ناقص متر 266<br>• C اوفست متر ناحية B مع 2<br>• المسافة من A-1 لحد A-4 في 266<br>• كام متر بين محور A و E<br>• افست اكس B ناحية اكس A متر<br>• فلتر اللوحة وخلي الاكسات ومسمياتها واسم الفيلا بس<br>• رجع اللوحة<br>• وديني لـ بي اتنين في 266<br>• افست كل الاكسات متر لجوه وطلع نقط<br>• افست A ناحية B متر في 306 وطلعلي SDR<br>• افست A ناحية B متر في 306 وطلع نقط التقاطعات<br>• جدول توقيع فيلا 303 (وبعدين «التالية»)<br>• نقطة 105 في 266<br>• اقطار فيلا 303 / جدول المسافات<br>• انا فين؟ / راجع النقطة<br>• دور على كلمة مطبخ<br>• انسى الفيلا (بيفتكر آخر فيلا كتبتها)<br>من غير رقم الفيلا بياخد الأقرب لنص الشاشة</div>';
async function askAxes(pre) {
  if (!S.D) return toast('افتح لوحة الأول');
  const X = buildAxes();
  if (!X || !X.list.length) return toast('مش لاقي محاور بدواير أسماء في اللوحة دي');
  const mic = `<button class="btn" id="askMic" type="button" style="width:100%;margin:2px 0 6px;font-size:17px">🎤 اتكلم</button>`;
  setTimeout(() => { const b = $('#askMic'); if (b) b.onclick = async () => { const t = await voiceAsk(b); if (t) { const i = document.querySelector('[data-k="q"]'); i.value = t; i.focus(); } }; }, 0);
  const v = await form('🧠 المساعد', [{ k: 'q', label: `اكتب أو اتكلم — اتعرفت على ${X.list.length} محور`, type: 'text', value: pre != null ? pre : (S.set.lastAsk || '') }], 'تنفيذ', mic + ASK_HELP);
  if (!v || !v.q.trim()) return;
  S.set.lastAsk = v.q.trim(); saveSet();
  runAsk(v.q);
}
// صوت ← نص: بيختار من الاحتمالات أول واحد مفهوم كمحاور
async function voiceAsk(btn) {
  if (!N.canListen()) { toast('الصوت مش متاح هنا — استخدم مايك الكيبورد 🎤 في الخانة', 4500); return null; }
  const o = btn && btn.textContent; if (btn) { btn.textContent = '🔴 بسمعك…'; btn.disabled = true; }
  try {
    const m = await N.listen('قول المحاور، مثلاً: ايه واحد في فيلا 266');
    if (!m.length) { toast('ماسمعتش حاجة، جرب تاني'); return null; }
    // كل بدائل السماع: نصلّح الأخطاء الشائعة (اكساد→اكسات…) ونختار الأوضح فهماً
    const KW = /افست|مزاح|نقط|نقاط|فلتر|محاور|محور|اكسات|اكس|فيلا|احداثي|مقاس|ابعاد|جدول|مسافه|زاويه|مساحه|وقع|هات|طلع|خلي|سيب|شيل|اظهر|اخفي|تقاطع|ركز|وديني|دور|احفظ|تراجع|sdr|سدر/;
    const sc = t => { const nt = normCmd(t); let c = { pts: [], singles: [], zone: null }; try { c = parseCmd(t); } catch (_) { } return c.pts.length * 3 + c.singles.length + (c.zone ? 1 : 0) + (nt.match(new RegExp(KW.source, 'g')) || []).length * 2; };
    return m.slice().sort((a, b) => sc(b) - sc(a))[0].replace(/(?<![ء-ي])(ال)?اكساد(?![ء-ي])/g, '$1اكسات').replace(/(?<![ء-ي])(ال)?اكسز(?![ء-ي])/g, '$1اكسات').replace(/(?<![ء-ي])(?:اكست|اوفست|افسط|اوفسط|اوفس|افس|اكسب)(?![ء-ي])/g, 'افست');
  } catch (e) {
    toast(/not-allowed|permission/i.test(e.message) ? 'محتاج إذن المايك' : 'الصوت مش شغال هنا — حدّث الـ APK، أو استخدم مايك الكيبورد 🎤', 5000); return null;
  } finally { if (btn) { btn.textContent = o; btn.disabled = false; } }
}
// ===== أوامر المسح/الإخفاء/الإظهار: لازم نفرّق بينهم (مسح = حذف نهائي، إخفاء = مؤقت) =====
// ===== أوامر تنفيذ: إضافة/تحريك/إعادة تسمية/رسم (وعكسها) =====
function askExec(q) {
  const nq = normCmd(q), qq = q.replace(/[ً-ْ]/g, '').replace(/[أإآ]/g, 'ا');
  const NUM = '(\\d+(?:\\.\\d+)?)', DIR = '(شمال|جنوب|شرق|غرب)', UNIT = '(?:\\s*(م|متر|سم|مم))?';
  const unit = (v, u) => parseFloat(v) * (u === 'سم' ? 0.01 : u === 'مم' ? 0.001 : 1);
  const dirv = d => ({ 'شمال': [0, 1], 'جنوب': [0, -1], 'شرق': [1, 0], 'غرب': [-1, 0] })[d];
  const ptOf = no => { const s = String(no).trim(); return S.ptMap.get(s) || S.ptMap.get(s.toUpperCase()); };
  const xyOf = no => { const p = ptOf(no); if (p) return { x: p.e, y: p.n, pt: p }; const f = findPointNo(no, parseCmd(q).zone).list[0]; return f ? { x: f.x, y: f.y } : null; };
  const nextId = () => { let mx = 0; for (const p of S.points) { const v = /^\d+$/.test(String(p.id)) ? +p.id : 0; if (v > mx) mx = v; } return String(Math.max(mx + 1, 1)); };
  const addPt = (x, y, id, code) => { snapshot(); id = id || nextId(); while (S.ptMap.has(String(id))) id = nextId(); const pt = { id, e: x, n: y, z: 0, code: code || 'EXEC', src: 'أمر' }; S.points.push(pt); S.ptMap.set(String(id), pt); reindex(); changed(); redraw(); zoomToXY(x, y, 12); return pt; };
  const PW = '(?:ال)?(?:نقطه|نقطة)\\s*(?:رقم)?\\s*';
  let m;
  // --- مسح اللي اتعمل بالأوامر دي ---
  if (/^\s*(?:امسح|مسح|احذف|حذف|شيل|الغي)\s*(?:كل)?\s*(?:ال)?(?:رسم|مرسوم|اللي رسمته|اللي رسمناه|الخطوط|النصوص|الدواير|الدوائر|رسوماتي)\s*$/.test(nq)) {
    const L = S.objs.filter(o => o.ex); if (!L.length) { say('مفيش حاجة مرسومة بالأوامر أمسحها'); return true; }
    snapshot(); const set = new Set(L); S.objs = S.objs.filter(o => !set.has(o)); changed(); redraw(); say(`اتمسح ${L.length} عنصر مرسوم`); return true;
  }
  // --- إضافة نقطة بإحداثي ---
  if (new RegExp(`(?:حط|ضيف|اضف|اعمل|سجل|انشئ|اضافه)\\s*${PW}(?:رقم\\s*(\\S+)\\s*)?`).test(nq) && !/(?:على|عند|ف|في)\s*(?:محور|اكس)/.test(nq)) {
    const c = qq.match(/(\d{4,7}(?:\.\d+)?)\D{1,12}?(\d{5,8}(?:\.\d+)?)/);
    if (c) { let idm = qq.match(/رقم\s*([A-Za-z0-9_-]+)/); if (!idm) { const i2 = qq.match(/نقط[هة]\s+([A-Za-z0-9_-]{1,7})(?=\s|$)/); if (i2 && i2[1] !== c[1] && i2[1] !== c[2] && !/^\d{4,}$/.test(i2[1])) idm = i2; } const pt = addPt(parseFloat(c[1]), parseFloat(c[2]), idm ? idm[1] : null); say(`اتضافت نقطة ${pt.id}`); return true; }
    // نقطة على بعد X م شمال/جنوب/شرق/غرب نقطة N
    m = qq.match(new RegExp(`${NUM}${UNIT}\\s*${DIR}\\s*(?:من|ل|لـ)?\\s*${PW}([A-Za-z0-9_-]+)`));
    if (m) { const B = xyOf(m[4]); if (!B) { say(`مش لاقي نقطة ${m[4]}`); return true; } const d = unit(m[1], m[2]), v = dirv(m[3]); const pt = addPt(B.x + v[0] * d, B.y + v[1] * d); say(`اتضافت نقطة ${pt.id} (${m[1]} ${m[2] || 'م'} ${m[3]} نقطة ${m[4]})`); return true; }
  }
  // --- تحريك نقطة ---
  m = qq.match(new RegExp(`(?:حرك|زحزح|ازاح|انقل|اطلع)\\s*${PW}([A-Za-z0-9_-]+)\\s*${NUM}${UNIT}\\s*${DIR}`));
  if (m) { const p = ptOf(m[1]); if (!p) { say(`مفيش نقطة ${m[1]}`); return true; } if (p.lock) { say(`نقطة ${m[1]} مقفولة`); return true; } const d = unit(m[2], m[3]), v = dirv(m[4]); snapshot(); p.e += v[0] * d; p.n += v[1] * d; changed(); redraw(); zoomToXY(p.e, p.n, 12); say(`اتحركت نقطة ${m[1]} ${m[2]} ${m[3] || 'م'} ${m[4]} — «تراجع» يرجعها`); return true; }
  // --- إعادة تسمية / كود / منسوب ---
  m = qq.match(new RegExp(`(?:غير|بدل|عدل|سمي)\\s*(?:ال)?(?:اسم|رقم)\\s*${PW}([A-Za-z0-9_-]+)\\s*(?:ل|الى|إلى|ب|لـ)\\s*([A-Za-z0-9_-]+)`));
  if (m) { const p = ptOf(m[1]); if (!p) { say(`مفيش نقطة ${m[1]}`); return true; } if (p.lock) { say(`نقطة ${m[1]} مقفولة`); return true; } if (S.ptMap.has(String(m[2]))) { say(`الاسم ${m[2]} مستخدم`); return true; } snapshot(); S.ptMap.delete(String(p.id)); p.id = m[2]; S.ptMap.set(String(p.id), p); reindex(); changed(); redraw(); say(`نقطة ${m[1]} بقت ${m[2]}`); return true; }
  m = qq.match(new RegExp(`(?:غير|بدل|عدل)\\s*(?:ال)?كود\\s*${PW}([A-Za-z0-9_-]+)\\s*(?:ل|الى|إلى|ب|لـ)\\s*(\\S+)`));
  if (m) { const p = ptOf(m[1]); if (!p) { say(`مفيش نقطة ${m[1]}`); return true; } snapshot(); p.code = m[2]; changed(); redraw(); say(`كود نقطة ${m[1]} = ${m[2]}`); return true; }
  m = qq.match(new RegExp(`(?:خلي|خلى|غير|ظبط|ظبط|ضبط|سجل|حط)?\\s*(?:ال)?(?:منسوب|ارتفاع|z)\\s*${PW}([A-Za-z0-9_-]+)\\s*(?:=|يبقى|يبقي|بقى|ب|الى|إلى|ل)?\\s*(-?\\d+(?:\\.\\d+)?)`, 'i'));
  if (m) { const p = ptOf(m[1]); if (!p) { say(`مفيش نقطة ${m[1]}`); return true; } snapshot(); p.z = parseFloat(m[2]); changed(); redraw(); say(`منسوب نقطة ${m[1]} = ${m[2]}`); return true; }
  // --- رسم خط بين نقطتين / وصل نقط / مضلع ---
  m = qq.match(new RegExp(`(?:ارسم|وصل|اعمل|رسم)\\s*(?:لي\\s*)?(?:خط\\s*)?(?:من|بين)?\\s*${PW}([A-Za-z0-9_-]+)\\s*(?:و|ل|لـ|لنقطه|الى|إلى|ب)\\s*(?:ال)?(?:نقطه|نقطة)?\\s*([A-Za-z0-9_-]+)\\s*$`));
  if (m) { const A = xyOf(m[1]), B = xyOf(m[2]); if (!A || !B) { say(`مش لاقي نقطة ${!A ? m[1] : m[2]}`); return true; } snapshot(); S.objs.push({ t: 'line', ex: 1, v: [{ x: A.x, y: A.y }, { x: B.x, y: B.y }] }); changed(); redraw(); zoomToXY((A.x + B.x) / 2, (A.y + B.y) / 2, Math.max(Math.hypot(B.x - A.x, B.y - A.y) * 1.5, 6)); say(`اترسم خط ${m[1]} ← ${m[2]}`); return true; }
  m = qq.match(/(?:وصل|ارسم|اعمل)\s*(?:ال)?(?:نقط|نقاط)\s*((?:[A-Za-z0-9_-]+\s*(?:و|،|,|ثم|بعدين)?\s*){3,})(مقفول|مضلع|مقفوله|واقفل|اقفل)?/);
  if (m) { const ids = m[1].match(/[A-Za-z0-9_-]+/g).filter(x => !/^(?:و|ثم|بعدين)$/.test(x)); const P = ids.map(xyOf); if (P.some(p => !p)) { say(`نقطة ${ids[P.findIndex(p => !p)]} مش موجودة`); return true; } snapshot(); S.objs.push({ t: 'line', ex: 1, closed: !!m[2], v: P.map(p => ({ x: p.x, y: p.y })) }); changed(); redraw(); say(`اترسم خط بين ${ids.length} نقطة`); return true; }
  // --- بُعد بين نقطتين ---
  m = qq.match(new RegExp(`(?:اعمل|ضيف|حط|ارسم|هات)\\s*(?:لي\\s*)?(?:بعد|مقاس|ديمنشن)\\s*(?:بين)?\\s*${PW}([A-Za-z0-9_-]+)\\s*(?:و|ل|لـ|لنقطه|الى|إلى)\\s*(?:ال)?(?:نقطه|نقطة)?\\s*([A-Za-z0-9_-]+)`));
  if (m) { const A = xyOf(m[1]), B = xyOf(m[2]); if (!A || !B) { say(`مش لاقي نقطة ${!A ? m[1] : m[2]}`); return true; } snapshot(); S.objs.push({ t: 'dim', ex: 1, dax: 1, a: { x: A.x, y: A.y }, b: { x: B.x, y: B.y }, off: 1.5 }); S.show.dims = true; changed(); redraw(); zoomToXY((A.x + B.x) / 2, (A.y + B.y) / 2, Math.max(Math.hypot(B.x - A.x, B.y - A.y) * 1.6, 8)); say(`اتعمل بُعد ${fmt(Math.hypot(B.x - A.x, B.y - A.y))} م`); return true; }
  // --- نص عند نقطة / دايرة حول نقطة ---
  m = qq.match(new RegExp(`(?:اكتب|ضيف|حط)\\s*(?:نص|كلمه|كلمة|تعليق)\\s*(.+?)\\s*(?:عند|على|جنب|عالـ|ع)\\s*${PW}([A-Za-z0-9_-]+)\\s*$`));
  if (m) { const A = xyOf(m[2]); if (!A) { say(`مش لاقي نقطة ${m[2]}`); return true; } snapshot(); S.objs.push({ t: 'text', ex: 1, x: A.x + 0.3, y: A.y + 0.3, s: m[1], h: 14 / S.view.s, rot: 0 }); changed(); redraw(); say('اتكتب النص'); return true; }
  m = qq.match(new RegExp(`(?:ارسم|اعمل|حط)\\s*(?:لي\\s*)?(?:دايره|دائره|دايرة|دائرة)\\s*(?:نصف\\s*قطرها|قطرها|نق|r)?\\s*${NUM}${UNIT}\\s*(?:حوالين|حول|على|عند|في)\\s*${PW}([A-Za-z0-9_-]+)`));
  if (m) { const A = xyOf(m[3]); if (!A) { say(`مش لاقي نقطة ${m[3]}`); return true; } const r = unit(m[1], m[2]) / (/\bقطرها\b/.test(qq) && !/نصف/.test(qq) ? 2 : 1); snapshot(); S.objs.push({ t: 'circle', ex: 1, c: { x: A.x, y: A.y }, r }); changed(); redraw(); zoomToXY(A.x, A.y, Math.max(r * 3, 6)); say(`اترسمت دايرة نق ${fmt(r)} م`); return true; }
  return false;
}
// ===== أوامر تنفيذ 2: تكرار/قوالب/ملخص/قسمة/امتداد/نقل/دوران/مرآة/منسوب جماعي/قفل =====
const say = (msg, ...r) => { toast(msg, ...r); try { speak(String(msg).replace(/[«»⁦-⁩]/g, '').replace(/[—←→]/g, ' ')); } catch (_) { } };
const ACTW = /افست|اوفست|مزاح|ازاح|زحزح|نقط|نقاط|مقاس|ابعاد|حط|ضيف|حرك|انقل|ارسم|وصل|غير|خلي|امسح|فلتر|قسم|دور|اعكس|امتداد|منسوب|اقفل|افتح|هات|وقع/;
function noteQ(q) {
  const nq = normCmd(q);
  if (!/غلط|فهمت|مش ده|مفهمتش/.test(nq)) S.lastAny = q;
  if (/^\s*(?:كرر|اعد|قالب|احفظ|شغل قالب|ايه|ملخص|قوالب|تراجع|اعاده|غير|بدل|عدل|خلي|سمي|قارن|فيه|امسح|اخفي|اظهر|شيل|اقلب|اعكس|فلتر|الغي)/.test(nq) || !ACTW.test(nq)) return;
  S.lastExecQ = q; if (/افست|اوفست|مزاح|ازاح/.test(nq) && !/متافست|مافست/.test(nq)) S.lastOffQ = q;
  const L = S.set.log || []; L.push({ t: Date.now(), q: q.slice(0, 120) }); S.set.log = L.slice(-200); try { saveSet(); } catch (_) { }
}
const stripZone = t => t.replace(/(?:(?:في|ف|على|ع)\s*)?(?:فيلا|فلا|فيلة)\s*\d{2,5}|(?:في|ف)\s+\d{2,5}(?!\s*(?:سم|م\b|متر|مم))/g, ' ').replace(/\s+/g, ' ').trim();
function replayOn(text, zones) {
  const base = stripZone(text), ok = [];
  for (const z of zones) { try { runAsk(`${base} في فيلا ${z}`); ok.push(z); } catch (e) { toast('اتوقف عند فيلا ' + z); break; } }
  if (ok.length) say(`اتكرر الأمر على ${ok.join('، ')}`, 3500);
}
function zonesIn(s) { return [...new Set((s.match(/\d{2,5}/g) || []))]; }
function askExec2(q) {
  const nq = normCmd(q), qq = q.replace(/[ً-ْ]/g, '').replace(/[أإآ]/g, 'ا');
  const NUM = '(\\d+(?:\\.\\d+)?)', DIR = '(شمال|جنوب|شرق|غرب)', UNIT = '(?:\\s*(م|متر|سم|مم))?';
  const unit = (v, u) => parseFloat(v) * (u === 'سم' ? 0.01 : u === 'مم' ? 0.001 : 1);
  const dirv = d => ({ 'شمال': [0, 1], 'جنوب': [0, -1], 'شرق': [1, 0], 'غرب': [-1, 0] })[d];
  const c0 = parseCmd(qq.replace(/(?:ال|ل|لل|ب)?(?:نقطه|نقطة|نقط|نقاط)\s*(?:رقم)?\s*[A-Za-z]{0,3}\s?\d{1,6}/gi, ' ')), zm = zoneMem(c0.zone);
  const ptOf = no => S.ptMap.get(String(no).trim());
  const inRange = (a, b) => S.points.filter(p => /^\d+$/.test(String(p.id)) && +p.id >= Math.min(a, b) && +p.id <= Math.max(a, b));
  let m;
  // ---------- كرر الأوفست / آخر أمر على فيلات ----------
  m = nq.match(/^\s*(?:كرر|اعد|انسخ|طبق)\s*(?:ال)?(افست|اوفست|اخر\s*امر|الامر|الاخير)\s*(?:ده|دا|دي)?\s*(?:على|في|ف|ل|لـ)?\s*(.*)$/);
  if (m) {
    const text = /افست|اوفست/.test(m[1]) ? S.lastOffQ : S.lastExecQ, Z = zonesIn(m[2]);
    if (!text) { toast('مفيش أمر سابق أكرره'); return true; }
    if (!Z.length) { toast('قول الفيلا: «كرر آخر أمر على 304 و305»'); return true; }
    replayOn(text, Z); return true;
  }
  // ---------- القوالب ----------
  m = qq.match(/(?:احفظ|سجل|اعمل)\s*(?:ال)?قالب\s*([^\s:=]+)\s*[:=]\s*(.+)$/);
  if (m) { S.set.tpl = Object.assign({}, S.set.tpl, { [m[1]]: m[2].trim() }); saveSet(); say(`اتحفظ القالب «${m[1]}»`); return true; }
  m = qq.match(/(?:احفظ|سجل)\s*(?:ال)?(?:امر|اخر امر)\s*(?:ده|دا)?\s*(?:ك|ب)?قالب\s*(\S+)/) || qq.match(/(?:احفظ|سجل)\s*(?:ال)?(?:امر|اخر امر)\s*(?:ده|دا)?\s*(?:باسم|اسمه)\s*(\S+)/);
  if (m) { if (!S.lastExecQ) { toast('مفيش أمر سابق أحفظه'); return true; } S.set.tpl = Object.assign({}, S.set.tpl, { [m[1]]: S.lastExecQ }); saveSet(); say(`اتحفظ القالب «${m[1]}»`); return true; }
  m = qq.match(/(?:شغل|نفذ|طبق|استخدم)\s*(?:ال)?قالب\s*(\S+)\s*(.*)$/);
  if (m) { const t = (S.set.tpl || {})[m[1]]; if (!t) { toast(`مفيش قالب «${m[1]}»`); return true; } const Z = zonesIn(m[2]); if (Z.length) replayOn(t, Z); else runAsk(t); return true; }
  m = qq.match(/(?:امسح|احذف|شيل|الغي)\s*(?:ال)?قالب\s*(\S+)/);
  if (m) { const T = Object.assign({}, S.set.tpl); if (!T[m[1]]) { toast(`مفيش قالب «${m[1]}»`); return true; } delete T[m[1]]; S.set.tpl = T; saveSet(); say(`اتمسح القالب «${m[1]}»`); return true; }
  if (/^\s*(?:قوالبي|القوالب|ايه القوالب|ورينا القوالب|هات القوالب|قوالب)\s*$/.test(nq)) {
    const T = S.set.tpl || {}, ks = Object.keys(T); if (!ks.length) { showResult('📋 القوالب', [['مفيش قوالب', 'احفظ واحد: «احفظ قالب فيلا: افست كل الاكسات متر لداخل وطلع نقط»']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
    showResult('📋 القوالب', ks.map(k => [k, T[k]]), [{ t: 'تمام', pri: true, fn: hideResult }]); return true;
  }
  // ---------- ملخص الجلسة ----------
  if (/^\s*(?:ايه|اي)\s*(?:اللي|الي)\s*(?:اتغير|اتعمل|عملته|عملناه|حصل)|^\s*ملخص\s*(?:ال)?(?:جلسه|شغل|النهارده|اليوم)|^\s*سجل\s*(?:ال)?(?:شغل|اوامر)/.test(nq)) {
    const day = new Date().setHours(0, 0, 0, 0), L = (S.set.log || []).filter(e => e.t >= day);
    const hm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const rows = [['الأوفست الموجود', `${S.objs.filter(o => o.ofs).length} خط`], ['النقط', String(S.points.length)], ['الأبعاد', String(S.objs.filter(o => o.t === 'dim').length)], ['أوامر النهارده', String(L.length)], ...L.slice(-12).reverse().map(e => [hm(e.t), e.q])];
    showResult('🗒 ملخص الشغل', rows, [{ t: 'تمام', pri: true, fn: hideResult }]); return true;
  }
  // ---------- قسّم المسافة بين نقطتين لـ N ----------
  m = nq.match(/(?:قسم|قسمه)\s*(?:ال)?(?:مسافه)?\s*بين\s*(?:ال)?(?:نقطه)?\s*([A-Za-z]{0,3}\d{1,6})\s*و\s*(?:ال)?(?:نقطه)?\s*([A-Za-z]{0,3}\d{1,6})\s*(?:ل|الى|إلى|على|لـ)\s*(\d+)\s*(?:اجزاء|جزء|قطع|اقسام|قسم|مرات)?/);
  if (m) {
    const A = findPointNo(m[1], zm.zone).list[0], B = findPointNo(m[2], zm.zone).list[0], N = +m[3]; if (!A || !B) { toast(`مش لاقي نقطة ${!A ? m[1] : m[2]}`); return true; } if (N < 2 || N > 200) { toast('عدد الأجزاء من 2 لـ 200'); return true; }
    const list = []; for (let k = 1; k < N; k++) list.push({ x: A.x + (B.x - A.x) * k / N, y: A.y + (B.y - A.y) * k / N, id: `${m[1]}-${m[2]}/${k}` });
    addPtsList(list, 'DIV', `قسمة ${N}`); showPtsTable(`📍 قسمة ${m[1]}←${m[2]} لـ ${N} أجزاء`, list, [['طول الجزء', fmt(Math.hypot(B.x - A.x, B.y - A.y) / N) + ' م']], { code: 'DIV', src: 'قسمة', file: 'split', added: true }); return true;
  }
  // ---------- نقطة على امتداد محور بعد النهاية/البداية ----------
  m = nq.match(new RegExp(`نقط[هة]?\\s*(?:على|ع|في)?\\s*(?:امتداد|امتداده|مد)\\s*(?:ال)?(?:محور|اكس)\\s*([A-Za-z]|\\d{1,3})\\s*(?:بعد|عن)?\\s*(?:ال)?(نهايه|بدايه|طرف|الطرفين|الطرف)?\\s*(?:ب|بمقدار)?\\s*${NUM}${UNIT}`));
  if (m) {
    const RR = pickGrid([], zm.zone); if (RR.err) { axesErr(RR); return true; } const F = gridFams(RR.g, RR.a), nl = l => String(l).replace(/^0+(?=\d)/, '').toUpperCase();
    const ax = F.lets.concat(F.nums).find(f => nl(f.lbl) === nl(m[1])); if (!ax) { toast(`مفيش محور ${m[1]}`); return true; }
    const a = ax.a, L = Math.hypot(a.B.x - a.A.x, a.B.y - a.A.y) || 1, ux = (a.B.x - a.A.x) / L, uy = (a.B.y - a.A.y) / L, d = unit(m[3], m[4]), zid = zm.zone || villaName(RR.g, RR.a.x, RR.a.y), list = [];
    const both = /طرفين/.test(m[2] || ''), start = /بدايه/.test(m[2] || '');
    if (!start || both) list.push({ x: a.B.x + ux * d, y: a.B.y + uy * d, id: `${ax.lbl}ext2@${zid || ''}` });
    if (start || both) list.push({ x: a.A.x - ux * d, y: a.A.y - uy * d, id: `${ax.lbl}ext1@${zid || ''}` });
    addPtsList(list, 'EXT', 'امتداد'); showPtsTable(`📍 امتداد محور ${ax.lbl} ${fmt(d)} م${zTxt(zid, zm.zone ? zm.mem : 'scr')}`, list, [], { code: 'EXT', src: 'امتداد', file: 'ext', added: true }); return true;
  }
  // ---------- منسوب جماعي ----------
  m = qq.match(new RegExp(`(?:سجل|خلي|ظبط|ضبط|حط|غير)?\\s*(?:ال)?(?:منسوب|ارتفاع)\\s*(?:ل)?كل\\s*(?:ال)?نقط\\s*(?:ال)?(اوفست|الاوفست|افست|الافست|المحاور|الرئيسيه|الرئيسية|كلها)?\\s*(?:=|يبقى|بقى|ب|الى|إلى)?\\s*(-?\\d+(?:\\.\\d+)?)`));
  if (m) {
    const w = m[1] || '', code = /افست|اوفست/.test(w) ? 'AXOFF' : /محاور|رئيس/.test(w) ? 'AXIS' : null, L = S.points.filter(p => !p.lock && (!code || p.code === code)); if (!L.length) { toast('مفيش نقط بالمواصفات دي'); return true; }
    snapshot(); L.forEach(p => { p.z = parseFloat(m[2]); }); changed(); redraw(); say(`اتسجل منسوب ${m[2]} لـ ${L.length} نقطة`); return true;
  }
  // ---------- قفل / فك قفل النقط ----------
  m = qq.match(/^\s*(?:(?:اقفل|قفل|اثبت|ثبت)|(?:افتح|فك|فتح|الغي\s*قفل|فك\s*قفل))\s*(?:ال)?(?:نقط|نقاط)\s*(?:ال)?(?:اللي)?\s*(?:من\s*(\d+)\s*(?:الى|إلى|ل|لحد)\s*(\d+))?\s*(?:كلها)?\s*$/);
  if (m) {
    const lock = /^\s*(?:اقفل|قفل|اثبت|ثبت)/.test(qq), L = m[1] ? inRange(+m[1], +m[2]) : S.points; if (!L.length) { toast('مفيش نقط'); return true; }
    snapshot(); L.forEach(p => { if (lock) p.lock = true; else delete p.lock; }); changed(); redraw(); say(lock ? `اتقفلت ${L.length} نقطة — محدش يحركها أو يمسحها` : `اتفتحت ${L.length} نقطة`); return true;
  }
  // ---------- نقل نقط بإزاحة ثابتة ----------
  m = qq.match(new RegExp(`(?:انقل|حرك|زحزح)\\s*(?:ال)?(?:نقط|نقاط)\\s*(?:من\\s*(\\d+)\\s*(?:الى|إلى|ل|لحد)\\s*(\\d+)|(?:ال)?(?:كلها|كل))?\\s*${NUM}${UNIT}\\s*${DIR}`));
  if (m) {
    const d = unit(m[3], m[4]), v = dirv(m[5]), L = (m[1] ? inRange(+m[1], +m[2]) : S.points).filter(p => !p.lock); if (!L.length) { toast('مفيش نقط تتحرك (أو كلها مقفولة)'); return true; }
    snapshot(); L.forEach(p => { p.e += v[0] * d; p.n += v[1] * d; }); changed(); redraw(); say(`اتحركت ${L.length} نقطة ${m[3]} ${m[4] || 'م'} ${m[5]}`); return true;
  }
  // ---------- دوران نقط حول نقطة ----------
  m = qq.match(new RegExp(`(?:دور|لف|ادور|دوّر|لفّ)\\s*(?:ال)?(?:نقط|نقاط)\\s*(?:من\\s*(\\d+)\\s*(?:الى|إلى|ل|لحد)\\s*(\\d+))?\\s*${NUM}\\s*(?:درجه|درجة|°)?\\s*(عكس\\s*(?:عقارب)?\\s*(?:الساعه|الساعة))?\\s*(?:حوالين|حول|على|عند)\\s*(?:ال)?(?:نقطه|نقطة)\\s*(?:رقم)?\\s*([A-Za-z0-9_-]+)`));
  if (m) {
    const piv = ptOf(m[5]); if (!piv) { toast(`مفيش نقطة ${m[5]}`); return true; } const ang = parseFloat(m[3]) * Math.PI / 180 * (m[4] ? 1 : -1), c = Math.cos(ang), s = Math.sin(ang);
    const L = (m[1] ? inRange(+m[1], +m[2]) : S.points).filter(p => p !== piv && !p.lock); if (!L.length) { toast('مفيش نقط تتدور'); return true; }
    snapshot(); L.forEach(p => { const dx = p.e - piv.e, dy = p.n - piv.n; p.e = piv.e + dx * c - dy * s; p.n = piv.n + dx * s + dy * c; }); changed(); redraw(); say(`اتدورت ${L.length} نقطة ${m[3]} درجة ${m[4] ? 'عكس عقارب الساعة' : 'مع عقارب الساعة'}`); return true;
  }
  // ---------- مرآة النقط حول محور ----------
  m = qq.match(/(?:اعكس|مرايه|مراية|انعكاس)\s*(?:ال)?(?:نقط|نقاط)\s*(?:من\s*(\d+)\s*(?:الى|إلى|ل|لحد)\s*(\d+))?\s*(?:حوالين|حول|على|عند|ع)\s*(?:ال)?(?:محور|اكس)\s*([A-Za-z]|\d{1,3})/);
  if (m) {
    const RR = pickGrid([], zm.zone); if (RR.err) { axesErr(RR); return true; } const F = gridFams(RR.g, RR.a), nl = l => String(l).replace(/^0+(?=\d)/, '').toUpperCase();
    const ax = F.lets.concat(F.nums).find(f => nl(f.lbl) === nl(m[3])); if (!ax) { toast(`مفيش محور ${m[3]}`); return true; }
    const a = ax.a, L0 = Math.hypot(a.B.x - a.A.x, a.B.y - a.A.y) || 1, ux = (a.B.x - a.A.x) / L0, uy = (a.B.y - a.A.y) / L0;
    const src = (m[1] ? inRange(+m[1], +m[2]) : S.points.filter(p => p.code !== 'MIR')); if (!src.length) { toast('مفيش نقط تتعكس'); return true; }
    const list = src.map(p => { const dx = p.e - a.A.x, dy = p.n - a.A.y, t = dx * ux + dy * uy, fx = a.A.x + ux * t, fy = a.A.y + uy * t; return { x: 2 * fx - p.e, y: 2 * fy - p.n, id: String(p.id) + 'm' }; });
    addPtsList(list, 'MIR', 'مرآة'); say(`اتعمل ${list.length} نقطة معكوسة حوالين محور ${ax.lbl}`); redraw(); return true;
  }
  return false;
}
// ===== أوامر 3: إخفاء/إظهار موسّع، مسح انتقائي، كل الفلل، تعديل الأوفست، فحص النقط =====
function allVillas() {
  const D = S.D; if (!D) return []; if (D._villas) return D._villas;
  const cand = [...new Set(D.texts.filter(t => /^\d{3,5}$/.test(String(t.s).trim()) && t.h >= 1.2).map(t => String(t.s).trim()))], out = [];
  for (const n of cand) { try { const RR = pickGrid([], n); if (!RR.err && String(villaName(RR.g, RR.a.x, RR.a.y)) === n) out.push(n); } catch (_) { } }
  return D._villas = out.sort((a, b) => a - b);
}
const ALLV = /(?:كل|جميع|كافه|سائر)\s*(?:ال)?(?:فلل|فيلات|فيلل|فلات|مباني|عمارات)|(?:ال)?(?:فلل|فيلات|فيلل|فلات)\s*(?:كلها|كلهم|جميعا)/;
const CODEW = [[/(?:ال)?(?:رئيسي[هة]?|اساسي[هة]?|اصلي[هة]?|تقاطعات)/, 'AXIS'], [/(?:ال)?(?:افست|اوفست|متافست[هة]?)/, 'AXOFF'], [/(?:ال)?(?:معكوس[هة]?|مرايه|مراية)/, 'MIR'], [/(?:ال)?(?:قسمه|قسمة|مقسم[هة]?|مقسومه)/, 'DIV'], [/(?:ال)?(?:امتداد|ممتده|ممتدة)/, 'EXT']];
const codeOf = s => { for (const [re, c] of CODEW) if (re.test(s)) return c; return null; };
function dupPoints() {
  const mp = new Map(); for (const p of S.points) { const k = Math.round(p.e * 100) + ',' + Math.round(p.n * 100); (mp.get(k) || mp.set(k, []).get(k)).push(p); }
  return [...mp.values()].filter(g => g.length > 1);
}
function askBulk(q) {
  const nq = normCmd(q), qq = q.replace(/[ً-ْ]/g, '').replace(/[أإآ]/g, 'ا');
  const c0 = parseCmd(qq.replace(/(?:ال|ل|لل|ب)?(?:نقطه|نقطة|نقط|نقاط)\s*(?:رقم)?\s*[A-Za-z]{0,3}\s?\d{1,6}/gi, ' ')), zm = zoneMem(c0.zone);
  const H = '(?:اخفي|اخفى|اطفي|اقفل|ازل|شيل)', Sh = '(?:اظهر|اظهرلي|ظهر|ظهرلي|ورجع|رجع|ورينا|وريني|ورني|افتح|شغل|اعرض|رجعلي)', DEL = '(?:امسح|مسح|احذف|حذف|شيل|الغي|ازل)';
  let m;
  // 1) إخفاء/إظهار خطوط الأوفست
  if (new RegExp(`^\\s*${H}\\s*(?:كل)?\\s*(?:ال)?(?:خطوط\\s*)?(?:ا|او)فس[تي]ت?(?:\\s*كله)?\\s*$`).test(nq) || /^\s*اخفي\s*(?:ال)?(?:محاور|اكسات)\s*(?:ال)?متافست[هة]?\s*$/.test(nq)) { S.show.offs = false; redraw(); say('اتخفت خطوط الأوفست'); return true; }
  if (new RegExp(`^\\s*${Sh}\\s*(?:كل)?\\s*(?:ال)?(?:خطوط\\s*)?(?:ا|او)فس[تي]ت?(?:\\s*كله)?\\s*$`).test(nq) || /^\s*اظهر\s*(?:ال)?(?:محاور|اكسات)\s*(?:ال)?متافست[هة]?\s*$/.test(nq)) { S.show.offs = true; redraw(); say('اتظهرت خطوط الأوفست'); return true; }
  // 2) إخفاء/إظهار أسماء المحاور (الفقاعات)
  const AXN = '(?:ال)?(?:اسماء|اسامي|اسم|حروف|ارقام|مسميات|بالونات|فقاقيع|فقاعات)\\s*(?:ال)?(?:محاور|اكسات|اكس)';
  if (new RegExp(`^\\s*(?:${H}|الغي)\\s*(?:كل)?\\s*${AXN}\\s*$`).test(nq)) { const X = buildAxes(); let n = 0; for (const c of (X ? X.bub : [])) if (c.t && !c.t.fh) { c.t.fh = true; c.t.fhA = 1; n++; } redraw(); say(`اتخفت أسماء المحاور (${n})`); return true; }
  if (new RegExp(`^\\s*${Sh}\\s*(?:كل)?\\s*${AXN}\\s*$`).test(nq)) { let n = 0; for (const t of S.D.texts) if (t.fhA) { t.fh = false; delete t.fhA; n++; } redraw(); say(`اتظهرت أسماء المحاور (${n})`); return true; }
  // 3) إخفاء/إظهار نقط حسب النوع
  m = nq.match(new RegExp(`^\\s*(${H}|${Sh})\\s*(?:كل)?\\s*(?:ال)?(?:نقط|نقاط)\\s*(?:ال)?(\\S+)\\s*$`));
  if (m && codeOf(m[2])) { const c = codeOf(m[2]), hide = new RegExp(`^${H}$`).test(m[1]); S.hideCodes = S.hideCodes || new Set(); hide ? S.hideCodes.add(c) : S.hideCodes.delete(c); redraw(); say(hide ? `اتخفت النقط ${m[2]}` : `اتظهرت النقط ${m[2]}`); return true; }
  // 4) اخفي الفيلات التانية = فلتر على فيلا واحدة
  if (/(?:اخفي|شيل|ازل|امسح)\s*(?:ال)?(?:فلل|فيلات|فيلل)\s*(?:ال)?(?:تانيه|تانية|اخري|اخرى|الباقيه|الباقية|الباقي|الباقين|الي جنبها|اللي جنبها)/.test(nq) || /(?:سيب|خلي|ابقي|ابقى)\s*(?:بس)?\s*(?:ال)?فيلا\s*\d{2,5}\s*(?:بس|فقط)?\s*$/.test(nq)) { const z = c0.zone || zm.zone || villaName(...(() => { const RR = pickGrid([], null); return RR.err ? [null, 0, 0] : [RR.g, RR.a.x, RR.a.y]; })()); if (!z) { say('قول رقم الفيلا'); return true; } runAsk(`فلتر فيلا ${z}`); return true; }
  // 5) كبّر/صغّر الأرقام
  m = nq.match(/^\s*(كبر|كبرلي|كبري|زود|صغر|صغرلي|قلل|نقص)\s*(?:ال)?(?:ارقام|رقم|كتابه|خط|اسماء|لابل|الكلام)\s*(?:ال)?(?:نقط|نقاط|نقطه)?\s*(?:شويه|شوية|اكتر|اكثر|شويّه)?\s*$/);
  if (m) { const up = /^(كبر|كبرلي|كبري|زود)/.test(m[1]); S.set.labelPx = Math.max(8, Math.min(40, Math.round((S.set.labelPx || 13) * (up ? 1.25 : 0.8)))); saveSet(); redraw(); say(`حجم الأرقام ${S.set.labelPx}`); return true; }
  // 6/7) مسح نقط فيلا / نوع نقط
  m = nq.match(new RegExp(`^\\s*${DEL}\\s*(?:كل)?\\s*(?:ال)?(?:نقط|نقاط)\\s*(?:ال)?(?:فيلا|فلا)\\s*(\\d{2,5})\\s*$`));
  if (m) { const z = m[1], L = S.points.filter(p => !p.lock && new RegExp(`@${z}(?:_\\d+)?$`).test(String(p.id))); if (!L.length) { say(`مفيش نقط لفيلا ${z}`); return true; } snapshot(); const set = new Set(L); S.points = S.points.filter(p => !set.has(p)); reindex(); changed(); redraw(); say(`اتمسحت ${L.length} نقطة من فيلا ${z}`); return true; }
  m = nq.match(new RegExp(`^\\s*${DEL}\\s*(?:كل)?\\s*(?:ال)?(?:نقط|نقاط)\\s*(?:ال)?(\\S+)\\s*$`));
  if (m && codeOf(m[1]) && codeOf(m[1]) !== 'AXOFF') { const c = codeOf(m[1]), L = S.points.filter(p => !p.lock && p.code === c); if (!L.length) { say('مفيش نقط من النوع ده'); return true; } snapshot(); const set = new Set(L); S.points = S.points.filter(p => !set.has(p)); reindex(); changed(); redraw(); say(`اتمسحت ${L.length} نقطة (${m[1]})`); return true; }
  // 8) مسح أبعاد الأوفست / العادية بس
  if (new RegExp(`^\\s*${DEL}\\s*(?:ال)?(?:ابعاد|مقاسات|مقاس)\\s*(?:ال)?(?:محاور|اكسات)?\\s*(?:ال)?(?:افست|اوفست|متافست[هة]?)\\s*(?:بس)?\\s*$`).test(nq)) { const L = S.objs.filter(o => o.t === 'dim' && o.dof); if (!L.length) { say('مفيش أبعاد أوفست'); return true; } snapshot(); const set = new Set(L); S.objs = S.objs.filter(o => !set.has(o)); changed(); redraw(); say(`اتمسح ${L.length} بُعد أوفست`); return true; }
  if (new RegExp(`^\\s*${DEL}\\s*(?:ال)?(?:ابعاد|مقاسات|مقاس)\\s*(?:ال)?(?:محاور|اكسات)?\\s*(?:ال)?(?:عاديه|عادية|اصليه|اصلية|الاصل)\\s*(?:بس)?\\s*$`).test(nq)) { const L = S.objs.filter(o => o.t === 'dim' && o.dax && !o.dof); if (!L.length) { say('مفيش أبعاد عادية'); return true; } snapshot(); const set = new Set(L); S.objs = S.objs.filter(o => !set.has(o)); changed(); redraw(); say(`اتمسح ${L.length} بُعد`); return true; }
  // 9/10/11) على كل الفلل
  if (ALLV.test(nq)) {
    const V = allVillas(); if (!V.length) { say('مش لاقي فلل في اللوحة'); return true; } if (V.length > 400) { say('عدد الفلل كبير'); return true; }
    if (/افست|اوفست|مزاح|ازاح|زحزح/.test(nq) && !/متافست/.test(nq)) { const base = stripZone(q.replace(new RegExp(ALLV.source, 'g'), ' ')), go = () => { hideResult(); let n = 0; for (const z of V) { try { runAsk(`${base} في فيلا ${z}`); n++; } catch (_) { } } hideResult(); say(`اتنفذ الأوفست على ${n} فيلا — «تراجع» بيرجع فيلا فيلا`, 4000); };
      if (V.length > 12) showResult('⚠ أوفست على كل الفلل', [['عدد الفلل', String(V.length)], ['الأمر', base], ['تنبيه', 'ممكن ياخد شوية وقت']], [{ t: '✔ نفذ', pri: true, fn: go }, { t: 'لأ', fn: hideResult }]); else go(); return true; }
    if (/(?:مقاس|ابعاد|ديمنشن|قياسات)/.test(nq)) { const off = /متافست/.test(nq); let n = 0; for (const z of V) { try { dimAxes({ zone: z, mem: false }, off); n++; } catch (_) { } } say(`اترسمت أبعاد ${n} فيلا`, 3500); return true; }
    if (/(?:جدول|كشف|توقيع|نقط|تقاطع|sdr)/i.test(nq)) {
      const list = [], miss = []; for (const z of V) { const RR = pickGrid([], z); if (RR.err) { miss.push(z); continue; } for (const p of gridIsects(RR, z, true)) list.push(p); }
      if (!list.length) { say('مفيش تقاطعات'); return true; }
      showPtsTable(`🧾 نقط كل الفلل (${V.length})`, list, miss.length ? [['مش لاقي', miss.join(' ')]] : [], { code: 'AXIS', src: 'تقاطعات محاور', file: 'stake_all', sdr: WANT_SDR.test(nq) }); return true;
    }
  }
  // 12) غيّر مقاس الأوفست
  m = qq.match(/(?:غير|بدل|عدل|خلي|خلى|اظبط|ظبط)\s*(?:ال)?(?:مقاس|مسافه|بعد|قيمه|قيمة)?\s*(?:ال)?(?:افست|اوفست|اوفسيت|الاوفسيت)\s*(?:من\s*[\d.]+\s*(?:سم|متر|م|مم)?\s*)?(?:ل|الى|إلى|ب|لـ|يبقي|يبقى|بقي|بقى)\s*(نص|نصف|ربع|\d+(?:\.\d+)?)\s*(سم|متر|م|مم)?/);
  if (m && S.lastOffQ) {
    const nv = m[1] === 'نص' || m[1] === 'نصف' ? '0.5 متر' : m[1] === 'ربع' ? '0.25 متر' : `${m[1]} ${m[2] || 'م'}`, zz = c0.zone || zm.zone || (S.objs.slice().reverse().find(o => o.ofs) || {}).ofs?.z;
    const text = S.lastOffQ.replace(/(\d+(?:\.\d+)?)\s*(?:سم|متر|م\b|مم)|(?:نص|نصف|ربع)\s*متر|(?<![ء-ي])متر(?![ء-ي])/, nv);
    const old = S.objs.filter(o => o.ofs && (!zz || String(o.ofs.z) === String(zz))); if (old.length) { snapshot(); const set = new Set(old); S.objs = S.objs.filter(o => !set.has(o)); S.points = S.points.filter(p => p.code !== 'AXOFF'); reindex(); }
    runAsk(zz && !/\b\d{3,5}\b/.test(text) ? `${text} في فيلا ${zz}` : text); say(`اتعدل الأوفست لـ ${nv}`); return true;
  }
  // 13) بدّل اتجاه الأوفست الموجود (يعكس الخطوط حوالين المحاور، ويعيد النقط لو كانت موجودة)
  if (/(?:بدل|اقلب|اعكس|غير|بدلي)\s*(?:ال)?(?:اتجاه|ناحيه|جهه|جهة)\s*(?:ال)?(?:افست|اوفست|متافست)/.test(nq) || /^\s*(?:اقلب|اعكس|بدل)\s*(?:ال)?(?:افست|اوفست)\s*$/.test(nq)) {
    const L0 = S.objs.filter(o => o.t === 'line' && o.ofs); if (!L0.length) { say('مفيش أوفست متسجل أقلبه'); return true; }
    const zz = zm.zone && L0.some(o => String(o.ofs.z) === String(zm.zone)) ? zm.zone : L0[L0.length - 1].ofs.z, mine = L0.filter(o => String(o.ofs.z) === String(zz));
    const RR = pickGrid([mine[0].ofs.lbl], zz || null); if (RR.err) { axesErr(RR); return true; }
    const FF = gridFams(RR.g, RR.a), fam = new Map(FF.lets.concat(FF.nums).map(f => [f.lbl, f.a])), hadPts = S.points.some(p => p.code === 'AXOFF');
    snapshot(); const made = [];
    for (const o of mine) { const a = fam.get(o.ofs.lbl); if (!a) continue; const u = axU(a);
      o.v = o.v.map(q => { const t = (q.x - a.A.x) * u.ux + (q.y - a.A.y) * u.uy, fx = a.A.x + u.ux * t, fy = a.A.y + u.uy * t; return { ...q, x: 2 * fx - q.x, y: 2 * fy - q.y }; });
      const sgn = ((o.v[0].x - a.A.x) * u.nx + (o.v[0].y - a.A.y) * u.ny) >= 0 ? 1 : -1; made.push({ e: { lbl: o.ofs.lbl, off: { v: o.ofs.v } }, a, o, sg: [sgn], i: 0 }); }
    if (hadPts && made.length) { S.points = S.points.filter(p => p.code !== 'AXOFF'); reindex(); const list = offIsects(made, RR, zz); addPtsList(list, 'AXOFF', 'أوفست محاور'); }
    changed(); redraw(); say(`اتعكس اتجاه الأوفست (${mine.length} خط)${hadPts ? ' والنقط اتحدثت' : ''}`); return true;
  }
  // 14) سمّي نقط الفيلا ببادئة
  m = qq.match(/(?:سمي|سمى|غير\s*اسم|غير\s*اسماء|رقم)\s*(?:ال)?(?:نقط|نقاط)\s*(?:ال)?(?:فيلا\s*(\d{2,5}))?\s*(?:ببادئ[هة]|بحرف|بادئ[هة]|ب)\s*([A-Za-z]{1,4})\s*$/);
  if (m) {
    const z = m[1] || c0.zone || zm.zone; const L = S.points.filter(p => !p.lock && (!z || new RegExp(`@${z}(?:_\\d+)?$`).test(String(p.id)))); if (!L.length) { say('مفيش نقط أسميها'); return true; }
    snapshot(); let k = 1; const names = L.map(() => { let id; do { id = m[2].toUpperCase() + k++; } while (S.ptMap.has(id) && !L.some(p => String(p.id) === id)); return id; });
    S.ptMap.clear(); L.forEach((p, i) => { p.id = names[i]; }); reindex(); changed(); redraw(); say(`اتسمت ${L.length} نقطة ${names[0]} … ${names[names.length - 1]}`); return true;
  }
  // 15) قارن نقطة بالتصميم
  m = qq.match(/(?:قارن|قارنلي|فرق|الفرق)\s*(?:ال)?(?:نقطه|نقطة)\s*(?:رقم)?\s*([A-Za-z0-9_@+\-\/]+)\s*(?:ب|مع|عن)?\s*(?:ال)?تصميم/);
  if (m) {
    const P = S.ptMap.get(m[1]); if (!P) { say(`مفيش نقطة ${m[1]}`); return true; }
    let best = null; for (const Q of S.points) { if (Q === P || !['AXIS', 'AXOFF', 'DIV', 'EXT', 'MIR'].includes(Q.code)) continue; const d = Math.hypot(Q.e - P.e, Q.n - P.n); if (!best || d < best.d) best = { Q, d }; }
    if (!best || best.d > 5) { say('مفيش نقطة تصميم قريبة (أقل من 5 م)'); return true; }
    const dE = P.e - best.Q.e, dN = P.n - best.Q.n; S.flash = P.id; zoomToXY(P.e, P.n, 6);
    showResult(`⚖ نقطة ${P.id} مقابل التصميم`, [['أقرب نقطة تصميم', String(best.Q.id)], ['ΔE', fmt(dE)], ['ΔN', fmt(dN)], ['الفرق', fmt(best.d * 100) + ' سم'], ['الحالة', best.d <= (S.set.tol || 0.05) ? '✓ في التولرانس' : '✗ برّه التولرانس']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true;
  }
  // 16) نقط متكررة
  if (/(?:فيه|في|عندي|ايه|اي)?\s*(?:ال)?نقط\s*(?:ال)?(?:متكرره|متكررة|مكرره|مكررة|فوق بعض|على بعض|ورا بعض|مدبله|مزدوجه|ازدواج)|(?:ال)?(?:مكرر|متكرر)\s*(?:ال)?نقط|(?:ابحث|دور|شوف|فحص|اكشف)\s*(?:على|عن)?\s*(?:ال)?(?:نقط)?\s*(?:ال)?(?:متكرره|مكرره|مكرر)/.test(nq)) {
    const G = dupPoints(); if (!G.length) { say('مفيش نقط متكررة ✓'); return true; }
    showResult('🔁 نقط متكررة', [['عدد المجموعات', String(G.length)], ...G.slice(0, 12).map(g => [g.map(p => p.id).join(' = '), fmt(g[0].e) + ' , ' + fmt(g[0].n)])],
      [{ t: '🗑 امسح المكرر (سيب الأولى)', pri: true, fn: () => { snapshot(); const del = new Set(G.flatMap(g => g.slice(1).filter(p => !p.lock))); S.points = S.points.filter(p => !del.has(p)); reindex(); changed(); redraw(); hideResult(); say(`اتمسح ${del.size} نقطة مكررة`); } }, { t: 'تمام', fn: hideResult }]); return true;
  }
  // 17) نقط بعيدة / شاذة
  if (/(?:فيه|في|عندي|ايه|اي)?\s*نقط\s*(?:ال)?(?:بعيده|بعيدة|شاذه|شاذة|غلط|بره|برا|بعيد)|(?:ال)?نقط\s*(?:ال)?(?:بعيده|بعيدة|الشاذه|الشاذة)|(?:دور|اكشف|فحص|شوف)\s*(?:على|عن)?\s*(?:ال)?نقط\s*(?:ال)?(?:بعيده|شاذه|غلط)/.test(nq)) {
    const P = S.points; if (P.length < 4) { say('النقط قليلة للفحص'); return true; }
    const med = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }, mx = med(P.map(p => p.e)), my = med(P.map(p => p.n)), ds = P.map(p => Math.hypot(p.e - mx, p.n - my)), lim = Math.max(med(ds) * 4, 100), far = P.filter((p, i) => ds[i] > lim);
    if (!far.length) { say('كل النقط متجمعة — مفيش نقط بعيدة ✓'); return true; }
    showResult('📡 نقط بعيدة عن باقي النقط', [['الحد', fmt(lim) + ' م'], ...far.slice(0, 12).map(p => [String(p.id), fmt(Math.hypot(p.e - mx, p.n - my)) + ' م'])], [{ t: 'روح لأول نقطة', pri: true, fn: () => { S.flash = far[0].id; zoomToXY(far[0].e, far[0].n, 20); hideResult(); } }, { t: 'تمام', fn: hideResult }]); return true;
  }
  return false;
}
// ===== فهم دلالي: الفعل + الموضوع بأي ترتيب أو صيغة =====
let _semBusy = false;
function semanticCanon(nq) {
  if (/\d/.test(nq) || nq.split(/\s+/).filter(Boolean).length > 9) return null;
  const has = re => re.test(nq);
  const DEL = has(/(?:^|\s)(?:امسح|مسح|احذف|حذف|ازل|ازيل|ازاله|مسحها|امسحها|احذفها)(?:ها|هم|ه)?(?=\s|$)/), HID = has(/(?:^|\s)(?:اخفي|اخفى|اخفيها|اخفيهم|اطفي|اطفيها|شيل|شيلها|شيلهم|اقفل|اقفلها)(?:ها|هم|ه)?(?=\s|$)/),
    SHO = has(/(?:^|\s)(?:اظهر|اظهرها|اظهرلي|ظهر|ظهرها|ظهرلي|اعرض|اعرضها|رجع|رجعها|رجعلي|افتح|شغل|شغلها)(?:ها|هم|ه)?(?=\s|$)/), MAK = has(/(?:^|\s)(?:اعمل|ضيف|اضف|ارسم|حط|طلع|هات|سجل|ولد|انشئ)(?:ها|هم|ه|لي)?(?=\s|$)/);
  const DIM = has(/ابعاد|مقاس|ديمنشن|dimension|قياسات/i), OFS = has(/(?:ا|او)فس[تي]|متافست|مزاح/), PNUM = has(/(?:رقم|ارقام|اسماء|اسامي|ترقيم)\s*(?:ال)?(?:نقط|نقاط|نقطه)/), PTS = has(/نقط|نقاط|نقطه/), AXN = has(/(?:اسماء|اسامي|حروف|بالونات|فقاقيع)\s*(?:ال)?(?:محاور|اكسات|اكس)/), AX = has(/محاور|محور|اكسات|اكس/);
  const verb = DEL ? 'امسح' : HID ? 'اخفي' : SHO ? 'اظهر' : null;
  if (verb && PNUM) return verb === 'امسح' ? 'اخفي رقم النقطة' : `${verb} رقم النقطة`;
  if (verb && AXN) return verb === 'امسح' ? 'اخفي اسماء المحاور' : `${verb} اسماء المحاور`;
  if (verb && DIM && !OFS) return `${verb} الابعاد`;
  if (verb && DIM && OFS) return verb === 'امسح' ? 'امسح ابعاد الاوفست' : null;
  if (verb && OFS && PTS) return `${verb} نقط الاوفست`;
  if (verb && OFS && !PTS && !DIM) return `${verb} الاوفست`;
  if (!verb && MAK && DIM && (AX || !PTS)) return OFS ? 'اعمل مقاس للاكسات المتافسته' : 'اعمل مقاس لكل الاكسات';
  return null;
}
// ===== موسوعة أوامر التنفيذ (محرك مبوّب: فعل + موضوع بأي صياغة) =====
const CLRW = { 'احمر': '#ff3b30', 'حمرا': '#ff3b30', 'اصفر': '#ffd60a', 'اخضر': '#34c759', 'ازرق': '#4aa3ff', 'ابيض': '#ffffff', 'اسود': '#000000', 'برتقالي': '#ff9f0a', 'بنفسجي': '#bf5af2', 'سماوي': '#5ac8fa', 'وردي': '#ff6b9d', 'رمادي': '#9a9a9a' };
const SHAPEW = [[/دايره\s*فاضيه|دايره\s*مفرغه|circle/, 'circle'], [/دايره\s*ومعاها\s*علامه|علامه\s*ودايره|crosscircle/, 'crossCircle'], [/مربع\s*فاضي|مربع\s*مفرغ/, 'sqo'], [/نقطه\s*صغيره|دوت|dot|نقطه/, 'dot'], [/دايره/, 'circle'], [/مربع/, 'square'], [/مثلث/, 'tri'], [/علامه\s*x|اكس\s*علامه|ضرب/, 'x'], [/زائد|علامه\s*\+|صليب/, 'cross']];
function askReg(q) {
  const nq = normCmd(q).replace(/(^|\s)علي(?=\s|$)/g, '$1على').replace(/(^|\s)الي(?=\s|$)/g, '$1الى'), qq = q.replace(/[ً-ْ]/g, '').replace(/[أإآ]/g, 'ا');
  const has = re => re.test(nq), say2 = say;
  const DEL = has(/(?:^|\s)(?:امسح|مسح|احذف|حذف|ازل|ازيل)(?:ها|هم|ه)?(?=\s|$)/), HID = has(/(?:^|\s)(?:اخفي|اخفى|اطفي|شيل|اقفل|ازل|وقف|بطل)(?:ها|هم|ه)?(?=\s|$)/), SHO = has(/(?:^|\s)(?:اظهر|ظهر|اعرض|رجع|افتح|شغل|فعل)(?:ها|هم|ه|لي)?(?=\s|$)/), SET = has(/(?:^|\s)(?:خلي|خلى|غير|عدل|اضبط|ظبط|ضبط|اجعل|حط|بدل|خليه|خليها)(?:ها|هم|ه|لي)?(?=\s|$)/);
  const nums = (nq.match(/-?\d+(?:\.\d+)?/g) || []).map(Number), rng = qq.match(/من\s*(\d+)\s*(?:الى|إلى|ل|لحد|لـ|حتى|حتي)\s*(\d+)/), zone = parseCmd(qq.replace(/(?:ال|ل|لل|ب)?(?:نقطه|نقطة|نقط|نقاط)\s*(?:رقم)?\s*[A-Za-z]{0,3}\s?\d{1,6}/gi, ' ')).zone;
  const unitM = (v, u) => parseFloat(v) * (u === 'سم' ? 0.01 : u === 'مم' ? 0.001 : 1);
  const inRange = (a, b) => S.points.filter(p => /^\d+$/.test(String(p.id)) && +p.id >= Math.min(a, b) && +p.id <= Math.max(a, b));
  const ptSel = () => rng ? inRange(+rng[1], +rng[2]) : S.points;
  const ptOf = id => S.ptMap.get(String(id).trim());
  const fmt3 = v => (+v).toFixed(3);
  let m;
  // ---- الشاشة: تكبير/تصغير/ضبط/تحريك ----
  if (/(?:^|\s)(?:كبر|قرب|زوم\s*ان|zoom\s*in|زووم\s*ان)\s*(?:ال)?(?:شاشه|لوحه|رسمه|منظر)?\s*(?:شويه|شوية|اكتر)?\s*$/.test(nq) && !/ارقام|نقط|نقاط|خط|كتابه/.test(nq)) { zoomAt(W / 2, H / 2, 1.6); say2('اتكبرت الشاشة'); return true; }
  if (/(?:^|\s)(?:صغر|بعد|ابعد|زوم\s*اوت|zoom\s*out|زووم\s*اوت)\s*(?:ال)?(?:شاشه|لوحه|رسمه|منظر)?\s*(?:شويه|شوية|اكتر)?\s*$/.test(nq) && !/ارقام|نقط|نقاط|خط|كتابه/.test(nq)) { zoomAt(W / 2, H / 2, 1 / 1.6); say2('اتصغرت الشاشة'); return true; }
  if (/(?:ا)?(?:ضبط|ظبط|اعرض|اظهر|وسع|ورينا|وريني)\s*(?:ال)?(?:شاشه)?\s*(?:على)?\s*(?:ال)?(?:رسمه|لوحه|شاشه|كل\s*حاجه)?\s*(?:كلها|كامله)\s*$|^\s*(?:ا)?(?:ضبط|ظبط)\s*(?:ال)?(?:شاشه|لوحه|الرسمه)(?:\s*على\s*(?:ال)?(?:رسمه|لوحه))?\s*$|zoom\s*extents|(?:اعرض|اظهر)\s*(?:كل)\s*(?:ال)?(?:لوحه|رسمه)/.test(nq)) { zoomExtents(); say2('اتضبطت الشاشة على الرسمة'); return true; }
  m = qq.match(/(?:حرك|زحزح|اسحب|روح|اطلع|انزل)\s*(?:ال)?(?:شاش[هة]|لوح[هة]|رسم[هة]|كاميرا)?\s*(?:ل|لـ|ناحيه|ناحية|على)?\s*(شمال|جنوب|شرق|غرب|فوق|تحت|يمين|يسار)\s*(\d+(?:\.\d+)?)?\s*(م|متر|سم)?/);
  if (m && /(?:شاشه|لوحه|رسمه|كاميرا)/.test(nq) && !/نقطه|نقط/.test(nq)) { const d = m[2] ? unitM(m[2], m[3]) : 30 / S.view.s * 0 + Math.max(5, (W / S.view.s) * 0.25), v = { 'شمال': [0, 1], 'فوق': [0, 1], 'جنوب': [0, -1], 'تحت': [0, -1], 'شرق': [1, 0], 'يمين': [1, 0], 'غرب': [-1, 0], 'يسار': [-1, 0] }[m[1]]; S.view.cx += v[0] * d; S.view.cy += v[1] * d; redraw(); say2(`اتحركت الشاشة ${m[1]}`); return true; }
  // ---- تراجع/إعادة بعدد ----
  m = nq.match(/^\s*(?:تراجع|ارجع|رجع|الغي)\s*(?:عن)?\s*(?:اخر)?\s*(\d+)\s*(?:مرات|مره|خطوات|خطوه|حاجات|اوامر)?\s*$/);
  if (m) { const n = Math.min(+m[1], 50); let k = 0; for (; k < n && S.undo.length; k++) undo(); say2(`اتراجع عن ${k} خطوة`); return true; }
  m = nq.match(/^\s*(?:اعاده|اعد|ارجع\s*تاني|redo)\s*(\d+)\s*(?:مرات|مره|خطوات|خطوه)?\s*$/);
  if (m) { const n = Math.min(+m[1], 50); let k = 0; for (; k < n && S.redo.length; k++) redoF(); say2(`اتعاد ${k} خطوة`); return true; }
  // ---- المظهر: الوضع/الحجم/الشكل/اللون/الدقة ----
  const SETL = SET || SHO || /^\s*(?:حجم|لون|شكل|دقه|علامه|مقاس\s*(?:ال)?(?:نقط|ارقام))/.test(nq);
  if (SETL) {
    if (/(?:نهاري|فاتح[هة]?|ابيض|light)/.test(nq) && /(?:شاشه|وضع|لوحه|خلفيه|مظهر|النهار)/.test(nq)) { S.set.light = true; saveSet(); redraw(); say2('الوضع النهاري'); return true; }
    if (/(?:ليلي|غامق[هة]?|اسود|dark)/.test(nq) && /(?:شاشه|وضع|لوحه|خلفيه|مظهر|الليل)/.test(nq)) { S.set.light = false; saveSet(); redraw(); say2('الوضع الليلي'); return true; }
    m = nq.match(/(?:حجم|مقاس)\s*(?:ال)?(?:نقطه|نقط|نقاط|علامه)\s*(?:=|ب|الى|إلى|ل|يبقى)?\s*(\d+)/);
    if (m && SETL) { S.set.ptSize = Math.max(2, Math.min(30, +m[1])); saveSet(); redraw(); say2(`حجم النقطة ${S.set.ptSize}`); return true; }
    m = nq.match(/(?:حجم|مقاس)\s*(?:ال)?(?:ارقام|كتابه|خط|لابل)\s*(?:ال)?(?:نقط|نقاط)?\s*(?:=|ب|الى|إلى|ل|يبقى)?\s*(\d+)/);
    if (m && SETL) { S.set.labelPx = Math.max(8, Math.min(40, +m[1])); saveSet(); redraw(); say2(`حجم الأرقام ${S.set.labelPx}`); return true; }
    m = nq.match(/(?:ال)?(?:دقه|دقة|ارقام\s*عشريه|عشري)\s*(?:=|ب|الى|إلى|ل|يبقى)?\s*(\d)\s*(?:ارقام|رقم)?\s*(?:عشريه|عشري)?/) || nq.match(/(\d)\s*(?:ارقام|رقم)\s*(?:عشريه|عشري|بعد\s*الفاصله)/);
    if (m && SETL && /(?:دقه|عشري|عشريه)/.test(nq)) { S.set.dec = Math.max(0, Math.min(6, +m[1])); saveSet(); redraw(); say2(`الدقة ${S.set.dec} أرقام عشرية`); return true; }
    m = nq.match(/(?:شكل|علامه)\s*(?:ال)?(?:نقطه|نقط|نقاط)\s*(?:=|ب|الى|إلى|ل|يبقى)?\s*(.+)$/);
    if (m && SETL) { for (const [re, v] of SHAPEW) if (re.test(m[1])) { S.set.ptShape = v; saveSet(); redraw(); say2(`شكل النقطة ${m[1].trim()}`); return true; } }
    m = nq.match(/لون\s*(?:ال)?(نقط|نقاط|نقطه|ارقام|كتابه|اسماء)\s*(?:=|ب|الى|إلى|ل|يبقى)?\s*(\S+)/);
    if (m && SETL) { const c = CLRW[m[2]] || (/^[#]?[0-9a-f]{6}$/i.test(m[2]) ? '#' + m[2].replace('#', '') : null); if (c) { if (/ارقام|كتابه|اسماء/.test(m[1])) S.set.lblColor = c; else S.set.ptColor = c; saveSet(); redraw(); say2(`لون ${m[1]} ${m[2]}`); return true; } }
    if (/(?:رجع|ارجع|اعاده|رجعلي)\s*(?:ال)?الوان|(?:الالوان|لون)\s*(?:ال)?(?:نقط|نقاط|ارقام)?\s*(?:الاصلي|الافتراضي|زي\s*ما\s*كان)/.test(nq)) { S.set.ptColor = ''; S.set.lblColor = ''; saveSet(); redraw(); say2('رجعت الألوان الأصلية'); return true; }
  }
  // ---- إظهار/إخفاء عناصر ----
  const TOG = [[/(?:ال)?(?:خطوط|رسومات|رسوماتي)\s*(?:ال)?(?:مرسومه)?|(?:ال)?مرسوم/, 'lines', 'الخطوط المرسومة'], [/(?:ال)?(?:مساحات|مساحه\s*مرسومه)/, 'areas', 'المساحات'], [/(?:ال)?(?:نقط|نقاط)\s*(?:ال)?(?:رسمه|لوحه|dwg|اوتوكاد|الاصليه)/, 'dots', 'نقط الرسمة'], [/(?:ال)?(?:ابعاد|مقاسات)\s*(?:ال)?(?:مرسومه|بتاعتي)/, 'dims', 'الأبعاد']];
  if (HID || SHO) for (const [re, k, nm] of TOG) if (re.test(nq) && !/(?:ابعاد|مقاس)\s*(?:ال)?(?:محاور|اكسات)/.test(nq) && /^\s*\S+(?:\s+\S+){0,3}\s*$/.test(nq)) { S.show[k] = !HID || SHO; redraw(); say2(HID && !SHO ? `اتخفت ${nm}` : `اتظهرت ${nm}`); return true; }
  if ((HID || SHO) && /(?:سناب|التقاط|snap)/i.test(nq)) { S.set.snapOn = !(HID && !SHO); saveSet(); redraw(); say2(S.set.snapOn ? 'السناب شغال' : 'السناب مقفول'); return true; }
  // ---- عمليات على النقط ----
  m = nq.match(/(?:رقم|ترقيم)\s*(?:ال)?(?:نقط|نقاط)\s*(?:من|ابتدي\s*من|بداية)\s*(\d+)/) || nq.match(/(?:ابدا|ابتدي|ابدأ)\s*(?:ال)?ترقيم\s*(?:من)?\s*(\d+)/);
  if (m) { const L = S.points.filter(p => !p.lock); if (!L.length) { say2('مفيش نقط'); return true; } snapshot(); let k = +m[1]; S.ptMap.clear(); L.forEach(p => { p.id = String(k++); }); reindex(); changed(); redraw(); say2(`اترقمت ${L.length} نقطة من ${m[1]} لـ ${k - 1}`); return true; }
  m = qq.match(/(?:خلي|غير|ظبط|ضبط|حط|سجل)\s*(?:ال)?كود\s*(?:ال)?(?:نقط|نقاط)\s*(?:من\s*\d+\s*(?:الى|إلى|ل|لحد|لـ)\s*\d+)?\s*(?:=|ب|الى|إلى|ل|يبقى|لـ)?\s*([A-Za-z0-9_؀-ۿ]+)\s*$/);
  if (m) { const L = ptSel().filter(p => !p.lock); if (!L.length) { say2('مفيش نقط'); return true; } snapshot(); L.forEach(p => { p.code = m[1]; }); changed(); redraw(); say2(`كود ${L.length} نقطة = ${m[1]}`); return true; }
  m = nq.match(/(?:زود|زوّد|ارفع|علي|اطلع|انزل|نزل|قلل|اخفض)\s*(?:ال)?(?:منسوب|مناسيب)\s*(?:ال)?(?:نقط|نقاط)?\s*(?:ب)?\s*(\d+(?:\.\d+)?)\s*(م|متر|سم|مم)?/);
  if (m) { const up = /(?:زود|زوّد|ارفع|علي|اطلع)/.test(nq), d = unitM(m[1], m[2] || 'سم') * (up ? 1 : -1), L = ptSel().filter(p => !p.lock); snapshot(); L.forEach(p => { p.z = (+p.z || 0) + d; }); changed(); redraw(); say2(`${up ? 'اترفع' : 'اتنزل'} منسوب ${L.length} نقطة ${fmt(Math.abs(d) * 100)} سم`); return true; }
  m = nq.match(/(?:(?:ضبط|ظبط|خلي|حط|سجل|غير)\s*)?(?:ال)?(?:منسوب|مناسيب)\s*(?:ال)?(?:نقط|نقاط)\s*(?:من\s*\d+\s*(?:الى|إلى|ل|لحد|لـ)\s*\d+)?\s*(?:=|ب|الى|إلى|ل|يبقى|لـ)?\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m && rng) { const L = ptSel().filter(p => !p.lock); snapshot(); L.forEach(p => { p.z = +m[1]; }); changed(); redraw(); say2(`منسوب ${L.length} نقطة = ${m[1]}`); return true; }
  m = qq.match(/(?:انسخ|كرر|كوبي)\s*(?:ال)?(?:نقط|نقاط)\s*(?:من\s*\d+\s*(?:الى|إلى|ل|لحد|لـ)\s*\d+)?\s*(\d+(?:\.\d+)?)\s*(م|متر|سم)?\s*(شمال|جنوب|شرق|غرب)/);
  if (m) { const L = ptSel(), d = unitM(m[1], m[2]), v = { 'شمال': [0, 1], 'جنوب': [0, -1], 'شرق': [1, 0], 'غرب': [-1, 0] }[m[3]]; if (!L.length) { say2('مفيش نقط'); return true; } const list = L.map(p => ({ x: p.e + v[0] * d, y: p.n + v[1] * d, id: String(p.id) + 'c' })); addPtsList(list, 'CPY', 'نسخ'); redraw(); say2(`اتنسخت ${L.length} نقطة ${m[1]} ${m[2] || 'م'} ${m[3]}`); return true; }
  // ---- حسابات/معلومات ----
  const two = qq.match(/بين\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z0-9_@+\-\/]+)\s*(?:و|ول|لـ|ل|الى|إلى)\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z0-9_@+\-\/]+)/);
  if (two && /(?:ازيموث|اتجاه|زاويه|انحراف)\s*(?:الخط)?/.test(nq) && !/محور/.test(nq)) { const A = ptOf(two[1]), B = ptOf(two[2]); if (!A || !B) { say2(`مفيش نقطة ${!A ? two[1] : two[2]}`); return true; } let az = Math.atan2(B.e - A.e, B.n - A.n) * 180 / Math.PI; if (az < 0) az += 360; const dms = x => { const d = Math.floor(x), mi = Math.floor((x - d) * 60), sc = ((x - d) * 60 - mi) * 60; return `${d}° ${mi}' ${sc.toFixed(1)}"`; }; showResult(`🧭 اتجاه ${two[1]} ← ${two[2]}`, [['الأزيموث', dms(az)], ['بالدرجات', fmt3(az) + '°'], ['المسافة', fmt3(Math.hypot(B.e - A.e, B.n - A.n)) + ' م']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  if (two && /(?:فرق|اختلاف)\s*(?:ال)?(?:منسوب|ارتفاع|مناسيب)/.test(nq)) { const A = ptOf(two[1]), B = ptOf(two[2]); if (!A || !B) { say2(`مفيش نقطة ${!A ? two[1] : two[2]}`); return true; } showResult(`⬍ فرق المنسوب ${two[1]} ← ${two[2]}`, [[`منسوب ${two[1]}`, fmt3(A.z || 0)], [`منسوب ${two[2]}`, fmt3(B.z || 0)], ['الفرق', fmt3((B.z || 0) - (A.z || 0)) + ' م']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  if (two && /(?:ميل|انحدار|slope)/i.test(nq)) { const A = ptOf(two[1]), B = ptOf(two[2]); if (!A || !B) { say2(`مفيش نقطة ${!A ? two[1] : two[2]}`); return true; } const dh = (B.z || 0) - (A.z || 0), d = Math.hypot(B.e - A.e, B.n - A.n); showResult(`📐 ميل ${two[1]} ← ${two[2]}`, [['المسافة الأفقية', fmt3(d) + ' م'], ['فرق المنسوب', fmt3(dh) + ' م'], ['الميل', d ? fmt3(dh / d * 100) + ' %' : '—'], ['النسبة', d && dh ? `1 : ${fmt3(Math.abs(d / dh))}` : '—']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  m = qq.match(/(?:منسوب|ارتفاع)\s*(?:ال)?(?:نقطه|نقطة)\s*(?:رقم)?\s*([A-Za-z0-9_@+\-\/]+)\s*$/);
  if (m && !/(?:خلي|غير|ظبط|حط)/.test(nq)) { const P = ptOf(m[1]); if (!P) { say2(`مفيش نقطة ${m[1]}`); return true; } showResult(`⬍ منسوب نقطة ${P.id}`, [['المنسوب', fmt3(P.z || 0) + ' م']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  m = qq.match(/(?:مساحه|محيط|مساحة)\s*(?:ال)?(?:نقط|نقاط)\s*((?:[A-Za-z0-9_@+\-\/]+\s*(?:و|،|,)?\s*){3,})$/);
  if (m) { const ids = m[1].match(/[A-Za-z0-9_@+\-\/]+/g).filter(x => x !== 'و'), P = ids.map(ptOf); if (P.some(p => !p)) { say2(`مفيش نقطة ${ids[P.findIndex(p => !p)]}`); return true; } let a = 0, pr = 0; for (let i = 0; i < P.length; i++) { const A = P[i], B = P[(i + 1) % P.length]; a += A.e * B.n - B.e * A.n; pr += Math.hypot(B.e - A.e, B.n - A.n); } a = Math.abs(a) / 2; showResult(`⬠ مساحة ${ids.length} نقطة`, [['المساحة', fmt3(a) + ' م²'], ['بالفدان', fmt3(a / 4200.83) + ' فدان'], ['المحيط', fmt3(pr) + ' م']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  m = qq.match(/(?:مركز|نص|منتصف)\s*(?:ال)?(?:نقط|نقاط)\s*(?:من\s*(\d+)\s*(?:الى|إلى|ل|لحد|لـ)\s*(\d+))?\s*$/);
  if (m && m[1]) { const L = inRange(+m[1], +m[2]); if (!L.length) { say2('مفيش نقط'); return true; } const x = L.reduce((t, p) => t + p.e, 0) / L.length, y = L.reduce((t, p) => t + p.n, 0) / L.length; addPtsList([{ x, y, id: `C${m[1]}-${m[2]}` }], 'CEN', 'مركز'); zoomToXY(x, y, 20); showResult('🎯 مركز النقط', [['E', fmt3(x)], ['N', fmt3(y)], ['عدد النقط', String(L.length)]], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  m = qq.match(/نقط[هة]?\s*(?:على\s*بعد|بعد)?\s*(\d+(?:\.\d+)?)\s*(م|متر|سم)?\s*(?:و)?\s*(?:بزاويه|بزاوية|زاويه|ازيموث|باتجاه)\s*(\d+(?:\.\d+)?)\s*(?:درجه|درجة)?\s*(?:من|عن|ل)\s*(?:ال)?(?:نقطه|نقطة)\s*(?:رقم)?\s*([A-Za-z0-9_@+\-\/]+)/);
  if (m) { const B = ptOf(m[4]); if (!B) { say2(`مفيش نقطة ${m[4]}`); return true; } const d = unitM(m[1], m[2]), a = +m[3] * Math.PI / 180; const x = B.e + d * Math.sin(a), y = B.n + d * Math.cos(a); addPtsList([{ x, y, id: `P${m[4]}_${m[3]}` }], 'POL', 'قطبي'); zoomToXY(x, y, 12); say2(`اتضافت نقطة على بعد ${m[1]} ${m[2] || 'م'} بزاوية ${m[3]}° من ${m[4]}`); return true; }
  if (/(?:كام|عدد)\s*(?:ال)?(?:فيلا|فلل|فيلات)/.test(nq) && !/\d/.test(nq)) { const V = allVillas(); showResult('🏘 الفلل في اللوحة', [['العدد', String(V.length)], ['من → إلى', V.length ? `${V[0]} → ${V[V.length - 1]}` : '—']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  if (/(?:كام|عدد)\s*(?:ال)?(?:خطوط|خط|ابعاد|بعد|مقاسات|مقاس)/.test(nq) && !/\d|محاور|اكسات/.test(nq)) { const n = (t) => S.objs.filter(o => o.t === t).length; showResult('🔢 اللي على اللوحة', [['خطوط مرسومة', String(n('line'))], ['أبعاد', String(n('dim'))], ['دواير', String(n('circle'))], ['نصوص', String(n('text'))], ['نقط', String(S.points.length)]], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  m = nq.match(/(?:اخر|اول|آخر)\s*(?:ال)?نقطه\s*(?:اتضافت|اتعملت)?\s*$/);
  if (m && !DEL && !HID) { const P = /اول/.test(nq) ? S.points[0] : S.points[S.points.length - 1]; if (!P) { say2('مفيش نقط'); return true; } S.flash = P.id; zoomToXY(P.e, P.n, 12); say2(`نقطة ${P.id}`); return true; }
  // ---- تصدير النقط ----
  if (!/جدول|كشف|توقيع|استورد|افتح|قارن|شيك/.test(nq) && /(?:^|[^a-z])sdr(?:[^a-z]|$)|سدر/i.test(nq) && /نقط|نقاط/.test(nq) && !/فيلا|محاور|اكسات|متافست|اوفست|تقاطع|رئيسي/.test(nq)) {
    const n = exportSDRNumbered(); say2(n ? `رقّمت ${n} نقطة من 1 لـ ${n} على اللوحة وجهزت ملف SDR بنفس الأرقام (تراجع بيرجّع الأرقام القديمة)` : 'مفيش نقط أصدّرها'); return true;
  }
  if (/(?:صدر|نزل|حمل|ابعت|اطلع|هات|ارفع|اعمل|ملف)\s*(?:لي)?\s*(?:ملف)?\s*(?:ال)?(?:نقط|نقاط)/.test(nq) && /(csv|سي\s*اس\s*في|اكسل|sdr|سدر|dxf|دي\s*اكس\s*اف|اوتوكاد|كاد)/i.test(nq) && !/فيلا|محاور|اكسات|متافست|اوفست|تقاطع|رئيسي/.test(nq)) {
    if (!S.points.length) { say2('مفيش نقط أصدّرها'); return true; } const bn = baseName();
    if (/sdr|سدر/i.test(nq)) exportData(bn + '-points.sdr', PT.toSDR(S.points), 'text/plain'); else if (/dxf|دي\s*اكس\s*اف|اوتوكاد|كاد/i.test(nq)) exportData(bn + '-survey.dxf', buildDXF(false), 'application/dxf'); else exportData(bn + '-points.csv', PT.toCSV(S.points, S.set.csv, S.set.dec), 'text/csv');
    say2('بجهز الملف'); return true;
  }
  // ---- رسم ----
  m = qq.match(/(?:ارسم|اعمل|وصل)\s*(?:لي)?\s*مستطيل\s*(?:من|بين)?\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z0-9_@+\-\/]+)\s*(?:و|ل|لـ|لنقطه|الى|إلى)\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z0-9_@+\-\/]+)/);
  if (m) { const A = ptOf(m[1]), B = ptOf(m[2]); if (!A || !B) { say2(`مفيش نقطة ${!A ? m[1] : m[2]}`); return true; } snapshot(); S.objs.push({ t: 'line', ex: 1, closed: true, v: [{ x: A.e, y: A.n }, { x: B.e, y: A.n }, { x: B.e, y: B.n }, { x: A.e, y: B.n }] }); changed(); redraw(); zoomToXY((A.e + B.e) / 2, (A.n + B.n) / 2, Math.max(Math.abs(B.e - A.e), Math.abs(B.n - A.n)) * 1.6 + 4); say2(`اترسم مستطيل ${fmt3(Math.abs(B.e - A.e))} × ${fmt3(Math.abs(B.n - A.n))} م`); return true; }
  m = nq.match(/(?:امسح|مسح|احذف|شيل|الغي)\s*(?:ال)?(?:اخر|آخر)\s*(خط|بعد|مقاس|دايره|نص|كتابه|رسمه|حاجه)/);
  if (m) { const T = { 'خط': 'line', 'بعد': 'dim', 'مقاس': 'dim', 'دايره': 'circle', 'نص': 'text', 'كتابه': 'text' }[m[1]], L = S.objs.filter(o => o.ex && (!T || o.t === T)); if (!L.length) { say2('مفيش حاجة مرسومة أمسحها'); return true; } snapshot(); const o = L[L.length - 1]; S.objs = S.objs.filter(x => x !== o); changed(); redraw(); say2(`اتمسح آخر ${m[1]}`); return true; }
  return false;
}
// ===== دليل الأوامر التفاعلي + الاختصارات المخصصة + «الأمر ده غلط» =====
const HELP = [
  ['📏 الأوفست والنقط', [['افست كل الاكسات متر لداخل فيلا 303', 1], ['افست كل الاكسات 30 سم لبره وطلع نقط', 1], ['طلع نقط للاكسات المتأفسته', 0], ['طلع نقط لكل محاور الفيلا', 1], ['غير مقاس الاوفست لـ 50 سم', 0], ['بدل اتجاه الاوفست', 0], ['اخفي الاوفست', 0], ['اظهر الاوفست', 0], ['امسح الاوفست', 0]]],
  ['📐 الأبعاد والمقاسات', [['اعمل مقاس لكل الاكسات في 303', 1], ['مقاسات المحاور المتأفستة', 0], ['ابعاد الفيلا 303', 1], ['اخفي الابعاد', 0], ['اظهر الابعاد', 0], ['امسح الابعاد', 0], ['طول المحور A في 303', 1], ['المسافة بين A مع 1 و C مع 3 في 303', 1]]],
  ['📍 النقط', [['هات احداثي A مع 1 في 303', 1], ['حط نقطة 3 متر شمال نقطة 101', 1], ['حرك نقطة 101 2 م غرب', 1], ['غير اسم نقطة 101 ل B2', 1], ['خلي منسوب نقطة 101 = 5.2', 1], ['شيل النقطة', 0], ['شيل النقط', 0], ['امسح النقط من 101 الى 110', 1], ['اقفل النقط', 0], ['افتح النقط', 0]]],
  ['🔢 تحكم في أرقام النقط', [['شيل رقم النقطة', 0], ['اظهر رقم النقطة', 0], ['اخفي منسوب النقط', 0], ['سمي النقط ببادئة P', 0], ['رقم النقط من 500', 1], ['كبر الارقام', 0], ['صغر الارقام', 0]]],
  ['🧮 حسابات', [['اتجاه الخط بين نقطة 101 و 105', 1], ['فرق المنسوب بين 101 و 105', 1], ['ميل بين 101 و 105', 1], ['مساحة النقط 101 102 103 104', 1], ['نقطة على بعد 5 متر بزاوية 45 من نقطة 101', 1], ['قسم المسافة بين نقطة 101 و 105 لـ 4 اجزاء', 1], ['هل الفيلا مربعة؟', 0], ['فيه نقط متكررة؟', 0]]],
  ['🏗 علب وعمدان (لوحات الأسقف)', [['مقاسات كل العمدان', 0], ['مقاسات العلب', 0], ['هات مقاسات العلب والعمدان', 0], ['كام عمود؟', 0], ['العمدان اللي مش 30 في 30', 0], ['العمدان 30 في 30 بس', 0], ['امسح مقاسات العمدان', 0], ['امسح مقاسات العلب', 0]]],
  ['🏘 فلل متعددة', [['افست كل الاكسات متر لداخل فيلات من 277 الى 300', 0], ['افست فلل 277 و278 و279 نص متر لبره', 0],['افست كل الفلل متر لداخل', 0], ['مقاسات كل الفلل', 0], ['جدول نقط كل الفلل', 0], ['كرر آخر أمر على 304 و305', 1], ['كام فيلا في اللوحة', 0]]],
  ['👁 العرض والفلتر', [['فلتر فيلا 303 وخلي الاكسات واسم المحاور ورقم الفيلا بس', 1], ['الغي الفلتر', 0], ['اخفي اسماء المحاور', 0], ['اظهر اسماء المحاور', 0], ['وريني فيلا 303', 1], ['اظبط الشاشة على الرسمة كلها', 0], ['خلي الشاشة نهاري', 0]]],
  ['🎨 الرسم', [['ارسم خط من نقطة 101 لنقطة 103', 1], ['ارسم مستطيل من نقطة 101 لنقطة 103', 1], ['ارسم دايرة نصف قطرها 2 م حول نقطة 101', 1], ['اكتب نص عمود 1 عند نقطة 103', 1], ['امسح اخر خط', 0], ['امسح الرسم', 0]]],
  ['💾 التصدير والتقارير', [['صدر النقط csv', 0], ['صدر النقط sdr', 0], ['صدر النقط dxf', 0], ['ملف SDR لفيلا 303', 1], ['ايه اللي اتعمل النهارده', 0]]],
  ['↩ تراجع واختصارات', [['تراجع', 0], ['تراجع 3 مرات', 0], ['احفظ قالب فيلا: افست كل الاكسات متر لداخل وطلع نقط', 1], ['شغل قالب فيلا على 303', 1], ['عرف جهز الفيلا = افست كل الاكسات متر لداخل ثم طلع نقط ثم اعمل مقاس للاكسات المتأفسته', 1], ['اختصاراتي', 0]]]
];
function helpShow(cat) {
  const r = $('#result'), esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const pick = (txt, edit) => { hideResult(); const inp = $('#qaIn'); if (inp) { inp.value = txt; if (edit) { inp.focus(); toast('عدّل الرقم (لو لازم) وادوس ابعت'); } else runAsk(txt); } };
  if (cat == null) {
    showResult('📖 الأوامر اللي أقدر أنفذها', HELP.map(([t, a], i) => [`<a class="hl" data-cat="${i}" style="color:var(--acc,#7fd1ff);cursor:pointer">${t}</a>`, `${a.length}`]), [{ t: 'تمام', pri: true, fn: hideResult }]);
    r.querySelectorAll('[data-cat]').forEach(a => a.onclick = () => helpShow(+a.dataset.cat)); return;
  }
  const [t, items] = HELP[cat];
  showResult(t, items.map(([x, e], i) => [`<a class="hl" data-ex="${i}" style="color:var(--acc,#7fd1ff);cursor:pointer">${esc(x)}</a>`, e ? '✎' : '▶']), [{ t: '← كل الأقسام', fn: () => helpShow() }, { t: 'تمام', pri: true, fn: hideResult }]);
  r.querySelectorAll('[data-ex]').forEach(a => a.onclick = () => { const [x, e] = items[+a.dataset.ex]; pick(x, e); });
}
// ===== كشف المستطيلات (علب/عمدان) من الخطوط السايبة أو البوليلاين المقفول =====
// بيرجّع: {cx,cy,w,h,ang,L,X(فيها قُطرين),cs:[4 corners]}
function findRects(reg, maxSide = 8) {
  const D = S.D; if (!D) return [];
  const segs = [], inR = (x, y) => !reg || (x >= reg.x0 && x <= reg.x1 && y >= reg.y0 && y <= reg.y1);
  for (let pi = 0; pi < D.polys.length; pi++) {
    const q = D.polys[pi]; if (q.gone || !D.layers[q.L].visible) continue; const P = q.p, n = P.length / 2; if (n < 2 || n > 6) continue;
    if (reg && q.bb && (q.bb[2] < reg.x0 || q.bb[0] > reg.x1 || q.bb[3] < reg.y0 || q.bb[1] > reg.y1)) continue;
    const m = q.closed ? n : n - 1;
    for (let i = 0; i < m; i++) { const j = (i + 1) % n, x1 = P[2 * i], y1 = P[2 * i + 1], x2 = P[2 * j], y2 = P[2 * j + 1], l = Math.hypot(x2 - x1, y2 - y1); if (l < 0.04 || l > maxSide || !inR(x1, y1)) continue; segs.push({ x1, y1, x2, y2, l, L: q.L, ux: (x2 - x1) / l, uy: (y2 - y1) / l }); }
  }
  const G = 0.02, key = (x, y) => Math.round(x / G) + ',' + Math.round(y / G), H = new Map();
  segs.forEach((sg, i) => { for (const [x, y, e] of [[sg.x1, sg.y1, 0], [sg.x2, sg.y2, 1]]) { const k = key(x, y); (H.get(k) || H.set(k, []).get(k)).push([i, e]); } });
  const near = (x, y) => { const out = []; const cx = Math.round(x / G), cy = Math.round(y / G); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const L = H.get((cx + a) + ',' + (cy + b)); if (L) for (const t of L) { const sg = segs[t[0]], ex = t[1] ? sg.x2 : sg.x1, ey = t[1] ? sg.y2 : sg.y1; if (Math.hypot(ex - x, ey - y) <= 0.012) out.push(t); } } return out; };
  const other = (t) => { const sg = segs[t[0]]; return t[1] ? [sg.x1, sg.y1] : [sg.x2, sg.y2]; };
  const seen = new Set(), out = [];
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i]; for (const e0 of [0, 1]) {
      const P0 = e0 ? [a.x2, a.y2] : [a.x1, a.y1], P1 = e0 ? [a.x1, a.y1] : [a.x2, a.y2];
      for (const tb of near(P1[0], P1[1])) { if (tb[0] === i) continue; const b = segs[tb[0]]; if (Math.abs(a.ux * b.ux + a.uy * b.uy) > 0.02) continue; const P2 = other(tb);
        for (const tc of near(P2[0], P2[1])) { if (tc[0] === tb[0] || tc[0] === i) continue; const c = segs[tc[0]]; if (Math.abs(c.l - a.l) > 0.012 || Math.abs(a.ux * c.ux + a.uy * c.uy + 1) > 0.02 && Math.abs(a.ux * c.ux + a.uy * c.uy - 1) > 0.02) continue; const P3 = other(tc);
          const td = near(P3[0], P3[1]).find(t => t[0] !== tc[0] && t[0] !== tb[0] && t[0] !== i && Math.hypot(other(t)[0] - P0[0], other(t)[1] - P0[1]) <= 0.012); if (!td) continue;
          const cs = [P0, P1, P2, P3], cx = (P0[0] + P2[0]) / 2, cy = (P0[1] + P2[1]) / 2, w = a.l, h = b.l, k = Math.round(cx / 0.02) + ',' + Math.round(cy / 0.02) + ',' + Math.round(w * 50) + ',' + Math.round(h * 50);
          const k2 = Math.round(cx / 0.02) + ',' + Math.round(cy / 0.02) + ',' + Math.round(h * 50) + ',' + Math.round(w * 50); if (seen.has(k) || seen.has(k2)) continue; seen.add(k);
          let X = false; for (const t of near(P0[0], P0[1])) { const sg = segs[t[0]]; const [ox, oy] = other(t); if (Math.hypot(ox - P2[0], oy - P2[1]) <= 0.012) X = true; } if (!X) for (const t of near(P1[0], P1[1])) { const [ox, oy] = other(t); if (Math.hypot(ox - P3[0], oy - P3[1]) <= 0.012) X = true; }
          out.push({ cx, cy, w, h, ang: Math.atan2(a.uy, a.ux), L: a.L, X, cs }); } }
    }
  }
  return out;
}
// ===== مقاسات العلب والعمدان على لوحات الأسقف =====
function circCols(reg) {
  const D = S.D, out = []; if (!D) return out;
  for (const q of D.polys) {
    if (q.gone || !q.closed || !/COL|عمود/i.test(D.layers[q.L].name)) continue; const n = q.p.length / 2; if (n < 8 || n > 120) continue;
    if (reg && q.bb && (q.bb[2] < reg.x0 || q.bb[0] > reg.x1 || q.bb[3] < reg.y0 || q.bb[1] > reg.y1)) continue;
    let cx = 0, cy = 0; for (let i = 0; i < n; i++) { cx += q.p[2 * i]; cy += q.p[2 * i + 1]; } cx /= n; cy /= n;
    let rs = 0, mn = 1e9, mx = 0; for (let i = 0; i < n; i++) { const r = Math.hypot(q.p[2 * i] - cx, q.p[2 * i + 1] - cy); rs += r; mn = Math.min(mn, r); mx = Math.max(mx, r); } const r = rs / n;
    if (r < 0.05 || r > 1.5 || (mx - mn) / r > 0.04) continue; out.push({ cx, cy, w: 2 * r, h: 2 * r, ang: 0, L: q.L, X: false, circ: true, cs: [] });
  }
  return out;
}
function rectKind(r, hasColLayer) {
  const D = S.D, nm = D.layers[r.L].name, a = Math.min(r.w, r.h), b = Math.max(r.w, r.h);
  if (r.X && a >= 0.2) return 'box';
  if (r.circ) return 'col';
  if (/COL|عمود/i.test(nm) && b <= 1.3 && a >= 0.15) return 'col';
  if (!hasColLayer && !r.X && a >= 0.2 && b <= 1.0 && b / a <= 3 && !/BEAM|WALL|STRS|ANNO|SYMB/i.test(nm)) return 'col';
  return null;
}
const cmFmt = v => { const c = Math.round(v * 200) / 2; return Number.isInteger(c) ? String(c) : c.toFixed(1); };
const rSize = r => { const a = Math.min(r.w, r.h), b = Math.max(r.w, r.h); return r.circ ? 'Ø' + cmFmt(r.w) : cmFmt(b) + '×' + cmFmt(a); };
function askRects(q) {
  if (!S.D) return false;
  const nq = normCmd(q), qq = q.replace(/[\u064b-\u0652]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627');
  const KW = /(?:ال)?(?:علب[هة]?|علب|عمدان|اعمده|عمود|اعمد[هة]|كولمن|columns?|boxes|box|صناديق|صندوق|فتحات|مناور|مناوير)/i;
  if (!KW.test(nq)) return false;
  const wantBox = /علب|box|صناديق|صندوق|فتحات|مناور/.test(nq), wantCol = /عمدان|اعمد|عمود|column|كولمن/.test(nq);
  const kinds = [wantBox && 'box', wantCol && 'col'].filter(Boolean);
  const tag = (o) => !!o.rdm;
  // مسح/إخفاء
  if (/(?:امسح|احذف|شيل|الغي|ازل)/.test(nq) && /(?:مقاس|ابعاد|قياس|ارقام)/.test(nq)) {
    const L = S.objs.filter(o => o.rdm && (!kinds.length || kinds.includes(o.rdm)));
    if (!L.length) { say('مفيش مقاسات علب/عمدان على اللوحة'); return true; } snapshot(); const st = new Set(L); S.objs = S.objs.filter(o => !st.has(o)); changed(); redraw(); say(`اتمسحت ${L.length} عنصر مقاسات`); return true;
  }
  if (!/(?:مقاس|ابعاد|قياس|احجام|كام|عدد|هات|طلع|اكتب|اعمل|ورين|اظهر|فحص|شيك|راجع|حدد|اللي مش)/.test(nq)) return false;
  if (/(?:اخفي|خبي)/.test(nq)) return false;
  const only = /(?:كام|عدد|احصاء|احصائيه|جرد)/.test(nq) && !/(?:اكتب|طلع|اعمل|مقاس)/.test(nq);
  const ks = kinds.length ? kinds : ['box', 'col'];
  // فلتر مقاس: «العمدان 30 في 30» / «اللي مش 30 في 30»
  let sf = null; const mm = qq.match(/(\d+(?:\.\d+)?)\s*(?:في|x|×|\*|ف)\s*(\d+(?:\.\d+)?)/i);
  if (mm) { let a = +mm[1], b = +mm[2]; if (a > 10 || b > 10) { a /= 100; b /= 100; } const neg = /(?:مش|غير|الا|ماعدا|مختلف)/.test(nq.slice(0, nq.indexOf(mm[1]) + 1)) || /(?:مش|غير|مختلف)/.test(nq); sf = { a: Math.min(a, b), b: Math.max(a, b), neg }; }
  // منطقة: الشاشة لو كبيرة
  const V = S.view; let reg = null; const scr = /(?:الشاش[هة]|اللي قدامي|هنا)/.test(nq);
  const sreg = { x0: V.cx - W / 2 / V.s, x1: V.cx + W / 2 / V.s, y0: V.cy - H / 2 / V.s, y1: V.cy + H / 2 / V.s };
  if (scr) reg = sreg;
  let R = findRects(reg).concat(circCols(reg)); let hasCol = R.some(r => /COL|عمود/i.test(S.D.layers[r.L].name));
  let items = R.map(r => ({ r, k: rectKind(r, hasCol) })).filter(x => x.k && ks.includes(x.k));
  let note = ''; if (!reg && items.length > 500) { reg = sreg; R = findRects(reg).concat(circCols(reg)); hasCol = R.some(r => /COL|عمود/i.test(S.D.layers[r.L].name)); items = R.map(r => ({ r, k: rectKind(r, hasCol) })).filter(x => x.k && ks.includes(x.k)); note = 'اللوحة كبيرة فاتعمل على اللي في الشاشة بس'; }
  if (sf) items = items.filter(({ r }) => { const a = Math.min(r.w, r.h), b = Math.max(r.w, r.h), hit = Math.abs(a - sf.a) <= 0.011 && Math.abs(b - sf.b) <= 0.011; return sf.neg ? !hit : hit; });
  if (!items.length) { say(`مش لاقي ${ks.map(k => k === 'box' ? 'علب' : 'عمدان').join(' و')}${sf ? ' بالمقاس ده' : ''} في اللوحة`, 3500); return true; }
  // جدول التجميع
  const grp = new Map(); for (const { r, k } of items) { const key = (k === 'box' ? 'علبة ' : 'عمود ') + rSize(r); grp.set(key, (grp.get(key) || 0) + 1); }
  const rows = [...grp.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k + ' سم', String(n)]);
  rows.push(['<b>الإجمالي</b>', '<b>' + items.length + '</b>']); if (note) rows.push([note, '']);
  if (!only) {
    snapshot(); S.objs = S.objs.filter(o => !(o.rdm && ks.includes(o.rdm))); let nt = 0;
    for (const { r, k } of items) {
      if (k === 'col') { const hh = Math.max(0.06, Math.min(0.14, Math.min(r.w, r.h) * 0.4)), s = rSize(r), wd = s.length * hh * 0.55; S.objs.push({ t: 'text', ex: 1, rdm: 'col', x: r.cx + wd / 2, y: r.cy - hh / 2, s, h: hh, rot: 0 }); nt++; }
      else { const c = r.cs; if (c.length === 4) { S.objs.push({ t: 'dim', ex: 1, rdm: 'box', a: { x: c[0][0], y: c[0][1] }, b: { x: c[1][0], y: c[1][1] }, off: -0.25 }); S.objs.push({ t: 'dim', ex: 1, rdm: 'box', a: { x: c[1][0], y: c[1][1] }, b: { x: c[2][0], y: c[2][1] }, off: -0.25 }); nt++; } }
    }
    S.show.dims = true; S.show.txt = true; changed(); redraw();
    const xs = items.map(i => i.r.cx), ys = items.map(i => i.r.cy), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (!scr) zoomToXY((x0 + x1) / 2, (y0 + y1) / 2, Math.max(x1 - x0, y1 - y0, 4) * 1.15);
  }
  showResult(`${only ? '🔢' : '📏'} ${ks.length === 2 ? 'العلب والعمدان' : ks[0] === 'box' ? 'العلب' : 'العمدان'}${sf ? (sf.neg ? ' (غير ' : ' (') + cmFmt(sf.a) + '×' + cmFmt(sf.b) + ')' : ''}`, rows, [{ t: 'تمام', pri: true, fn: hideResult }, !only && { t: '↶ تراجع', fn: () => { undo(); hideResult(); } }].filter(Boolean));
  return true;
}
// ===== جداول مرسومة على اللوحة (مقاسات / احداثيات النقط) — بتتحفظ جنب الفيلا مع المشروع =====
function rectItemsFor(ks, reg) { const R = findRects(reg).concat(circCols(reg)); const hc = R.some(r => /COL|عمود/i.test(S.D.layers[r.L].name)); return R.map(r => ({ r, k: rectKind(r, hc) })).filter(x => x.k && ks.includes(x.k)); }
function axesSp(zone) {
  let RR; try { RR = pickGrid([], zone); } catch (_) { return null; } if (!RR || RR.err) return null;
  const { lets, nums } = gridFams(RR.g, RR.a); if (!lets.length || !nums.length) return null;
  const sp = fam => fam.slice(1).map((f, i) => { const a = fam[i].a, m = axMid(f.a); return { a: fam[i].lbl, b: f.lbl, d: Math.abs(axSd(a, m.x, m.y)) }; });
  const X = (l, n) => offX(l.a, 0, n.a, 0), cs = [X(lets[0], nums[0]), X(lets[0], nums[nums.length - 1]), X(lets[lets.length - 1], nums[0]), X(lets[lets.length - 1], nums[nums.length - 1])];
  const xs = cs.map(c => c.x), ys = cs.map(c => c.y);
  return { sl: sp(lets), sn: sp(nums), box: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } };
}
function tblDraw(key, title, head, rows, anchor) {
  const th = anchor.th, pad = th * 0.5, rh = th * 1.9, n = rows.length;
  const wid = head.map((h, i) => Math.max(String(h).length, ...rows.map(r => String(r[i] == null ? '' : r[i]).length), i === 0 ? String(title).length / head.length : 0) * th * 0.58 + pad * 2);
  const W = wid.reduce((a, b) => a + b, 0), TW = Math.max(W, String(title).length * th * 0.6 + pad * 2), H = rh * (n + 2);
  const x0 = anchor.x, y0 = anchor.y, x1 = x0 + Math.max(W, TW), yb = y0 - H, O = S.objs, tg = { ex: 1, tbl: key };
  const L = (a, b, c, d) => O.push({ t: 'line', ...tg, v: [{ x: a, y: b }, { x: c, y: d }] });
  O.push({ t: 'line', ...tg, closed: true, v: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: yb }, { x: x0, y: yb }] });
  for (let i = 1; i <= n + 1; i++) L(x0, y0 - rh * i, x1, y0 - rh * i);
  let xr = x1; const edges = [];
  wid.forEach((w, i) => { const w2 = i === wid.length - 1 ? xr - x0 : w; edges.push([xr, w2]); xr -= w2; if (i < wid.length - 1) L(xr, y0 - rh, xr, yb); });
  const T = (s, x, rowI, bold) => O.push({ t: 'text', ...tg, x, y: y0 - rh * rowI - rh * 0.68, s: String(s), h: th, rot: 0, bold: !!bold });
  T(title, x1 - pad, 0, true);
  head.forEach((h, i) => T(h, edges[i][0] - pad, 1, true));
  rows.forEach((r, ri) => r.forEach((c, i) => { if (c !== '' && c != null) T(c, edges[i][0] - pad, ri + 2); }));
  return { x0, y0, x1, y1: y0, yb };
}
function askTables(q) {
  if (!S.D && !S.points.length) return false;
  const nq = normCmd(q);
  if (!/(?:^|\s)(?:ال)?جدول|جداول/.test(nq)) return false;
  if (/(?:csv|اكسل|excel|pdf|ملف|صدر|تصدير|sdr|dxf)/i.test(nq) || /توقيع/.test(nq)) return false;
  const wOff = /(?:متافس|مافس|متفس|افست|اوفست|اوفسيت|اوفس)/.test(nq), wMain = /(?:رئيس|اساس|اصل)/.test(nq);
  const wantDim = wOff || /مقاس|ابعاد|قياس|احجام|مسافات/.test(nq) || /(?:علب|عمدان|عمود|محاور|اكسات)/.test(nq) && !/احداثي|نقط|مسميات/.test(nq);
  const wantPts = /احداثي|نقط|نقاط|مسميات|اسماء|ارقام|كود/.test(nq) && !/(?:مقاس|ابعاد)\s*(?:ال)?(?:علب|عمدان|محاور)/.test(nq);
  if (!wantDim && !wantPts && !(/^\s*(?:امسح|احذف|شيل|الغي|ازل)\s*(?:كل\s*)?(?:ال)?(?:جدول|جداول)(?:\s*(?:كلها|كله))?\s*$/.test(nq))) return false;
  const DEL = /(?:امسح|احذف|شيل|الغي|ازل|ازاله)/.test(nq);
  const kind = k => { const key = 'T'; return key; };
  if (DEL) {
    const L = S.objs.filter(o => o.tbl); if (!L.length) { say('مفيش جداول مرسومة'); return true; }
    let sel = L; const f = /(?:متافس|مافس|افست|اوفست)/.test(nq) ? 'off' : /علب/.test(nq) ? 'box' : /عمدان|عمود/.test(nq) ? 'col' : /محاور|اكسات/.test(nq) ? 'ax' : /نقط|احداثي/.test(nq) ? 'pts' : null;
    if (f) sel = L.filter(o => String(o.tbl).split(':')[0] === f); if (!sel.length) { say('مفيش جدول كده'); return true; }
    snapshot(); const st = new Set(sel); S.objs = S.objs.filter(o => !st.has(o)); changed(); redraw(); say(`اتمسح الجدول (${sel.length} عنصر)`); return true;
  }
  const zm = zoneMem(parseCmd(q).zone), zone = zm.zone; const explicit = !!parseCmd(q).zone && !zm.mem;
  const ax = axesSp(zone); const D = S.D;
  const box = (ax && ax.box) || (D ? { x0: D.ext.x0, x1: D.ext.x1, y0: D.ext.y0, y1: D.ext.y1 } : (() => { const xs = S.points.map(p => p.e), ys = S.points.map(p => p.n); return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }; })());
  const bw = Math.max(box.x1 - box.x0, 5), th = Math.max(0.08, Math.min(0.45, bw / 80));
  const f2 = v => (Math.round(v * 100) / 100).toFixed(2), f3 = v => v.toFixed(3);
  const tabs = []; // {key,title,head,rows,blocks?}
  const want = { box: /علب/.test(nq), col: /عمدان|عمود|اعمد/.test(nq), ax: /محاور|اكسات|مسافات/.test(nq) };
  const allDim = wantDim && !want.box && !want.col && !want.ax && !wOff;
  if (wOff && wantDim) {
    const zs = new Map(); for (const o of S.objs) { if (!o.ofs || o.tbl) continue; const z = String(o.ofs.z || ''); if (explicit && zone && z !== String(zone)) continue; (zs.get(z) || zs.set(z, []).get(z)).push(o); }
    if (!zs.size) { say('مفيش اكسات متأفستة' + (explicit && zone ? ' في فيلا ' + zone : '') + ' — اعمل أفست الأول'); return true; }
    for (const [z, L] of zs) {
      const rows = []; let tot = 0;
      for (const fam of ['L', 'N']) {
        const G = L.filter(o => (/^[A-Za-z]/.test(String(o.ofs.lbl)) ? 'L' : 'N') === fam); if (!G.length) continue;
        const a0 = G[0].v[0], b0 = G[0].v[1], dl = Math.hypot(b0.x - a0.x, b0.y - a0.y) || 1, nx = -(b0.y - a0.y) / dl, ny = (b0.x - a0.x) / dl;
        const pos = o => { const m = { x: (o.v[0].x + o.v[1].x) / 2, y: (o.v[0].y + o.v[1].y) / 2 }; return (m.x - a0.x) * nx + (m.y - a0.y) * ny; };
        const nm = o => o.ofs.nm || `${o.ofs.lbl}${o.ofs.v ? ' (' + fmt(o.ofs.v) + ')' : ''}`;
        const A = G.map(o => ({ o, p: pos(o) })).sort((x, y) => x.p - y.p); let c = 0;
        for (let i = 1; i < A.length; i++) { const d = A[i].p - A[i - 1].p; c += d; rows.push([nm(A[i - 1].o), nm(A[i].o), f3(d), f3(c)]); }
        if (A.length > 1) rows.push([fam === 'L' ? 'إجمالي الحروف' : 'إجمالي الأرقام', '', f3(c), '']); else rows.push([nm(A[0].o), '(محور واحد)', '', '']);
      }
      if (rows.length) tabs.push({ key: 'off:' + z, title: 'جدول مسافات المحاور المتأفستة (أوفست)' + (z ? ' - فيلا ' + z : ''), head: ['من', 'إلى', 'المسافة م', 'تراكمي'], rows });
    }
  }
  if (wantDim && (want.ax || allDim) && (!wOff || wMain)) { if (ax) { const rows = []; let c = 0; for (const r of ax.sl) { c += r.d; rows.push([r.a, r.b, f3(r.d), f3(c)]); } rows.push(['إجمالي الحروف', '', f3(c), '']); let c2 = 0; for (const r of ax.sn) { c2 += r.d; rows.push([r.a, r.b, f3(r.d), f3(c2)]); } rows.push(['إجمالي الأرقام', '', f3(c2), '']); tabs.push({ key: 'ax:' + (zone || ''), title: 'جدول مسافات المحاور الرئيسية (الأصلية)' + (zone ? ' - فيلا ' + zone : ''), head: ['من', 'إلى', 'المسافة م', 'تراكمي'], rows }); } else if (want.ax) { say('مش لاقي محاور في اللوحة'); return true; } }
  if (wantDim && (want.box || want.col || allDim)) {
    const ks = [(want.box || allDim) && 'box', (want.col || allDim) && 'col'].filter(Boolean);
    let reg = explicit && ax ? { x0: box.x0 - 3, x1: box.x1 + 3, y0: box.y0 - 3, y1: box.y1 + 3 } : null; let it = rectItemsFor(ks, reg); let note = '';
    if (!reg && it.length > 500 && ax) { reg = { x0: box.x0 - 3, x1: box.x1 + 3, y0: box.y0 - 3, y1: box.y1 + 3 }; it = rectItemsFor(ks, reg); note = 'الفيلا الأقرب للشاشة'; }
    if (it.length > 500 && !explicit) { const V = S.view; reg = { x0: V.cx - W / 2 / V.s, x1: V.cx + W / 2 / V.s, y0: V.cy - H / 2 / V.s, y1: V.cy + H / 2 / V.s }; it = rectItemsFor(ks, reg); note = 'على اللي في الشاشة'; }
    for (const k of ks) { const g = new Map(); it.filter(x => x.k === k).forEach(x => { const z = rSize(x.r); g.set(z, (g.get(z) || 0) + 1); }); if (!g.size) continue; const rows = [...g.entries()].sort((a, b) => b[1] - a[1]).map(([z, n]) => [z, String(n)]); rows.push(['الإجمالي', String([...g.values()].reduce((a, b) => a + b, 0))]); tabs.push({ key: k + ':' + (zone || ''), title: (k === 'box' ? 'جدول مقاسات العلب' : 'جدول مقاسات العمدان') + (note ? ' (' + note + ')' : ''), head: ['المقاس سم', 'العدد'], rows }); }
  }
  if (wantPts) {
    let P = S.points.slice(); if (explicit && zone) { const z = String(zone); P = P.filter(p => new RegExp(`@${z}(?:_\\d+)?$`).test(String(p.id)) || (p.e >= box.x0 - 2 && p.e <= box.x1 + 2 && p.n >= box.y0 - 2 && p.n <= box.y1 + 2)); }
    else if (D && P.length > 400) { P = P.filter(p => p.e >= box.x0 - 5 && p.e <= box.x1 + 5 && p.n >= box.y0 - 5 && p.n <= box.y1 + 5); }
    if (!P.length) { say('مفيش نقط أعملها جدول'); return true; }
    const nat = (a, b) => String(a.id).localeCompare(String(b.id), 'en', { numeric: true }); P.sort(nat);
    tabs.push({ key: 'pts:' + (zone || ''), title: 'جدول النقط' + (zone ? ' - فيلا ' + zone : '') + ` (${P.length})`, head: ['الاسم', 'E', 'N', 'Z', 'النوع'], rows: P.map(p => [p.id, f3(p.e), f3(p.n), p.z != null && p.z !== 0 ? f3(p.z) : '-', ({ AXIS: 'رئيسي', AXOFF: 'أوفست' })[p.code] || p.code || '']), split: 40 });
  }
  if (!tabs.length) { say('مش لاقي بيانات للجدول ده'); return true; }
  snapshot(); const keys = new Set(tabs.map(t => t.key)); S.objs = S.objs.filter(o => !(o.tbl && keys.has(o.tbl)));
  const gap = th * 2;
  // أبعد نقطة يمينية فيها رسم حوالين الفيلا (فقاعات المحاور والأبعاد والنصوص) — الجدول يبدأ بعدها بمسافة واضحة
  let mx = box.x1; { const m = Math.max(bw, box.y1 - box.y0) * 0.4 + 5, X0 = box.x0 - m, X1 = box.x1 + m, Y0 = box.y0 - m, Y1 = box.y1 + m, tk = (x, y) => { if (x >= X0 && x <= X1 && y >= Y0 && y <= Y1 && x > mx) mx = x; };
    if (D) { for (const p of D.polys) { if (p.gone) continue; const a = p.p; for (let k = 0; k < a.length; k += 2) tk(a[k], a[k + 1]); } for (const t of D.texts) if (!t.fh) tk(t.x + String(t.s).length * t.h * 0.6, t.y); for (const d of D.dots) tk(d.x, d.y); }
    for (const o of S.objs) { if (o.tbl) continue; for (const v of (o.v || [])) tk(v.x, v.y); if (o.x != null) tk(o.x, o.y); }
    for (const p of S.points) tk(p.e, p.n); }
  let ax0 = mx + Math.max(6, bw * 0.15), ay = box.y1; let ub = { x0: ax0, x1: ax0, y0: ay, y1: ay };
  { let lowY = null; for (const o of S.objs) if (o.tbl && o.t === 'line' && o.v[0].x >= ax0 - 0.5 && o.v[0].x <= ax0 + bw * 0.5 + 40) for (const v of o.v) if (v.y <= box.y1 + 1 && v.y >= box.y1 - 4000) lowY = lowY == null ? v.y : Math.min(lowY, v.y); if (lowY != null) ay = Math.min(ay, lowY - gap * 1.5); }
  const topY = ay;
  for (const t of tabs) {
    const chunks = []; if (t.split && t.rows.length > t.split) for (let i = 0; i < t.rows.length; i += t.split) chunks.push(t.rows.slice(i, i + t.split)); else chunks.push(t.rows);
    let ax = ax0, lowest = ay;
    chunks.forEach((c, i) => { const b = tblDraw(t.key, t.title + (chunks.length > 1 ? ` [${i + 1}/${chunks.length}]` : ''), t.head, c, { x: ax, y: ay, th }); ax = b.x1 + gap; lowest = Math.min(lowest, b.yb); ub.x1 = Math.max(ub.x1, b.x1); ub.y0 = Math.min(ub.y0, b.yb); });
    ay = lowest - gap * 1.5;
  }
  S.show.lines = true; S.show.txt = true; changed(); redraw();
  { const sp = Math.max(ub.x1 - ub.x0, topY - ub.y0, 3) * 1.15; zoomToXY((ub.x0 + ub.x1) / 2, (topY + ub.y0) / 2, sp); }
  showResult('📋 اتعمل جدول على اللوحة' + (zone ? ' (فيلا ' + zone + ')' : ''), tabs.map(t => [t.title, String(t.rows.length)]), [{ t: 'تمام', pri: true, fn: hideResult }, { t: '↶ تراجع', fn: () => { undo(); hideResult(); } }, { t: '📄 CSV', fn: () => exportData(baseName() + '_tables.csv', tabs.map(t => t.title + '\n' + t.head.join(',') + '\n' + t.rows.map(r => r.join(',')).join('\n')).join('\n\n'), 'text/csv') }]);
  return true;
}
// ===== فيلات متعددة: «من 277 الى 300» أو «فلل 277 و278 و279» — ينفذ الأمر على كل فيلا (والرجوع بخطوة واحدة) =====
function askMulti(q) {
  if (!S.D) return false;
  const nq = normCmd(q), VW = '(?:فيلات|فلل|فيلا|فلا|فيله)';
  if (!/(?:افست|اوفست|مزاح|ازاح|ابعاد|مقاس|جدول|نقط|اقطار|مربع|احداثي|وريني|اظهر|هات|اعمل|طلع)/.test(nq) || /(?:امسح|احذف|شيل|الغي)/.test(nq)) return false;
  const isOff = /افست|اوفست|مزاح|ازاح/.test(nq); let zs = null, base = null, m;
  m = nq.match(new RegExp(`(?:(${VW})\\s*)?من\\s*(?:${VW}\\s*)?(\\d{2,5})\\s*(?:الي|حتي|لحد|لغايه|ل|لـ|-|to)\\s*(?:${VW}\\s*)?(\\d{2,5})(?![\\d.])`));
  if (m) {
    const lo = Math.min(+m[2], +m[3]), hi = Math.max(+m[2], +m[3]), V = allVillas();
    const okCtx = !!m[1] || (isOff && V.includes(m[2]) && V.includes(m[3]));
    if (okCtx) { zs = V.filter(v => +v >= lo && +v <= hi); if (!zs.length) { say(`مفيش فلل بين ${lo} و ${hi}`); return true; } base = nq.replace(m[0], ' '); }
  }
  if (!zs) {
    m = nq.match(new RegExp(`${VW}\\s*((?:\\d{2,5})(?:\\s*(?:و|،|,|\\+|\\s)\\s*(?:\\d{2,5}))+)(?![\\d.]|\\s*(?:سم|مم|متر|م\\b))`));
    if (m) { zs = [...new Set(m[1].match(/\d{2,5}/g))]; base = nq.replace(m[0], ' '); const V = allVillas(); const bad = zs.filter(z => !V.includes(z)); if (bad.length && bad.length < zs.length) { say(`مفيش فيلا ${bad.join('، ')}`, 3000); zs = zs.filter(z => V.includes(z)); } }
  }
  if (!zs || zs.length < 2) return false;
  if (zs.length > 80) zs = zs.slice(0, 80);
  base = base.replace(/(?:^|\s)(?:في|ف|على|ع)\s+ال(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  if (isOff && !/اكس|محور|محاور|اكسات|متافست/.test(base)) base = base.replace(/(افست|اوفست)/, '$1 كل الاكسات');
  const pre = S.undo.length; let done = 0;
  for (const z of zs) { try { runAsk(`${base} في فيلا ${z}`); done++; } catch (e) { console.warn(e); break; } }
  if (S.undo.length > pre + 1) S.undo.splice(pre + 1);
  hideResult();
  showResult(`✅ اتنفذ على ${done} فيلا`, [['الأمر', base], ['الفلل', zs.join('، ')]], [{ t: '↶ تراجع الكل', fn: () => { undo(); hideResult(); } }, { t: 'تمام', pri: true, fn: hideResult }]);
  return true;
}
function askMacro(q) {
  const nq = normCmd(q), qq = q.replace(/[ً-ْ]/g, '').replace(/[أإآ]/g, 'ا');
  if (/(?:حول|استورد|اعتمد|اعتبر|خلي)/.test(nq) && /(?:نقط|نقاط|بوينت)/.test(nq) && /(?:اللوحه|الرسمه|dwg|الكاد|الملف|دي)/.test(nq) && !/(?:افست|محاور|اكسات|جدول|علب|عمدان)/.test(nq) && S.D) {
    const D = S.D, L = D.dots.filter(d => !d.ad && D.layers[d.L].visible && !/defpoint/i.test(D.layers[d.L].name));
    if (!L.length) { say('مفيش نقط POINT ظاهرة في اللوحة أحولها'); return true; }
    const go = () => { snapshot(); const nt = d => { const t = dotText(d); const v = t ? parseFloat(t.s) : NaN; return isFinite(v) ? v : 1e9; }; L.sort((a, b) => nt(a) - nt(b)); for (const d of L) adoptDot(d); reindex(); changed(); redraw(); say(`اتحولت ${L.length} نقطة من اللوحة لنقط مساحة (بنفس أرقامها) — تلاقيها في «جدول النقط»`, 4500); };
    if (L.length > 150) confirmBox(`هتتحول ${L.length} نقطة POINT من اللوحة لنقط مساحة؟ «تراجع» يرجعهم.`, 'حوّل', 'لأ', 'تحويل نقط اللوحة').then(ok => ok && go()); else go();
    return true;
  }
  if (/^\s*(?:امسح|مسح|احذف|حذف|الغي|شيل|فضي|نضف)\s*(?:كل\s*(?:حاجه|شي|حاجات)|كله|الكل|كل اللي (?:اتعمل|معمول))\s*$/.test(nq)) {
    const nP = S.points.filter(p => !p.lock).length, nO = S.objs.length;
    if (!nP && !nO) { say('مفيش حاجة مرسومة أمسحها'); return true; }
    confirmBox(`هتمسح ${nP} نقطة و ${nO} عنصر مرسوم (خطوط/أبعاد/جداول/نصوص)؟ لوحة الـ DWG نفسها مش هتتأثر. «تراجع» يرجعهم.`, 'امسح', 'لأ', 'مسح كل اللي اتعمل').then(ok => {
      if (!ok) return; snapshot(); const keep = S.points.filter(p => p.lock); S.points = keep; S.ptMap.clear(); keep.forEach(p => S.ptMap.set(String(p.id), p)); S.objs = []; reindex(); changed(); redraw(); say('اتمسح — «تراجع» يرجعهم', 3500);
    });
    return true;
  }
  let m = qq.match(/^\s*(?:عرف|سجل|احفظ|اعمل|انشئ)\s*(?:ال)?(?:اختصار|ماكرو)\s+(.+?)\s*[:=]\s*(.+)$/);
  if (m) { const steps = m[2].split(/\s*(?:ثم|بعدين|وبعدين|و\s*بعدين|بعد كده|وبعدها|بعدها|;|؛|\+)\s*/).map(x => x.trim()).filter(Boolean); if (!steps.length) { say('اكتب الخطوات بعد العلامة ='); return true; } S.set.mac = Object.assign({}, S.set.mac, { [m[1].trim()]: steps }); saveSet(); say(`اتحفظ الاختصار «${m[1].trim()}» (${steps.length} خطوات)`); return true; }
  m = qq.match(/^\s*(?:امسح|احذف|شيل|الغي)\s*(?:ال)?اختصار\s+(.+)$/);
  if (m) { const M = Object.assign({}, S.set.mac); const k = Object.keys(M).find(x => normCmd(x).trim() === normCmd(m[1]).trim()); if (!k) { say(`مفيش اختصار «${m[1]}»`); return true; } delete M[k]; S.set.mac = M; saveSet(); say(`اتمسح الاختصار «${k}»`); return true; }
  if (/^\s*(?:اختصاراتي|الاختصارات|ايه الاختصارات|ماكروهاتي)\s*$/.test(nq)) { const M = S.set.mac || {}, ks = Object.keys(M); showResult('⚡ اختصاراتي', ks.length ? ks.map(k => [k, M[k].join('  ←  ')]) : [['مفيش اختصارات', 'مثال: عرف جهز الفيلا = افست كل الاكسات متر لداخل ثم طلع نقط ثم اعمل مقاس للاكسات المتأفسته']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  // تشغيل اختصار
  const M = S.set.mac; if (M) for (const k of Object.keys(M)) { const nk = normCmd(k).trim(); if (nk && nq.trim().startsWith(nk)) {
    const rest = nq.trim().slice(nk.length), Z = zonesIn(rest), steps = M[k];
    const run = z => { for (const st of steps) { try { runAsk(z ? `${stripZone(st)} في فيلا ${z}` : st); } catch (_) { } } };
    if (Z.length) Z.forEach(run); else run(null); say(`اتنفذ «${k}»${Z.length ? ' على ' + Z.join('، ') : ''} (${steps.length} خطوات)`, 3500); return true; } }
  // مساعدة
  if (/^\s*(?:ايه|اي)?\s*(?:ال)?(?:اوامر|مساعده|help|تعليمات|دليل|قايمه الاوامر|الاوامر)(?![ء-ي])/i.test(nq) || /اقدر\s*(?:اقول|اطلب|اكتب)\s*(?:ايه|اي)|اقول\s*ايه|ازاي\s*(?:استخدم|اشتغل)|(?:ايه|اي)\s*(?:اللي)?\s*(?:تقدر|بتقدر|ينفع)\s*تعمل/.test(nq)) {
    const mc = nq.match(/(?:ال)?اوامر\s*(?:ال)?(افست|ابعاد|مقاسات|نقط|حسابات|فلل|عرض|فلتر|رسم|تصدير|تراجع)/); const MAP = { افست: 0, ابعاد: 1, مقاسات: 1, نقط: 2, حسابات: 4, فلل: 5, عرض: 6, فلتر: 6, رسم: 7, تصدير: 8, تراجع: 9 };
    helpShow(mc ? MAP[mc[1]] : null); return true; }
  // الأمر ده غلط
  if (/(?:الامر|ده|دا|ده\s*كده)\s*غلط|مش\s*ده\s*(?:اللي)?\s*(?:طلبته|قلته|عاوزه)|فهمت\s*غلط|فهمني\s*غلط|مفهمتش\s*صح/.test(nq)) {
    const L = S.lastAny; if (!L) { say('مفيش أمر سابق'); return true; } const miss = (S.set.miss || []).filter(x => x !== L); miss.push(L); S.set.miss = miss.slice(-30); saveSet();
    navigator.clipboard?.writeText(L).catch(() => { }); say(`سجلت «${L.slice(0, 40)}» كأمر اتفهم غلط — اتنسخ، ابعته لمحمود`, 4000); return true; }
  // مربعة؟
  if (/(?:مربع[هة]?|متربع[هة]?|متعامد[هة]?|زوايا|قايم[هة]|مستقيم[هة]?|تربيع)/.test(nq) && /(?:فيلا|مبني|مبنى|محاور|اكسات|بيت)/.test(nq) && !/(?:امسح|اخفي|اظهر|شيل|افست)/.test(nq)) { const z = zoneMem(parseCmd(q).zone); gridSquare(z.zone, z.mem); return true; }
  return false;
}
function askContour(q) {
  const nq = normCmd(q);
  if (/(?:جدول|كشف|حصر)\s*(?:ال)?كميات|كميات\s*(?:ال)?(?:لوحه|طبقات)/.test(nq)) { qtySheet(); return true; }
  if (/قوالب?\s*(?:ال)?طبقات|قالب\s*(?:ال)?طبقات/.test(nq)) { layerTplMenu(); return true; }
  if (/(?:دليل|شرح|ازاي\s*استخدم|ازاي\s*اشتغل|مساعده|تعليمات|اشرح)/.test(nq) && /(?:تطبيق|برنامج|ادوات|الادوات|ازرار|الازرار|استخدام|استخدم|اشتغل|دليل|شرح)/.test(nq) && nq.length < 40) { guideSheet(); return true; }
  if (/(?:^|\s)(?:ال)?(?:كنتور|كونتور|كنتورات|كونتورات|contour|contours)(?![ء-ي])/i.test(nq)) {
    if (/(?:امسح|شيل|اخفي|احذف|الغي)/.test(nq)) { if (S.cont) { contourClear(); say('شلت الكنتور'); } else say('مفيش كنتور على اللوحة'); return true; }
    const m = nq.match(/(?:كل|فاصل|بفاصل)\s*(\d+(?:[.,]\d+)?)/); const iv = m ? parseFloat(m[1].replace(',', '.')) : (S.contPar ? S.contPar.iv : 0.5);
    if (!(iv > 0)) { say('الفاصل لازم يكون أكبر من صفر'); return true; }
    if (S.points.filter(p => isFinite(parseFloat(p.z)) && +p.z !== 0).length < 3) { say('محتاج 3 نقط على الأقل ليها منسوب Z عشان أرسم كنتور'); return true; }
    const c = contourSet(iv, S.contPar ? S.contPar.major : 5); if (c) { S.contPar = { iv, major: S.contPar ? S.contPar.major : 5 }; changed(); say(`رسمت الكنتور كل ${iv} م (من ${c.zmin.toFixed(2)} لـ ${c.zmax.toFixed(2)}) — «امسح الكنتور» يشيله`); }
    return true;
  }
  return false;
}
function askPre(q) {
  if (askContour(q)) return true;
  if (askMulti(q)) return true;
  if (askTables(q)) return true;
  if (askRects(q)) return true;
  if (askMacro(q)) return true;
  if (askBulk(q)) return true;
  if (askReg(q)) return true;
  { const nq0 = normCmd(q), mz = nq0.match(/^\s*(?:اظهر|اعرض|ركز|زووم|وديني|روح|ودينى)\s*(?:على|ل|لـ|ع)?\s*(?:ال)?(?:فيلا|مبني|مبنى)?\s*(\d{3,5})\s*$/); if (mz) { villaZoom(mz[1]); return true; } }
  if (askExec2(q)) return true;
  if (askExec(q)) return true;
  const nq = normCmd(q);
  { const mm = nq.match(/(?:مسافه|بعد|كام)\s*(?:ما\s*)?(?:بين|من)\s*(?:ال)?(?:نقطه)?\s*([A-Za-z]{0,3}\d{1,6})\s*(?:و|ل|لـ|لنقطه|الى|إلى)\s*(?:ال)?(?:نقطه)?\s*([A-Za-z]{0,3}\d{1,6})(?=\s|$)/);
    if (mm && !/(?:^|\s)[A-Z]\s*(?:مع|-)\s*\d/.test(nq)) { const z = parseCmd(nq.replace(mm[0], ' ')).zone; ptToPt(mm[1], mm[2], z || zoneMem(null).zone); return true; } }
  // إخفاء/إظهار أرقام النقط (اللابل بس) أو المنسوب أو الكود — من غير ما يمس النقط
  { const LW = '(?:ال)?(?:رقم|ارقام|اسم|اسماء|اسامي|ترقيم|ترقيمات)\\s*(?:ال)?(?:نقطه|نقط|نقاط)', ZW = '(?:ال)?(?:منسوب|مناسيب|ارتفاعات)\\s*(?:ال)?(?:نقطه|نقط|نقاط)', CW = '(?:ال)?(?:كود|اكواد)\\s*(?:ال)?(?:نقطه|نقط|نقاط)';
    const H = '(?:اخفي|اخفى|شيل|اطفي|اقفل|الغي|امسح|مسح|ازل)', Sh = '(?:اظهر|اظهرلي|ظهر|ظهرلي|ورجع|رجع|ورينا|وريني|ورني|افتح|شغل|اعرض)';
    for (const [w, key, nm] of [[LW, 'showIds', 'أرقام النقط'], [ZW, 'showZ', 'مناسيب النقط'], [CW, 'showCode', 'أكواد النقط']]) {
      if (new RegExp(`^\\s*${H}\\s*(?:كل)?\\s*${w}\\s*(?:كلها)?\\s*$`).test(nq)) { S.set[key] = false; saveSet(); redraw(); say(`اتخفت ${nm} — النقط زي ما هي`); return true; }
      if (new RegExp(`^\\s*${Sh}\\s*(?:كل)?\\s*${w}\\s*(?:كلها)?\\s*$`).test(nq)) { S.set[key] = true; saveSet(); redraw(); say(`اتظهرت ${nm}`); return true; }
    } }
  // «شيل النقطة» (مفرد من غير رقم): تمسح النقطة المحددة، وإلا آخر نقطة اتضافت
  if (/^\s*(?:امسح|مسح|احذف|حذف|شيل|الغي)\s*(?:ال)?نقطه\s*(?:دي|دى|ده|دا|الاخيره|الاخره|الاخر|المحدده|اللي\s*(?:اخترتها|محدداها|مختاراها))?\s*$/.test(nq)) {
    let pt = S.flash != null ? S.ptMap.get(String(S.flash)) : null; if (!pt) pt = [...S.points].reverse().find(p => !p.lock);
    if (!pt) { say('مفيش نقطة أمسحها'); return true; } if (pt.lock) { say(`نقطة ${pt.id} مقفولة`); return true; }
    snapshot(); S.points = S.points.filter(p => p !== pt); S.ptMap.delete(String(pt.id)); S.flash = null; reindex(); changed(); redraw(); say(`اتمسحت نقطة ${pt.id} — «تراجع» يرجعها`); return true;
  }
  // مسح نقط بالأرقام: «امسح النقط 101 و102 و105» / «امسح النقط من 101 الى 110» / «امسح نقط ارقام 101 لـ 110»
  { const mm = nq.match(/^\s*(?:امسح|مسح|احذف|حذف|شيل|الغي)\s*(?:ال)?(?:نقطه|نقط|نقاط)\s*(?:ارقام|رقم|بتاع[هة]?)?\s*((?:من\s*)?\d+(?:(?:\s*(?:و|،|,|الي|الى|ل|لحد|حتي|حتى|-)\s*|\s+)\d+)+)\s*$/);
    if (mm) {
      const body = mm[1], nums = body.match(/\d+/g).map(Number), isRange = /(?:من|الي|الى|لحد|حتي|حتى|(?:^|\d)\s*ل\s*\d|\d\s*-\s*\d)/.test(body) && nums.length === 2;
      let ids = []; if (isRange) { const a = Math.min(...nums), b = Math.max(...nums); for (let k = a; k <= b && k - a < 5000; k++) ids.push(String(k)); } else ids = nums.map(String);
      const del = [], miss = []; for (const id of ids) { const pt = S.ptMap.get(id); if (pt && pt.lock) { miss.push(id + '🔒'); continue; } if (pt) del.push(pt); else if (!isRange) miss.push(id); }
      if (!del.length) { say(`مفيش نقط بالأرقام دي`); return true; }
      snapshot(); const set = new Set(del); S.points = S.points.filter(p => !set.has(p)); for (const pt of del) S.ptMap.delete(String(pt.id)); reindex(); changed(); redraw();
      say(`اتمسحت ${del.length} نقطة` + (miss.length ? ` — مش موجود: ${miss.join('، ')}` : ''), 3500); return true;
    } }
  // مسح نقطة برقم
  const m = q.trim().match(/^(?:امسح|مسح|احذف|حذف|شيل|الغي)\s*(?:ال)?(?:نقطه|نقطة|نقط)\s*(?:رقم)?\s*([A-Za-z0-9+\-\/@._]+)\s*$/);
  if (m) { const id = m[1]; const pt = S.ptMap.get(id) || S.ptMap.get(id.toUpperCase()); if (!pt) { say(`مفيش نقطة ${id}`); return true; } if (pt.lock) { say(`نقطة ${id} مقفولة — افتحها الأول`); return true; } snapshot(); S.points = S.points.filter(p => p !== pt); S.ptMap.delete(String(pt.id)); reindex(); changed(); redraw(); say(`اتمسحت نقطة ${id}`); return true; }
  const DIMW = '(?:ال)?(?:ابعاد|مقاسات|مقاس|ديمنشن|dimension|dims?|قياسات)';
  const c0 = parseCmd(q), z = c0.zone;
  const DEL = '(?:امسح|مسح|احذف|حذف|الغي|لغي|ازل|شيل)';
  // مسح الأوفست (الخطوط اللي اتعملت) — مش «تراجع عن آخر حاجة»
  if (new RegExp(`^\\s*${DEL}\\s*(?:كل)?\\s*(?:ال)?(?:خطوط\\s*)?(?:ا|او)فس[تي]ت?(?:\\s*(?:كله|بتاع|بتاعه)?)?(?:\\s*(?:في|ف)?\\s*(?:فيلا)?\\s*\\d{2,5})?\\s*$`).test(nq) || /^\s*(?:امسح|احذف|الغي|شيل)\s*(?:ال)?(?:اكسات|محاور)\s*(?:ال)?متافست[هة]?\s*$/.test(nq)) {
    const L = S.objs.filter(o => o.t === 'line' && o.ofs && (!z || String(o.ofs.z) === String(z)));
    if (!L.length) { say('مفيش خطوط أوفست أمسحها'); return true; }
    snapshot(); const set = new Set(L); S.objs = S.objs.filter(o => !set.has(o)); changed(); redraw(); say(`اتمسح ${L.length} خط أوفست`); return true;
  }
  // مسح نقط الأوفست بس
  if (new RegExp(`^\\s*${DEL}\\s*(?:ال)?(?:نقط|نقاط)\\s*(?:ال)?(?:ا|او)فس[تي]ت?|^\\s*${DEL}\\s*(?:ال)?(?:نقط|نقاط)\\s*(?:ال)?متافست[هة]?`).test(nq)) {
    const n = S.points.filter(p => p.code === 'AXOFF').length; if (!n) { say('مفيش نقط أوفست'); return true; }
    snapshot(); S.points = S.points.filter(p => p.code !== 'AXOFF'); reindex(); changed(); redraw(); say(`اتمسح ${n} نقطة أوفست`); return true;
  }
  // مسح كل النقط اللي على اللوحة: فوراً ومن غير ما يلمس أي حاجة تانية (فيه تراجع)
  const _allPts = (() => { const m = nq.match(/^\s*(?:امسح|مسح|احذف|حذف|شيل|الغي|ازل|نضف|فضي|فضى)\s+(.*?)\s*(?:ال)?(?:نقط|نقاط)(?![ء-ي])(.*)$/); if (!m) return false; if (/\d/.test(q)) return false; const pre = m[1].trim(), post = m[2].trim(); const OK = /^(?:(?:كل|كله|كلها|كلهم|دي|دول|ده|اللي|الي|الموجود[هة]?|موجود[هة]?|الموجودين|موجودين|معمول[هة]?|الظاهر[هة]?|ظاهر[هة]?|علي|على|ع|في|ف|ال|لوحه|اللوحه|الشاشه|شاشه|رسمه|الرسمه|مشروع|المشروع|كده|بتاعتي|بتاعت[يى]|لسه|خالص|تماما|نهائي|و)\s*)*$/; return OK.test(pre) && OK.test(post); })();
  if (_allPts || /^\s*(?:امسح|مسح|احذف|حذف|شيل|الغي|ازل)\s*(?:كل)?\s*(?:ال)?(?:نقط|نقاط)\s*(?:(?:اللي|الي|الموجود[هة]?)\s*)?(?:(?:في|ف|على|ع)\s*(?:ال)?(?:لوحه|مشروع|شاشه|رسمه))?\s*(?:كلها|كلهم)?\s*(?:و\s*(?:ال)?(?:ارقامها|ارقامهم|ارقام|اسمائها|اسماءها|اسمائهم|ترقيمها|ترقيم|اسامي|اسماء))?\s*$/.test(nq)) {
    const keep = S.points.filter(p => p.lock), n = S.points.length - keep.length; if (!S.points.length) { say('مفيش نقط على اللوحة'); return true; } if (!n) { say('كل النقط مقفولة — افتحها الأول'); return true; }
    snapshot(); S.points = keep; S.ptMap.clear(); keep.forEach(p => S.ptMap.set(String(p.id), p)); reindex(); changed(); redraw(); say(`اتمسحت ${n} نقطة — «تراجع» يرجعهم`, 3500); return true;
  }
  // الأبعاد: إخفاء / إظهار / مسح
  if (new RegExp(`^\\s*(?:اخفي|اخفى|اطفي|اقفل|شيل)\\s*${DIMW}\\s*$`, 'i').test(nq)) { S.show.dims = false; redraw(); say('اتخفت الأبعاد'); return true; }
  if (new RegExp(`^\\s*(?:اظهر|اظهرلي|ظهر|ظهرلي|ورجع|رجع|شغل|افتح|وريني|ورينا|ورني|ورينى)\\s*${DIMW}\\s*$`, 'i').test(nq)) { S.show.dims = true; redraw(); say('اتظهرت الأبعاد'); return true; }
  if (new RegExp(`^\\s*(?:امسح|مسح|احذف|حذف|الغي)\\s*${DIMW}\\s*$`, 'i').test(nq)) {
    const L = S.objs.filter(o => o.t === 'dim' && o.dax); if (!L.length) { say('مفيش أبعاد محاور أمسحها'); return true; }
    snapshot(); const set = new Set(L); S.objs = S.objs.filter(o => !set.has(o)); changed(); redraw(); say(`اتمسح ${L.length} بُعد`); return true;
  }
  if (!_semBusy) { const c = semanticCanon(nq); if (c && c !== nq.trim()) { _semBusy = true; try { if (askPre(c)) return true; } finally { _semBusy = false; } } }
  return false;
}
function runAsk(q) {
  let pre = null; try { pre = { u: S.undo.length, v: viewState() }; } catch (_) { }
  try { return runAsk0(q); } finally { try { if (pre && S.undo.length === pre.u && viewSig(viewState()) !== viewSig(pre.v)) { S.undo.push(stateJS(pre.v)); S.redo.length = 0; syncUndo(); const c = Math.max(8, Math.min(80, Math.floor(40e6 / (S.undo[S.undo.length - 1].length * 2 + 1)))); while (S.undo.length > c) S.undo.shift(); } } catch (_) { } }
}
function runAsk0(q) {
  try { const q2 = fuzzyFix(q); if (q2 !== q) { toast('فهمتها: ' + q2, 2200); q = q2; } } catch (_) { }
  try { histPush(q); } catch (_) { }
  try { noteQ(q); } catch (_) { }
  const nq = normCmd(q);
  if (!/(?<![\u0621-\u064A])(?:الا|ماعدا|غير)(?![\u0621-\u064A])/.test(nq) && (/(?:رجع|ارجع|رجعلي|اظهر|ظهر|ظهرلي|الغي|لغي)\s*(?:ال)?(?:فلتر|فلتره|اللوحه|كل الطبقات|الطبقات|كل حاجه|كله)/.test(nq) || /(?:شيل|الغي|لغي|امسح)\s*(?:ال)?(?:فلتر|فلتره)/.test(nq))) { layOn(); hideResult(); return; }
  if (askPre(q)) return;
  if (askSearch(q)) return;
  const FCAT = /محاور|محور|اكسات|اكس|نقط|نقاط|نقطه|بوينت|ارقام|مسميات|اسماء|اسامي|الكتابه|فلل|فيلا|مباني|كل حاجه|الباقي/;
  const FVERB = new RegExp(`(?<![${AR}])(?:خلي|خليلي|سيب|سيبلي|شيل|شيلي|اخفي|امسح|اقفل|ظهر|اظهر|ظهرلي)(?![${AR}])`);
  if (/فلتر|نضف|نظف|نضيف|filter/i.test(nq) || (FVERB.test(nq) && FCAT.test(nq) && !/احداثي|مقاس|مسافه|وقع|وديني|فست|مزاح|ناحي|كام/.test(nq) && !/[A-Z]\s*-?\s*\d/.test(nq))) return filterAsk(q);
  if (askExtras(q)) return;
  const c = parseCmd(q); c.raw = q;
  { const zm = zoneMem(c.zone); c.zone = zm.zone; c.zMem = zm.mem; }
  const zt = zTxt(c.zone, c.zMem);
  if (!c.pts.length && c.singles.some(e => e.off)) return offsetAxes(c);
  // مسافة بين محورين متوازيين
  if (!c.pts.length) {
    if (c.singles.length >= 2 && isNumL(c.singles[0].lbl) === isNumL(c.singles[1].lbl)) {
      const [e1, e2] = c.singles; const RR = pickGrid([e1.lbl, e2.lbl], c.zone); if (RR.err) return axesErr(RR);
      const a = nearestAx(e1.lbl, RR.g, RR.a.x, RR.a.y), am = axMid(a), b = nearestAx(e2.lbl, RR.g, am.x, am.y), m = axMid(b);
      let d = Math.abs(axSd(a, m.x, m.y));
      const u = axU(a), w = axU(b); const ang = Math.abs(u.ux * w.uy - u.uy * w.ux);
      const pA = { x: m.x - axSd(a, m.x, m.y) * u.nx, y: m.y - axSd(a, m.x, m.y) * u.ny };
      S.flash = [pA, m]; zoomToXY((pA.x + m.x) / 2, (pA.y + m.y) / 2, Math.max(d, 5));
      return showResult(`بين محور ${e1.lbl} ومحور ${e2.lbl}${zt}`, [['المسافة العمودية', `${fmt(d)} م`], ang > 0.01 ? ['ملحوظة', 'المحورين مش متوازيين بالظبط — دي المسافة عند نص المحور'] : null].filter(Boolean),
        [{ t: 'إضافة بُعد', pri: true, fn: () => { snapshot(); S.objs.push({ t: 'dim', a: { x: pA.x, y: pA.y }, b: { x: m.x, y: m.y }, off: 12 / S.view.s }); changed(); hideResult(); } }]);
    }
    return askFallback(q);
  }
  const labels = [...new Set(c.pts.slice(0, 2).flat().map(e => e.lbl))];
  const RR = pickGrid(labels, c.zone); if (RR.err) return axesErr(RR);
  if (c.zone && RR.far > 40) toast(`أقرب شبكة محاور بعيدة ${fmt(RR.far)} م عن «${c.zone}» — اتأكد من الرقم`, 5000);
  const sol = c.pts.slice(0, 2).map(p => solvePoint(p, RR));
  const bad = sol.find(s => s.err); if (bad) return toast(bad.err, 4500);
  const P = (s, i) => { const k = s.cands[i % s.cands.length]; return k.snap ? { x: k.snap.x, y: k.snap.y, k } : { x: k.x, y: k.y, k }; };
  if (c.pts.length === 1 || (c.stake && !c.wantDist)) {
    const pt = c.pts[0], s = sol[0]; let ci = 0;
    const show = () => {
      const p = P(s, ci), k = p.k, id = (ptName(pt).replace(/ × /, '/').replace(/[±−+→ ]/g, m => m === '−' ? '-' : m === ' ' ? '' : m)) + (c.zone ? '@' + c.zone : '');
      S.flash = [p]; zoomToXY(p.x, p.y, (pt[0].off || pt[1].off) ? 6 : 0);
      if (c.stake) return gpsGuide({ x: p.x, y: p.y, id });
      const rows = [['E (شرقي)', fmt(p.x)], ['N (شمالي)', fmt(p.y)]];
      if (pt[0].off || pt[1].off) {
        const ofs = k.both ? pt.map(e => e.off ? e : { ...e, off: { v: k.both } }) : pt;
        const sides = [sideName(ofs[0], s.base.a, k.sa, RR.g), sideName(ofs[1], s.base.b, k.sb, RR.g)].filter(Boolean).join(' و ');
        if (k.both) rows.push(['ملحوظة', `النقطة المرسومة هنا مزاحة ${fmtN(k.both)} م عن المحورين الاتنين`]);
        if (sides) rows.push(['الإزاحة', sides]);
        rows.push(['النقطة', k.snap ? (k.snap.id ? `✓ نقطة ${k.snap.id}` : '✓ على نقطة مرسومة في اللوحة') : '⚠ محسوبة — مفيش نقطة مرسومة هنا']);
        if (k.snap && Math.hypot(k.snap.x - k.x, k.snap.y - k.y) > 0.003) rows.push(['فرق عن المحسوب', `${fmt(Math.hypot(k.snap.x - k.x, k.snap.y - k.y) * 100)} سم`]);
        if (pt.some(e => e.off && e.off.dflt)) rows.push(['ملحوظة', 'ماكتبتش قيمة الإزاحة — اعتبرتها 1 م']);
      }
      if (RR.n > 1 && !c.zone) rows.push(['ملحوظة', `فيه ${RR.n} مبنى فيهم المحاور دي — اخترنا الأقرب لنص الشاشة، اكتب رقم الفيلا للدقة`]);
      const btns = [{ t: 'إضافة كنقطة', pri: true, fn: () => { snapshot(); S.points.push({ id: S.ptMap.has(id) ? id + '_' + nextId() : id, e: p.x, n: p.y, z: 0, code: 'AXIS', src: 'محاور' }); reindex(); changed(); hideResult(); toast('اتضافت'); } }, { t: '🎯 توقيع', fn: () => { hideResult(); gpsGuide({ x: p.x, y: p.y, id }); } }];
      if (s.cands.length > 1) btns.push({ t: `⇄ الناحية التانية (${ci % s.cands.length + 1}/${s.cands.length})`, fn: () => { ci++; show(); } });
      showResult(`${ptName(pt)}${zt}`, rows, btns);
    };
    return show();
  }
  if (sol.length < 2) return toast('اكتب نقطتين للمقاس، مثلاً: من A-1 لـ A-4');
  let i0 = 0, i1 = 0;
  const show2 = () => {
    const a = P(sol[0], i0), b = P(sol[1], i1); S.flash = [a, b];
    zoomToXY((a.x + b.x) / 2, (a.y + b.y) / 2, Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)));
    const rows = [['المسافة', `${fmt(U.dist2(a, b))} م`], ['ΔE', fmt(b.x - a.x)], ['ΔN', fmt(b.y - a.y)], ['الانحراف', fA(U.azimuth(a, b))]];
    [[a, c.pts[0]], [b, c.pts[1]]].forEach(([p, pt]) => { if (pt[0].off || pt[1].off) rows.push([exName(pt[0]) + '×' + exName(pt[1]), p.k.snap ? '✓ على نقطة مرسومة' : '⚠ محسوبة']); });
    const btns = [{ t: 'إضافة بُعد', pri: true, fn: () => { snapshot(); S.objs.push({ t: 'dim', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, off: 12 / S.view.s }); changed(); hideResult(); } }];
    if (sol[0].cands.length > 1) btns.push({ t: '⇄ ناحية الأولى', fn: () => { i0++; show2(); } });
    if (sol[1].cands.length > 1) btns.push({ t: '⇄ ناحية التانية', fn: () => { i1++; show2(); } });
    showResult(`${ptName(c.pts[0])} ← ${ptName(c.pts[1])}${zt}`, rows, btns);
  };
  show2();
}
// لو الأمر مش مفهوم: يقترح أقرب حاجات ممكن يكون قصدها
async function askFallback(q) {
  const nq = normCmd(q), z = parseCmd(q).zone || lzGet() || '303';
  const I = [
    [/فست|ازاح|مزاح|ابعد|حرك|زحزح|offset/, '📏', 'أوفست محور', 'افست اكس B ناحية اكس A متر في فيلا 303'],
    [/فست|ازاح|كل|جميع/, '📏', 'أوفست كل المحاور + نقط', 'افست كل الاكسات متر لجوه وطلع نقط في فيلا 303'],
    [/نقط|نقطه|احداثي|مكان|هات|تقاطع/, '📍', 'إحداثي تقاطع', 'هاتلي A-1 في فيلا 303'],
    [/نقطه|رقم|بوينت/, '🔢', 'نقطة برقمها', 'نقطة 105 في 303'],
    [/مسافه|بين|قيس|كام|طول/, '↔️', 'مسافة بين محورين أو نقطتين', 'المسافة من A-1 لحد C-4 في 303'],
    [/تقاطع|جدول|توقيع|وقع|كل|كشف/, '🧾', 'جدول توقيع كل التقاطعات', 'جدول توقيع فيلا 303'],
    [/قطر|اقطار|تربيع|مسافات|بحور/, '📐', 'أقطار ومسافات المحاور', 'اقطار فيلا 303'],
    [/فلتر|خلي|سيب|شيل|اخفي|نضف/, '🧹', 'فلترة اللوحة', 'فلتر اللوحه وسيب الاكسات ومسمياتها ورقم الفيلا والنقط'],
    [/فين|موقع|مكاني|راجع|تشيك/, '🔍', 'أنا فين؟ / راجع النقطة', 'انا فين'],
    [/دور|ابحث|مكتوب|كلمه|لاقي/, '🔎', 'بحث في كتابات اللوحة', 'دور على كلمة مطبخ']];
  const sc = I.map(([re, ic, t, ex], i) => ({ ic, t, ex: ex.replace(/303/g, z), n: (nq.match(new RegExp(re.source, 'g')) || []).length, i })).sort((a, b) => b.n - a.n || a.i - b.i);
  S.set.miss = [q, ...(S.set.miss || []).filter(x => x !== q)].slice(0, 30); saveSet();
  const m = await menu('مش متأكد من قصدك — تقصد أنهي؟', sc.map(o => ({ ic: o.ic, t: o.t, sub: o.ex, v: o.ex })).concat([{ ic: '📋', t: 'انسخ الجملة دي وابعتها لمحمود', sub: q.slice(0, 40), v: '__copy' }]));
  if (m && m.v === '__copy') { try { await navigator.clipboard.writeText((S.set.miss || []).join('\n')); toast('اتنسخت الجمل اللي ما فهمتهاش'); } catch (_) { toast(q, 6000); } return; }
  if (m) askAxes(m.v);
}
// ================= فلترة اللوحة (على مستوى العنصر) =================
// بيسيب بالظبط: خطوط المحاور ودوايرها / أسماءها / رقم الفيلا / النقط اللي على المحاور / أرقامها
const FCATS = { ar: 'كل اللي في المبنى', ax: 'المحاور', lb: 'أسماء المحاور', vl: 'أرقام الفلل', pt: 'النقط', pn: 'أرقام النقط' };
function clearFilt() {
  const D = S.D; S.filt = null; if (!D) return;
  D.fv = null; for (const a of [D.polys, D.texts, D.dots]) for (const o of a) if (o.fh) o.fh = false;
}
function filtReq(nq, zone) {
  if (zone) nq = nq.replace(new RegExp(`(?:فيلا|فيلل|فلا|فيله|عماره|مبني|بلوك|منطقه|قطعه|زون|نموذج|villa|block|bldg|zone|plot|unit)?\\s*(?:رقم|نمره)?\\s*${zone.replace(/[^A-Za-z0-9]/g, '')}`, 'i'), ' ');
  const K = {
    ax: /محاور|محور|اكسات|اكس|axis|axes|grid|جريد|جرد/i,
    lb: /مسمي|مسميات|اسامي|اسماء|اساميها|اسمها|ترقيم المحاور|ارقام المحاور|ارقام الاكسات|labels?|دواير|الدواير|بابلز/i,
    vl: /فيلا|فلل|فيلل|فلات|فيلات|مباني|مبني|عمارات|عماره|بلوك|قطعه|قطع|plot|villa|building|الوحدات|وحده/i,
    pt: /نقط|نقاط|نقطه|بوينت|بوينتات|points?|بنط|نودز|نود/i,
    pn: /(?:ارقام|اسماء|اسامي|ترقيم)\s*(?:ها|النقط|النقاط|البوينت)|رقمها|ترقيمها|وارقامها|بارقامها/i
  };
  let inc = nq, exc = '';
  const keepOnly = nq.match(/(?:شيل|اخفي|امسح|اقفل)\s*(?:كل حاجه|كله|الكل|كل الحاجات|اي حاجه|كل)\s*(?:الا|ماعدا|ما عدا|غير|بخلاف)\s*(.*)$/);
  if (keepOnly) inc = keepOnly[1];
  else { const ex = nq.search(/من غير|بدون|ماعدا|ما عدا|بخلاف|(?<![ء-ي])الا(?![ء-ي])|(?<![ء-ي])(?:شيل|اخفي|امسح)(?![ء-ي])/); if (ex >= 0) { inc = nq.slice(0, ex); exc = nq.slice(ex); } }
  const want = {}, drop = {};
  for (const k in K) { if (K[k].test(inc)) want[k] = true; if (exc && K[k].test(exc)) drop[k] = true; }
  if (exc && /ارقام|رقم|ترقيم/.test(exc) && !drop.vl && !drop.lb && (drop.pt || /نقط|ها/.test(exc) || want.pt)) { drop.pn = true; if (!/(?:من غير|بدون|الا|ماعدا)\s*(?:ال)?(?:نقط|نقاط)/.test(exc)) delete drop.pt; }
  if (zone && !Object.keys(want).length && !exc) return { want: { ar: true }, drop: {}, allBut: false };
  const allBut = !!exc && !keepOnly && (/كل حاجه|كله|الكل|كل الحاجات|كل اللوحه|اللوحه كلها/.test(inc) || !Object.keys(want).length);
  if (!allBut) {
    if (!Object.keys(want).length) want.ax = want.lb = want.vl = true;
    if (want.ax) want.lb = true;
    if (want.pt) want.pn = true;
    for (const k in drop) delete want[k];
  }
  return { want, drop, allBut };
}
function filtCompute(req, zone) {
  const D = S.D, X = buildAxes() || { list: [], grids: new Map(), bub: [], circ: [] };
  let gz = null, Gz = null;
  let ownAx = null, endPts = [];
  if (zone) {
    const RR = pickGrid([], zone); if (RR.err) return { err: RR.err }; gz = RR.g; Gz = RR.G;
    // حدود الفيلا نفسها (محاورها هي بس) — الشبكة ممكن تكون متوصلة بفلل جنبها
    try {
      const F = gridFams(RR.g, RR.a), fa = F.lets.concat(F.nums).map(f => f.a);
      if (fa.length >= 2) {
        const xs = fa.flatMap(a => [a.A.x, a.B.x]), ys = fa.flatMap(a => [a.A.y, a.B.y]);
        Gz = { ...RR.G, bb: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
        ownAx = new Set(fa.map(a => a.pi)); for (const a of fa) { const L = Math.hypot(a.B.x - a.A.x, a.B.y - a.A.y) || 1, ux = (a.B.x - a.A.x) / L, uy = (a.B.y - a.A.y) / L; endPts.push({ x: a.A.x, y: a.A.y, ux: -ux, uy: -uy }, { x: a.B.x, y: a.B.y, ux, uy }); }
      }
    } catch (_) { }
  }
  const grids = [...X.grids.entries()].filter(([g]) => gz == null || g === gz).map(([g, G]) => [g, g === gz && Gz ? Gz : G]);
  const noGrid = !X.grids.size;
  const HC = 40, gh = new Map();
  for (const [g, G] of grids) {
    const p = Math.max(2.5, 0.08 * Math.max(G.bb[2] - G.bb[0], G.bb[3] - G.bb[1]));
    for (let i = Math.floor((G.bb[0] - p - 6) / HC); i <= Math.floor((G.bb[2] + p + 6) / HC); i++) for (let j = Math.floor((G.bb[1] - p - 6) / HC); j <= Math.floor((G.bb[3] + p + 6) / HC); j++) { const k = i * 2097152 + j; let l = gh.get(k); if (!l) gh.set(k, l = []); l.push([g, G, p]); }
  }
  const inG = (x, y, extra = 0) => { if (noGrid) return 0; const l = gh.get(Math.floor(x / HC) * 2097152 + Math.floor(y / HC)); if (!l) return null; for (const [g, G, p] of l) { const q = p + extra; if (x >= G.bb[0] - q && x <= G.bb[2] + q && y >= G.bb[1] - q && y <= G.bb[3] + q) return g; } return null; };
  const own = () => true;
  const K = { ar: { p: new Set(), t: new Set(), d: new Set() }, ax: { p: new Set() }, lb: { t: new Set() }, vl: { t: new Set() }, pt: { p: new Set(), d: new Set() }, pn: { t: new Set() } };
  const med = a => { if (!a.length) return 0; const b = a.slice().sort((x, y) => x - y); return b[b.length >> 1]; };
  if (req.want.ar && Gz) {
    const p = 3, b = Gz.bb, inb = (x, y) => x >= b[0] - p && x <= b[2] + p && y >= b[1] - p && y <= b[3] + p;
    D.polys.forEach((P, i) => { const q = P.bb; if (q && inb(q[0], q[1]) && inb(q[2], q[3])) K.ar.p.add(i); });
    for (const t of D.texts) if (inb(t.x, t.y) && own(t.x, t.y)) K.ar.t.add(t);
    for (const d of D.dots) if (inb(d.x, d.y) && own(d.x, d.y)) K.ar.d.add(d);
  }
  // المحاور ودوايرها وأسماءها
  for (const a of X.list) if (gz == null || (ownAx ? ownAx.has(a.pi) : a.g === gz)) K.ax.p.add(a.pi);
  const lblT = new Set();
  for (const c of X.bub) { if (inG(c.x, c.y, c.r * 3) == null) continue; if (endPts.length && !endPts.some(q => { const dx = c.x - q.x, dy = c.y - q.y, al = dx * q.ux + dy * q.uy, pe = Math.abs(-dx * q.uy + dy * q.ux); return pe <= c.r * 1.2 + 0.1 && al >= -c.r && al <= c.r * 3 + 0.6; })) continue; K.ax.p.add(c.i); K.lb.t.add(c.t); }
  for (const c of X.bub) lblT.add(c.t);
  // النقط: POINT جوه المباني (من غير Defpoints) + دواير النقط الصغيرة
  const dp = new Set(); D.layers.forEach((l, i) => { if (/^defpoints$/i.test(l.name)) dp.add(i); });
  const PH = 2, ph = new Map(), addP = (x, y) => { const k = Math.floor(x / PH) * 2097152 + Math.floor(y / PH); let l = ph.get(k); if (!l) ph.set(k, l = []); l.push(x, y); };
  for (const d of D.dots) { if (dp.has(d.L)) continue; if (inG(d.x, d.y, 1) == null || !own(d.x, d.y)) continue; K.pt.d.add(d); addP(d.x, d.y); }
  const bubR = med(X.bub.map(c => c.r)) || 0.4, isNodeL = L => /node|point|pnt|pts|نقط|survey|stake/i.test(D.layers[L].name);
  const nearP = (x, y, r) => { const i0 = Math.floor((x - r) / PH), i1 = Math.floor((x + r) / PH), j0 = Math.floor((y - r) / PH), j1 = Math.floor((y + r) / PH); for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const l = ph.get(i * 2097152 + j); if (l) for (let k = 0; k < l.length; k += 2) if (Math.hypot(l[k] - x, l[k + 1] - y) <= r) return true; } return false; };
  for (const c of X.circ || []) {
    if (c.r >= Math.min(0.3, bubR * 0.6) || K.ax.p.has(c.i)) continue;
    if (inG(c.x, c.y, 1) == null || !own(c.x, c.y)) continue;
    if (isNodeL(D.polys[c.i].L) || nearP(c.x, c.y, Math.max(0.05, c.r * 1.5))) { K.pt.p.add(c.i); addP(c.x, c.y); }
  }
  // رقم الفيلا: رقم خطه أكبر من أسماء المحاور، جوه/جنب المبنى، ومش لازق في نقطة (ده يبقى رقم نقطة)، والأكبر في مبناه
  const hL = med(X.bub.map(c => c.t.h)) || 0.3;
  const VRE = /^(?:\d{1,5}[A-Z]?|[A-Z]{1,3}[-\s]?\d{3,5}[A-Z]?)$/i, PRE = /^[A-Z]{0,3}[-_.]?\d{1,6}[A-Z]?$/i;
  const vc = [], hmx = new Map();
  for (const t of D.texts) {
    if (lblT.has(t)) continue; const s = t.s.trim(); if (!VRE.test(s) || t.h < hL * 1.35) continue; if (zone && s.toUpperCase() !== String(zone).toUpperCase()) continue;
    const g = inG(t.x, t.y, t.h * 2); if (g == null || !own(t.x, t.y)) continue;
    if (nearP(t.x, t.y, Math.min(0.8, Math.max(0.3, t.h * 1.6)))) continue;
    vc.push([t, g]); hmx.set(g, Math.max(hmx.get(g) || 0, t.h));
  }
  const vlT = new Set();
  for (const [t, g] of vc) if (t.h >= hmx.get(g) * 0.55) { K.vl.t.add(t); vlT.add(t); }
  // دواير بدون مركز (meta.circle صغيرة) اتعملت فوق؛ النقط من البلوكات (+) اتغطت بالـ POINT
  for (const t of D.texts) {
    if (lblT.has(t) || vlT.has(t)) continue; const s = t.s.trim(); if (s.length > 8 || !PRE.test(s)) continue;
    if (nearP(t.x, t.y, Math.max(0.8, t.h * 5)) && own(t.x, t.y)) K.pn.t.add(t);
  }
  return { K, Gz, gz };
}
function applyFilt(q, silent) {
  const D = S.D; if (!D) return toast('افتح لوحة الأول');
  const zone = parseCmd(q).zone, nq = normCmd(q), req = filtReq(nq, zone);
  const R = filtCompute(req, zone); if (R.err) { if (!silent) toast(R.err, 4500); return; }
  const { K } = R;
  clearFilt();
  if (!silent) layPush();
  const cnt = {};
  if (req.allBut) {
    for (const k in req.drop) { const c = K[k]; let n = 0; if (c.p) for (const i of c.p) { D.polys[i].fh = true; n++; } if (c.t) for (const t of c.t) { t.fh = true; n++; } if (c.d) for (const d of c.d) { d.fh = true; n++; } cnt[k] = n; }
  } else {
    for (const o of D.polys) o.fh = true; for (const o of D.texts) o.fh = true; for (const o of D.dots) o.fh = true;
    const lay = new Set();
    for (const k in req.want) { const c = K[k]; let n = 0; if (c.p) for (const i of c.p) { const P = D.polys[i]; P.fh = false; lay.add(P.L); n++; } if (c.t) for (const t of c.t) { t.fh = false; lay.add(t.L); n++; } if (c.d) for (const d of c.d) { d.fh = false; lay.add(d.L); n++; } cnt[k] = n; }
    for (const L of lay) D.layers[L].visible = true;
    if (req.want.pt) S.show.dots = true; S.show.dtext = true; S.show.drawing = true;
  }
  // السناب يمسك في الظاهر بس (بيتحسب أول مرة تحتاجه)
  const anyHidden = !req.allBut || Object.keys(req.drop).length;
  D.fv = anyHidden ? (() => {
    let vk = null; const ox = D.ext ? D.ext.x0 : 0, oy = D.ext ? D.ext.y0 : 0, kx = x => Math.round((x - ox) * 200), ky = y => Math.round((y - oy) * 200);
    return sn => {
      if (!vk) { vk = new Set(); for (const P of D.polys) { if (P.fh) continue; const a = P.p; for (let k = 0; k < a.length; k += 2) vk.add(kx(a[k]) * 67108864 + ky(a[k + 1])); if (P.bb) vk.add(kx((P.bb[0] + P.bb[2]) / 2) * 67108864 + ky((P.bb[1] + P.bb[3]) / 2)); } for (const d of D.dots) if (!d.fh) vk.add(kx(d.x) * 67108864 + ky(d.y)); }
      const a = kx(sn.x), b = ky(sn.y); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (vk.has((a + dx) * 67108864 + b + dy)) return true; return false;
    };
  })() : null;
  S.filt = q; redraw();
  if (silent) return;
  saveProjectSoon();
  if (R.Gz) { const b = R.Gz.bb; zoomToXY((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, Math.max(b[2] - b[0], b[3] - b[1]) * 1.15); }
  const rows = req.allBut
    ? [['اتشال', Object.keys(req.drop).map(k => `${FCATS[k]} (${cnt[k]})`).join(' + ') || '—']]
    : Object.keys(req.want).map(k => [FCATS[k], cnt[k] ? `✓ ${cnt[k].toLocaleString('en')}` : '⚠ مش لاقي']);
  if (zone) rows.unshift(['المبنى', zone]);
  showResult('🧹 فلترة اللوحة', rows, [{ t: 'تمام', pri: true, fn: hideResult }, { t: '↩ إلغاء الفلتر', fn: () => { clearFilt(); redraw(); saveProjectSoon(); hideResult(); toast('الفلتر اتشال'); } }, { t: 'كل الطبقات', fn: () => { layOn(); hideResult(); } }]);
}
function filterAsk(q) { applyFilt(q, false); }
// أوفست محور: يرسم خط موازي للمحور بالمسافة والناحية المطلوبة
function offsetAxes(c) {
  if (!c._redo) S.lastOff = JSON.parse(JSON.stringify({ singles: c.singles, zone: c.zone, zMem: c.zMem, raw: c.raw, batch: c.batch }));
  const es = c.singles.filter(e => e.off);
  const labels = [...new Set(es.flatMap(e => [e.lbl, ...(e.off.dir && e.off.dir !== 'in' && e.off.dir !== 'out' ? [e.off.dir] : [])]))];
  const RR = pickGrid(labels, c.zone); if (RR.err) return axesErr(RR);
  const X = buildAxes(), FF = gridFams(RR.g, RR.a); snapshot();
  const made = [];
  for (const e of es) {
    const ff = FF.lets.concat(FF.nums).find(f => f.lbl === e.lbl), a = ff ? ff.a : nearestAx(e.lbl, RR.g, RR.a.x, RR.a.y); if (!a) continue;
    const sg = offSigns(e, a, RR.g), u = axU(a);
    const mk = s => [{ x: a.A.x + u.nx * s * e.off.v, y: a.A.y + u.ny * s * e.off.v }, { x: a.B.x + u.nx * s * e.off.v, y: a.B.y + u.ny * s * e.off.v }];
    const o = { t: 'line', v: mk(sg[0]), ofs: { lbl: e.lbl, v: e.off.v, z: c.zone || villaName(RR.g, RR.a.x, RR.a.y) || '' } }; S.objs.push(o); made.push({ e, a, o, sg, i: 0, mk });
  }
  if (!made.length) return toast('مش لاقي المحور');
  const setNm = m => { try { m.o.ofs.nm = offName(m, RR.g); } catch (_) { } }; made.forEach(setNm);
  changed();
  { const bx = made.flatMap(m => m.o.v); const xs = bx.map(p => p.x), ys = bx.map(p => p.y); S.flash = null; zoomToXY((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.3); }
  const zid = c.zone || villaName(RR.g, RR.a.x, RR.a.y);
  const pts = auto => { const list = offIsects(made, RR, zid); if (!list.length) return toast('مفيش محاور بتقطع خط الأوفست'); const opts = { code: 'AXOFF', src: 'أوفست محاور', file: 'offset' + (zid ? '_' + zid : ''), undo: true, sdr: WANT_SDR.test(normCmd(c.raw || '')) }; if (auto) { addPtsList(list, opts.code, opts.src); opts.added = true; opts.undoPts = true; } showPtsTable(`📍 نقط تقاطع الأوفست${c.zone ? zTxt(c.zone, c.zMem) : zTxt(zid, 'scr')}`, list, made.length <= 4 ? made.map(m => [`محور \u2066${m.e.lbl}\u2069`, `${fmtN(m.e.off.v)} م ${sideName(m.e, m.a, m.sg[m.i % m.sg.length], RR.g)}`]) : [['خطوط الأوفست', String(made.length)]], opts); };
  if (/نقط|نقاط|تقاطع|بوينت|point/i.test(normCmd(c.raw || '')) || WANT_SDR.test(normCmd(c.raw || ''))) return pts(true);
  const show = () => showResult(`📏 أوفست${c.zone ? zTxt(c.zone, c.zMem) : zTxt(zid, 'scr')}`, (made.length > 6 ? [['عدد الخطوط', `${made.length} محور • ${fmtN(made[0].e.off.v)} م ${made[0].e.off.dir === 'in' ? 'لجوه' : made[0].e.off.dir === 'out' ? 'لبره' : ''}`]] : made.map(m => [`محور ${m.e.lbl}`, `${fmtN(m.e.off.v)} م ${sideName(m.e, m.a, m.sg[m.i % m.sg.length], RR.g)}${m.e.off.dflt ? ' (اعتبرتها 1 م)' : ''}`])),
    [{ t: 'تمام', pri: true, fn: hideResult }, { t: '📍 نقط على التقاطعات', fn: () => pts(false) }, ...made.filter(m => m.sg.length > 1).map(m => ({ t: `⇄ ناحية ${m.e.lbl} التانية`, fn: () => { m.i++; m.o.v = m.mk(m.sg[m.i % m.sg.length]); setNm(m); changed(); show(); } })), { t: '↶ تراجع', fn: () => { undo(); hideResult(); } }]);
  show();
}
// ================= إضافات المحاور: آخر فيلا / نقطة برقمها / جدول توقيع / مراجعة / أقطار / أوامر جماعية / بحث نصوص =================
const WANT_SDR = /sdr|اس\s*دي\s*ار|سدر|ملف\s*(?:لل)?(?:جهاز|توتال)|للتوتال|للجهاز/i;
const lzGet = () => (S.set.lz || {})[S.pid || '_'] || null;
const lzSet = z => { S.set.lz = S.set.lz || {}; const k = S.pid || '_'; if (S.set.lz[k] !== z) { if (z) S.set.lz[k] = z; else delete S.set.lz[k]; saveSet(); } };
// بيفتكر آخر فيلا اتكتبت؛ لو الشاشة واقفة على مبنى تاني بياخد الأقرب للشاشة
function zoneMem(z) {
  if (z) { if (S.D && zoneAnchors(z).length) lzSet(z); return { zone: z, mem: false }; }
  const lz = lzGet(); if (!lz || !S.D || !zoneAnchors(lz).length) return { zone: null, mem: false };
  const X = buildAxes(); if (!X || !X.grids.size) return { zone: null, mem: false };
  const RR = pickGrid([], lz); if (RR.err) return { zone: null, mem: false };
  const c = { x: S.view.cx, y: S.view.cy };
  if (gridDist(RR.G, c) > 0) for (const [g, G] of X.grids) if (g !== RR.g && gridDist(G, c) === 0) return { zone: null, mem: false };
  return { zone: lz, mem: true };
}
const zTxt = (z, mem) => z ? ` (${z}${mem === 'scr' ? ' • الفيلا اللي على الشاشة' : mem ? ' • آخر فيلا' : ''})` : '';
// المحاور الفريدة في مبنى، كل اسم بأقرب محور للمرجع
function gridFams(g, ref) {
  const X = buildAxes(), as = X.list.filter(a => a.g === g);
  const L = as.filter(a => !isNumL(a.lbl)), Nn = as.filter(a => isNumL(a.lbl));
  const dd = a => { const dx = a.B.x - a.A.x, dy = a.B.y - a.A.y, t = Math.max(0, Math.min(1, ((ref.x - a.A.x) * dx + (ref.y - a.A.y) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(a.A.x + t * dx - ref.x, a.A.y + t * dy - ref.y); };
  // بذرة: أقرب تقاطع لرقم الفيلا، وبعدين كل محور لازم يقطع محاور البذرة (عشان الفلل اللي في صف واحد)
  let seed = null; for (const a of L) for (const b of Nn) { const p = axisX(a, b); if (!p) continue; const d = Math.hypot(p.x - ref.x, p.y - ref.y); if (!seed || d < seed.d) seed = { a, b, d }; }
  const pick = (arr, cross) => {
    const by = new Map(); for (const a of arr) { let l = by.get(a.lbl); if (!l) by.set(a.lbl, l = []); l.push(a); }
    const out = [];
    for (const [lbl, list] of by) {
      let c = seed ? list.filter(a => cross.some(o => axisX(a, o))) : [];
      if (!c.length) c = list.slice();
      c.sort((u, w) => dd(u) - dd(w)); out.push({ lbl, a: c[0], hit: seed ? cross.some(o => axisX(c[0], o)) : true });
    }
    return out.sort((u, w) => lblCmp(u.lbl, w.lbl));
  };
  let lets = pick(L, seed ? [seed.b] : []), nums = pick(Nn, seed ? [seed.a] : []);
  // محاور قصيرة مش بتقطع البذرة: تتقبل لو بتقطع محور من اللي اتختاروا
  const ok = (f, other) => f.hit || other.filter(o => o.hit && axisX(f.a, o.a)).length >= 2;
  const l2 = lets.filter(f => ok(f, nums)), n2 = nums.filter(f => ok(f, lets));
  if (l2.length) lets = l2; if (n2.length) nums = n2;
  return { lets, nums };
}
// كل تقاطعات المبنى (تقاطع واحد لكل زوج أسماء: الأقرب لرقم الفيلا)
function gridIsects(RR, zone, keepZone) {
  const best = new Map(), F = gridFams(RR.g, RR.a);
  for (const { a } of F.lets) for (const { a: b } of F.nums) {
    const p = axisX(a, b); if (!p) continue; const k = a.lbl + '-' + b.lbl;
    best.set(k, { x: p.x, y: p.y, la: a.lbl, lb: b.lbl, id: k + (zone && keepZone ? '@' + zone : '') });
  }
  return [...best.values()].sort((p, q) => lblCmp(p.la, q.la) || lblCmp(p.lb, q.lb));
}
// تقاطع خطين (قطع مستقيمة) مع سماحية امتداد بالمتر لكل واحد
function axSegX(P, Q, R, T, tolPQ, tolRT) {
  const ux = Q.x - P.x, uy = Q.y - P.y, vx = T.x - R.x, vy = T.y - R.y, L1 = Math.hypot(ux, uy), L2 = Math.hypot(vx, vy);
  const den = ux * vy - uy * vx; if (!L1 || !L2 || Math.abs(den) / (L1 * L2) < 0.3) return null;
  const t = ((R.x - P.x) * vy - (R.y - P.y) * vx) / den, u = ((R.x - P.x) * uy - (R.y - P.y) * ux) / den;
  if (t * L1 < -tolPQ || t * L1 > L1 + tolPQ || u * L2 < -tolRT || u * L2 > L2 + tolRT) return null;
  return { x: P.x + t * ux, y: P.y + t * uy };
}
// اسم المحور بعد الأوفست: A+1 يعني متر ناحية B (اللي بعده)، A-1 ناحية اللي قبله
function offName(m, g) {
  const X = buildAxes(), a = m.a, s = m.sg[m.i % m.sg.length], l = m.e.lbl;
  const fam = [...new Set(X.list.filter(z => z.g === g && isNumL(z.lbl) === isNumL(l)).map(z => z.lbl))].sort(lblCmp);
  const i = fam.indexOf(l), m0 = axMid(a); let plus = s > 0;
  if (fam[i + 1]) { const t = nearestAx(fam[i + 1], g, m0.x, m0.y), q = axMid(t); plus = Math.sign(axSd(a, q.x, q.y)) === s; }
  else if (fam[i - 1]) { const t = nearestAx(fam[i - 1], g, m0.x, m0.y), q = axMid(t); plus = Math.sign(axSd(a, q.x, q.y)) !== s; }
  return l + (plus ? '+' : '-') + fmtN(m.e.off.v);
}
// نقط تقاطع خطوط الأوفست مع باقي المحاور (ومع بعضها)
function offIsects(made, RR, zone) {
  const X = buildAxes(), g = RR.g;
  const offL = made.map(m => ({ lbl: m.e.lbl, num: isNumL(m.e.lbl), P: m.o.v[0], Q: m.o.v[1], v: m.e.off.v, nm: offName(m, g) }));
  const FF = gridFams(g, RR.a), inst = new Map(FF.lets.concat(FF.nums).map(f => [f.lbl, f.a]));
  for (const o of offL) if (!inst.has(o.lbl)) inst.set(o.lbl, made.find(m => m.e.lbl === o.lbl).a);
  const labs = [...inst.keys()];
  const out = [], seen = new Set();
  for (const o of offL) {
    for (const l of labs) {
      if (isNumL(l) === o.num) continue;
      const oo = offL.filter(z => z.lbl === l);
      const ia = inst.get(l), cr = oo.length ? oo : [{ nm: l, P: ia.A, Q: ia.B, v: 0, lbl: l }];
      for (const c of cr) {
        const p = axSegX(o.P, o.Q, c.P, c.Q, c.v + 0.6, o.v + 0.6); if (!p) continue;
        const [n1, n2] = o.num ? [c.nm, o.nm] : [o.nm, c.nm], key = n1 + '/' + n2;
        if (seen.has(key) || out.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 0.001)) continue; seen.add(key);
        const sn = dotsNear(p.x, p.y, 0.08).sort((u, w) => Math.hypot(u.x - p.x, u.y - p.y) - Math.hypot(w.x - p.x, w.y - p.y))[0];
        out.push({ x: p.x, y: p.y, id: key + (zone ? '@' + zone : ''), la: n1, lb: n2, snap: sn || null });
      }
    }
  }
  const base = s => s.replace(/[+-][\d.]+$/, '');
  out.sort((p, q) => lblCmp(base(p.la), base(q.la)) || lblCmp(base(p.lb), base(q.lb)));
  // اسم بسيط: حرف+رقم (G1, G2…) — لو اتكرر نفس التقاطع (أكتر من أوفست) بنزود _2 _3
  const cnt = new Map();
  for (const p of out) { const k = base(p.la) + '-' + base(p.lb), n = (cnt.get(k) || 0) + 1; cnt.set(k, n); p.note = `${p.la} × ${p.lb}`; p.id = k + '-OF' + (n > 1 ? '_' + n : ''); }
  return out;
}
function addPtsList(list, code, src) {
  snapshot(); let n = 0;
  for (const p of list) {
    const ex = S.ptMap.get(p.id);
    if (ex && Math.hypot(ex.e - p.x, ex.n - p.y) < 0.001) { p.id = ex.id; continue; }
    let id = p.id; if (ex) { let k = 2; while (S.ptMap.has(id + '_' + k)) k++; id = id + '_' + k; }
    const q = { id, e: p.x, n: p.y, z: 0, code, src }; if (p.note) q.note = p.note; S.points.push(q); S.ptMap.set(String(id), q); p.id = id; n++;
  }
  reindex(); changed(); return n;
}
const ptsCSV = list => 'ID,E,N\n' + list.map(p => `${p.id},${p.x.toFixed(4)},${p.y.toFixed(4)}`).join('\n') + '\n';
function stakeList(list, i = 0) { if (!list.length) return; const p = list[i]; hideResult(); gpsGuide({ x: p.x, y: p.y, id: p.id, list, li: i }); }
// جدول نقط: عرض + إضافة + توقيع بالترتيب + CSV
function showPtsTable(title, list, extraRows = [], opts = {}) {
  S.flash = list.slice(0, 400).map(p => ({ x: p.x, y: p.y })); if (S.flash.length === 2) S.flash.push(S.flash[0]);
  const xs = list.map(p => p.x), ys = list.map(p => p.y);
  if (list.length) zoomToXY((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 4) * 1.25);
  clearTimeout(S._flt); S._flt = setTimeout(() => { S.flash = null; redrawOv(); }, 25000);
  const MAX = 60;
  const rows = [...extraRows, ['عدد النقط', String(list.length)], ...list.slice(0, MAX).map((p, i) => [`${i + 1}. ⁦${U.esc(p.id)}⁩${p.snap ? ' ✓' : ''}`, `${fmt(p.x)}  ${fmt(p.y)}`])];
  if (list.length > MAX) rows.push(['…', `و ${list.length - MAX} كمان (في الـ CSV)`]);
  const btns = [];
  if (!opts.added) btns.push({ t: '➕ ضيفهم نقط', pri: true, fn: () => { const n = addPtsList(list, opts.code || 'AXIS', opts.src || 'محاور'); opts.added = true; toast(n ? `اتضاف ${n} نقطة` : 'النقط موجودة أصلاً'); showPtsTable(title, list, extraRows, opts); } });
  btns.push({ t: '🎯 توقيع بالترتيب', pri: !!opts.added, fn: () => stakeList(list, 0) });
  const sdr = () => exportData(baseName() + '_' + (opts.file || 'points') + '.sdr', PT.toSDR(list.map(p => ({ id: String(p.id).replace(/@.*$/, '').replace(/[^\x21-\x7e]/g, '').slice(0, 16), n: p.y, e: p.x, z: 0, code: opts.code || 'AXIS' }))), 'text/plain');
  btns.push({ t: '📡 SDR', fn: sdr });
  btns.push({ t: '📄 CSV', fn: () => exportData(baseName() + '_' + (opts.file || 'points') + '.csv', ptsCSV(list), 'text/csv') });
  if (opts.undo) btns.push({ t: '↶ تراجع', fn: () => { undo(); if (opts.added && opts.undoPts) undo(); S.flash = null; hideResult(); } });
  showResult(title, rows, btns);
  if (list.length) { const rh = $('#result').offsetHeight + 16; const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 4) * 1.25; S.view.s = Math.min(S.view.s, Math.max(H - rh - 40, 120) / span); S.view.cy = (Math.min(...ys) + Math.max(...ys)) / 2 + rh / 2 / S.view.s; redraw(); }
  if (opts.sdr) { opts.sdr = false; setTimeout(sdr, 300); }
}
// ---------- مكان نقطة بالنسبة للمحاور ----------
function villaName(g, x, y) {
  const X = buildAxes(); if (!X._vc) X._vc = new Map();
  let C = X._vc.get(g);
  if (!C) {
    const G = X.grids.get(g), p = 3, lbl = new Set(X.bub.map(c => c.t)); const all = [];
    for (const t of S.D.texts) { if (lbl.has(t)) continue; if (t.x < G.bb[0] - p || t.x > G.bb[2] + p || t.y < G.bb[1] - p || t.y > G.bb[3] + p) continue; const s = t.s.trim(); if (!/^(?:\d{2,5}[A-Z]?|[A-Z]{1,3}[-\s]?\d{2,5}[A-Z]?)$/i.test(s)) continue; all.push({ t, sc: t.h * (/^\d{3,5}[A-Z]?$/i.test(s) ? 1.6 : 1) }); }
    const mx = Math.max(0, ...all.map(o => o.sc)); C = all.filter(o => o.sc >= mx * 0.75 && /^\d{3,5}[A-Z]?$/i.test(o.t.s.trim())); if (!C.length) C = all.filter(o => o.sc >= mx * 0.75); X._vc.set(g, C);
  }
  if (!C.length) return null;
  if (x == null) { const G = X.grids.get(g); x = (G.bb[0] + G.bb[2]) / 2; y = (G.bb[1] + G.bb[3]) / 2; }
  let b = null, bd = Infinity; for (const o of C) { const d = Math.hypot(o.t.x - x, o.t.y - y); if (d < bd) { bd = d; b = o; } }
  return b.t.s.trim();
}
function describePos(x, y, gHint) {
  const X = buildAxes(); if (!X || !X.grids.size) return null;
  let g = gHint, bd = 0;
  if (g == null) { bd = Infinity; for (const [k, G] of X.grids) { const d = gridDist(G, { x, y }); if (d < bd) { bd = d; g = k; } } }
  const near = num => { let b = null; for (const l of new Set(X.list.filter(a => a.g === g && isNumL(a.lbl) === num).map(a => a.lbl))) { const a = nearestAx(l, g, x, y); const d = axSd(a, x, y); if (!b || Math.abs(d) < Math.abs(b.d)) b = { l, a, d }; } return b; };
  const L = near(false), Nn = near(true); if (!L || !Nn) return null;
  const side = o => Math.abs(o.d) < 0.0005 ? 'عليه بالظبط' : sideName({ off: { v: 1 } }, o.a, Math.sign(o.d), g);
  const p = offX(L.a, 0, Nn.a, 0);
  return { g, far: bd, L, N: Nn, p, dist: p ? Math.hypot(p.x - x, p.y - y) : null, vn: villaName(g, x, y), sL: side(L), sN: side(Nn) };
}
function posRows(r) {
  if (!r) return [['المحاور', 'مفيش محاور في اللوحة']];
  const rows = [];
  rows.push(['المبنى', r.vn ? `⁦${r.vn}⁩` : '—']);
  if (r.far > 0.5) rows.push(['ملحوظة', `بره حدود المحاور بـ ${fmt(r.far)} م`]);
  if (r.p) rows.push(['أقرب تقاطع', `⁦${r.L.l}-${r.N.l}⁩ على بعد ${fmt(r.dist)} م`]);
  rows.push([`من محور ⁦${r.L.l}⁩`, `${fmt(Math.abs(r.L.d))} م ${Math.abs(r.L.d) < 0.0005 ? '' : r.sL}`]);
  rows.push([`من محور ⁦${r.N.l}⁩`, `${fmt(Math.abs(r.N.d))} م ${Math.abs(r.N.d) < 0.0005 ? '' : r.sN}`]);
  return rows;
}
// «أنا فين؟» و «راجع النقطة دي»
function fieldCheck(q, mode) {
  const nq = normCmd(q);
  let P = null, src = '';
  const nums = (nq.match(/\d+\.\d+|\d{4,}/g) || []).map(Number).filter(v => v >= 100);
  if (mode === 'check' && nums.length >= 2) { P = { x: nums[0], y: nums[1] }; if (S.D && S.D.ext && PT.guessSwap && PT.guessSwap([{ e: P.x, n: P.y }], S.D.ext)) P = { x: P.y, y: P.x }; src = 'الإحداثي اللي كتبته'; }
  else if (S.gps && S.gps.pos) { P = { x: S.gps.pos.e, y: S.gps.pos.n }; src = `موقعي (GPS ±${fmt(S.gps.fix.acc)} م)`; }
  else if (mode === 'check' && S.points.length) { const p = S.points[S.points.length - 1]; P = { x: p.e, y: p.n, id: p.id }; src = `آخر نقطة (⁦${U.esc(p.id)}⁩)`; }
  if (!P) { if (!S.gps) gpsStart(); toast(S.gps && S.gps.fix ? 'اختار نظام الإحداثيات الأول' : 'شغلت الـ GPS — اسأل تاني لما موقعك يظهر', 4500); return; }
  const r = describePos(P.x, P.y);
  const rows = [['المصدر', src], ['E', fmt(P.x)], ['N', fmt(P.y)], ...posRows(r)];
  const T = S.gps && S.gps.target && !S.gps.target.line && mode === 'check' && S.gps.pos ? S.gps.target : null;
  if (T && r) {
    const dx = T.x - P.x, dy = T.y - P.y, d = Math.hypot(dx, dy);
    rows.unshift(['الهدف', `⁦${U.esc(T.id || '')}⁩`], ['الفرق عن الهدف', `${fmt(d)} م${d <= 0.03 ? ' ✓ مظبوط' : ''}`]);
    for (const o of [r.L, r.N]) { const u = axU(o.a), m = dx * u.nx + dy * u.ny; if (Math.abs(m) >= 0.005) rows.push([`اتحرك (عمودي على ${o.l})`, `${fmt(Math.abs(m))} م ${sideName({ off: { v: 1 } }, o.a, Math.sign(m), r.g)}`]); }
  } else if (P.id == null) {
    const near = dotsNear(P.x, P.y, 1).sort((a, b) => Math.hypot(a.x - P.x, a.y - P.y) - Math.hypot(b.x - P.x, b.y - P.y))[0];
    if (near) rows.push(['أقرب نقطة مرسومة', `${near.id ? '⁦' + U.esc(near.id) + '⁩ ' : ''}على ${fmt(Math.hypot(near.x - P.x, near.y - P.y))} م`]);
  }
  S.flash = [P]; zoomToXY(P.x, P.y, 8);
  const btns = [{ t: 'تمام', pri: true, fn: hideResult }];
  if (r && r.p) btns.push({ t: `🎯 وديني لـ ${r.L.l}-${r.N.l}`, fn: () => { hideResult(); gpsGuide({ x: r.p.x, y: r.p.y, id: `${r.L.l}-${r.N.l}` }); } });
  if (mode !== 'check' || P.id == null) btns.push({ t: 'إضافة كنقطة', fn: () => { snapshot(); S.points.push({ id: nextId(), e: P.x, n: P.y, z: 0, code: 'CHK', src: 'مراجعة' }); reindex(); changed(); hideResult(); toast('اتضافت'); } });
  showResult(mode === 'check' ? '🔍 مراجعة النقطة' : '📍 أنا فين؟', rows, btns);
}
// ---------- نقطة برقمها ----------
function findPointNo(no, zone) {
  const D = S.D, key = String(no).replace(/\s/g, '').toUpperCase(), out = [];
  for (const p of S.points) if (String(p.id).toUpperCase() === key) out.push({ x: p.e, y: p.n, z: p.z, id: p.id, src: 'نقط المشروع', pt: p });
  if (D) {
    const X = buildAxes();
    const dp = new Set(); D.layers.forEach((l, i) => { if (/^defpoints$/i.test(l.name)) dp.add(i); });
    const cs = (X && X.circ || []).filter(c => c.r < 0.3);
    for (const t of D.texts) {
      if (t.s.trim().toUpperCase() !== key) continue;
      const r = Math.max(0.8, t.h * 5); let b = null, bd = r;
      for (const d of D.dots) { if (dp.has(d.L) || Math.abs(d.x - t.x) > r || Math.abs(d.y - t.y) > r) continue; const dd = Math.hypot(d.x - t.x, d.y - t.y); if (dd < bd) { bd = dd; b = d; } }
      for (const c of cs) { if (Math.abs(c.x - t.x) > r || Math.abs(c.y - t.y) > r) continue; const dd = Math.hypot(c.x - t.x, c.y - t.y); if (dd < bd) { bd = dd; b = c; } }
      if (b) out.push({ x: b.x, y: b.y, z: b.z, id: key, src: 'اللوحة (النقطة جنب الرقم)' });
      else out.push({ x: t.x, y: t.y, id: key, src: 'اللوحة (مكان الرقم — مفيش نقطة مرسومة جنبه)', txt: true });
    }
  }
  const uniq = out.filter((p, i) => out.findIndex(q => Math.hypot(q.x - p.x, q.y - p.y) < 0.002) === i);
  let ref = { x: S.view.cx, y: S.view.cy }, G = null;
  if (zone && D) { const RR = pickGrid([], zone); if (!RR.err) { G = RR.G; ref = RR.a; } }
  if (G) { const inG = uniq.filter(p => gridDist(G, p) < 8); if (inG.length) return { list: inG, inZone: true }; }
  uniq.sort((p, q) => Math.hypot(p.x - ref.x, p.y - ref.y) - Math.hypot(q.x - ref.x, q.y - ref.y));
  return { list: uniq, inZone: false, G };
}
function pointNoAsk(no, zone, mem) {
  const R = findPointNo(no, zone);
  if (!R.list.length) return toast(`مش لاقي نقطة رقم ${no}${zone ? ' في ' + zone : ''}`, 4500);
  let i = 0;
  const show = () => {
    const p = R.list[i % R.list.length]; S.flash = [p]; zoomToXY(p.x, p.y, 10);
    const rows = [['E (شرقي)', fmt(p.x)], ['N (شمالي)', fmt(p.y)]];
    if (p.z != null && isFinite(+p.z) && +p.z !== 0) rows.push(['Z', fmt(+p.z)]);
    rows.push(['من', p.src]);
    if (zone && !R.inZone) rows.push(['ملحوظة', `مش لاقيها جوه ${zone} — دي الأقرب`]);
    if (R.list.length > 1) rows.push(['ملحوظة', `فيه ${R.list.length} نقط بالرقم ده`]);
    if (S.D) rows.push(...posRows(describePos(p.x, p.y)));
    const id = String(p.id) + (zone && !p.pt ? '@' + zone : '');
    const btns = [{ t: '🎯 توقيع', pri: true, fn: () => { hideResult(); gpsGuide({ x: p.x, y: p.y, id }); } }];
    if (!p.pt) btns.push({ t: 'إضافة كنقطة', fn: () => { addPtsList([{ x: p.x, y: p.y, id }], 'DWGPT', 'من اللوحة'); hideResult(); toast('اتضافت'); } });
    if (R.list.length > 1) btns.push({ t: `⇄ التالية (${i % R.list.length + 1}/${R.list.length})`, fn: () => { i++; show(); } });
    showResult(`📍 نقطة ⁦${U.esc(no)}⁩${zTxt(zone, mem)}`, rows, btns);
  };
  show();
}
// ---------- جدول المسافات والأقطار (تربيع المبنى) ----------
function gridSquare(zone, mem) {
  const RR = pickGrid([], zone); if (RR.err) return axesErr(RR);
  const { lets, nums } = gridFams(RR.g, RR.a);
  if (!lets.length || !nums.length) return toast('المبنى ده مفيهوش محاور في الاتجاهين');
  const sp = fam => fam.slice(1).map((f, i) => { const a = fam[i].a, m = axMid(f.a); return { a: fam[i].lbl, b: f.lbl, d: Math.abs(axSd(a, m.x, m.y)) }; });
  const sl = sp(lets), sn = sp(nums);
  const L0 = lets[0], L1 = lets[lets.length - 1], N0 = nums[0], N1 = nums[nums.length - 1];
  const X = (l, n) => offX(l.a, 0, n.a, 0);
  const c00 = X(L0, N0), c01 = X(L0, N1), c10 = X(L1, N0), c11 = X(L1, N1);
  const d1 = U.dist2(c00, c11), d2 = U.dist2(c01, c10);
  const u = axU(L0.a), v = axU(N0.a), ang = Math.acos(Math.min(1, Math.abs(u.ux * v.ux + u.uy * v.uy))) * 180 / Math.PI;
  const rows = [];
  const cum = (arr, nm) => { let s = 0; for (const r of arr) { s += r.d; rows.push([`⁦${r.a} ← ${r.b}⁩`, `${fmt(r.d)}  (تراكمي ${fmt(s)})`]); } rows.push([`إجمالي ${nm}`, fmt(s) + ' م']); };
  rows.push(['<b>المسافات بين محاور الحروف</b>', '']); cum(sl, 'الحروف');
  rows.push(['<b>المسافات بين محاور الأرقام</b>', '']); cum(sn, 'الأرقام');
  rows.push(['<b>الأقطار (للتربيع)</b>', '']);
  rows.push([`قطر ⁦${L0.lbl}-${N0.lbl} ← ${L1.lbl}-${N1.lbl}⁩`, fmt(d1) + ' م']);
  rows.push([`قطر ⁦${L0.lbl}-${N1.lbl} ← ${L1.lbl}-${N0.lbl}⁩`, fmt(d2) + ' م']);
  rows.push(['الفرق بين القطرين', `${fmt(Math.abs(d1 - d2) * 100)} سم${Math.abs(d1 - d2) < 0.005 ? ' ✓ متربع' : ''}`]);
  { const df = Math.abs(d1 - d2), tl = S.set.tol || 0.05; rows.unshift(['<b>النتيجة</b>', df <= 0.005 ? '✅ مربعة (فرق القطرين ' + fmt(df * 1000) + ' مم)' : df <= tl ? '🟢 في التولرانس (فرق ' + fmt(df * 100) + ' سم)' : '🔴 مش مربعة (فرق القطرين ' + fmt(df * 100) + ' سم)']); }
  rows.push(['الزاوية بين المحورين', `${(90 - Math.abs(90 - ang)).toFixed(4)}°`]);
  rows.push([`ضلع ⁦${L0.lbl}⁩ / ⁦${L1.lbl}⁩`, `${fmt(U.dist2(c00, c01))} / ${fmt(U.dist2(c10, c11))}`]);
  rows.push([`ضلع ⁦${N0.lbl}⁩ / ⁦${N1.lbl}⁩`, `${fmt(U.dist2(c00, c10))} / ${fmt(U.dist2(c01, c11))}`]);
  S.flash = [c00, c11, c01, c10];
  { const xs = S.flash.map(p => p.x), ys = S.flash.map(p => p.y); zoomToXY((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.3); }
  const csv = () => { let s = 'من,إلى,المسافة\n'; for (const r of sl.concat(sn)) s += `${r.a},${r.b},${r.d.toFixed(4)}\n`; s += `قطر ${L0.lbl}-${N0.lbl},${L1.lbl}-${N1.lbl},${d1.toFixed(4)}\nقطر ${L0.lbl}-${N1.lbl},${L1.lbl}-${N0.lbl},${d2.toFixed(4)}\n`; return '﻿' + s; };
  showResult(`📐 مسافات وأقطار${zTxt(zone, mem)}`, rows, [
    { t: 'ارسم الأقطار', pri: true, fn: () => { snapshot(); S.objs.push({ t: 'dim', a: { ...c00 }, b: { ...c11 }, off: 0 }, { t: 'dim', a: { ...c01 }, b: { ...c10 }, off: 0 }); changed(); hideResult(); } },
    { t: 'ارسم المسافات', fn: () => { snapshot(); const o = 14 / S.view.s; for (let i = 1; i < lets.length; i++) S.objs.push({ t: 'dim', a: X(lets[i - 1], N0), b: X(lets[i], N0), off: o }); for (let i = 1; i < nums.length; i++) S.objs.push({ t: 'dim', a: X(L0, nums[i - 1]), b: X(L0, nums[i]), off: -o }); changed(); hideResult(); } },
    { t: '📄 CSV', fn: () => exportData(baseName() + '_spacing.csv', csv(), 'text/csv') }]);
}
// ---------- بحث في كتابات اللوحة ----------
const nTxt = s => normCmd(s).replace(/\s+/g, '').toLowerCase();
function textSearch(term, zone) {
  const D = S.D; if (!D) return toast('افتح لوحة الأول');
  const k = nTxt(term); if (!k) return toast('اكتب الكلمة اللي بتدور عليها');
  let G = null, ref = { x: S.view.cx, y: S.view.cy };
  if (zone) { const RR = pickGrid([], zone); if (!RR.err) { G = RR.G; ref = RR.a; } }
  let list = D.texts.filter(t => t.s && nTxt(t.s).includes(k));
  if (G) list = list.filter(t => gridDist(G, t) < 5);
  if (!list.length) return toast(`مفيش «${term}» مكتوبة${zone ? ' في ' + zone : ''} في اللوحة`, 4500);
  const exact = t => nTxt(t.s) === k ? 0 : 1;
  list.sort((a, b) => exact(a) - exact(b) || Math.hypot(a.x - ref.x, a.y - ref.y) - Math.hypot(b.x - ref.x, b.y - ref.y));
  let i = 0;
  const show = () => {
    const t = list[i]; S.flash = [{ x: t.x, y: t.y }]; zoomToXY(t.x, t.y, Math.max(t.h * 30, 6));
    const r = describePos(t.x, t.y);
    const rows = [['النص', U.esc(t.s.length > 60 ? t.s.slice(0, 60) + '…' : t.s)], ['الطبقة', U.esc(D.layers[t.L] ? D.layers[t.L].name : '')], ['E', fmt(t.x)], ['N', fmt(t.y)], ['النتيجة', `${i + 1} من ${list.length}`]];
    if (r && r.far < 2) rows.push(['المبنى', r.vn ? `⁦${r.vn}⁩` : '—']);
    const btns = [];
    if (list.length > 1) btns.push({ t: 'التالية ⏭', pri: true, fn: () => { i = (i + 1) % list.length; show(); } }, { t: '⏮ السابقة', fn: () => { i = (i - 1 + list.length) % list.length; show(); } });
    btns.push({ t: '🎯 توقيع', fn: () => { hideResult(); gpsGuide({ x: t.x, y: t.y, id: t.s.slice(0, 20) }); } });
    showResult(`🔎 «${U.esc(term)}»${zone ? ' في ' + zone : ''}`, rows, btns);
  };
  show();
}
// ---------- الموجّه: الأوامر الجديدة قبل المحاور العادية ----------
function askSearch(q) {
  const nq = normCmd(q);
  // بحث نص
  const sm = nq.match(/(?:^|\s)(?:دور|دورلي|ابحث|ابحثلي|بحث|لاقيلي|فين مكتوب|فين كلمه|هاتلي كلمه|find|search)\s+(?:لي\s+)?(?:علي|عن)?\s*(?:كلمه|نص|الكلمه|كتابه)?\s*(.+)$/i);
  if (sm && !/^\s*(?:نقطه|النقطه)\s*\d/.test(sm[1])) {
    let term = q.replace(/^[\s\S]*?(?:دور|دورلي|ابحث|ابحثلي|بحث|لاقيلي|فين مكتوب|فين كلمة|فين كلمه|هاتلي كلمة|هاتلي كلمه|find|search)\s+(?:لي\s+)?(?:على|علي|عن)?\s*(?:كلمة|كلمه|نص|الكلمة|الكلمه|كتابة|كتابه)?\s*/i, '').trim();
    let zone = null; const zm = term.match(/\s+(?:في|ف|فى)\s+(?:فيلا|فيلة|فيله|مبنى|مبني|عمارة|عماره|بلوك)?\s*([A-Za-z]{0,2}\d{2,5}[A-Za-z]?)\s*$/i);
    if (zm) { zone = zm[1].toUpperCase(); term = term.slice(0, zm.index).trim(); }
    term = term.replace(/^["«']|["»']$/g, '').trim();
    textSearch(term, zone); return true;
  }
  return false;
}
// ================= أوامر موسّعة 4: أبعاد المحاور / نقط كل المحاور (متأفست أو لا) =================
function dimAxes(zm, useOff) {
  if (useOff && !zm.zone) { const last = [...S.objs].reverse().find(o => o.ofs && o.ofs.z); if (last) zm = { zone: String(last.ofs.z), mem: true }; }
  const RR = pickGrid([], zm.zone); if (RR.err) { axesErr(RR); return true; }
  const F = gridFams(RR.g, RR.a); if (!F.lets.length || !F.nums.length) { toast('مفيش محاور كفاية في المبنى ده'); return true; }
  const zid = zm.zone || villaName(RR.g, RR.a.x, RR.a.y);
  // لو «المتأفسة»: نستخدم خطوط الأوفست المتسجلة بدل المحاور الأصلية (اللي ملهاش أوفست بتفضل أصلية)
  const offL = useOff ? S.objs.filter(o => o.t === 'line' && o.ofs && (!zm.zone || String(o.ofs.z) === String(zm.zone) || String(o.ofs.z) === String(zid))) : [];
  if (useOff && !offL.length) { toast('مفيش أوفست متسجل — اعمل أوفست الأول'); return true; }
  const segOf = f => { const o = offL.find(q => q.ofs.lbl === f.lbl); return o ? { P: o.v[0], Q: o.v[1] } : { P: f.a.A, Q: f.a.B }; };
  const axisXo = (fa, fb) => { if (!useOff) return axisX(fa.a, fb.a); const u = segOf(fa), w = segOf(fb); return axSegX(u.P, u.Q, w.P, w.Q, 3, 3); };
  const allP = []; for (const a of F.lets) for (const b of F.nums) { const p = axisXo(a, b); if (p) allP.push(p); }
  if (!allP.length) { toast('المحاور مش بتتقاطع'); return true; }
  const C = { x: allP.reduce((t, p) => t + p.x, 0) / allP.length, y: allP.reduce((t, p) => t + p.y, 0) / allP.length };
  snapshot(); const rows = []; let n = 0;
  const pushDim = (P, Q, mag) => {
    const vx = Q.x - P.x, vy = Q.y - P.y, L = Math.hypot(vx, vy); if (L < 1e-6) return;
    const nx = -vy / L, ny = vx / L, mx = (P.x + Q.x) / 2 - C.x, my = (P.y + Q.y) / 2 - C.y, sg = (mx * nx + my * ny) >= 0 ? 1 : -1;
    S.objs.push({ t: 'dim', dax: 1, dof: useOff ? 1 : 0, a: { x: P.x, y: P.y }, b: { x: Q.x, y: Q.y }, off: sg * mag }); n++;
  };
  const run = (fam, ref, ttl) => {
    const P = fam.map(f => ({ l: f.lbl + (useOff && offL.some(q => q.ofs.lbl === f.lbl) ? '′' : ''), p: axisXo(f, ref) })).filter(o => o.p); if (P.length < 2) return;
    const d = (u, v) => Math.hypot(v.x - u.x, v.y - u.y), parts = [];
    for (let i = 0; i < P.length - 1; i++) { pushDim(P[i].p, P[i + 1].p, 1.5); parts.push(`${P[i].l}←${P[i + 1].l}: ${d(P[i].p, P[i + 1].p).toFixed(2)}`); }
    if (P.length > 2) { pushDim(P[0].p, P[P.length - 1].p, 3.2); parts.push(`الإجمالي: ${d(P[0].p, P[P.length - 1].p).toFixed(2)}`); }
    rows.push([ttl, '⁦' + parts.join('  •  ') + '⁩']);
  };
  run(F.lets, F.nums[0], 'بين الحروف (م)'); run(F.nums, F.lets[0], 'بين الأرقام (م)');
  if (!n) { toast('معرفتش أرسم الأبعاد'); return true; }
  S.show.dims = true; changed();
  { const xs = allP.map(p => p.x), ys = allP.map(p => p.y); zoomToXY(C.x, C.y, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.9 + 10); }
  showResult(`📏 أبعاد ${useOff ? 'المحاور المتأفستة' : 'المحاور'}${zTxt(zid, zm.zone ? zm.mem : 'scr')}`, [['اتعمل', `${n} بُعد على اللوحة`], ...rows], [{ t: 'تمام', pri: true, fn: hideResult }, { t: '↩ تراجع', fn: () => { undo(); hideResult(); } }]);
  return true;
}
// ===== أوامر مساحة إضافية =====
function askMore(q) {
  const nq = normCmd(q);
  const nl = l => String(l).replace(/^0+(?=\d)/, '').toUpperCase();
  const c0 = parseCmd(q.replace(/(?:ال|ل|لل|ب)?(?:نقطه|نقطة|نقط|نقاط)\s*(?:رقم)?\s*[A-Za-z]{0,3}\s?\d{1,6}/gi, ' ')), zm = zoneMem(c0.zone);
  const famFor = () => { const RR = pickGrid([], zm.zone); if (RR.err) { axesErr(RR); return null; } const F = gridFams(RR.g, RR.a); if (!F.lets.length || !F.nums.length) { say('مفيش محاور كفاية'); return null; } return { RR, F, zid: zm.zone || villaName(RR.g, RR.a.x, RR.a.y) }; };
  const findAx = (F, l) => F.lets.concat(F.nums).find(f => nl(f.lbl) === nl(l));
  let m;
  // عدد النقط
  if (/(?:كام|عدد)\s*(?:ال)?(?:نقطه|نقط|نقاط)\s*(?:في|ف|على|ع)?\s*(?:ال)?(?:مشروع|لوحه|شاشه)?\s*$/.test(nq) && !/\d/.test(nq)) {
    const by = {}; for (const p of S.points) by[p.code || '—'] = (by[p.code || '—'] || 0) + 1;
    showResult('🔢 النقط في المشروع', [['الإجمالي', String(S.points.length)], ...Object.entries(by).map(([k, v]) => [k, String(v)])], [{ t: 'تمام', pri: true, fn: hideResult }]); return true;
  }
  // أبعاد الفيلا: طول × عرض × محيط
  if (/(?:ابعاد|مقاسات|مقاس|طول وعرض|محيط|طول و عرض)\s*(?:ال)?(?:فيلا|مبني|مبنى|بيت)/.test(nq) || /(?:ال)?(?:فيلا|مبني|مبنى)\s*(?:طولها|عرضها|محيطها)/.test(nq)) {
    const f = famFor(); if (!f) return true; const { F, zid } = f, d = (u, v) => Math.hypot(v.x - u.x, v.y - u.y);
    const L0 = axisX(F.lets[0].a, F.nums[0].a), L1 = axisX(F.lets[F.lets.length - 1].a, F.nums[0].a), N1 = axisX(F.lets[0].a, F.nums[F.nums.length - 1].a);
    if (!L0 || !L1 || !N1) { say('معرفتش أحسب الأبعاد'); return true; }
    const w = d(L0, L1), h = d(L0, N1);
    showResult(`📐 أبعاد الفيلا${zTxt(zid, zm.zone ? zm.mem : 'scr')}`, [[`⁦${F.lets[0].lbl}←${F.lets[F.lets.length - 1].lbl}⁩`, fmt(w) + ' م'], [`⁦${F.nums[0].lbl}←${F.nums[F.nums.length - 1].lbl}⁩`, fmt(h) + ' م'], ['المحيط (بين المحاور)', fmt(2 * (w + h)) + ' م'], ['المساحة (بين المحاور)', fmt(w * h) + ' م²']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true;
  }
  // طول محور
  m = nq.match(/(?:كام\s*)?(?:طول|طوله)\s*(?:ال)?(?:محور|اكس)\s*([A-Za-z]|\d{1,3})(?:\s|$)/);
  if (m) { const f = famFor(); if (!f) return true; const ax = findAx(f.F, m[1]); if (!ax) { say(`مفيش محور ${m[1]} في المبنى ده`); return true; } showResult(`📏 طول محور ${ax.lbl}${zTxt(f.zid, zm.zone ? zm.mem : 'scr')}`, [['الطول', fmt(Math.hypot(ax.a.B.x - ax.a.A.x, ax.a.B.y - ax.a.A.y)) + ' م']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
  // المسافة بين تقاطعين
  const I = [...nq.matchAll(/(?:^|\s)([A-Za-z])\s*(?:مع|-|\/)\s*(\d{1,3})(?=\s|$)/g)];
  if (I.length >= 2 && /(?:مسافه|بعد|كام|قيس)/.test(nq) && /بين|من/.test(nq)) {
    const f = famFor(); if (!f) return true; const P = I.slice(0, 2).map(x => { const a = findAx(f.F, x[1]), b = findAx(f.F, x[2]); return a && b ? axisX(a.a, b.a) : null; });
    if (!P[0] || !P[1]) { say('معرفتش ألاقي التقاطعين'); return true; }
    const dx = P[1].x - P[0].x, dy = P[1].y - P[0].y;
    showResult(`↔ ${I[0][1].toUpperCase()}-${I[0][2]} ← ${I[1][1].toUpperCase()}-${I[1][2]}${zTxt(f.zid, zm.zone ? zm.mem : 'scr')}`, [['المسافة', fmt(Math.hypot(dx, dy)) + ' م'], ['ΔE', fmt(dx)], ['ΔN', fmt(dy)]], [{ t: 'تمام', pri: true, fn: hideResult }]); return true;
  }
  // منتصف نقطتين / نقط كل X متر بين نقطتين
  const N2 = nq.match(/بين\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z]{0,3}\d{1,6})\s*و\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z]{0,3}\d{1,6})/);
  if (N2 && /(?:نص|منتصف|نصف)/.test(nq)) {
    const A = findPointNo(N2[1], zm.zone).list[0], B = findPointNo(N2[2], zm.zone).list[0]; if (!A || !B) { say(`مش لاقي نقطة ${!A ? N2[1] : N2[2]}`); return true; }
    const p = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, id: `M${N2[1]}-${N2[2]}` }; addPtsList([p], 'MID', 'منتصف'); zoomToXY(p.x, p.y, Math.max(Math.hypot(B.x - A.x, B.y - A.y) * 1.5, 6));
    showResult('📍 منتصف نقطتين', [['النقطة', p.id], ['E', fmt(p.x)], ['N', fmt(p.y)]], [{ t: 'تمام', pri: true, fn: hideResult }]); return true;
  }
  const K = nq.match(/(?:كل|بعد)\s*(\d+(?:\.\d+)?)\s*(?:م|متر|سم)?\s*بين\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z]{0,3}\d{1,6})\s*و\s*(?:ال)?(?:نقطه|نقطة)?\s*([A-Za-z]{0,3}\d{1,6})/);
  if (K && /(?:نقط|نقاط|وقع|توقيع)/.test(nq)) {
    let step = parseFloat(K[1]); if (/سم/.test(nq.slice(nq.indexOf(K[1])))) step /= 100;
    const A = findPointNo(K[2], zm.zone).list[0], B = findPointNo(K[3], zm.zone).list[0]; if (!A || !B) { say(`مش لاقي نقطة ${!A ? K[2] : K[3]}`); return true; }
    const D = Math.hypot(B.x - A.x, B.y - A.y); if (!(step > 0) || D < step * 0.999) { say('المسافة أقصر من الخطوة'); return true; }
    const list = []; for (let k = 1; k * step < D - 0.005; k++) list.push({ x: A.x + (B.x - A.x) * k * step / D, y: A.y + (B.y - A.y) * k * step / D, id: `${K[2]}-${K[3]}/${k}` });
    addPtsList(list, 'DIV', `كل ${step} م`); showPtsTable(`📍 نقط كل ${step} م بين ${K[2]} و ${K[3]}`, list, [['المسافة الكلية', fmt(D) + ' م']], { code: 'DIV', src: 'تقسيم', file: 'div', added: true }); return true;
  }
  return false;
}
function askExtras4(q) {
  if (askMore(q)) return true;
  const nq = normCmd(q);
  const qNoPt = q.replace(/(?:ال|ل|لل|ب)?(?:نقطه|نقطة|نقط|نقاط|بوينت|point)\s*(?:رقم|نمرة)?\s*[A-Za-z]{0,3}\s?[-_]?\s?\d{1,6}[A-Za-z]?/gi, ' ');
  const c0 = parseCmd(qNoPt), zm = zoneMem(c0.zone);
  const AXW = /(?:محاور|محور|اكسات|اكس|تقاطعات)/;
  const isOffW = /فس[تي]|مزاح|ازاح|offset|زحزح/i.test(nq);
  const POINTW = /(?:نقط|نقاط|بوينت|توقيع|point)/i;
  // نقط على الأوفست «اللي موجود بالفعل» (من غير ما يعمل أوفست جديد): «طلع نقط للاكسات المتأفستة»
  const EXISTW = /(?:متافست|مافست|متزحزح|مزاحه|مزاحة|اللي\s*(?:اتافست|اتعمل|عملناه|عملته|اتزاح|اتزحزح)|(?:الافست|الاوفست)\s*(?:اللي|الموجود|الحالي|ده|دا|الجديد|الي)|(?:الخطوط|المحاور)\s*(?:الجديده|الجديدة))/;
  if (POINTW.test(nq) && EXISTW.test(nq) && !/(?:^|\s)افست\s/.test(nq)) {
    const L = S.objs.filter(o => o.t === 'line' && o.ofs);
    if (!L.length) { showResult('📍 نقط الأوفست', [['مفيش أوفست متسجل', 'اعمل أوفست الأول، مثلاً: «افست كل الاكسات متر لداخل الفيلا»'], ['ملحوظة', 'الأوفست القديم (قبل التحديث ده) مش متسجل']], [{ t: 'تمام', pri: true, fn: hideResult }]); return true; }
    const zs = [...new Set(L.map(o => o.ofs.z || ''))];
    let z = zm.zone && zs.includes(zm.zone) ? zm.zone : null;
    if (!z && c0.zone && !zs.includes(c0.zone)) { toast(`مفيش أوفست متعمل في ${c0.zone}`); return true; }
    if (!z) { const cen = zz => { const v = L.filter(o => (o.ofs.z || '') === zz).flatMap(o => o.v); return { x: v.reduce((t, p) => t + p.x, 0) / v.length, y: v.reduce((t, p) => t + p.y, 0) / v.length }; }; z = zs.sort((u, w) => { const a = cen(u), b = cen(w); return Math.hypot(a.x - S.view.cx, a.y - S.view.cy) - Math.hypot(b.x - S.view.cx, b.y - S.view.cy); })[0]; }
    const mine = L.filter(o => (o.ofs.z || '') === z);
    const RR = pickGrid([mine[0].ofs.lbl], z || null); if (RR.err) { axesErr(RR); return true; }
    const FF = gridFams(RR.g, RR.a), fam = new Map(FF.lets.concat(FF.nums).map(f => [f.lbl, f.a])), made = [];
    for (const o of mine) {
      const a = fam.get(o.ofs.lbl); if (!a) continue; const u = axU(a);
      const sgn = ((o.v[0].x - a.A.x) * u.nx + (o.v[0].y - a.A.y) * u.ny) >= 0 ? 1 : -1;
      made.push({ e: { lbl: o.ofs.lbl, off: { v: o.ofs.v } }, a, o, sg: [sgn], i: 0 });
    }
    if (!made.length) { toast('معرفتش أربط الأوفست بالمحاور'); return true; }
    const list = offIsects(made, RR, z); if (!list.length) { toast('مفيش تقاطعات للأوفست'); return true; }
    const opts = { code: 'AXOFF', src: 'أوفست محاور', file: 'offset' + (z ? '_' + z : '') };
    if (!/(?:^|\s)(?:جدول|كشف)\s+(?:بس|فقط)/.test(nq)) { addPtsList(list, opts.code, opts.src); opts.added = true; }
    showPtsTable(`📍 نقط الأوفست الموجود${zTxt(z, zm.zone ? zm.mem : 'scr')}`, list, [['خطوط الأوفست', String(made.length)]], opts);
    return true;
  }
  // أبعاد/مقاسات كل المحاور وترسمها
  if (/(?:مقاس|مقاسات|ابعاد|ديمنشن|dimension|dims?|قياسات)/i.test(nq) && AXW.test(nq) && !/(?:^|\s)(?:اخفي|شيل|اظهر|اقفل|اطفي)\s/.test(nq) && (!isOffW || EXISTW.test(nq)) && !/مسافه\s+(?:بين|من)\s+[A-Z0-9]/.test(nq) && !/[A-Z]\s*(?:مع|-)\s*\d.*[A-Z]\s*(?:مع|-)\s*\d/.test(nq)) return dimAxes(zm, EXISTW.test(nq));
  // نقط على كل تقاطعات الفيلا (من غير أوفست): «نقط لكل محاور الفيلا / للمحاور الرئيسية / الاصلية / مش المتأفستة»
  const MAINW = /(?:الرئيسي[هة]?|الاصلي[هة]?|الاساسي[هة]?|الامتافست[هة]?|مش\s*متافست[هة]?|غير\s*متافست[هة]?|من غير افست|بدون افست|قبل الافست)/;
  if (POINTW.test(nq) && AXW.test(nq) && (!isOffW || MAINW.test(nq)) && !/(?:^|\s)[A-Z](?:\s|$)|[A-Z]\s*(?:مع|-)\s*\d/.test(nq) && !/(?:^|\s)(?:اخفي|شيل|اظهر|اقفل|فلتر|خلي|سيب)\s/.test(nq)) {
    const RR = pickGrid([], zm.zone); if (RR.err) { axesErr(RR); return true; }
    const zid = zm.zone || villaName(RR.g, RR.a.x, RR.a.y), list = gridIsects(RR, zid);
    if (!list.length) { toast('مفيش تقاطعات في المبنى ده'); return true; }
    const opts = { code: 'AXIS', src: 'تقاطعات محاور', file: 'stake' + (zid ? '_' + zid : ''), sdr: WANT_SDR.test(nq) };
    if (!/(?:^|\s)(?:جدول|كشف)\s+(?:بس|فقط)|بدون\s+نقط/.test(nq)) { addPtsList(list, opts.code, opts.src); opts.added = true; }
    showPtsTable(`🧾 نقط كل المحاور${zTxt(zid, zm.zone ? zm.mem : 'scr')}`, list, [], opts);
    return true;
  }
  return false;
}
function askExtras(q) {
  const nq = normCmd(q);
  if (askExtras4(q)) return true;
  if (askExtras3(q)) return true;
  if (askExtras2(q)) return true;
  // متابعة على آخر أوفست: «خليها 40 سم» / «اقلبها» / «بره»
  if (S.lastOff && S.lastOff.singles.length && !/(?:مع|فيلا|في\s*\d)/.test(nq) && /(?:^|\s)(?:خليها|خليه|خلي|بقيها|بقي|اجعلها|غيرها|غير)\s|(?:^|\s)(?:اقلبها|اعكسها|اعكس|اقلب|الناحيه التانيه|الناحيه الثانيه|العكس)(?![ء-ي])|^\s*(?:لجوه|لبره|جوه|بره|لداخل|للخارج)\s*$/.test(nq)) {
    const c = parseCmd(q), D0 = c.toks.find(t => t.t === 'D'), R0 = c.toks.find(t => t.t === 'R' && (t.v === 'in' || t.v === 'out'));
    const flip = /اقلب|اعكس|التانيه|الثانيه|العكس/.test(nq);
    if (D0 || R0 || flip) {
      const L = JSON.parse(JSON.stringify(S.lastOff)); const sg = L.singles;
      for (const e of sg) if (e.off) {
        if (D0) { e.off.v = D0.v; e.off.dflt = false; }
        if (R0) e.off.dir = R0.v;
        if (flip) { if (e.off.dir === 'in') e.off.dir = 'out'; else if (e.off.dir === 'out') e.off.dir = 'in'; else e.off.flip = !e.off.flip; }
      }
      undo(); const c2 = { singles: sg, pts: [], zone: L.zone, zMem: L.zMem, raw: L.raw, batch: L.batch, _redo: true }; offsetAxes(c2); S.lastOff = L; S.lastOff.singles = sg; return true;
    }
  }
  // نقطة على محور بعد مسافة من محور تاني: «نقطة على محور A بعد 2.5 م من 1 ناحية 2»
  { const m = nq.match(/(?:نقطه|بوينت)\s*(?:علي|على|ع)\s*(?:محور|اكس)?\s*([A-Za-z]|\d+)\s*(?:بعد|علي بعد|تبعد)\s*(.+?)\s*(?:من|عن)\s*(?:محور|اكس)?\s*([A-Za-z]|\d+)\s*(?:(?:ناحيه|ناحية|ناحيت|ناحيه|ل|لحد)\s*(?:محور|اكس)?\s*([A-Za-z]|\d+))?(.*)$/);
    if (m) { const sd = m[4] ? ` ناحيه ${m[4]}` : ''; const q2 = `${m[3]} متأفست ${m[2]}${sd} مع ${m[1]} ${m[5] || ''}`; if (S.D) { runAsk(q2); return true; } } }
  if (/(?:انسي|انسى|امسح|الغي)\s*(?:ال)?(?:فيلا|فيله)/.test(nq)) { lzSet(null); toast('خلاص — هاخد الأقرب لنص الشاشة'); return true; }
  // أنا فين / راجع
  if (/(?:^|\s)(?:انا فين|احنا فين|انا واقف فين|مكاني|موقعي|where am i)/i.test(nq)) { fieldCheck(q, 'where'); return true; }
  if (/(?:^|\s)(?:راجع|راجعلي|اتاكد|تشيك|شيك|check)(?![ء-ي])/i.test(nq) && !/(?:^|\s)(?:نقطه|بوينت)\s*(?:رقم)?\s*[A-Za-z]{0,3}\s?\d/.test(nq)) { fieldCheck(q, 'check'); return true; }
  // نقطة برقمها
  const pm = nq.match(/(?:^|\s)(?:ال|ل|لل|ب)?(?:نقطه|نقطت|بوينت|point|pt)\s*(?:رقم|نمره|no\.?|#)?\s*([A-Za-z]{0,3}\s?[-_.]?\s?\d{1,6}[A-Za-z]?)(?![\d.])/i);
  if (pm) {
    const no = pm[1].replace(/\s/g, '');
    if (/^\d+$/.test(no) || findPointNo(no, null).list.length) {
      const rest = nq.replace(pm[0], ' ');
      const zm = zoneMem(parseCmd(rest).zone);
      pointNoAsk(no, zm.zone, zm.mem); return true;
    }
  }
  const zoneQ = () => zoneMem(parseCmd(q).zone);
  // مسافات وأقطار
  if (/اقطار|القطرين|قطرين|تربيع|ربع(?:لي)? (?:الفيلا|المبني)|جدول المسافات|مسافات المحاور|المسافات بين المحاور|البحور|بحور|spacing|diagonal/i.test(nq)) { const z = zoneQ(); gridSquare(z.zone, z.mem); return true; }
  const all = /(?:^|\s)(?:كل|جميع)\s*(?:ال)?(?:تقاطعات|تقاطع|محاور|اكسات|نقط|الفيلا|المبني)|(?:الفيلا|المبني)\s*كلها|كله(?![ء-ي])/.test(nq);
  const isOff = /فس[تي]|مزاح|ازاح|offset|زحزح|حرك/i.test(nq);
  // أوفست جماعي
  if (isOff && (/(?:^|\s)(?:كل|جميع)\s*(?:ال)?(?:محاور|اكسات|حروف|ارقام)|(?:المحاور|الاكسات|اكسات)\s*كلها/.test(nq) || (/(?:^|\s)(?:ال|لل)?(?:محاور|اكسات)(?![ء-ي])/.test(nq) && (() => { const c = parseCmd(q); return !c.pts.length && !c.singles.length; })()))) {
    const c = parseCmd(q), zm = zoneMem(c.zone); c.zone = zm.zone; c.zMem = zm.mem;
    const RR = pickGrid([], c.zone); if (RR.err) { axesErr(RR); return true; }
    const { lets, nums } = gridFams(RR.g, RR.a);
    const onlyL = /حروف/.test(nq) && !/ارقام/.test(nq), onlyN = /ارقام/.test(nq) && !/حروف/.test(nq);
    const D0 = c.toks.find(t => t.t === 'D'), dir = c.toks.find(t => t.t === 'R' && (t.v === 'in' || t.v === 'out'));
    const v = D0 ? D0.v : 1;
    c.singles = [...(onlyN ? [] : lets), ...(onlyL ? [] : nums)].map(f => ({ lbl: f.lbl, off: { v, sign: 0, dir: dir ? dir.v : 'out', dflt: !D0, kw: true } }));
    c.pts = []; c.raw = q; c.batch = true;
    offsetAxes(c); return true;
  }
  // جدول توقيع / نقط على كل التقاطعات
  if (!isOff && (all || (WANT_SDR.test(nq) && /تقاطع/.test(nq)) || /(?:جدول|كشف)\s*(?:ال)?(?:توقيع|تقاطعات|تقاطع|نقط|نقاط)|(?:وقع|وقعلي|توقيع)\s*(?:ال)?(?:فيلا|المبني|العماره)/.test(nq)) && /تقاطع|توقيع|وقع|نقط|نقاط|جدول|كشف|sdr/i.test(nq) && !/(?<![ء-ي])(?:خلي|سيب|شيل|اخفي|اظهر|ظهر|الا|ماعدا)(?![ء-ي])/.test(nq)) {
    const zm = zoneQ(); const RR = pickGrid([], zm.zone); if (RR.err) { axesErr(RR); return true; }
    const list = gridIsects(RR, zm.zone || villaName(RR.g, RR.a.x, RR.a.y));
    if (!list.length) { toast('مفيش تقاطعات في المبنى ده'); return true; }
    const opts = { code: 'AXIS', src: 'تقاطعات محاور', file: 'stake' + (zm.zone ? '_' + zm.zone : ''), sdr: WANT_SDR.test(nq) };
    if (/طلع|ضيف|حط|اعمل|ارسم|اضف/.test(nq) && !/جدول|كشف|وقع|توقيع/.test(nq)) { addPtsList(list, opts.code, opts.src); opts.added = true; }
    showPtsTable(`🧾 تقاطعات المبنى${zTxt(zm.zone || villaName(RR.g, RR.a.x, RR.a.y), zm.mem)}`, list, [], opts);
    return true;
  }
  return false;
}
// أقرب محور بالاسم ده في الشبكة لنقطة (لما الشبكة فيها كذا فيلا متوصلة)
function nearestAx(l, g, x, y) {
  let best = null, bd = Infinity;
  for (const z of buildAxes().by.get(l) || []) { if (z.g !== g) continue; const dx = z.B.x - z.A.x, dy = z.B.y - z.A.y, L2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((x - z.A.x) * dx + (y - z.A.y) * dy) / L2)); const d = Math.hypot(z.A.x + t * dx - x, z.A.y + t * dy - y); if (d < bd) { bd = d; best = z; } }
  return best;
}
const X_inG = (l, g) => (buildAxes().by.get(l) || []).find(a => a.g === g);
function zoomToXY(x, y, span) {
  if (span) S.view.s = Math.min(Math.max(Math.min(W, H) * 0.6 / Math.max(span, 1), 0.01), 400); else S.view.s = Math.max(S.view.s, Math.min(W, H) / 40);
  S.view.cx = x; S.view.cy = y; redraw(); clearTimeout(S._flt); S._flt = setTimeout(() => { S.flash = null; redrawOv(); }, 6000);
}
function drawFlash() {
  if (!S.flash) return;
  const fk = Math.max(0.4, Math.min(1, S.view.s / 15));
  if (S.flash.length > 4) { ctx.strokeStyle = '#ff2e63'; ctx.lineWidth = 2; for (const p of S.flash) { const [x, y] = w2s(p.x, p.y); ctx.beginPath(); ctx.arc(x, y, 7, 0, U.PI2); ctx.moveTo(x - 11, y); ctx.lineTo(x + 11, y); ctx.moveTo(x, y - 11); ctx.lineTo(x, y + 11); ctx.stroke(); } return; }
  for (const p of S.flash) { const [x, y] = w2s(p.x, p.y); ctx.strokeStyle = '#ff2e63'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, 16 * fk, 0, U.PI2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(x - 26 * fk, y); ctx.lineTo(x + 26 * fk, y); ctx.moveTo(x, y - 26 * fk); ctx.lineTo(x, y + 26 * fk); ctx.stroke(); }
  if (S.flash.length === 2) { const [a, b] = S.flash.map(p => w2s(p.x, p.y)); ctx.setLineDash([8, 6]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]); }
}

// ================= المشاريع =================
let PJ = [];
const toU8 = b => b instanceof Uint8Array ? b : new Uint8Array(b);
async function loadPJ() { PJ = (await ST.get('projects')) || []; }
function savePJ() { return ST.put('projects', PJ); }
function pjMeta(id) { return id ? PJ.find(p => p.id === id) : null; }
async function migrateOld() {
  if (PJ.length) return;
  const dr = await ST.get('drawing'), pr = await ST.get('project');
  const hasPts = pr && ((pr.points || []).length || (pr.objs || []).length);
  if (!(dr && dr.bytes) && !hasPts) return;
  const id = await createProject(dr && dr.name ? dr.name.replace(/\.[^.]+$/, '') : 'مشروعي', dr && dr.bytes ? { name: dr.name, kind: dr.kind, bytes: toU8(dr.bytes) } : null);
  if (pr) { await ST.put('proj:' + id, { points: pr.points || [], objs: pr.objs || [] }); const m = pjMeta(id); m.pts = (pr.points || []).length; m.objs = (pr.objs || []).length; await savePJ(); }
  ST.del('drawing'); ST.del('project');
}
async function createProject(name, dw) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const m = { id, name: name || 'مشروع', dname: dw ? dw.name : '', kind: dw ? dw.kind : '', size: dw ? dw.bytes.length : 0, pts: 0, objs: 0, created: Date.now(), opened: Date.now() };
  if (dw) await ST.put('dwg:' + id, { name: dw.name, kind: dw.kind, bytes: dw.bytes });
  await ST.put('proj:' + id, { points: [], objs: [] });
  PJ.unshift(m); await savePJ(); return id;
}
let projT;
function saveProjectSoon() { if (!S.pid) return; S.dirty = true; clearTimeout(projT); projT = setTimeout(() => saveProject(false), 700); }
async function saveProject(thumb) {
  clearTimeout(projT);
  const m = pjMeta(S.pid); if (!m) return;
  const hidden = S.D ? S.D.layers.filter(l => !l.visible).map(l => l.name) : [];
  await ST.put('proj:' + S.pid, { cont: S.contPar || null, asb: S.asb || [], points: S.points, objs: S.objs, gone: S.gone || [], relay: S.relay || {}, view: { ...S.view }, hidden, crs: S.crs || null, show: { ...S.show }, filt: S.filt || null });
  m.pts = S.points.length; m.objs = S.objs.length; m.dname = S.dname || m.dname;
  if (thumb) { const t = makeThumb(); if (t) m.thumb = t; }
  await savePJ();
}
function makeThumb() {
  try {
    if (!S.D && !S.points.length) return null;
    const c = document.createElement('canvas'); c.width = 200; c.height = 150; const g = c.getContext('2d');
    const sc = Math.max(200 / cv.width, 150 / cv.height), w = cv.width * sc, h = cv.height * sc;
    g.drawImage(cv, (200 - w) / 2, (150 - h) / 2, w, h); return c.toDataURL('image/jpeg', 0.7);
  } catch { return null; }
}
function resetState() {
  if (S.gps) gpsStop(true);
  S.cont = null; S.contPar = null; S.chk = null;
  S.D = null; S.asb = []; S.filt = null; S.dname = ''; S.points = []; S.objs = []; S.gone = []; S.relay = {}; S.undo = []; S.redo = []; S.crs = null; S.checkPts = null;
  S.show = { drawing: true, pts: true, dots: true, lines: true, dims: true, areas: true, txt: true, dtext: true };
  reindex(); hideResult(); setTool('select'); $('#fileName').textContent = '';
}
async function openProject(id) {
  if (S.pid && S.pid !== id) await saveProject(true);
  const m = pjMeta(id); if (!m) { toast('المشروع غير موجود'); return false; }
  closeSheet(); hideHome(); resetState(); resize();
  S.pid = id; m.opened = Date.now(); savePJ();
  const pr = (await ST.get('proj:' + id)) || {};
  S.asb = pr.asb || []; S.points = pr.points || []; S.objs = pr.objs || []; S.gone = pr.gone || []; S.relay = pr.relay || {}; S.crs = pr.crs || null; if (pr.show) Object.assign(S.show, pr.show); reindex();
  $('#fileName').textContent = m.name;
  let okD = !m.dname;
  if (m.dname) {
    const dw = await ST.get('dwg:' + id);
    if (dw && dw.bytes) {
      const cs = await ST.get('src:' + id);
      okD = await loadDrawing({ name: dw.name, bytes: toU8(dw.bytes) }, dw.kind, true, cs && cs.v === SRCV ? cs.src : null);
      if (okD && S.lastSrc) cacheSrc(id, S.lastSrc);
      if (okD) applyGone();
      if (okD && pr.filt) { try { applyFilt(pr.filt, true); } catch (e) { console.warn(e); } }
      if (okD && pr.hidden && pr.hidden.length) { const h = new Set(pr.hidden); S.D.layers.forEach(l => { if (h.has(l.name)) l.visible = false; }); }
    } else toast('ملف اللوحة مش موجود في المشروع');
  }
  if (pr.view && pr.view.s > 0 && isFinite(pr.view.cx)) S.view = { cx: pr.view.cx, cy: pr.view.cy, s: pr.view.s }; else zoomExtents();
  updateEmpty(); redraw();
  // نسخة من حالة المشروع وقت الفتح — عشان «تجاهل التعديلات» عند الخروج
  try { S.orig = JSON.stringify({ filt: S.filt || null, points: S.points, objs: S.objs, gone: S.gone, crs: S.crs, show: S.show, hidden: S.D ? S.D.layers.filter(l => !l.visible).map(l => l.name) : [] }); } catch { S.orig = null; }
  S.dirty = false;
  if (okD && S.D) setTimeout(autoAdopt, 600);
  if (S.contPar) { try { contourSet(S.contPar.iv, S.contPar.major); } catch (_) { } }
  return okD;
}
async function openDrawingProject(f, kind) {
  const same = PJ.find(p => p.dname === f.name && p.size === f.bytes.length);
  if (same) {
    const m = await menu('اللوحة دي مفتوحة قبل كده', [{ ic: '📂', t: 'افتح المشروع القديم: ' + U.esc(same.name), sub: `${same.pts || 0} نقطة • ${relTime(same.opened)}`, v: 'old' }, { ic: '🆕', t: 'مشروع جديد بنفس اللوحة', v: 'new' }]);
    if (!m) return; if (m.v === 'old') return openProject(same.id);
  }
  const id = await createProject(f.name.replace(/\.[^.]+$/, ''), { name: f.name, kind, bytes: f.bytes });
  const ok = await openProject(id);
  if (!ok) { await deleteProject(id, true); goHome(); return; }
  zoomTo(S.D.ext); toast(`تم فتح ${f.name} • ${S.D.polys.length.toLocaleString('en')} عنصر • ${S.D.layers.length} طبقة`);
  setTimeout(autoAdopt, 600);
  { const hl = S.D.layers.filter(l => !l.visible && l.count); if (hl.length) setTimeout(() => toast(`${hl.length} طبقة مطفية في الملف وفيها ${hl.reduce((s, l) => s + l.count, 0).toLocaleString('en')} عنصر — لإظهارها: «طبقة» ← إظهار الكل`, 7000), 4200); }
  if (S.D.truncated || S.D.boxed) setTimeout(() => toast(`اللوحة تقيلة جدًا: ${S.D.boxed ? S.D.boxed + ' بلوك (بيوت) متبسّط — بيفتح بتفاصيله لما تقرّب عليه' : ''}${S.D.truncated ? ' — ' + S.D.truncated + ' عنصر اتخفى' : ''} عشان الذاكرة`, 7000), 1500);
  saveProjectSoon();
}
const SRCV = 2;
function cacheSrc(id, src) { S.lastSrc = null; setTimeout(() => ST.put('src:' + id, { v: SRCV, src }).catch(() => { }), 300); }
async function attachDrawing(f, kind) {
  const ok = await loadDrawing(f, kind, false); if (!ok) return;
  if (S.lastSrc) cacheSrc(S.pid, S.lastSrc);
  await ST.put('dwg:' + S.pid, { name: f.name, kind, bytes: f.bytes });
  const m = pjMeta(S.pid); m.dname = f.name; m.kind = kind; m.size = f.bytes.length; saveProject(false);
}
async function deleteProject(id, silent) {
  PJ = PJ.filter(p => p.id !== id); await savePJ(); await ST.del('dwg:' + id); await ST.del('proj:' + id); await ST.del('src:' + id);
  if (!silent) { toast('تم حذف المشروع'); renderHome(); }
}
async function goHome(force) {
  if (S.pid && S.dirty && S.orig && !force) {
    const m = await menu('حفظ التعديلات؟', [{ ic: '💾', t: 'حفظ التعديلات', sub: 'اللي عملته على اللوحة يفضل محفوظ', v: 'save' }, { ic: '🗑️', t: 'تجاهل التعديلات', sub: 'ترجع زي ما كانت وقت ما فتحتها', v: 'drop' }, { ic: '↩️', t: 'إلغاء — كمّل شغل', v: 'cancel' }]);
    if (!m || m.v === 'cancel') return;
    if (m.v === 'drop') {
      clearTimeout(projT);
      const o = JSON.parse(S.orig);
      S.cont = null; S.contPar = o.cont || null;
      S.points = o.points || []; S.objs = o.objs || []; S.gone = o.gone || []; S.crs = o.crs || null; if (o.show) S.show = o.show; S.filt = o.filt || null;
      if (S.D) { const h = new Set(o.hidden || []); S.D.layers.forEach(l => l.visible = !h.has(l.name)); }
      reindex(); toast('اتجاهلت التعديلات');
    }
  }
  if (S.pid) { hideResult(); S.flash = null; render(); await saveProject(true); }
  S.dirty = false; S.orig = null; VQ.map = VQ.mapOff = null;
  S.pid = null; resetState(); closeSheet(); showHome();
}
function showHome() { $('#home').hidden = false; renderHome(); }
function hideHome() { $('#home').hidden = true; }
function relTime(t) {
  if (!t) return ''; const d = (Date.now() - t) / 1000;
  if (d < 60) return 'دلوقتي'; if (d < 3600) return `من ${Math.round(d / 60)} دقيقة`; if (d < 86400) return `من ${Math.round(d / 3600)} ساعة`;
  if (d < 172800) return 'امبارح'; if (d < 604800) return `من ${Math.round(d / 86400)} أيام`;
  return new Date(t).toLocaleDateString('ar-EG');
}
function renderHome() {
  const q = ($('#hmQ').value || '').trim().toLowerCase();
  $('#hmQ').hidden = PJ.length < 6;
  const L = [...PJ].sort((a, b) => (b.opened || 0) - (a.opened || 0)).filter(p => !q || (p.name + ' ' + p.dname).toLowerCase().includes(q));
  $('#hmCount').textContent = PJ.length ? `(${PJ.length})` : '';
  $('#hmList').innerHTML = L.length ? L.map(p => `<div class="pj" data-id="${p.id}">
      <div class="th">${p.thumb ? `<img src="${p.thumb}" alt="">` : (p.dname ? '📐' : '📍')}</div>
      <div class="pi"><b>${U.esc(p.name)}</b><small>${p.dname ? '📐 ' + U.esc(p.dname) : 'بدون لوحة'}</small><small>${p.pts || 0} نقطة${p.objs ? ' • ' + p.objs + ' قياس' : ''} • ${relTime(p.opened)}</small></div>
      <button class="pm" data-more="${p.id}" aria-label="خيارات">⋮</button></div>`).join('')
    : (PJ.length ? '<div class="hm-empty">مفيش نتائج</div>' : '<div class="hm-empty">لسه مفيش مشاريع.<br>افتح لوحة DWG أو اعمل مشروع نقط، وهيتحفظ هنا تلقائي<br>وتقدر ترجعله في أي وقت بنقطه وقياساته.</div>');
  $('#hmList').querySelectorAll('.pj').forEach(el => el.onclick = e => { if (e.target.closest('[data-more]')) return; openProject(el.dataset.id); });
  $('#hmList').querySelectorAll('[data-more]').forEach(b => b.onclick = () => projectMenu(b.dataset.more));
}
async function projectMenu(id) {
  const p = pjMeta(id); if (!p) return;
  const m = await menu(U.esc(p.name), [
    { ic: '📂', t: 'فتح', v: 'open' }, { ic: '✏️', t: 'تغيير الاسم', v: 'ren' },
    { ic: '📄', t: 'نسخة من المشروع', sub: 'بنفس اللوحة والنقط', v: 'dup' },
    { ic: '🗑️', t: 'حذف المشروع', sub: 'اللوحة الأصلية على الموبايل مش هتتمسح', v: 'del' }]);
  if (!m) return;
  if (m.v === 'open') return openProject(id);
  if (m.v === 'ren') { const v = await form('اسم المشروع', [{ k: 'n', label: 'الاسم', value: p.name }], 'حفظ'); if (v && v.n.trim()) { p.name = v.n.trim(); await savePJ(); renderHome(); } }
  if (m.v === 'dup') {
    const dw = await ST.get('dwg:' + id), pr = await ST.get('proj:' + id);
    const nid = await createProject(p.name + ' (نسخة)', dw ? { name: dw.name, kind: dw.kind, bytes: toU8(dw.bytes) } : null);
    await ST.put('proj:' + nid, pr || { points: [], objs: [] }); Object.assign(pjMeta(nid), { pts: p.pts, objs: p.objs, thumb: p.thumb }); await savePJ(); renderHome();
  }
  if (m.v === 'del' && await confirmBox(`حذف المشروع «${U.esc(p.name)}» بكل نقطه وقياساته؟`, 'حذف')) deleteProject(id);
}
$('#hmQ').oninput = renderHome;
$('#home').addEventListener('click', async e => {
  const b = e.target.closest('[data-home]'); if (!b) return;
  const a = b.dataset.home;
  if (a === 'new-dwg') { const f = await pickFile(); if (f) openAny(f); }
  else if (a === 'new-pts') {
    const d = new Date(); const v = await form('مشروع نقط جديد', [{ k: 'n', label: 'اسم المشروع', value: 'مشروع ' + d.toLocaleDateString('ar-EG') }], 'إنشاء');
    if (!v) return; const id = await createProject(v.n.trim() || 'مشروع', null); await openProject(id); ptsMenu();
  }
  else if (a === 'backup') backupAll();
  else if (a === 'restore') { const f = await pickFile(); if (f) loadProjectFile(f); }
  else if (a === 'open-json') { const f = await pickFile(); if (f) { if (fileKind(f) === 'json') loadProjectFile(f); else openAny(f); } }
  else if (a === 'settings') settingsSheet();
  else if (a === 'refresh') UP.checkWeb(true, toast);
});

// ================= النقط: قائمة واستخراج من اللوحة =================
async function ptsMenu() {
  const nd = S.D ? S.D.dots.length : 0;
  const m = await menu('النقط', [
    { ic: '📄', t: 'استيراد من ملف', sub: 'SDR من أي توتال • GSI • CSV • TXT', v: 'file' },
    nd && { ic: '📐', t: `تحويل نقط اللوحة لنقط مساحة (${nd})`, sub: 'عشان تقدر تعدّلها وتصدّرها وتوقّعها', v: 'dots' },
    { ic: '➕', t: 'إضافة نقطة بالإحداثيات', v: 'add' },
    { ic: '📋', t: 'جدول النقط', v: 'tbl' },
    { ic: '🎨', t: 'شكل ولون وحجم النقط', v: 'style' }
  ].filter(Boolean));
  if (!m) return;
  if (m.v === 'file') { const f = await pickFile(); if (f) openAny(f); }
  else if (m.v === 'dots') extractDots();
  else if (m.v === 'add') addPointDialog(null);
  else if (m.v === 'tbl') tableSheet();
  else styleSheet();
}
async function extractDots() {
  const D = S.D; if (!D) return;
  const v = await form('تحويل نقط اللوحة', [
    { k: 'vis', label: 'من الطبقات الظاهرة بس', type: 'checkbox', value: true },
    { k: 'lbl', label: 'رقم النقطة من أقرب نص مكتوب جنبها', type: 'checkbox', value: true },
    { k: 'max', label: 'أقصى بُعد للنص عن النقطة (متر)', type: 'num', value: '2' },
    { k: 'hide', label: 'إخفاء نقط اللوحة بعد التحويل', type: 'checkbox', value: true }
  ], 'تحويل');
  if (!v) return;
  const mx = parseFloat(v.max) || 2;
  const dots = D.dots.filter(d => !v.vis || D.layers[d.L].visible);
  if (!dots.length) return toast('مفيش نقط في الطبقات الظاهرة');
  const label = new Array(dots.length).fill(null);
  if (v.lbl) {
    const cell = mx, key = (x, y) => Math.floor(x / cell) + ',' + Math.floor(y / cell), grid = new Map();
    D.texts.forEach((t, i) => { const s = cleanLbl(t.s); if (!s || (v.vis && !D.layers[t.L].visible)) return; const k = key(t.x, t.y); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
    const cand = [];
    dots.forEach((d, di) => {
      const cx = Math.floor(d.x / cell), cy = Math.floor(d.y / cell);
      for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iy = cy - 1; iy <= cy + 1; iy++) for (const ti of grid.get(ix + ',' + iy) || []) {
        const t = D.texts[ti]; const dd = Math.hypot(t.x - d.x, t.y - d.y); if (dd <= mx) cand.push([dd, di, ti]);
      }
    });
    cand.sort((a, b) => a[0] - b[0]); const usedT = new Set();
    for (const [, di, ti] of cand) { if (label[di] != null || usedT.has(ti)) continue; label[di] = cleanLbl(D.texts[ti].s); usedT.add(ti); }
  }
  snapshot(); let n = 0, skip = 0;
  dots.forEach((d, i) => {
    if (S.points.some(p => Math.abs(p.e - d.x) < 1e-4 && Math.abs(p.n - d.y) < 1e-4)) { skip++; return; }
    let id = label[i]; if (id == null || S.ptMap.has(id)) id = nextId();
    addPoint({ id, e: d.x, n: d.y, z: d.z || 0, code: D.layers[d.L].name, src: 'dwg' }); n++;
  });
  if (v.hide) S.show.dots = false;
  changed(); toast(`تم تحويل ${n} نقطة` + (skip ? ` (${skip} موجودة قبل كده)` : ''));
}
function cleanLbl(s) { s = String(s || '').trim(); return /^[A-Za-z]{0,4}[-_]?\d{1,7}[A-Za-z]{0,2}$/.test(s) ? s : null; }

// ================= شكل النقط =================
const COLORS = ['#ff5a5f', '#ffd166', '#5ad17a', '#7fd1ff', '#c38bff', '#ff9f1c', '#ffffff', '#000000'];
function styleSheet() {
  const st = S.set;
  const shapes = k => `<div class="shp" data-shape="${k}">${SHAPES.map(([v, g]) => `<button data-v="${v}" class="${st[k] === v ? 'on' : ''}">${g}</button>`).join('')}</div>`;
  const colors = (k, autoTxt) => `<div class="sws" data-color="${k}"><button class="auto ${!st[k] ? 'on' : ''}" data-v="" title="${autoTxt}"></button>${COLORS.map(c => `<button data-v="${c}" style="background:${c}" class="${st[k] === c ? 'on' : ''}"></button>`).join('')}<input type="color" value="${st[k] || '#ff5a5f'}"></div>`;
  const s = sheet('شكل النقط', `
    <canvas id="stPrev"></canvas>
    <div class="muted" style="margin:4px 0 6px"><b>نقط الرفع</b> (اللي استوردتها أو ضفتها)</div>
    <div class="fld"><label>الشكل</label>${shapes('ptShape')}</div>
    <div class="fld"><label>الحجم</label><div class="rng"><input type="range" min="2" max="24" step="1" data-r="ptSize" value="${st.ptSize}"><span>${st.ptSize}px</span></div></div>
    <div class="fld"><label>اللون</label>${colors('ptColor', 'افتراضي')}</div>
    <div class="fld"><label>لون الأرقام</label>${colors('lblColor', 'افتراضي')}</div>
    <div class="fld"><label>حجم خط الأرقام</label><div class="rng"><input type="range" min="8" max="24" step="1" data-r="labelPx" value="${st.labelPx}"><span>${st.labelPx}px</span></div></div>
    <label class="chk"><input type="checkbox" id="stCode" ${st.codeColors ? 'checked' : ''}> لون مختلف لكل كود (عمود، سور، ركن…)</label>
    <div class="muted" style="margin:14px 0 6px"><b>نقط اللوحة</b> (POINT اللي جوه الـ DWG)</div>
    <div class="fld"><label>الشكل</label>${shapes('dotShape')}</div>
    <div class="fld"><label>الحجم</label><div class="seg" id="stUnit" style="margin-bottom:6px"><button data-v="px" class="${st.dotUnit !== 'm' ? 'on' : ''}">ثابت على الشاشة</button><button data-v="m" class="${st.dotUnit === 'm' ? 'on' : ''}">بالمتر (يكبر مع الزوم)</button></div>
      <div class="rng"><input type="range" data-r="dotSize" value="${st.dotSize}"><span></span></div></div>
    <div class="fld"><label>اللون</label>${colors('dotColor', 'لون الطبقة')}</div>
    <div class="acts"><button class="btn" id="stReset">رجوع للافتراضي</button><button class="btn pri" data-close>تم</button></div>`);
  const cvp = s.querySelector('#stPrev');
  const prev = () => {
    const r = cvp.getBoundingClientRect(), dpr = window.devicePixelRatio || 1; cvp.width = r.width * dpr; cvp.height = r.height * dpr;
    const g = cvp.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = st.light ? '#fff' : '#14181e'; g.fillRect(0, 0, r.width, r.height);
    g.strokeStyle = st.light ? '#999' : '#3a4450'; g.lineWidth = 1; g.beginPath(); g.moveTo(10, 50); g.lineTo(r.width - 10, 22); g.stroke();
    // نستخدم نفس دالة الرسم على كانفس المعاينة
    const draw = (sh, x, y, rr, c) => drawMark(sh, x, y, rr, c, 1.5, g);
    const ptc = st.ptColor || (st.light ? '#d00000' : '#ff5a5f');
    [[r.width * 0.2, 44, '12'], [r.width * 0.42, 38, '13']].forEach(([x, y, id]) => {
      draw(st.ptShape, x, y, st.ptSize, ptc); g.font = `${st.labelPx}px sans-serif`; g.fillStyle = st.lblColor || (st.light ? '#003a8c' : '#7fd1ff'); g.textBaseline = 'middle'; g.direction = 'ltr'; g.fillText(id, x + st.ptSize + 3, y - st.labelPx * 0.6);
    });
    const dr = st.dotUnit === 'm' ? Math.min(30, Math.max(1.2, st.dotSize / 2 * S.view.s)) : st.dotSize / 2;
    [[r.width * 0.65, 32], [r.width * 0.85, 26]].forEach(([x, y]) => draw(st.dotShape, x, y, dr, st.dotColor || (st.light ? '#000' : '#fff')));
  };
  const unitRange = () => {
    const i = s.querySelector('[data-r=dotSize]');
    if (st.dotUnit === 'm') { i.min = 0.05; i.max = 3; i.step = 0.05; if (st.dotSize > 3) st.dotSize = 0.3; }
    else { i.min = 2; i.max = 24; i.step = 1; if (st.dotSize < 2) st.dotSize = 6; }
    i.value = st.dotSize; i.nextElementSibling.textContent = st.dotUnit === 'm' ? st.dotSize + 'م' : st.dotSize + 'px';
  };
  const apply = () => { saveSet(); redraw(); prev(); };
  s.querySelectorAll('[data-shape]').forEach(g => g.querySelectorAll('button').forEach(b => b.onclick = () => { st[g.dataset.shape] = b.dataset.v; g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); apply(); }));
  s.querySelectorAll('[data-color]').forEach(g => {
    const k = g.dataset.color, mark = v => g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.v === v));
    g.querySelectorAll('button').forEach(b => b.onclick = () => { st[k] = b.dataset.v; mark(b.dataset.v); apply(); });
    g.querySelector('input').oninput = e => { st[k] = e.target.value; mark('#'); apply(); };
  });
  s.querySelectorAll('[data-r]').forEach(i => i.oninput = () => { const k = i.dataset.r; st[k] = +i.value; i.nextElementSibling.textContent = (k === 'dotSize' && st.dotUnit === 'm') ? i.value + 'م' : i.value + 'px'; apply(); });
  s.querySelectorAll('#stUnit button').forEach(b => b.onclick = () => { st.dotUnit = b.dataset.v; s.querySelectorAll('#stUnit button').forEach(x => x.classList.toggle('on', x === b)); unitRange(); apply(); });
  s.querySelector('#stCode').onchange = e => { st.codeColors = e.target.checked; apply(); };
  s.querySelector('#stReset').onclick = () => { for (const k of ['ptShape', 'ptColor', 'lblColor', 'codeColors', 'dotShape', 'dotSize', 'dotColor', 'dotUnit', 'labelPx']) st[k] = DEF[k]; st.ptSize = 6; saveSet(); redraw(); styleSheet(); };
  unitRange(); setTimeout(prev, 30);
}

// ================= شاشة منورة =================
let wakeL = null;
async function setAwake(on, silent) {
  S.set.awake = !!on; saveSet();
  if (await N.keepAwake(on)) { if (!silent) toast(on ? 'الشاشة هتفضل منورة' : 'تم'); return; }
  try {
    if (on && navigator.wakeLock) { wakeL = await navigator.wakeLock.request('screen'); if (!silent) toast('الشاشة هتفضل منورة'); }
    else if (!on && wakeL) { await wakeL.release(); wakeL = null; }
    else if (on && !silent) toast('حدّث التطبيق من ⚙️ عشان الميزة دي تشتغل');
  } catch { if (on && !silent) toast('تعذر — حدّث التطبيق من ⚙️'); }
}

// ================= GPS =================
function crsName() { const k = S.crs || (S.set.crs !== 'auto' ? S.set.crs : null); return k ? GEO.CRS[k].t : 'تلقائي (حسب مكان اللوحة)'; }
async function crsMenu(why) {
  const items = [{ ic: '✨', t: 'تلقائي', sub: 'يختار النظام اللي بيوقّع موقعك جوه اللوحة', v: 'auto' },
    ...Object.entries(GEO.CRS).map(([k, c]) => ({ ic: (S.crs || S.set.crs) === k ? '✅' : '🌐', t: c.t, v: k }))];
  const m = await menu(why || 'نظام إحداثيات اللوحة', items);
  if (!m) return false;
  S.set.crs = m.v; saveSet(); S.crs = m.v === 'auto' ? null : m.v; saveProjectSoon();
  if (S.gps) { S.gps.warned = false; S.gps.first = true; if (S.gps.fix) onFix({ coords: { latitude: S.gps.fix.lat, longitude: S.gps.fix.lon, accuracy: S.gps.fix.acc, altitude: S.gps.fix.alt, heading: S.gps.fix.head }, timestamp: Date.now() }); }
  return true;
}
function workExt() { return unionExt(S.D ? S.D.ext : null, ptsExt(S.points)); }
function gpsStart() {
  if (!navigator.geolocation) return toast('الجهاز ده مش بيدعم تحديد الموقع');
  S.gps = { follow: true, first: true, fix: null, pos: null };
  S.gps.watch = navigator.geolocation.watchPosition(onFix, onGpsErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
  catSync(); gpsBadge();
}
function gpsStop(silent) {
  if (!S.gps) return; try { navigator.geolocation.clearWatch(S.gps.watch); } catch { }
  S.gps = null; catSync(); $('#gpsBadge').hidden = true; redraw();
  if (!silent) toast('تم إيقاف الـ GPS');
}
function onFix(p) {
  const g = S.gps; if (!g) return; const c = p.coords;
  g.fix = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude, head: c.heading, t: p.timestamp || Date.now() };
  if (g.samples) g.samples.push({ ...g.fix });
  let k = S.crs || (S.set.crs !== 'auto' ? S.set.crs : null);
  if (!k) {
    const ext = workExt();
    k = ext ? GEO.guessCRS(c.latitude, c.longitude, ext) : null;
    if (k) { S.crs = k; saveProjectSoon(); toast('📡 نظام الإحداثيات: ' + GEO.CRS[k].t, 3500); }
    else {
      g.pos = null; gpsBadge();
      if (!g.warned) { g.warned = true; crsMenu(ext ? 'موقعك مش جوه حدود اللوحة — اختار نظام الإحداثيات (ولو اللوحة محلية الـ GPS مش هيطابق)' : 'اختار نظام الإحداثيات'); }
      return;
    }
  }
  g.pos = GEO.project(c.latitude, c.longitude, k); g.pos.z = c.altitude;
  if (g.first || g.follow) {
    if (g.first) { const want = Math.min(W, H) / 120; if (S.view.s < want * 0.3 || S.view.s > want * 20) S.view.s = want; }
    S.view.cx = g.pos.e; S.view.cy = g.pos.n; g.first = false;
  }
  gpsBadge(); if (g.target) navFit(); redraw();
}
function onGpsErr(e) {
  if (e.code === 1) { gpsStop(true); sheet('مفيش إذن للموقع', `<p>التطبيق محتاج إذن الموقع عشان يعرض مكانك على اللوحة.</p><p class="muted">• لو مظهرلكش طلب إذن: حدّث التطبيق من ⚙️ الإعدادات (التحديث الجديد فيه إذن الموقع).<br>• أو من إعدادات الموبايل ← التطبيقات ← مساح DWG ← الأذونات ← الموقع ← السماح.<br>• وتأكد إن الـ GPS (الموقع) شغال في الموبايل.</p><div class="acts"><button class="btn pri" data-close>حسناً</button></div>`); }
  else if (S.gps) { S.gps.err = e.code === 3 ? 'مستني إشارة GPS…' : 'الإشارة ضعيفة — جرّب في مكان مفتوح'; gpsBadge(); }
}
function gpsBadge() {
  setTimeout(navUpdate, 0);
  const g = S.gps, el = $('#gpsBadge'); if (!g) { el.hidden = true; return; }
  el.hidden = false;
  let h = '';
  if (!g.fix) h = '📡 ' + (g.err || 'جاري تحديد موقعك…');
  else if (!g.pos) h = `📡 ±${g.fix.acc.toFixed(0)}م • اختار نظام الإحداثيات`;
  else h = `📡 <b>±${g.fix.acc < 10 ? g.fix.acc.toFixed(1) : g.fix.acc.toFixed(0)}م</b> • ${U.esc(GEO.CRS[S.crs || S.set.crs].t.split(' (')[0])}${g.follow ? ' • متابعة' : ''}`;
  if (g.samples) h += `<br>⏺️ تسجيل نقطة… ${g.samples.length} قراءة`;
  if (g.target && g.target.line && g.pos) {
    const li = lineInfo(g);
    h += `<br>🛤️ <b>${li.d < 100 ? li.d.toFixed(2) : li.d.toFixed(0)}م</b> ${li.side} • المسافة من البداية ${li.s.toFixed(2)} م من ${li.tot.toFixed(2)}`;
  } else if (g.target && g.pos) {
    const dE = g.target.x - g.pos.e, dN = g.target.y - g.pos.n, d = Math.hypot(dE, dN);
    h += `<br>🎯 <b>${U.esc(g.target.id ?? '')}</b> باقي <b>${d < 100 ? d.toFixed(2) : d.toFixed(0)}م</b> • ${fA(U.azimuth({ x: g.pos.e, y: g.pos.n }, g.target))}<br>${dN >= 0 ? 'شمال' : 'جنوب'} ${Math.abs(dN).toFixed(2)} • ${dE >= 0 ? 'شرق' : 'غرب'} ${Math.abs(dE).toFixed(2)}`;
  }
  el.innerHTML = h;
}
$('#gpsBadge').onclick = () => gpsButton();
function drawGps() {
  const g = S.gps; if (!g || !g.pos) return;
  const [x, y] = w2s(g.pos.e, g.pos.n);
  if (g.target && g.target.line) { const li = lineInfo(g); const [tx, ty] = w2s(li.foot.x, li.foot.y); strokePts(g.target.line, g.target.closed); ctx.strokeStyle = 'rgba(77,163,255,.8)'; ctx.lineWidth = 4; ctx.stroke(); ctx.strokeStyle = '#4da3ff'; ctx.lineWidth = 2; ctx.setLineDash([8, 6]); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke(); ctx.setLineDash([]); }
  else if (g.target) { const [tx, ty] = w2s(g.target.x, g.target.y); ctx.strokeStyle = '#4da3ff'; ctx.lineWidth = 2; ctx.setLineDash([8, 6]); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke(); ctx.setLineDash([]); ctx.beginPath(); ctx.arc(tx, ty, 12, 0, U.PI2); ctx.stroke(); }
  const ar = g.fix.acc * S.view.s;
  if (ar > 9) { ctx.fillStyle = 'rgba(77,163,255,.15)'; ctx.strokeStyle = 'rgba(77,163,255,.5)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, Math.min(ar, 4000), 0, U.PI2); ctx.fill(); ctx.stroke(); }
  if (g.fix.head != null && !isNaN(g.fix.head)) { const a = g.fix.head * U.RAD; ctx.fillStyle = 'rgba(77,163,255,.55)'; ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, 30, a - Math.PI / 2 - 0.45, a - Math.PI / 2 + 0.45); ctx.closePath(); ctx.fill(); }
  ctx.fillStyle = '#1a73e8'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, 8, 0, U.PI2); ctx.fill(); ctx.stroke();
}
async function gpsButton() {
  if (!S.gps) return gpsStart();
  const g = S.gps;
  const m = await menu('📡 موقعي', [
    { ic: '🎯', t: 'توسيط على موقعي', v: 'center' },
    { ic: g.follow ? '⏸️' : '▶️', t: g.follow ? 'إيقاف المتابعة' : 'متابعة موقعي وأنا ماشي', sub: 'الخريطة تمشي معاك', v: 'follow' },
    { ic: '⏺️', t: 'تسجيل نقطة في مكاني', sub: 'متوسط قراءات لدقة أحسن (دقة الموبايل 3-10م)', v: 'rec' },
    { ic: '🎯', t: g.target ? 'تغيير نقطة التوقيع' : 'توقيع / توجيه لإحداثي', sub: 'إحداثي يدوي أو نقطة أو من اللوحة', v: 'nav' },
    g.target && { ic: '✖️', t: 'إلغاء التوجيه', v: 'unnav' },
    { ic: '🌐', t: 'نظام الإحداثيات', sub: crsName(), v: 'crs' },
    { ic: '⏹️', t: 'إيقاف الـ GPS', v: 'stop' }].filter(Boolean));
  if (!m || !S.gps) return;
  if (m.v === 'center') { if (g.pos) { S.view.cx = g.pos.e; S.view.cy = g.pos.n; redraw(); } else toast('لسه مفيش موقع'); }
  else if (m.v === 'follow') { g.follow = !g.follow; gpsBadge(); if (g.follow && g.pos) { S.view.cx = g.pos.e; S.view.cy = g.pos.n; redraw(); } }
  else if (m.v === 'rec') gpsRecord();
  else if (m.v === 'nav') navMenu();
  else if (m.v === 'unnav') navClose();
  else if (m.v === 'crs') crsMenu();
  else gpsStop();
}
function gpsGuide(t) {
  if (!S.gps) gpsStart();
  S.gps.target = t; S.gps.follow = false; gpsBadge(); navOpen(); redraw();
}
async function gpsRecord() {
  const g = S.gps; if (!g || !g.pos) return toast('استنى لما الموقع يظهر الأول');
  g.samples = []; gpsBadge(); toast('اثبت مكانك… بنسجل 15 ثانية', 3000);
  await new Promise(r => setTimeout(r, 15000));
  if (!S.gps || !g.samples) return;
  const sm = g.samples; g.samples = null; gpsBadge();
  if (!sm.length) return toast('مفيش قراءات — جرّب تاني');
  const w = sm.map(s => 1 / Math.max(1, s.acc) ** 2), sw = w.reduce((a, b) => a + b, 0);
  const lat = sm.reduce((a, s, i) => a + s.lat * w[i], 0) / sw, lon = sm.reduce((a, s, i) => a + s.lon * w[i], 0) / sw;
  const best = Math.min(...sm.map(s => s.acc));
  const p = GEO.project(lat, lon, S.crs || S.set.crs);
  const id = peekId();
  const v = await form(`نقطة GPS (${sm.length} قراءة • أفضل دقة ±${best.toFixed(1)}م)`, [
    { type: 'row', items: [{ k: 'id', label: 'رقم النقطة', value: id, type: 'ltr' }, { k: 'code', label: 'الكود', value: 'GPS' }] },
    { type: 'row', items: [{ k: 'e', label: 'E', value: p.e.toFixed(3), type: 'num' }, { k: 'n', label: 'N', value: p.n.toFixed(3), type: 'num' }] }], 'إضافة');
  if (!v) return;
  snapshot(); const q = addPoint({ id: v.id || nextId(), e: parseFloat(v.e), n: parseFloat(v.n), z: 0, code: v.code, src: 'gps' });
  { const T = g.target; if (T && !T.line) { (S.asb = S.asb || []).push({ id: String(T.id || q.id), tx: T.x, ty: T.y, e: q.e, n: q.n, t: Date.now(), acc: best }); saveProjectSoon(); const dd = Math.hypot(q.e - T.x, q.n - T.y); toast(`الفرق عن التصميم ${fmt(dd * 100)} سم`, 3500); speak(dd <= (S.set.tol || 0.05) ? 'تمام، في التولرانس' : `الفرق ${Math.round(dd * 100)} سنتي`); } }
  const mm = /^(.*?)(\d+)$/.exec(q.id); if (mm) { S.set.prefix = mm[1]; S.set.nextId = +mm[2] + 1; saveSet(); }
  changed(); toast('تمت إضافة النقطة ' + q.id);
}

// ================= التوقيع (Stakeout) =================
TOOLS.stake = {
  prompt: t => !t.st ? 'اختر نقطة المحطة (مكان الجهاز)' : !t.bs ? 'اختر نقطة الرجوع (Backsight)' : `اختر النقط اللي عايز توقّعها — اتحسب ${t.rows.length}`,
  pick(t, p) {
    if (!t.st) { t.st = p; t.rows = []; return; }
    if (!t.bs) { if (U.dist2(t.st, p) < 1e-6) return toast('الرجوع لازم يكون غير المحطة'); t.bs = p; stakeHead(t); return; }
    const r = stakeRow(t, p); t.rows.push(r); stakeShow(t, r);
  },
  buttons: t => [
    t.rows && t.rows.length && { t: `الجدول (${t.rows.length})`, pri: true, fn: () => stakeTable(t) },
    !t.st && { t: 'بأرقام النقط', pri: true, fn: () => stakeByIds(t) },
    t.st && { t: 'محطة جديدة', fn: () => { t.st = t.bs = null; t.rows = []; hideResult(); refreshTool(); } }
  ],
  draw(t) {
    if (t.st && t.bs) { strokePts([t.st, t.bs]); ctx.strokeStyle = '#7fd1ff'; ctx.lineWidth = 2; ctx.setLineDash([10, 6]); ctx.stroke(); ctx.setLineDash([]); }
    if (t.rows) for (const r of t.rows) { strokePts([t.st, r]); ctx.strokeStyle = 'rgba(255,225,77,.75)'; ctx.lineWidth = 1.5; ctx.stroke(); }
    if (t.st && !t.bs) rubber([t.st], S.hover);
    if (t.st) { const [x, y] = w2s(t.st.x, t.st.y); ctx.strokeStyle = '#7fd1ff'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(x, y - 12); ctx.lineTo(x + 10, y + 7); ctx.lineTo(x - 10, y + 7); ctx.closePath(); ctx.stroke(); }
    if (t.rows) markPicks(t.rows);
  }
};
function stakeRow(t, p) {
  const azb = U.azimuth(t.st, t.bs), az = U.azimuth(t.st, p);
  const hasZ = p.z != null && t.st.z != null && !isNaN(p.z) && !isNaN(t.st.z);
  return { id: p.pid ?? '', x: p.x, y: p.y, z: p.z, az, ha: U.normAng(az - azb), hd: U.dist2(t.st, p), dz: hasZ ? p.z - t.st.z : null };
}
function stakeHead(t) {
  showResult('التوقيع — المحطة جاهزة', [['المحطة', t.st.pid ?? fmt(t.st.x) + ', ' + fmt(t.st.y)], ['الرجوع', t.bs.pid ?? '•'], ['انحراف الرجوع', fA(U.azimuth(t.st, t.bs))], ['مسافة الرجوع', fmt(U.dist2(t.st, t.bs))], ['على الجهاز', 'صفّر الزاوية (0°00\'00") على الرجوع']]);
}
function stakeShow(t, r) {
  const rows = [['النقطة', r.id || '•'], ['الزاوية الأفقية (من الرجوع)', `<b>${fA(r.ha)}</b>`], ['المسافة الأفقية', `<b>${fmt(r.hd)}</b>`], ['الانحراف من الشمال', fA(r.az)]];
  if (r.dz != null) rows.push(['فرق المنسوب عن المحطة', fmt(r.dz)]);
  showResult('توقيع نقطة', rows, [{ t: `الجدول (${t.rows.length})`, pri: true, fn: () => stakeTable(t) }]);
}
function stakeCSV(t) {
  const L = ['Point,E,N,Z,HA,HD,Azimuth,dZ'];
  for (const r of t.rows) L.push([r.id, r.x.toFixed(3), r.y.toFixed(3), r.z != null && !isNaN(r.z) ? (+r.z).toFixed(3) : '', U.fmtAng(r.ha, S.set.ang), r.hd.toFixed(3), U.fmtAng(r.az, S.set.ang), r.dz != null ? r.dz.toFixed(3) : ''].join(','));
  return `Station,${t.st.pid ?? ''},${t.st.x.toFixed(3)},${t.st.y.toFixed(3)}\r\nBacksight,${t.bs.pid ?? ''},${t.bs.x.toFixed(3)},${t.bs.y.toFixed(3)}\r\n` + L.join('\r\n');
}
function stakeTable(t) {
  const s = sheet(`جدول التوقيع (${t.rows.length})`, `<div class="muted">المحطة ${U.esc(t.st.pid ?? '•')} • الرجوع ${U.esc(t.bs.pid ?? '•')} • صفّر على الرجوع</div>
    <table class="tbl stbl"><thead><tr><th>نقطة</th><th>الزاوية</th><th>المسافة</th><th>ΔZ</th></tr></thead><tbody>${t.rows.map((r, i) => `<tr data-i="${i}"><td>${U.esc(r.id || '•')}</td><td class="n">${fA(r.ha)}</td><td class="n">${fmt(r.hd)}</td><td class="n">${r.dz != null ? r.dz.toFixed(2) : '—'}</td></tr>`).join('')}</tbody></table>
    <div class="acts"><button class="btn bad" id="skClr">مسح الجدول</button><button class="btn" id="skCp">نسخ</button><button class="btn pri" id="skEx">تصدير CSV</button></div>`);
  s.querySelector('#skEx').onclick = () => { closeSheet(); exportData(baseName() + '-stakeout.csv', stakeCSV(t), 'text/csv'); };
  s.querySelector('#skCp').onclick = () => navigator.clipboard?.writeText(stakeCSV(t)).then(() => toast('تم النسخ')).catch(() => toast('تعذر النسخ'));
  s.querySelector('#skClr').onclick = () => { t.rows = []; closeSheet(); refreshTool(); };
  s.querySelectorAll('tr[data-i]').forEach(tr => tr.onclick = () => { const r = t.rows[+tr.dataset.i]; closeSheet(); stakeShow(t, r); S.view.cx = r.x; S.view.cy = r.y; redraw(); });
}
function parseIds(str) {
  const out = [];
  for (const part of String(str).split(/[\s,،]+/).filter(Boolean)) {
    const m = /^(\D*)(\d+)-(\d+)$/.exec(part);
    if (m) { const a = +m[2], b = +m[3]; for (let i = a; a <= b ? i <= b : i >= b; i += a <= b ? 1 : -1) out.push(m[1] + i); } else out.push(part);
  }
  return out;
}
async function stakeByIds(t) {
  const v = await form('التوقيع بأرقام النقط', [{ type: 'row', items: [{ k: 'st', label: 'نقطة المحطة', type: 'ltr' }, { k: 'bs', label: 'نقطة الرجوع', type: 'ltr' }] }, { k: 'pts', label: 'النقط المطلوبة (مثال: 1-20, 25, 30)', type: 'ltr' }], 'حساب');
  if (!v) return;
  const g = id => { const p = S.ptMap.get(id.trim()); return p ? { x: p.e, y: p.n, z: p.z, pid: p.id } : null; };
  const st = g(v.st), bs = g(v.bs); if (!st || !bs) return toast('نقطة المحطة أو الرجوع مش موجودة');
  t.st = st; t.bs = bs; t.rows = []; const miss = [];
  for (const id of parseIds(v.pts)) { const p = g(id); if (p) t.rows.push(stakeRow(t, p)); else miss.push(id); }
  refreshTool(); if (miss.length) toast(`مش موجودة: ${miss.slice(0, 6).join(', ')}${miss.length > 6 ? '…' : ''}`);
  if (t.rows.length) stakeTable(t); else stakeHead(t);
}

window.__masah = S; window.__T = { zdPath, zdPos, zdProj, checkDialog, allVillas, findRects, fuzzyFix, askExec2, askPre, normCmd, TOOLS, offsetGeom, geomAt, openProject, goHome, createProject, pickAt, w2s, setTool, handleTap, reportCanvas, U, GEO, restoreBackup, gpsBadge, BUF, zoomExtents, buildAxes, parseCmd, runAsk, askExtras, askSearch, zoneMem, gridIsects, offIsects, describePos, findPointNo, gridSquare, textSearch, fieldCheck, pickGrid, gridHits, filtReq, filtCompute, applyFilt, VQ, vqCompute, vqSurf, vqRun, vqOpen }; // للتشخيص
init();

// ===== شريط المساعد الثابت =====
(function () {
  const bar = $('#qask'), inp = $('#qaIn'); if (!bar) return; histRender();
  const go = () => { try { if (vTimer) { clearTimeout(vTimer); vTimer = null; } } catch (_) { } const q = inp.value.trim(); $('#toast').classList.remove('on'); if (!q) return; if (!S.D) return toast('افتح لوحة الأول'); S.set.lastAsk = q; saveSet(); inp.blur(); runAsk(q); };
  $('#qaGo').onclick = go; inp.onkeydown = e => { if (e.key === 'Enter') go(); };
  // الصوت: لو الكلام اتقطع، دوس 🎤 تاني خلال ثانيتين ونص يكمّل على نفس الجملة (من غير ما يتبعت)
  let vTimer = null;
  $('#qaMic').onclick = async () => {
    if (!S.D) return toast('افتح لوحة الأول');
    const cont = vTimer != null; if (vTimer) { clearTimeout(vTimer); vTimer = null; }
    const t = await voiceAsk($('#qaMic')); if (!t) { if (cont && inp.value.trim()) go(); return; }
    inp.value = cont && inp.value.trim() ? inp.value.trim() + ' ' + t : t;
    if (!S._vHint) { S._vHint = 1; toast('🎤 لو الجملة ما خلصتش دوس المايك تاني', 1800); }
    go();
  };
  const sync = () => { bar.hidden = !(S.D && !$('#home').hidden === false) ; };
  setInterval(() => { const on = !!S.D && $('#home').hidden; if (bar.hidden === on) { bar.hidden = !on; resize(); } }, 600);
})();

// ===== أزرار عايمة: رجوع/عودة فوق + المفضلة تحت =====
(function () {
  const st = $('#stage');
  const top = document.createElement('div'); top.id = 'topTools';
  top.innerHTML = '<button data-act="undo" title="تراجع">↶</button><button data-act="redo" title="إعادة">↷</button><button data-act="zoom-ext" title="عرض الكل">⤢</button><button data-act="menu-export" title="حفظ/تصدير">💾</button>';
  st.appendChild(top);
  const fav = document.createElement('div'); fav.id = 'favs'; st.appendChild(fav);
  const DEF = ['ask', 'dist', 'stake'];
  const catItems = () => CATS.flatMap(c => (c.items || []).map(([kind, k, ic, t]) => ({ kind, k, ic, t })));
  const use = () => (S.set.use = S.set.use || {});
  const renderFav = () => {
    const all = catItems(), u = use();
    const ids = Object.keys(u).filter(k => all.some(i => i.k === k) && !['undo', 'redo', 'snap'].includes(k)).sort((a, b) => u[b] - u[a]);
    for (const d of DEF) if (!ids.includes(d)) ids.push(d);
    const list = ids.slice(0, 4).map(k => all.find(i => i.k === k)).filter(Boolean);
    const open = S.set.favOpen !== false;
    fav.innerHTML = (open ? list.map(i => `<button class="fv" ${i.kind === 'tool' ? `data-tool="${i.k}"` : `data-act="${i.k}"`} title="${i.t}">${i.ic}</button>`).join('') : '') + `<button class="fv fvT" id="favT">${open ? '›' : '‹'}</button>`;
    fav.querySelector('#favT').onclick = () => { S.set.favOpen = !open; saveSet(); renderFav(); };
  };
  document.addEventListener('click', e => {
    const b = e.target.closest('#panel [data-tool],#panel [data-act],#favs [data-tool],#favs [data-act]'); if (!b) return;
    const k = b.dataset.tool || b.dataset.act; if (['undo', 'redo'].includes(k)) return;
    const u = use(); u[k] = (u[k] || 0) + 1; saveSet(); setTimeout(renderFav, 50);
  }, true);
  renderFav();
  // ضغطة طويلة على أيقونة تحت = معاينة خفيفة لمحتواها
  const gh = document.createElement('div'); gh.id = 'ghost'; gh.hidden = true; document.body.appendChild(gh);
  let tm = null, shown = false, drag = false, hov = -1, cur = null, sy0 = 0, auto = null;
  const hide = () => { clearTimeout(tm); clearInterval(auto); gh.hidden = true; drag = false; hov = -1; };
  const spans = () => [...gh.querySelectorAll('span')];
  const setHov = i => { if (i === hov) return; const L = spans(); if (L[hov]) L[hov].classList.remove('hov'); hov = i; if (L[i]) { L[i].classList.add('hov'); try { navigator.vibrate && navigator.vibrate(8); } catch (_) { } } };
  const pickAt = y => { const L = spans(); if (!L.length) return -1; let best = -1, bd = 1e9; L.forEach((el, i) => { const r = el.getBoundingClientRect(); const d = y >= r.top && y <= r.bottom ? 0 : Math.min(Math.abs(y - r.top), Math.abs(y - r.bottom)); if (d < bd) { bd = d; best = i; } }); return best; };
  const mv = e => {
    if (!drag) { if (Math.hypot(e.clientX - 0, 0) >= 0 && Math.abs(e.clientY - sy0) > 14) clearTimeout(tm); return; }
    e.preventDefault(); const y = e.clientY, g = gh.getBoundingClientRect();
    clearInterval(auto); const ov = gh.scrollHeight > gh.clientHeight + 2;
    if (ov && (y < g.top + 28 || y > g.bottom - 28)) auto = setInterval(() => { gh.scrollTop += y < g.top + 28 ? -9 : 9; setHov(pickAt(y)); }, 30);
    setHov(pickAt(y));
  };
  const end = e => {
    document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', end);
    clearTimeout(tm); clearInterval(auto);
    if (!drag) return; const i = hov, c = cur; drag = false;
    if (i >= 0 && e.type === 'pointerup' && Math.abs(e.clientY - sy0) > 6) {
      const [kind, k] = c.items[i]; gh.hidden = true; hov = -1; if (openCat) closePanel();
      const t = document.createElement('button'); t.hidden = true; if (kind === 'tool') t.dataset.tool = k; else t.dataset.act = k; document.body.appendChild(t); t.click(); t.remove();
    } else setTimeout(() => { gh.hidden = true; hov = -1; }, 400);
  };
  $('#cats').addEventListener('pointerdown', e => {
    const b = e.target.closest('[data-cat]'); if (!b) return; shown = false; drag = false; sy0 = e.clientY;
    document.addEventListener('pointermove', mv); document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end);
    tm = setTimeout(() => {
      const c = CATS.find(x => x.k === b.dataset.cat); if (!c || !c.items) return;
      shown = true; drag = true; cur = c; hov = -1; if (navigator.vibrate) try { navigator.vibrate(15); } catch (_) { }
      gh.innerHTML = c.items.map(([, , ic, t]) => `<span><b>${ic}</b>${t}</span>`).join(''); gh.scrollTop = 0;
      const r = b.getBoundingClientRect(); gh.hidden = false;
      const w = gh.offsetWidth; gh.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px'; gh.style.bottom = (innerHeight - r.top + 8) + 'px';
    }, 350);
  });
  $('#cats').addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
  $('#cats').addEventListener('click', e => { if (shown) { e.stopPropagation(); e.preventDefault(); shown = false; } }, true);
  $('#cats').addEventListener('contextmenu', e => e.preventDefault());
})();

// ================= صوت التوقيع + تقرير المنفذ + أعمدة + فلل متعددة + سجل الأوامر =================
function speak(t) {
  if (!S.set.voice) return;
  try { const u = new SpeechSynthesisUtterance(t); u.lang = 'ar-EG'; u.rate = 1.0; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (_) { }
}
// جملة التوجيه حسب اتجاه الموبايل: قدام/ورا/يمين/شمال
function voiceGuide() {
  const g = S.gps, t = g && g.target; if (!S.set.voice || !t || t.line || !g.pos) return;
  const now = Date.now(); if (now - (NAV.spokeT || 0) < 3200) return;
  const dE = t.x - g.pos.e, dN = t.y - g.pos.n, d = Math.hypot(dE, dN), hd = NAV.head;
  const tol = S.set.tol || 0.05;
  let msg;
  if (d <= tol) msg = 'وصلت. قول سجل';
  else {
    const brg = Math.atan2(dE, dN), rel = hd != null ? brg - hd * Math.PI / 180 : brg;
    const f = d * Math.cos(rel), r = d * Math.sin(rel);
    const q = v => Math.abs(v) >= 1 ? `${Math.abs(v).toFixed(1)} متر` : `${Math.round(Math.abs(v) * 100)} سنتي`;
    const parts = [];
    if (hd != null || true) { if (Math.abs(f) >= 0.02) parts.push(`${f > 0 ? (hd != null ? 'قدام' : 'شمال') : (hd != null ? 'ورا' : 'جنوب')} ${q(f)}`); if (Math.abs(r) >= 0.02) parts.push(`${r > 0 ? (hd != null ? 'يمين' : 'شرق') : (hd != null ? 'شمال' : 'غرب')} ${q(r)}`); }
    msg = d > 20 ? `فاضل ${Math.round(d)} متر` : parts.join('، ');
  }
  if (msg === NAV.lastMsg && now - (NAV.spokeT || 0) < 9000) return;
  NAV.lastMsg = msg; NAV.spokeT = now; speak(msg);
}
{ const o = navUpdate; navUpdate = function () { o(); try { voiceGuide(); } catch (_) { } }; }
async function voiceToggle() { S.set.voice = !S.set.voice; saveSet(); toast(S.set.voice ? '🔊 التوجيه الصوتي شغال' : '🔇 التوجيه الصوتي اتقفل'); if (S.set.voice) { speak('التوجيه الصوتي شغال'); } syncVoiceBtn(); }
function syncVoiceBtn() { const b = $('#nvVoice'); if (b) b.textContent = S.set.voice ? '🔊' : '🔇'; }
// ---------- تقرير المنفذ مقابل التصميم ----------
function asbRows() {
  const tol = S.set.tol || 0.05;
  return (S.asb || []).map(a => { const dE = a.e - a.tx, dN = a.n - a.ty, d = Math.hypot(dE, dN); return { ...a, dE, dN, d, ok: d <= tol }; });
}
function asbCanvas(R, tol) {
  const W0 = 1000, rh = 34, H0 = 150 + rh * (R.length + 2), c = document.createElement('canvas'); c.width = W0; c.height = H0; const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W0, H0); x.fillStyle = '#000'; x.direction = 'rtl'; x.textAlign = 'right';
  x.font = 'bold 30px sans-serif'; x.fillText('تقرير المنفذ مقابل التصميم', W0 - 30, 50);
  x.font = '20px sans-serif'; x.fillText(`${baseName()} — ${new Date().toLocaleDateString('ar-EG')} — التولرانس ${tol * 100} سم — ${R.filter(r => r.ok).length} من ${R.length} في التولرانس`, W0 - 30, 88);
  const cols = [['النقطة', 970], ['ΔE (سم)', 770], ['ΔN (سم)', 620], ['الفرق (سم)', 470], ['الدقة±م', 320], ['الحالة', 170]]; let y = 140;
  x.font = 'bold 20px sans-serif'; x.fillStyle = '#e8eef2'; x.fillRect(20, y - 26, W0 - 40, rh); x.fillStyle = '#000'; for (const [t, cx] of cols) x.fillText(t, cx, y); y += rh;
  x.font = '19px sans-serif';
  for (const r of R) { if (!r.ok) { x.fillStyle = '#fde8e8'; x.fillRect(20, y - 26, W0 - 40, rh); } x.fillStyle = r.ok ? '#0a6b3a' : '#b00020';
    const v = [String(r.id).replace(/@.*/, ''), (r.dE * 100).toFixed(1), (r.dN * 100).toFixed(1), (r.d * 100).toFixed(1), r.acc != null ? Number(r.acc).toFixed(1) : '—', r.ok ? '✓ مقبول' : '✗ خارج'];
    cols.forEach(([, cx], i) => { x.fillStyle = i === 5 ? (r.ok ? '#0a6b3a' : '#b00020') : '#000'; x.fillText(v[i], cx, y); }); y += rh; }
  return c;
}
async function asbReport() {
  const R = asbRows(); const tol = S.set.tol || 0.05;
  if (!R.length) return sheet('📋 تقرير المنفذ', '<p>لسه مفيش نقط متسجلة. وقّع نقطة بالـ GPS واضغط «⏺ سجّل هنا» وهتتحفظ مقارنة بالتصميم لوحدها.</p><p class="muted">ملحوظة: دقة الموبايل متر تقريباً — للسنتي محتاج جهاز GNSS/RTK خارجي.</p>');
  const bad = R.filter(r => !r.ok), mx = Math.max(...R.map(r => r.d));
  const s = sheet('📋 تقرير المنفذ مقابل التصميم', `<div class="muted">التولرانس: <input id="asTol" type="number" step="0.5" value="${tol * 100}" style="width:70px"> سم</div>
   <div class="res"><div><span>عدد النقط</span><b>${R.length}</b></div><div><span>في التولرانس</span><b>${R.length - bad.length}</b></div><div><span>خارج التولرانس</span><b style="color:${bad.length ? '#ff6b6b' : 'inherit'}">${bad.length}</b></div><div><span>أكبر فرق</span><b>${(mx * 100).toFixed(1)} سم</b></div></div>
   <div style="max-height:34vh;overflow:auto;font-size:13px">${R.map(r => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0;border-bottom:1px solid var(--line);color:${r.ok ? 'inherit' : '#ff6b6b'}"><span dir="ltr">${U.esc(String(r.id).replace(/@.*/, ''))}</span><span dir="ltr">ΔE ${(r.dE * 100).toFixed(1)} ΔN ${(r.dN * 100).toFixed(1)} = ${(r.d * 100).toFixed(1)}</span></div>`).join('')}</div>
   <div class="menu" style="margin-top:10px"><button id="asPdf">📄 <span>PDF</span></button><button id="asCsv">📊 <span>CSV</span></button><button id="asClr">🗑️ <span>مسح السجل</span></button></div>`);
  s.querySelector('#asTol').onchange = e => { const v = parseFloat(e.target.value); if (v > 0) { S.set.tol = v / 100; saveSet(); asbReport(); } };
  s.querySelector('#asCsv').onclick = () => exportData(baseName() + '_asbuilt.csv', '﻿ID,Design E,Design N,Built E,Built N,dE,dN,Dist,Status\n' + R.map(r => [String(r.id).replace(/@.*/, ''), r.tx.toFixed(3), r.ty.toFixed(3), r.e.toFixed(3), r.n.toFixed(3), r.dE.toFixed(3), r.dN.toFixed(3), r.d.toFixed(3), r.ok ? 'OK' : 'OUT'].join(',')).join('\n'), 'text/csv');
  s.querySelector('#asPdf').onclick = () => { const cv = asbCanvas(R, tol), bytes = U.bytesFromB64(cv.toDataURL('image/jpeg', 0.92).split(',')[1]); exportData(baseName() + '_asbuilt.pdf', jpegPDF(bytes, cv.width, cv.height), 'application/pdf'); };
  s.querySelector('#asClr').onclick = async () => { if (!confirm('مسح كل سجل المنفذ؟')) return; S.asb = []; saveProjectSoon(); closeSheet(); toast('اتمسح'); };
}
// ---------- أعمدة ----------
function colsAt(x, y) {
  const D = S.D, out = [];
  for (const P of D.polys) {
    if (!P.closed || !P.bb || P.gone) continue; const w = P.bb[2] - P.bb[0], h = P.bb[3] - P.bb[1];
    if (w < 0.15 || h < 0.15 || w > 2.5 || h > 2.5 || P.p.length / 2 > 40) continue;
    const cx = (P.bb[0] + P.bb[2]) / 2, cy = (P.bb[1] + P.bb[3]) / 2; if (Math.hypot(cx - x, cy - y) > Math.max(0.9, Math.max(w, h))) continue;
    out.push({ P, cx, cy, w, h });
  }
  return out;
}
function colCorners(c, tag) {
  const a = c.P.p, n = a.length / 2 - (a.length >= 4 && Math.abs(a[0] - a[a.length - 2]) < 1e-9 && Math.abs(a[1] - a[a.length - 1]) < 1e-9 ? 1 : 0), pts = [];
  for (let i = 0; i < n; i++) pts.push({ x: a[2 * i], y: a[2 * i + 1], id: `${tag}-${i + 1}` });
  return pts;
}
function columnsAsk(q, zone, mem, all) {
  const nq = normCmd(q); const RR = pickGrid([], zone); if (RR.err) return axesErr(RR);
  const I = gridIsects(RR, zone || villaName(RR.g, RR.a.x, RR.a.y));
  let sel = I;
  if (!all) { const pc = parseCmd(q).pts[0]; if (pc && pc.length >= 2) { sel = I.filter(i => (i.la === pc[0].lbl && i.lb === pc[1].lbl) || (i.la === pc[1].lbl && i.lb === pc[0].lbl)); } }
  if (!sel.length) return toast('مش لاقي التقاطع ده');
  const list = []; let n = 0;
  for (const i of sel) { const cs = colsAt(i.x, i.y).slice(0, 1); for (const c of cs) { n++; for (const pt of colCorners(c, `${i.la}${i.lb}`)) list.push(pt); } }
  if (!list.length) return toast('مفيش أعمدة مرسومة عند التقاطعات دي في اللوحة (العمود لازم يكون شكل مقفول صغير)', 5000);
  showPtsTable(`🏛️ أركان الأعمدة (${n})${zTxt(zone, mem)}`, list, [['عدد الأعمدة', String(n)]], { code: 'COL', src: 'أعمدة', file: 'columns' + (zone ? '_' + zone : '') });
}
// ---------- أكتر من فيلا ----------
function multiVillas(z1, z2, sdr) {
  const lo = Math.min(+z1, +z2), hi = Math.max(+z1, +z2); if (hi - lo > 60) return toast('المدى كبير — أقصى 60 فيلا');
  const list = [], miss = [];
  for (let z = lo; z <= hi; z++) { const zs = String(z), RR = pickGrid([], zs); if (RR.err) { miss.push(zs); continue; } for (const p of gridIsects(RR, zs, true)) list.push(p); }
  if (!list.length) return toast('مفيش فلل في المدى ده');
  showPtsTable(`🧾 جدول توقيع ${lo} ← ${hi}`, list, miss.length ? [['مش لاقي', miss.join(' ')]] : [], { code: 'AXIS', src: 'تقاطعات محاور', file: `stake_${lo}-${hi}`, sdr: !!sdr });
}
function askExtras2(q) {
  const nq = normCmd(q);
  const mv = nq.match(/(?:فلل|فيلات|فيلل|فلات)\s*(?:من)?\s*(\d{2,5})\s*(?:الي|لحد|ل|لغايه|-|to)\s*(\d{2,5})/);
  if (mv && /جدول|توقيع|وقع|تقاطع|كشف|sdr/i.test(nq)) { multiVillas(mv[1], mv[2], WANT_SDR.test(nq)); return true; }
  if (/(?:^|\s)(?:عمود|اعمده|الاعمده|اعمدة|عواميد|كولمن|column)/i.test(nq)) {
    const z = zoneMem(parseCmd(q).zone), all = /جدول|كل|جميع|الاعمده|اعمده|عواميد/.test(nq) && !(parseCmd(q).pts[0] || []).length;
    columnsAsk(q, z.zone, z.mem, all); return true;
  }
  if (/(?:تقرير|كشف)\s*(?:ال)?(?:منفذ|تنفيذ|as.?built)|(?:المنفذ|الفرق)\s*(?:عن|مقابل)?\s*(?:ال)?تصميم/i.test(nq)) { asbReport(); return true; }
  if (/(?:شغل|فتح|فعل|افتح)\s*(?:ال)?صوت|(?:ال)?توجيه\s*(?:ال)?صوتي|اتكلم معايا/.test(nq)) { if (!S.set.voice) voiceToggle(); return true; }
  if (/(?:اقفل|وقف|اكتم|بطل)\s*(?:ال)?صوت/.test(nq)) { if (S.set.voice) voiceToggle(); return true; }
  const tm = nq.match(/(?:ال)?(?:تولرانس|سماحيه)\s*(?:خليه|خليها|=|ب)?\s*(\d+(?:\.\d+)?)\s*(سم|مم|متر|م)?/);
  if (tm) { const v = parseFloat(tm[1]), m = tm[2] === 'مم' ? v / 1000 : (tm[2] === 'متر' || tm[2] === 'م' ? v : v / 100); S.set.tol = m; saveSet(); toast(`التولرانس بقى ${fmt(m * 100)} سم`); return true; }
  return false;
}
// ---------- سجل الأوامر ----------
function histRender() {
  const h = $('#qHist'); if (!h) return; const L = (S.set.hist || []).slice(0, 8);
  h.innerHTML = L.map((t, i) => `<button class="hc" data-i="${i}">${U.esc(t.length > 26 ? t.slice(0, 26) + '…' : t)}</button>`).join('');
  h.hidden = !L.length;
  h.querySelectorAll('.hc').forEach(b => { b.onclick = () => { $('#qaIn').value = L[+b.dataset.i]; $('#qaIn').focus(); }; });
}
function histPush(q) { q = q.trim(); if (!q) return; const L = (S.set.hist || []).filter(x => x !== q); L.unshift(q); S.set.hist = L.slice(0, 20); saveSet(); histRender(); }

// ================= أوامر إضافية: تنقل / عدّ / مساحة / نقطة لنقطة / طبقات / تطبيق =================
const NUMS_RE = '(?:[A-Za-z]{0,3}[-_]?\\d{1,6}[A-Za-z]?)';
function hideLayerWords(nq, show) {
  const D = S.D; if (!D) return false;
  const M = [[/تهشير|هاتش|hatch/, /hatch|hat|تهشير|pattern/i], [/ابعاد|dim/, /dim|ابعاد/i], [/كتابه|نصوص|text|txt/, /text|txt|annot|كتاب|نص/i], [/نقط|بوينت/, /point|pnt|نقط|node/i], [/خلفيه|صوره|image/, /image|raster|خلف|bg/i], [/كنتور|منسوب|contour/, /contour|كنتور|elev/i]];
  const m = nq.match(/(?:طبقه|طبقة|layer)\s+(.+)$/);
  let rx = null, nm = '';
  for (const [k, r] of M) if (k.test(nq)) { rx = r; nm = k.source.split('|')[0]; break; }
  if (!rx && m) { const w = m[1].trim(); if (w) { rx = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); nm = w; } }
  if (!rx) return false;
  let n = 0; layPush(); D.layers.forEach(l => { if (rx.test(l.name)) { l.visible = show; n++; } });
  if (!n) { toast(`مفيش طبقات اسمها قريب من «${nm}»`, 4000); return true; }
  redraw(); toast(`${show ? 'اتظهر' : 'اتخفى'} ${n} طبقة (${nm})`); return true;
}
function villaZoom(zone) {
  const RR = pickGrid([], zone); if (RR.err) return axesErr(RR);
  const b = RR.G.bb; zoomToXY((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, Math.max(b[2] - b[0], b[3] - b[1]) * 1.2);
  const F = gridFams(RR.g, RR.a); S.flash = null;
  showResult(`📍 فيلا ${zone}`, [['محاور الحروف', F.lets.map(f => f.lbl).join(' ') || '—'], ['محاور الأرقام', F.nums.map(f => f.lbl).join(' ') || '—']], [{ t: 'تمام', pri: true, fn: hideResult }, { t: '🧾 جدول التقاطعات', fn: () => { hideResult(); askExtras('جدول توقيع فيلا ' + zone); } }]);
}
function axesList(zone, mem) {
  const RR = pickGrid([], zone); if (RR.err) return axesErr(RR);
  const F = gridFams(RR.g, RR.a);
  showResult(`📐 محاور${zTxt(zone, mem)}`, [['محاور الحروف', `${F.lets.length}:  ${F.lets.map(f => f.lbl).join('  ')}`], ['محاور الأرقام', `${F.nums.length}:  ${F.nums.map(f => f.lbl).join('  ')}`], ['عدد التقاطعات', String(F.lets.length * F.nums.length)]],
    [{ t: 'تمام', pri: true, fn: hideResult }, { t: '📐 مسافات وأقطار', fn: () => { hideResult(); gridSquare(zone, mem); } }]);
}
// مساحة مستطيل المحاور (أو بين محورين حروف ومحورين أرقام)
function areaAsk(q, zone, mem) {
  const nq = normCmd(q), RR = pickGrid([], zone); if (RR.err) return axesErr(RR);
  const F = gridFams(RR.g, RR.a), c = parseCmd(q), labs = [...new Set(c.singles.map(e => e.lbl).concat((c.pts[0] || []).map(e => e.lbl)))];
  let L = F.lets, N = F.nums;
  const sel = labs.map(l => ({ l, f: F.lets.concat(F.nums).find(f => f.lbl === l) })).filter(o => o.f);
  const sl = sel.filter(o => !isNumL(o.l)).map(o => o.f), sn = sel.filter(o => isNumL(o.l)).map(o => o.f);
  if (sl.length >= 2) L = [sl[0], sl[sl.length - 1]]; if (sn.length >= 2) N = [sn[0], sn[sn.length - 1]];
  if (L.length < 2 || N.length < 2) return toast('محتاج محورين حروف ومحورين أرقام على الأقل');
  const l0 = L[0], l1 = L[L.length - 1], n0 = N[0], n1 = N[N.length - 1], X = (l, n) => offX(l.a, 0, n.a, 0);
  const P = [X(l0, n0), X(l0, n1), X(l1, n1), X(l1, n0)]; if (P.some(v => !v)) return toast('المحاور مش بتتقاطع');
  let A = 0; for (let i = 0; i < 4; i++) { const a = P[i], b = P[(i + 1) % 4]; A += a.x * b.y - b.x * a.y; } A = Math.abs(A) / 2;
  S.flash = P.concat([P[0]]); const xs = P.map(v => v.x), ys = P.map(v => v.y); zoomToXY((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.3);
  showResult(`⬠ مساحة المحاور${zTxt(zone, mem)}`, [['الحدود', `⁦${l0.lbl}→${l1.lbl}  /  ${n0.lbl}→${n1.lbl}⁩`], ['المساحة', `${fmt(A)} م²`], ['الطول', fmt(U.dist2(P[0], P[1])) + ' م'], ['العرض', fmt(U.dist2(P[1], P[2])) + ' م']], [{ t: 'تمام', pri: true, fn: hideResult }]);
}
function angleAsk(q, zone, mem) {
  const RR = pickGrid([], zone); if (RR.err) return axesErr(RR);
  const F = gridFams(RR.g, RR.a), c = parseCmd(q), labs = [...new Set(c.singles.map(e => e.lbl).concat((c.pts[0] || []).map(e => e.lbl)))];
  let a = F.lets[0], b = F.nums[0]; const f = l => F.lets.concat(F.nums).find(x => x.lbl === l);
  if (labs.length >= 2 && f(labs[0]) && f(labs[1])) { a = f(labs[0]); b = f(labs[1]); }
  if (!a || !b) return toast('مش لاقي المحورين');
  const u = axU(a.a), v = axU(b.a), ang = Math.acos(Math.min(1, Math.abs(u.ux * v.ux + u.uy * v.uy))) * 180 / Math.PI;
  showResult(`∠ الزاوية بين المحورين${zTxt(zone, mem)}`, [['المحوران', `⁦${a.lbl} و ${b.lbl}⁩`], ['الزاوية', `${(90 - Math.abs(90 - ang)).toFixed(4)}°`], ['الانحراف عن 90°', `${(Math.abs(90 - ang) * 3600).toFixed(1)}″`]], [{ t: 'تمام', pri: true, fn: hideResult }]);
}
function ptToPt(a, b, zone) {
  const A = findPointNo(a, zone).list[0], B = findPointNo(b, zone).list[0];
  if (!A || !B) return toast(`مش لاقي نقطة ${!A ? a : b}`, 4000);
  const dx = B.x - A.x, dy = B.y - A.y, d = Math.hypot(dx, dy);
  S.flash = [A, B]; zoomToXY((A.x + B.x) / 2, (A.y + B.y) / 2, Math.max(d * 1.4, 6));
  const az = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  showResult(`↔ نقطة ⁦${a}⁩ ← ⁦${b}⁩${zTxt(zone, false)}`, [['المسافة', `${fmt(d)} م`], ['ΔE', fmt(dx)], ['ΔN', fmt(dy)], ['الاتجاه (Azimuth)', `${az.toFixed(4)}°`], ['ΔZ', A.z != null && B.z != null && A.z && B.z ? fmt(B.z - A.z) : '—']],
    [{ t: 'تمام', pri: true, fn: hideResult }, { t: 'إضافة بُعد', fn: () => { snapshot(); S.objs.push({ t: 'dim', a: { x: A.x, y: A.y }, b: { x: B.x, y: B.y }, off: 14 / S.view.s }); changed(); hideResult(); } }]);
}
function askExtras3(q) {
  const nq = normCmd(q);
  // أوامر التطبيق
  if (/^\s*(?:احفظ|حفظ|سيف|save)(?:\s+(?:ال)?(?:مشروع|شغل|لوحه))?\s*$/.test(nq)) { if (S.pid) { saveProject(true); toast('✓ اتحفظ'); } else toast('مفيش مشروع مفتوح'); return true; }
  if (/^\s*(?:تراجع|ارجع|رجعني|ارجع خطوه|خطوه لورا|الغي اخر حاجه|الغي اخر امر|امسح اخر حاجه|undo|امسح الاوفست|الغي الاوفست|امسح اخر اوفست)\s*$/.test(nq)) { undo(); return true; }
  if (/^\s*(?:اعاده|اعد|كرر|redo|خطوه لقدام)\s*$/.test(nq)) { redoF(); return true; }
  // طبقات
  if (/(?:^|\s)(?:اخفي|شيل|اطفي|اقفل|اخفى)\s+(?:ال)?(?:تهشير|ابعاد|كتابه|نصوص|نقط|خلفيه|كنتور|طبقه\s+\S+)/.test(nq) && !/الا|ماعدا/.test(nq)) return hideLayerWords(nq, false);
  if (/(?:^|\s)(?:اظهر|ورجع|شغل|افتح|فتح|رجع)\s+(?:ال)?(?:تهشير|ابعاد|كتابه|نصوص|نقط|خلفيه|كنتور|طبقه\s+\S+)/.test(nq)) return hideLayerWords(nq, true);
  const qNoPt = q.replace(/(?:ال|ل|لل|ب)?(?:نقطه|نقطة|نقط|نقاط|بوينت|point)\s*(?:رقم|نمرة)?\s*[A-Za-z]{0,3}\s?[-_]?\s?\d{1,6}[A-Za-z]?/gi, ' ');
  const c0 = parseCmd(qNoPt), zm = zoneMem(c0.zone);
  // نقطة لنقطة
  const pp = [...nq.matchAll(/(?:ال)?(?:نقطه|نقط|بوينت|point)\s*(?:رقم)?\s*([A-Za-z]{0,3}\s?[-_]?\s?\d{1,6}[A-Za-z]?)/g)].map(m => m[1].replace(/\s/g, ''));
  if (pp.length >= 2 && /مسافه|كام|بعد|بين|ابعد|قيس|زاويه|اتجاه/.test(nq)) { const z = nq.match(/(?:في|ف)\s*(?:فيلا|مبني)?\s*(\d{3,5})\s*$/); ptToPt(pp[0], pp[1], z ? z[1] : zm.zone); return true; }
  // أقرب محور لنقطة / النقطة دي فين
  if (pp.length === 1 && /اقرب|فين|مكان|بالنسبه|متأفسه|بعد.*عن/.test(nq) && /محور|اكس|مكان|بالنسبه|اقرب/.test(nq)) { const R = findPointNo(pp[0], zm.zone).list[0]; if (R) { const r = describePos(R.x, R.y); S.flash = [R]; zoomToXY(R.x, R.y, 10); showResult(`📍 نقطة ⁦${pp[0]}⁩`, posRows(r), [{ t: 'تمام', pri: true, fn: hideResult }]); return true; } }
  const hasLab = c0.singles.length || c0.pts.length;
  // تنقل: فيلا بس
  const go = /(?:^|\s)(?:ركز|زووم|زوم|zoom|وديني|ودني|روح|روحلي|اعرض|اعرضلي|ورينا|ورني|وريني|ورينى|شوفلي|فين|وصلني)(?:\s|$)/.test(nq);
  if (go && !hasLab && zm.zone && !/نقطه|بوينت/.test(nq)) { villaZoom(zm.zone); return true; }
  if (go && pp.length === 1 && !hasLab) { pointNoAsk(pp[0], zm.zone, zm.mem); return true; }
  // عدّ / قايمة المحاور
  if (/(?:كام|عدد|ايه|قايمه|جدول|اسامي|كل)\s*(?:ال)?(?:محاور|محور|اكسات|اكس)/.test(nq) && !/افست|مزاح|ازاح|فلتر|نقط|مع|بين|-/.test(nq)) { axesList(zm.zone, zm.mem); return true; }
  // مساحة
  if (/(?:ال)?مساح[هة]?/.test(nq) && /فيلا|مبني|عماره|محاور|بين|اكس/.test(nq) && !/اراضي|منسوب|كميات|فلتر/.test(nq)) { areaAsk(q, zm.zone, zm.mem); return true; }
  if (/زاويه|زاوية/.test(nq) && /محور|محورين|اكس|بين/.test(nq)) { angleAsk(q, zm.zone, zm.mem); return true; }
  // ملف SDR لفيلا
  if (WANT_SDR.test(nq) && zm.zone && !/فست|مزاح|ازاح/.test(nq) && !/فلل|فيلات|فيلل/.test(nq)) {
    const RR = pickGrid([], zm.zone); if (RR.err) { axesErr(RR); return true; }
    const list = gridIsects(RR, zm.zone); if (!list.length) { toast('مفيش تقاطعات'); return true; }
    showPtsTable(`🧾 تقاطعات المبنى${zTxt(zm.zone, zm.mem)}`, list, [], { code: 'AXIS', src: 'تقاطعات محاور', file: 'stake_' + zm.zone, sdr: true }); return true;
  }
  return false;
}
