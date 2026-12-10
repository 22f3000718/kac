// Drives the app's story like a visitor: open the page fresh, start the story from the hero, and do each step's action
// (tap the drum, draw a shape, tap it, listen, investigate, reveal, strike both). onStep(label) runs at every step, for
// checks and screenshots. Used by story-smoke.mjs and layout-check.mjs.
import { openPage, sleep } from './cdp.mjs';

export const SIZES = {
  desktop: { tag: '1440x900', width: 1440, height: 900, dpr: 1, mobile: false },
  phone: { tag: '390x844', width: 390, height: 844, dpr: 3, mobile: true },
};

export async function openApp(v, { reduce = false, path = 'index.html?seed=1&order=1' } = {}) {
  const page = await openPage(path, ['--autoplay-policy=no-user-gesture-required', `--window-size=${v.width},${v.height}`, '--ignore-gpu-blocklist']);
  await page.call('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile });
  if (v.mobile) await page.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (reduce) await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.call('Page.reload');
  await sleep(500);
  await page.waitFor('window.__app && (window.__app.ready || window.__app.error)', 30_000);
  const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
  const touch = (type, x, y) => page.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const down = (x, y) => (v.mobile ? touch('touchStart', x, y) : mouse('mouseMoved', x, y).then(() => mouse('mousePressed', x, y)));
  const move = (x, y) => (v.mobile ? touch('touchMove', x, y) : mouse('mouseMoved', x, y));
  const up = (x, y) => (v.mobile ? touch('touchEnd') : mouse('mouseReleased', x, y));
  const h = {
    page,
    v,
    click: (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`),
    tap: async (x, y) => {
      await down(x, y);
      await up(x, y);
    },
    stroke: async (pts) => {
      await down(...pts[0]);
      for (const p of pts.slice(1)) await move(...p);
      await up(...pts.at(-1));
    },
    state: () => page.evaluate('({ story: window.__app.story, mode: window.__app.mode, hero: window.__app.hero, errors: window.__app.drawErrors.length })'),
    band: () => page.evaluate("document.getElementById('band-main').innerText"),
    // The middle of the area where shapes go: below the band, above the strip.
    stage: () => page.evaluate(`(() => { const c = document.getElementById('gl').getBoundingClientRect(); const b = document.getElementById('band').offsetHeight; const s = document.getElementById('strip').offsetTop; return { x: c.left + c.width / 2, y: c.top + (b + s) / 2, w: c.width, h: s - b }; })()`),
    // The centroid of the first drawn shape (page px).
    shapeCentre: () => page.evaluate(`(() => { const p = window.__app.shapes()[0]; if (!p) return null; let x = 0, y = 0; for (let i = 0; i < p.length; i += 2) { x += p[i]; y += p[i + 1]; } return [x / (p.length / 2), y / (p.length / 2)]; })()`),
    waitStep: (id, ms = 60_000) => page.waitFor(`window.__app.story.step === ${JSON.stringify(id)}`, ms),
    close: () => page.close(),
  };
  return h;
}

// A closed blob (star-shaped), or a thick U (not star-shaped), in page px.
export function shapePoints(kind, cx, cy, R) {
  const pts = [];
  if (kind === 'blob') {
    for (let i = 0; i <= 90; i++) {
      const t = (2 * Math.PI * i) / 90;
      const w = 1 + 0.1 * Math.sin(2 * t + 1) + 0.09 * Math.sin(3 * t + 2) + 0.03 * Math.sin(5 * t + 0.5);
      pts.push([cx + R * w * Math.cos(t), cy + 0.92 * R * w * Math.sin(t)]);
    }
    return pts;
  }
  // A U with parallel inner walls: no point inside sees both walls' outer sides, so its kernel is empty. R is the
  // half-width; the arms are thick enough (0.6 R, at least 100 px) for the size limit even on a phone.
  const W = R, H = 1.4 * R, T = Math.max(100, 0.6 * R);
  const corners = [[-W, -H / 2], [-W + T, -H / 2], [-W + T, H / 2 - T], [W - T, H / 2 - T], [W - T, -H / 2], [W, -H / 2], [W, H / 2], [-W, H / 2]];
  for (let i = 0; i <= corners.length; i++) {
    const [x0, y0] = corners[i % corners.length], [x1, y1] = corners[(i + 1) % corners.length];
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 8));
    for (let k = 0; k < n && !(i === corners.length && k > 0); k++) pts.push([cx + x0 + ((x1 - x0) * k) / n, cy + y0 + ((y1 - y0) * k) / n]);
  }
  return pts;
}

// Plays the story from the hero. kind: the shape drawn in Chapter 1. until: the last step to play ('end' plays it all).
export async function playStory(h, { kind = 'blob', onStep = async () => {}, until = 'end' } = {}) {
  const { page } = h;
  await page.waitFor('window.__app.hero', 10_000);
  await sleep(1500);
  await onStep('hero');
  await h.click('#hero-story');
  await h.waitStep('tap');
  await page.waitFor('window.__app.shapes().length > 0', 20_000);
  await sleep(1400);
  await onStep('tap');
  const c0 = await h.shapeCentre();
  await h.tap(c0[0], c0[1]);
  await h.waitStep('draw', 10_000);
  await sleep(300);
  await onStep('draw');
  if (until === 'draw') return;
  const s = await h.stage();
  const R = kind === 'c' ? Math.min(0.44 * s.w, 0.34 * s.h, 230) : Math.min(0.3 * s.w, 0.36 * s.h, 210);
  await h.stroke(shapePoints(kind, s.x - (h.v.mobile ? 0 : 120), s.y, R));
  await h.waitStep('notes', 30_000);
  await page.waitFor('window.__app.draw.level === "fine"', 30_000);
  await sleep(500);
  const c1 = await h.shapeCentre();
  await h.tap(c1[0], c1[1]);
  await sleep(700);
  await onStep('notes');
  await h.click('#story-next');
  await h.waitStep('listen');
  await page.waitFor('window.__app.hear.hiddenReady', 60_000);
  await sleep(400);
  await onStep('listen');
  if (until === 'listen') return;
  await h.click('#story-action');
  await h.waitStep('investigate', 10_000);
  await sleep(300);
  await onStep('investigate');
  await h.click('#story-action');
  await sleep(3500);
  await onStep('investigating');
  await h.waitStep('reveal', 240_000);
  await sleep(400);
  await onStep('reveal');
  await h.click('#story-action');
  await sleep(1500);
  await onStep('revealed');
  await h.click('#story-next');
  await h.waitStep('pair');
  await page.waitFor("!document.getElementById('story-action').disabled", 60_000);
  await sleep(300);
  await onStep('pair');
  await h.click('#story-action');
  await h.waitStep('payoff', 10_000);
  await sleep(300);
  await onStep('payoff');
  await h.click('#story-next');
  await h.waitStep('end');
  await sleep(300);
  await onStep('end');
}
