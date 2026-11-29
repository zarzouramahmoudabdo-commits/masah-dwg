// جسر الأوامر الأصلية (أندرويد) — SurveyFiles plugin
import { b64FromBytes, bytesFromB64, download } from './util.js';
const C = () => window.Capacitor;
export const isNative = () => { try { return !!(C() && C().isNativePlatform && C().isNativePlatform()); } catch { return false; } };
function call(method, args = {}) {
  const c = C();
  if (c.nativePromise) return c.nativePromise('SurveyFiles', method, args);
  return c.Plugins.SurveyFiles[method](args);
}
export function hasPlugin() {
  try { const c = C(); return isNative() && !!(c.nativePromise || (c.Plugins && c.Plugins.SurveyFiles)); } catch { return false; }
}
export async function getPendingFile() {
  if (!hasPlugin()) return null;
  try {
    const r = await call('getPending');
    if (r && r.has) return { name: r.name || 'file', bytes: bytesFromB64(r.data) };
  } catch (e) { console.warn(e); }
  return null;
}
export function onFileOpened(cb) {
  if (!hasPlugin()) return;
  try {
    const c = C();
    if (c.Plugins && c.Plugins.SurveyFiles && c.Plugins.SurveyFiles.addListener) c.Plugins.SurveyFiles.addListener('fileOpened', cb);
    else if (c.addListener) c.addListener('SurveyFiles', 'fileOpened', cb);
  } catch (e) { console.warn(e); }
}
export function onApkProgress(cb) {
  try { const c = C(); if (c.Plugins && c.Plugins.SurveyFiles) c.Plugins.SurveyFiles.addListener('apkProgress', cb); } catch { }
}
// mode: 'save' | 'share'
export async function saveFile(name, data, mime, mode = 'save') {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (!hasPlugin()) { download(name, new Blob([bytes], { type: mime }), mime); return { web: true }; }
  const b64 = b64FromBytes(bytes);
  return call(mode === 'share' ? 'shareFile' : 'saveFile', { name, data: b64, mime });
}
export function installApk(url) { return call('installApk', { url }); }
export async function keepAwake(on) {
  if (!hasPlugin()) return false;
  try { const r = await call('keepAwake', { on: !!on }); return !!(r && r.ok); } catch { return false; }
}
