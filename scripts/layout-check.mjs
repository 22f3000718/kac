// Layout and contrast check of the app (production build) at 1440x900 and 390x844, in every mode and state, with the
// math layer off and on where it matters. In each state:
//  - text boxes (the client rects of every visible text node) must not intersect each other;
//  - text boxes and boxed components (the sound tile, the hint, the toast) must not intersect a drawn shape (the
//    outlines the modes report through window.__app.shapes(), projected to the page);
//  - no text may be clipped: inside the viewport, inside every ancestor that clips without scrolling, and not cut by
//    an ellipsis;
//  - every text meets WCAG AA contrast (4.5:1, or 3:1 for large text) against its effective background (the
//    composited backgrounds of its ancestors over the page colour; text over the stage sits on the page colour, and
//    the shape check keeps it off the drums). Disabled controls are exempt, as in WCAG.
// Usage: npm run check:layout
import { openPage, sleep } from './cdp.mjs';

const PROBE = `(() => {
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
  const walker = document.createTreeWalker(document.getElementById('app'), NodeFilter.SHOW_TEXT);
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
  const boxes = [...document.querySelectorAll('.tile, .hint, .toast')].filter((e) => !e.closest('[hidden]') && opacityOf(e) > 0.05).map((e) => { const r = e.getBoundingClientRect(); return { name: e.className.split(' ')[0], x: r.left, y: r.top, w: r.width, h: r.height }; });
  return { texts, boxes, shapes: window.__app.shapes(), W, H };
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

let ok = true;
let states = 0;
const problems = [];
async function verify(page, label, expectFail = false) {
  if (!expectFail) states++;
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
    ok = false;
    problems.push(label);
  }
}

for (const v of [
  { tag: '1440x900', width: 1440, height: 900, dpr: 1, mobile: false },
  { tag: '390x844', width: 390, height: 844, dpr: 3, mobile: true },
]) {
  const page = await openPage('index.html?seed=1&order=1', ['--autoplay-policy=no-user-gesture-required', `--window-size=${v.width},${v.height}`, '--ignore-gpu-blocklist']);
  try {
    await page.call('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile });
    if (v.mobile) await page.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.call('Page.reload');
    await sleep(500);
    await page.waitFor('window.__app && window.__app.ready', 30_000);
    const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const math = async (on) => {
      if ((await page.evaluate('window.__app.math')) !== on) await click('#math-toggle');
      await sleep(150);
    };
    const r = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
    const touch = (type, x, y) => page.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const down = (x, y) => (v.mobile ? touch('touchStart', x, y) : mouse('mouseMoved', x, y).then(() => mouse('mousePressed', x, y)));
    const move = (x, y) => (v.mobile ? touch('touchMove', x, y) : mouse('mouseMoved', x, y));
    const up = (x, y) => (v.mobile ? touch('touchEnd') : mouse('mouseReleased', x, y));
    const tap = async (x, y) => {
      await down(x, y);
      await up(x, y);
    };
    const tag = (s) => `${v.tag} ${s}`;

    await sleep(2600);
    await verify(page, tag('draw: first screen (intro)'));
    const R = Math.min(r.w, r.h);
    const cx = r.x + r.w / 2, cy = r.y + (r.h - 90) / 2;
    const pts = Array.from({ length: 73 }, (_, i) => [cx + R * 0.32 * Math.cos((2 * Math.PI * i) / 72), cy + R * 0.25 * Math.sin((2 * Math.PI * i) / 72)]);
    await down(...pts[0]);
    for (const p of pts.slice(1)) await move(...p);
    await up(...pts.at(-1));
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);
    await tap(cx, cy);
    await sleep(1500);
    await verify(page, tag('draw: drum ringing'));
    await math(true);
    await verify(page, tag('draw: drum, math layer'));
    await math(false);
    const arc = pts.slice(0, 30);
    await down(arc[0][0], arc[0][1] - R * 0.6);
    for (const p of arc.slice(1)) await move(p[0], p[1] - R * 0.6);
    await up(arc.at(-1)[0], arc.at(-1)[1] - R * 0.6);
    await sleep(400);
    await verify(page, tag('draw: rejected stroke with its message'));

    await click('[data-mode="hear"]');
    await page.waitFor('window.__app.hear.hiddenReady', 60_000);
    await sleep(400);
    await verify(page, tag('hear: step 1, listen'));
    await click('#listen');
    await sleep(300);
    await click('#investigate');
    await sleep(3500);
    await verify(page, tag('hear: searches running'));
    await page.waitFor('window.__app.hear.investigation && window.__app.hear.investigation.done', 240_000);
    await sleep(500);
    await verify(page, tag('hear: verdict'));
    await click('#reveal');
    await sleep(1500);
    await verify(page, tag('hear: revealed'));
    await math(true);
    await verify(page, tag('hear: revealed, math layer'));
    if (v.mobile) {
      await click('#sheet-peek');
      await sleep(300);
      await verify(page, tag('hear: bottom sheet open, math layer'));
      await click('#sheet-peek');
    }
    await math(false);

    await click('[data-mode="iso"]');
    await page.waitFor('window.__app.iso.done', 60_000);
    await click('#strike-both');
    await sleep(500);
    await verify(page, tag('iso: the pair'));
    await math(true);
    await verify(page, tag('iso: the pair, math layer'));
    await math(false);
    for (const kind of ['gww', 'decoy']) {
      await click(`[data-view="${kind}"]`);
      await sleep(300);
      await page.waitFor(`window.__app.iso.check && window.__app.iso.check.kind === "${kind}" && window.__app.iso.check.done`, 120_000);
      await sleep(400);
      await verify(page, tag(`iso: ${kind} candidates`));
      await click('#iso-reveal');
      await sleep(300);
      await verify(page, tag(`iso: ${kind} candidates revealed`));
      if (v.mobile) {
        await click('#sheet-peek');
        await sleep(300);
        await verify(page, tag(`iso: ${kind} bottom sheet open`));
        await click('#sheet-peek');
      }
    }
    // Negative controls: a label planted on a shape, two overlapping labels and low-contrast text must be caught.
    await page.evaluate(`(() => {
      const p = window.__app.shapes()[0];
      let x = 0, y = 0; for (let i = 0; i < p.length; i += 2) { x += p[i]; y += p[i + 1]; } x /= p.length / 2; y /= p.length / 2;
      const s = document.getElementById('stage').getBoundingClientRect();
      const add = (text, dx, dy, color) => { const d = document.createElement('div'); d.className = 'lbl control'; d.textContent = text; d.style.left = (x - s.left + dx) + 'px'; d.style.top = (y - s.top + dy) + 'px'; if (color) d.style.color = color; document.getElementById('stage').append(d); };
      add('control on a shape', 0, 0);
      add('control overlap A', 0, 60);
      add('control overlap B', 10, 64);
      add('control low contrast', 0, -80, '#2a2f38');
    })()`);
    const caught = await verify(page, 'controls', true);
    await page.evaluate("document.querySelectorAll('.control').forEach((e) => e.remove())");
    const hit = (re) => caught.some((m) => re.test(m));
    const controls = [hit(/"control on a shape" overlaps shape/), hit(/"control overlap A" overlaps "control overlap B"/), hit(/"control low contrast" contrast/)];
    console.log(`control (${v.tag}): planted label on a shape ${controls[0] ? 'caught' : 'NOT caught'}; overlapping labels ${controls[1] ? 'caught' : 'NOT caught'}; low contrast ${controls[2] ? 'caught' : 'NOT caught'}`);
    ok &&= controls.every(Boolean);
  } finally {
    await page.close();
  }
}
console.log(`${states} states checked${problems.length ? `; failing: ${problems.join(', ')}` : ''}`);
console.log(ok ? 'LAYOUT CHECK PASS' : 'LAYOUT CHECK FAIL');
process.exitCode = ok ? 0 : 1;
