// قراءة DWG عبر libredwg-web (WebAssembly)
const VER = '0.7.4';
const CDN = `https://cdn.jsdelivr.net/npm/@mlightcad/libredwg-web@${VER}`;
let inst = null, modRef = null;

async function loadLib(progress) {
  if (inst) return inst;
  const tries = [];
  try {
    const BASE = new URL('../', import.meta.url).href;
    const r = await fetch(BASE + 'vendor/libredwg.json', { cache: 'no-store' });
    if (r.ok) {
      const cfg = await r.json();
      tries.push({ entry: new URL(cfg.entry, BASE).href, wasm: cfg.wasmDir ? new URL(cfg.wasmDir, BASE).href : undefined });
    }
  } catch { }
  tries.push({ entry: CDN + '/+esm', wasm: CDN + '/wasm/' });
  let lastErr;
  for (const t of tries) {
    try {
      progress && progress('تحميل محرك DWG…');
      const m = await import(/* @vite-ignore */ t.entry);
      const L = m.LibreDwg || (m.default && m.default.LibreDwg) || m.default;
      inst = await L.create(t.wasm);
      modRef = m;
      return inst;
    } catch (e) { lastErr = e; console.warn('libredwg load failed', t, e); }
  }
  throw new Error('تعذر تحميل محرك DWG (يحتاج إنترنت أول مرة). ' + (lastErr && lastErr.message || ''));
}

export async function parseDWG(buffer, progress) {
  const lib = await loadLib(progress);
  progress && progress('قراءة ملف DWG…');
  await new Promise(r => setTimeout(r, 30));
  const FT = (modRef && modRef.Dwg_File_Type) || {};
  const ptr = lib.dwg_read_data(buffer, FT.DWG ?? 0);
  if (ptr == null) throw new Error('الملف غير مدعوم أو تالف');
  const db = lib.convert(ptr);
  try { lib.dwg_free(ptr); } catch { }
  return fromDb(db);
}

function arr(x) { if (!x) return []; if (Array.isArray(x)) return x; if (x.entries) return arr(x.entries); if (typeof x === 'object') return Object.values(x); return []; }

function fromDb(db) {
  const out = { layers: [], blocks: {}, entities: [], angDeg: false };
  const T = db.tables || {};
  for (const l of arr(T.LAYER || T.layer)) {
    if (!l || !l.name) continue;
    const ci = l.colorIndex ?? l.color ?? 7;
    const fl = l.flag ?? l.standardFlag ?? 0;
    out.layers.push({ name: l.name, colorIndex: Math.abs(ci | 0) || 7, off: !!(l.off || ci < 0), frozen: !!(l.frozen || (fl & 1)), trueColor: l.trueColor ?? l.rgb });
  }
  for (const b of arr(T.BLOCK_RECORD || T.blockRecord)) {
    if (!b || !b.name) continue;
    const nm = b.name;
    if (/^\*model_space$/i.test(nm) || /^\*paper_space/i.test(nm)) continue;
    out.blocks[nm] = { name: nm, handle: String(b.handle ?? b.objectHandle ?? ''), basePoint: b.basePoint || b.origin || b.insertionPoint || { x: 0, y: 0 }, entities: arr(b.entities) };
  }
  let ents = arr(db.entities);
  if (!ents.length) {
    const ms = arr(T.BLOCK_RECORD).find(b => /^\*model_space$/i.test(b.name || ''));
    if (ms) ents = arr(ms.entities);
  }
  // استبعاد اللاي أوت (paper space) — نعرض الموديل بس
  const hk = h => h == null ? '' : String(typeof h === 'object' ? (h.value ?? h.handle ?? h.ref ?? '') : h).replace(/^0x/i, '').replace(/^0+/, '').toUpperCase();
  const brs = arr(T.BLOCK_RECORD || T.blockRecord);
  const psH = new Set(), msH = new Set();
  for (const b of brs) {
    const nm = b && b.name || '';
    const h = hk(b.handle ?? b.objectHandle ?? b.ownerHandle);
    if (!h) continue;
    if (/^\*model_space$/i.test(nm)) msH.add(h); else if (/^\*paper_space/i.test(nm)) psH.add(h);
  }
  const own = e => hk(e.ownerBlockRecordSoftId ?? e.ownerHandle ?? e.owner);
  let list = ents.filter(e => e && !e.inPaperSpace && !e.isInPaperSpace && !e.paperSpace && e.isVisible !== false);
  if (psH.size) list = list.filter(e => !psH.has(own(e)));
  if (msH.size) {
    const withOwn = list.filter(e => own(e));
    if (withOwn.length > list.length * 0.8) {
      const onlyMs = list.filter(e => msH.has(own(e)));
      if (onlyMs.length >= Math.max(5, list.length * 0.2)) list = onlyMs;
    }
  }
  out.entities = list;
  // كشف وحدة الزوايا
  let deg = false;
  for (const e of out.entities) {
    if (e.type === 'ARC' && (Math.abs(e.startAngle) > 6.3 || Math.abs(e.endAngle) > 6.3)) { deg = true; break; }
  }
  out.angDeg = deg;
  return out;
}

// قراءة DWG في Worker عشان الشاشة ما تتجمدش (والعدّاد يفضل شغال). لو Worker مش متاح بنرجع للقراءة العادية.
export async function parseDWGAsync(buffer, progress) {
  if (typeof Worker === 'undefined' || typeof document === 'undefined') return parseDWG(buffer, progress);
  let w;
  try { w = new Worker(new URL('./dwgworker.js', import.meta.url), { type: 'module' }); } catch { return parseDWG(buffer, progress); }
  const keep = buffer.slice(0);
  try {
    return await new Promise((res, rej) => {
      let started = false;
      w.onmessage = ev => { const d = ev.data || {}; if (d.t === 'p') { started = true; progress && progress(d.m); } else if (d.t === 'ok') { started = true; res(d.src); } else if (d.t === 'err') rej(Object.assign(new Error(d.m), { fromWorker: true })); };
      w.onerror = e => { rej(new Error('worker:' + (e && e.message || 'failed'))); };
      w.postMessage({ buf: buffer }, [buffer]);
      setTimeout(() => { if (!started) rej(new Error('worker:no-start')); }, 20000);
    });
  } catch (e) {
    if (e && e.fromWorker) throw e;
    console.warn('dwg worker failed, inline fallback', e);
    return parseDWG(keep, progress);
  } finally { try { w.terminate(); } catch { } }
}

// تجهيز المحرك في الخلفية عشان فتح اللوحة يبقى أسرع
export function warmup() { return loadLib().catch(() => { }); }
