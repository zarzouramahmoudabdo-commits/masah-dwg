// قارئ DXF بسيط يُخرج نفس شكل بيانات libredwg-web (أسماء حقول dxf-json)
export function parseDXF(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = parseInt(lines[i].trim(), 10);
    if (isNaN(c)) { i--; continue; }
    pairs.push([c, lines[i + 1]]);
  }
  const out = { layers: [], blocks: {}, entities: [], angDeg: true };
  let i = 0;
  const n = pairs.length;
  function readObj() { // يقرأ كائن يبدأ عند 0 حالي
    const type = pairs[i][1].trim(); const codes = []; i++;
    while (i < n && pairs[i][0] !== 0) { codes.push(pairs[i]); i++; }
    return { type, codes };
  }
  while (i < n) {
    const [c, v] = pairs[i];
    if (c === 0 && v.trim() === 'SECTION') {
      i++; const name = pairs[i] && pairs[i][1].trim(); i++;
      if (name === 'TABLES') parseTables();
      else if (name === 'BLOCKS') parseBlocks();
      else if (name === 'ENTITIES') out.entities = parseEntities('ENDSEC');
      else skipTo('ENDSEC');
    } else i++;
  }
  return out;

  function skipTo(t) { while (i < n && !(pairs[i][0] === 0 && pairs[i][1].trim() === t)) i++; i++; }
  function parseTables() {
    while (i < n) {
      if (pairs[i][0] !== 0) { i++; continue; }
      const t = pairs[i][1].trim();
      if (t === 'ENDSEC') { i++; return; }
      if (t === 'LAYER') {
        const o = readObj(); const g = grp(o.codes);
        if (g[2] != null) {
          const col = parseInt(g[62] ?? 7, 10); const fl = parseInt(g[70] ?? 0, 10);
          out.layers.push({ name: g[2].trim(), colorIndex: Math.abs(col), off: col < 0, frozen: !!(fl & 1), trueColor: g[420] != null ? +g[420] : undefined });
        }
      } else i++;
    }
  }
  function parseBlocks() {
    while (i < n) {
      if (pairs[i][0] !== 0) { i++; continue; }
      const t = pairs[i][1].trim();
      if (t === 'ENDSEC') { i++; return; }
      if (t === 'BLOCK') {
        const o = readObj(); const g = grp(o.codes);
        const name = (g[2] || g[3] || '').trim();
        const ents = parseEntities('ENDBLK');
        out.blocks[name] = { name, basePoint: { x: +g[10] || 0, y: +g[20] || 0 }, entities: ents };
      } else i++;
    }
  }
  function parseEntities(endTag) {
    const ents = []; let poly = null; let ins = null;
    while (i < n) {
      if (pairs[i][0] !== 0) { i++; continue; }
      const t = pairs[i][1].trim();
      if (t === endTag) { i++; if (endTag === 'ENDBLK') readObjSafe(); return ents; }
      if (t === 'ENDSEC') { return ents; }
      const o = readObj();
      if (o.type === 'VERTEX' && poly) {
        const g = grp(o.codes); const fl = parseInt(g[70] ?? 0, 10);
        if (!(fl & 16)) poly.vertices.push({ x: +g[10] || 0, y: +g[20] || 0, z: +g[30] || 0, bulge: +g[42] || 0 });
        continue;
      }
      if (o.type === 'SEQEND') { poly = null; ins = null; continue; }
      if (o.type === 'ATTRIB') { const e = toEnt('TEXT', o.codes); if (e && !(e._flag & 1)) ents.push(e); continue; }
      const e = toEnt(o.type, o.codes);
      if (!e) continue;
      ents.push(e);
      if (e.type === 'POLYLINE') poly = e;
    }
    return ents;
  }
  function readObjSafe() { while (i < n && pairs[i][0] !== 0) i++; }
}

function grp(codes) { const g = {}; for (const [c, v] of codes) if (g[c] === undefined) g[c] = v; return g; }
const P = (x, y) => ({ x: +x || 0, y: +y || 0 });

