// The UI screenshot set from the production build (cdp.mjs builds dist/ and serves it with vite preview), at
// 1440x900 and at 390x844 (3x). Usage: npm run screens -- <out-dir> [desktop|phone]; KAC_MATH=1 turns the math layer on.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';


import { openPage, sleep } from './cdp.mjs';
const OUT = process.argv[2] ?? 'screens';
mkdirSync(OUT, { recursive: true });
const only = process.argv[3];

const VIEWS = [
  { tag: 'desktop-1440x900', width: 1440, height: 900, dpr: 1, mobile: false },
  { tag: 'phone-390x844', width: 390, height: 844, dpr: 3, mobile: true },
];

for (const v of VIEWS) {
  if (only && !v.tag.startsWith(only)) continue;
  const page = await openPage('index.html?seed=1&order=1', ['--autoplay-policy=no-user-gesture-required', `--window-size=${v.width},${v.height}`, '--ignore-gpu-blocklist', '--hide-scrollbars']);
  const log = [];
  try {
    await page.call('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile });
    if (v.mobile) await page.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.call('Page.reload');
    await sleep(500);
    await page.waitFor('window.__app && (window.__app.ready || window.__app.error)', 30_000);
    const err = await page.evaluate('window.__app.error');
    if (err) throw new Error(`app error: ${err}`);

    const shot = async (name) => {
      const file = `${name}--${v.tag}.png`;
      writeFileSync(join(OUT, file), Buffer.from((await page.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      const tall = await page.evaluate('document.documentElement.scrollHeight');
      if (tall > v.height + 1) {
        const full = `${name}--${v.tag}-fullpage.png`;
        const data = (await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: v.width, height: tall, scale: 1 } })).data;
        writeFileSync(join(OUT, full), Buffer.from(data, 'base64'));
        log.push(`${file} (+ ${full}, page ${tall} px tall)`);
      } else log.push(file);
      console.log('saved', file);
    };
    const rect = () => page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
    const touch = (type, x, y) => page.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const down = (x, y) => (v.mobile ? touch('touchStart', x, y) : mouse('mouseMoved', x, y).then(() => mouse('mousePressed', x, y)));
    const move = (x, y) => (v.mobile ? touch('touchMove', x, y) : mouse('mouseMoved', x, y));
    const up = (x, y) => (v.mobile ? touch('touchEnd') : mouse('mouseReleased', x, y));
    const tap = async (x, y) => {
      await down(x, y);
      await up(x, y);
    };
    const blob = (cx, cy, rx, ry, n = 72) =>
      Array.from({ length: n + 1 }, (_, i) => {
        const t = (2 * Math.PI * i) / n;
        const w = 1 + 0.12 * Math.sin(3 * t) + 0.06 * Math.cos(5 * t);
        return [cx + rx * w * Math.cos(t), cy + ry * w * Math.sin(t)];
      });

    // KAC_MATH=1: the whole set with "Show the math" on.
    if (process.env.KAC_MATH) await page.evaluate("document.getElementById('math-toggle').click()");

    // 1. First screen.
    await sleep(1200);
    await shot('01-first-screen');

    // 2. Draw, mid-stroke.
    let r = await rect();
    const R = Math.min(r.w, r.h);
    const pts = blob(r.x + r.w / 2, r.y + r.h / 2, R * 0.3, R * 0.25);
    await down(...pts[0]);
    const cut = Math.round(pts.length * 0.68);
    for (let i = 1; i < cut; i++) await move(...pts[i]);
    await sleep(250);
    await shot('02-draw-mid-stroke');
    for (let i = cut; i < pts.length; i++) await move(...pts[i]);
    await up(...pts.at(-1));
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);

    // 3. Ringing, tilted.
    await tap(r.x + r.w / 2 + R * 0.08, r.y + r.h / 2 + R * 0.05);
    await page.waitFor('window.__app.draw.tilted', 5000);
    await sleep(1400);
    await tap(r.x + r.w / 2 - R * 0.1, r.y + r.h / 2 - R * 0.04);
    await sleep(220);
    await shot('03-draw-ringing-tilted');

    // 4. A rejected stroke: an open arc.
    await sleep(2500);
    await click('#clear');
    await sleep(400);
    const arc = blob(r.x + r.w / 2, r.y + r.h / 2, R * 0.3, R * 0.25, 72).slice(0, 34);
    await down(...arc[0]);
    for (let i = 1; i < arc.length; i++) await move(...arc[i]);
    await up(...arc.at(-1));
    await sleep(400);
    const lastRun = await page.evaluate('window.__app.draw.runs.at(-1).outcome');
    log.push(`  rejected stroke outcome: ${lastRun}`);
    await shot('04-draw-rejected-open-stroke');

    // 5. Hear the shape: listen on the sound tile, investigate, reveal.
    await click('[data-mode="hear"]');
    await page.waitFor('window.__app.hear.hiddenReady', 60_000);
    await sleep(500);
    const tile = await page.evaluate(`(() => { const r = document.querySelector('.tile').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    for (let i = 0; i < 2; i++) await tap(tile.x + tile.w * (0.35 + 0.2 * i), tile.y + tile.h * 0.4);
    await sleep(250);
    await shot('05a-hear-before-investigate');
    await click('#investigate');
    await sleep(3500);
    await shot('05b-hear-searches-morphing');
    await page.waitFor('window.__app.hear.investigation && window.__app.hear.investigation.kind === "mystery" && window.__app.hear.investigation.done', 240_000);
    const inv = await page.evaluate('window.__app.hear.investigation');
    log.push(`  investigation: ${inv.verdict}, fits ${JSON.stringify(inv.fits)}, ${(inv.ms / 1000).toFixed(1)} s`);
    await sleep(600);
    await shot('05c-hear-verdict');
    await click('#reveal');
    await sleep(1400);
    await shot('05d-hear-verdict-revealed');

    // 6. The isospectral drums: the pair, struck together.
    await click('[data-mode="iso"]');
    await page.waitFor('window.__app.iso.done', 60_000);
    await sleep(500);
    await click('#strike-both');
    await sleep(300);
    await shot('06-isospectral-drums');

    // 7. Candidate checks (in the isospectral mode).
    await click('[data-view="gww"]');
    await sleep(300);
    await page.waitFor('window.__app.iso.check && window.__app.iso.check.kind === "gww" && window.__app.iso.check.done', 120_000);
    await sleep(600);
    await shot('07a-candidates-gww-pair');
    await click('[data-view="decoy"]');
    await sleep(300);
    await page.waitFor('window.__app.iso.check && window.__app.iso.check.kind === "decoy" && window.__app.iso.check.done', 120_000);
    await sleep(600);
    await shot('07b-candidates-with-decoy');

    const errs = await page.evaluate('window.__app.drawErrors');
    log.push(`  draw loop errors: ${errs.length}`);
  } finally {
    console.log(`== ${v.tag}\n${log.join('\n')}`);
    await page.close();
  }
}

// The story, step by step, at both sizes; the Chapter 2 fallback; the About panel; a shared link's prompt.
{
  const { openApp, playStory, SIZES } = await import('./story-driver.mjs');
  for (const size of ['desktop', 'phone']) {
    if (only && !SIZES[size].tag.startsWith(only === 'phone' ? '390' : only === 'desktop' ? '1440' : only)) continue;
    const tag = size === 'desktop' ? 'desktop-1440x900' : 'phone-390x844';
    const snap = async (h, name) => writeFileSync(join(OUT, `${name}--${tag}.png`), Buffer.from((await h.page.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    let n = 0;
    const h = await openApp(SIZES[size]);
    try {
      await playStory(h, { onStep: (id) => snap(h, `story-${String(n++).padStart(2, '0')}-${id}`) });
      await h.page.evaluate("document.getElementById('about-open').click()");
      await sleep(300);
      await snap(h, 'about');
    } finally {
      await h.close();
    }
    const f = await openApp(SIZES[size]);
    try {
      await playStory(f, { kind: 'c', until: 'listen' });
      await snap(f, 'story-fallback-not-star-shaped');
    } finally {
      await f.close();
    }
    // A real link: draw a drum, share it (into the address bar), open it fresh.
    const d = await openApp(SIZES[size]);
    let link = '';
    try {
      await d.page.waitFor('window.__app.hero', 10_000);
      await d.click('#hero-play');
      const st = await d.stage();
      const { shapePoints } = await import('./story-driver.mjs');
      await d.stroke(shapePoints('blob', st.x, st.y, Math.min(0.3 * st.w, 0.36 * st.h, 170)));
      await d.page.waitFor('window.__app.draw.level === "fine"', 30_000);
      await d.page.evaluate("navigator.clipboard.writeText = () => Promise.reject(new Error('no clipboard'))");
      await d.click('#share');
      await sleep(300);
      link = await d.page.evaluate('location.hash');
    } finally {
      await d.close();
    }
    const s = await openApp(SIZES[size], { path: `index.html${link}` });
    try {
      await sleep(800);
      await snap(s, 'shared-link');
    } finally {
      await s.close();
    }
  }
}
