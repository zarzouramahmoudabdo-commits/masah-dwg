// التحديث التلقائي: محتوى الويب (version.json) + APK (GitHub Releases)
import { OWNER, REPO, RELEASE_TAG } from './config.js';
import { isNative, installApk, onApkProgress } from './native.js';

export async function remoteVersion() {
  const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('version');
  return (await r.json()).v;
}
export async function applyUpdate() {
  // نمسح ملفات التطبيق بس ونسيب محرك DWG متخزن (كبير)
  try { for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) if (!/\/vendor\/|jsdelivr/.test(r.url)) await c.delete(r); } } catch { }
  try { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map(r => r.unregister())); } catch { }
  location.reload();
}
// auto=true: مرة واحدة لكل جلسة
export async function checkWeb(manual, toast) {
  try {
    const v = await remoteVersion();
    if (v && v !== window.APP_VERSION) {
      if (!manual) { if (sessionStorage.getItem('upd_once') === v) return; sessionStorage.setItem('upd_once', v); }
      toast && toast('جاري تنزيل التحديث الجديد…');
      setTimeout(applyUpdate, 600);
      return true;
    }
    manual && toast && toast('✓ أنت على أحدث إصدار (' + window.APP_VERSION + ')');
  } catch { manual && toast && toast('تعذر الاتصال للتحقق من التحديث'); }
  return false;
}
export function installedBuild() {
  const q = new URLSearchParams(location.search);
  if (q.get('nh')) { const v = { n: +q.get('apk') || 0, nh: q.get('nh') }; try { localStorage.setItem('x_inst', JSON.stringify(v)); } catch { } return v; }
  try { return JSON.parse(localStorage.getItem('x_inst') || 'null'); } catch { return null; }
}
export async function latestApk() {
  const r = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${RELEASE_TAG}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('release ' + r.status);
  const j = await r.json();
  const m = /build\s+(\d+)\s+native\s+([0-9a-f]+)/i.exec(j.body || '');
  const a = (j.assets || []).find(x => /\.apk$/i.test(x.name));
  return { n: m ? +m[1] : 0, nh: m ? m[2] : '', url: a ? a.browser_download_url : null };
}
export async function apkUpdateAvailable() {
  if (!isNative()) return null;
  const i = installedBuild(); if (!i) return null;
  try { const l = await latestApk(); if (l.nh && l.url && l.nh !== i.nh) return l; } catch { }
  return null;
}
export async function doInstallApk(url, toast) {
  onApkProgress(e => toast && toast('تنزيل التحديث… ' + (e.p ?? '') + '%'));
  toast && toast('جاري تنزيل التطبيق الجديد…');
  try { const r = await installApk(url); if (r && r.needPermission) toast && toast('اسمح بالتثبيت من هذا المصدر ثم اضغط تحديث مرة أخرى'); }
  catch (e) { toast && toast('فشل التنزيل: ' + (e.message || e)); }
}
