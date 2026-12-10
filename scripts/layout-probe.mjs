// The layout and contrast probe shared by check:layout and the story smoke: text boxes, boxed components and the
// drawn shapes of one state of the page, checked for overlaps, clipping and WCAG AA contrast (see layout-check.mjs).
export const PROBE = `(() => {
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return [0, 0, 0, 0]; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const over = (top, a, base) => top.map((t, i) => (i < 3 ? t * a + base[i] * (1 - a) : 1));
  const opacityOf = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
  const page = parse(getComputedStyle(document.body).backgroundColor);
  const background = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 0) layers.push(c); }
    let base = page;
    for (const c of layers.reverse()) base = over(c, c[3], base);
    return base;
  };
  const W = innerWidth, H = innerHeight;
  const openSheet = document.querySelector('#side.open .side-box:not([hidden])');
  const sheet = openSheet ? (() => { const b = openSheet.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })() : null;
  const texts = [];
  const about = document.getElementById('about');
  const modal = about && about.open;
  const walker = document.createTreeWalker(modal ? about : document.getElementById('app'), NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode()); ) {
    const text = n.textContent.trim();
    if (!text) continue;
    const el = n.parentElement;
    if (el.closest('[hidden]') || el.closest('svg')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const op = opacityOf(el);
    if (op < 0.05) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    // Inside a scroll container only the part in its visible area is on screen (the rest is reached by scrolling).
    let view = null;
    for (let e = el.parentElement; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (/(auto|scroll)/.test(s.overflowX + s.overflowY)) { const b = e.getBoundingClientRect(); view = { x: b.left, y: b.top, w: b.width, h: b.height }; break; }
    }
    const clipTo = (r, v) => { const x = Math.max(r.x, v.x), y = Math.max(r.y, v.y); return { x, y, w: Math.min(r.x + r.w, v.x + v.w) - x, h: Math.min(r.y + r.h, v.y + v.h) - y }; };
    // Stage content under an open bottom sheet is covered by it.
    const stageEl = el.closest('#stage');
    let rects = [...range.getClientRects()].map((r) => ({ x: r.left, y: r.top, w: r.width, h: r.height })).map((r) => (view ? clipTo(r, view) : r)).filter((r) => r.w > 0.5 && r.h > 0.5);
    if (stageEl && sheet) rects = rects.filter((r) => !(r.x < sheet.x + sheet.w && r.x + r.w > sheet.x && r.y < sheet.y + sheet.h && r.y + r.h > sheet.y));
    if (!rects.length) continue;
    const fg = parse(cs.color);
    const bg = background(el);
    const col = over(fg, fg[3] * op, bg);
    const L1 = lum(col), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize), weight = +cs.fontWeight || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const disabled = !!el.closest(':disabled');
    // Clipping: a clipping (not scrolling) ancestor that cuts the text, the viewport, or an ellipsis.
    let clipped = '';
    for (const r of rects) {
      if (r.x < -0.5 || r.y < -0.5 || r.x + r.w > W + 0.5 || r.y + r.h > H + 0.5) clipped = 'outside the viewport';
      for (let e = el; e && !clipped; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (/(auto|scroll)/.test(s.overflowX + s.overflowY)) break;
        if (/(hidden|clip)/.test(s.overflowX + s.overflowY)) {
          const b = e.getBoundingClientRect();
          if (r.x < b.left - 0.5 || r.y < b.top - 0.5 || r.x + r.w > b.right + 0.5 || r.y + r.h > b.bottom + 0.5) clipped = 'cut by ' + (e.id || e.className || e.tagName);
        }
      }
    }
    if (!clipped && cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) clipped = 'truncated by an ellipsis';
    // Text in an open sheet lies over the stage and its shapes.
    texts.push({ text: text.slice(0, 48), rects, ratio, large, disabled, clipped, onTop: !!(sheet && el.closest('#side')) });
  }
  const boxes = [...document.querySelectorAll('.tile, .hint, .toast, #band-main .card')].filter((e) => !e.closest('[hidden]') && opacityOf(e) > 0.05).map((e) => { const r = e.getBoundingClientRect(); return { name: e.className.split(' ')[0], x: r.left, y: r.top, w: r.width, h: r.height }; });
  return { texts, boxes: modal ? [] : boxes, shapes: modal ? [] : window.__app.shapes(), W, H };
})()`;

const inter = (a, b, m = 0) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) - m) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) - m);
const segHitsRect = (x1, y1, x2, y2, r) => {
  // Liang-Barsky clip of the segment against the rect.
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  for (const [p, q] of [[-dx, x1 - r.x], [dx, r.x + r.w - x1], [-dy, y1 - r.y], [dy, r.y + r.h - y1]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
};
const inside = (poly, x, y) => {
  let c = false;
  for (let i = 0, j = poly.length / 2 - 1; i < poly.length / 2; j = i++) {
    const xi = poly[2 * i], yi = poly[2 * i + 1], xj = poly[2 * j], yj = poly[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const hitsShape = (r, poly) => {
  const n = poly.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (segHitsRect(poly[2 * i], poly[2 * i + 1], poly[2 * j], poly[2 * j + 1], r)) return true;
  }
  return inside(poly, r.x + r.w / 2, r.y + r.h / 2);
};

export function makeVerifier() {
  const result = { ok: true, states: 0, problems: [] };
  async function verify(page, label, expectFail = false) {
  if (!expectFail) result.states++;
  const s = await page.evaluate(PROBE);
  const bad = [];
  const T = s.texts;
  for (let i = 0; i < T.length; i++) {
    const t = T[i];
    if (t.clipped) bad.push(`"${t.text}" clipped (${t.clipped})`);
    if (!t.disabled && t.ratio < (t.large ? 3 : 4.5)) bad.push(`"${t.text}" contrast ${t.ratio.toFixed(2)}:1`);
    for (let j = i + 1; j < T.length; j++) for (const a of t.rects) for (const b of T[j].rects) if (inter(a, b, 0.5) > 1) bad.push(`"${t.text}" overlaps "${T[j].text}"`);
    if (!t.onTop) for (const a of t.rects) s.shapes.forEach((p, k) => hitsShape(a, p) && bad.push(`"${t.text}" overlaps shape ${k + 1}`));
  }
  for (const b of s.boxes) s.shapes.forEach((p, k) => hitsShape(b, p) && bad.push(`${b.name} box overlaps shape ${k + 1}`));
  const uniq = [...new Set(bad)];
  if (expectFail) return uniq;
  const worst = Math.min(...T.filter((t) => !t.disabled).map((t) => t.ratio));
  console.log(`${uniq.length ? 'FAIL' : 'ok  '} ${label}: ${T.length} text boxes, ${s.shapes.length} shapes, lowest contrast ${worst.toFixed(2)}:1${uniq.length ? '\n       ' + uniq.join('\n       ') : ''}`);
  if (uniq.length) {
    result.ok = false;
    result.problems.push(label);
  }
}
  return { verify, result };
}

