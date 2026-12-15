// Worker: قراءة DWG بعيد عن الشاشة
import { parseDWG } from './dwg.js';
self.onmessage = async ev => {
  try {
    const src = await parseDWG(ev.data.buf, m => self.postMessage({ t: 'p', m }));
    self.postMessage({ t: 'ok', src });
  } catch (e) { self.postMessage({ t: 'err', m: String(e && e.message || e) }); }
};