function toEnt(type, codes) {
  const g = grp(codes);
  const e = { type, layer: (g[8] ?? '0').trim(), colorIndex: g[62] != null ? parseInt(g[62], 10) : 256 };
  if (g[420] != null) e.trueColor = +g[420];
  if (+g[67] === 1) e.inPaperSpace = true;
  switch (type) {
    case 'LINE': e.startPoint = P(g[10], g[20]); e.endPoint = P(g[11], g[21]); break;
    case 'POINT': e.position = { ...P(g[10], g[20]), z: +g[30] || 0 }; break;
    case 'CIRCLE': e.center = P(g[10], g[20]); e.radius = +g[40]; break;
    case 'ARC': e.center = P(g[10], g[20]); e.radius = +g[40]; e.startAngle = +g[50] || 0; e.endAngle = +g[51] || 0; break;
    case 'LWPOLYLINE': {
      e.flag = parseInt(g[70] ?? 0, 10); e.vertices = []; let cur = null;
      for (const [c, v] of codes) {
        if (c === 10) { cur = { x: +v, y: 0, bulge: 0 }; e.vertices.push(cur); }
        else if (c === 20 && cur) cur.y = +v;
        else if (c === 42 && cur) cur.bulge = +v;
      }
      break;
    }
    case 'POLYLINE': e.flag = parseInt(g[70] ?? 0, 10); e.vertices = []; break;
    case 'TEXT': case 'ATTDEF':
      if (type === 'ATTDEF') return null;
      e.type = 'TEXT'; e.startPoint = P(g[10], g[20]); e.endPoint = g[11] != null ? P(g[11], g[21]) : null;
      e.text = g[1] ?? ''; e.textHeight = +g[40] || 1; e.rotation = +g[50] || 0;
      e.halign = parseInt(g[72] ?? 0, 10); e.valign = parseInt(g[73] ?? g[74] ?? 0, 10); e._flag = parseInt(g[70] ?? 0, 10);
      break;
    case 'MTEXT': {
      let t = ''; for (const [c, v] of codes) if (c === 3) t += v; t += g[1] ?? '';
      e.insertionPoint = P(g[10], g[20]); e.text = t; e.textHeight = +g[40] || 1; e.rotation = +g[50] || 0;
      if (g[11] != null) e.direction = P(g[11], g[21]);
      e.attachmentPoint = parseInt(g[71] ?? 1, 10);
      break;
    }
    case 'INSERT':
      e.name = (g[2] ?? '').trim(); e.insertionPoint = P(g[10], g[20]);
      e.xScale = g[41] != null ? +g[41] : 1; e.yScale = g[42] != null ? +g[42] : 1; e.rotation = +g[50] || 0;
      e.columnCount = parseInt(g[70] ?? 1, 10) || 1; e.rowCount = parseInt(g[71] ?? 1, 10) || 1;
      e.columnSpacing = +g[44] || 0; e.rowSpacing = +g[45] || 0;
      break;
    case 'DIMENSION': e.name = (g[2] ?? '').trim(); break;
    case 'ELLIPSE':
      e.center = P(g[10], g[20]); e.majorAxisEndPoint = P(g[11], g[21]); e.axisRatio = +g[40] || 1;
      e.startAngle = +g[41] || 0; e.endAngle = g[42] != null ? +g[42] : Math.PI * 2; break;
    case 'SPLINE': {
      e.flag = parseInt(g[70] ?? 0, 10); e.degree = parseInt(g[71] ?? 3, 10);
      e.knots = []; e.controlPoints = []; e.fitPoints = []; let cp = null, fp = null;
      for (const [c, v] of codes) {
        if (c === 40) e.knots.push(+v);
        else if (c === 10) { cp = { x: +v, y: 0 }; e.controlPoints.push(cp); }
        else if (c === 20 && cp) cp.y = +v;
        else if (c === 11) { fp = { x: +v, y: 0 }; e.fitPoints.push(fp); }
        else if (c === 21 && fp) fp.y = +v;
      }
      break;
    }
    case 'SOLID': case '3DFACE': case 'TRACE':
      e.points = [P(g[10], g[20]), P(g[11], g[21]), P(g[13], g[23]), P(g[12], g[22])];
      if (type === '3DFACE') e.points = [P(g[10], g[20]), P(g[11], g[21]), P(g[12], g[22]), P(g[13], g[23])];
      break;
    default: return null;
  }
  return e;
}
