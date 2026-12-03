// Rendering performance of the app (production build) in headless Chrome at 1440x900: the full pipeline (HDR target,
// 4x MSAA, 5-level bloom, tone map) while a drum rings and the pointer moves, at device pixel ratio 1 and 2. Reports
// rendered frames per second, main-thread work per frame, long tasks (PerformanceObserver) and tap-to-sound latency.
// Then forces slow frames (window.__app.debug.slowFrameMs) and checks that the adaptive quality steps down to the
// lowest tier (DPR 1, no bloom).
// Usage: npm run perf:app
import { openPage, sleep } from './cdp.mjs';

const LONGTASKS = `(() => {
  const tasks = [];
  Object.defineProperty(window, '__longTasks', { value: tasks });
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) tasks.push({ start: e.startTime, ms: e.duration }); }).observe({ type: 'longtask', buffered: true }); } catch {}
})();`;
const q = (xs, p) => {
  const a = [...xs].sort((u, v) => u - v);
  return a.length ? a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))] : NaN;
};
let ok = true;
const check = (cond, what) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  ok &&= !!cond;
};

async function open(dpr) {
  const page = await openPage('index.html', ['--autoplay-policy=no-user-gesture-required', '--window-size=1440,900', '--ignore-gpu-blocklist']);
  await page.call('Page.enable');
  await page.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: dpr, mobile: false });
  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: LONGTASKS });
  await page.call('Page.reload');
  await sleep(500);
  await page.waitFor('window.__app && (window.__app.ready || window.__app.error)', 30_000);
  await page.waitFor('window.__app.render.pipeline === "hdr" || window.__app.render.note', 10_000);
  const r = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const mouse = (type, x, y, buttons = 1) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons } : {}) });
  const tap = async (x, y) => {
    await mouse('mouseMoved', x, y, 0);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  };
  return { page, r, mouse, tap };
}

async function ringing(dpr) {
  const { page, r, mouse, tap } = await open(dpr);
  try {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, R = Math.min(r.w, r.h);
    const pts = Array.from({ length: 73 }, (_, i) => {
      const t = (2 * Math.PI * i) / 72;
      const w = 1 + 0.12 * Math.sin(3 * t) + 0.06 * Math.cos(5 * t);
      return [cx + R * 0.3 * w * Math.cos(t), cy + R * 0.25 * w * Math.sin(t)];
    });
    const lt0 = await page.evaluate('performance.now()');
    await mouse('mouseMoved', ...pts[0], 0);
    await mouse('mousePressed', ...pts[0]);
    for (const p of pts.slice(1)) await mouse('mouseMoved', ...p);
    await mouse('mouseReleased', ...pts.at(-1));
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);
    await tap(cx, cy);
    await page.waitFor('window.__app.draw.tilted', 5000);
    const t0 = await page.evaluate('performance.now()');
    const taps0 = await page.evaluate('window.__app.sound.taps.length');
    for (let i = 0; i < 20; i++) {
      await tap(cx + R * 0.15 * Math.cos(i * 2.4), cy + R * 0.1 * Math.sin(i * 2.4));
      for (let k = 0; k < 6; k++) {
        await mouse('mouseMoved', r.x + r.w * (0.3 + 0.4 * ((i * 6 + k) % 11) / 10), r.y + r.h * (0.3 + 0.4 * ((i * 6 + k) % 7) / 6), 0);
        await sleep(45);
      }
    }
    const s = await page.evaluate(`(() => { const t0 = ${t0}; const L = window.__app.render.log; const i = L.at.findIndex((t) => t >= t0); return { at: L.at.slice(i), work: L.work.slice(i), now: performance.now(), render: { ...window.__app.render, log: null }, taps: window.__app.sound.taps.slice(${taps0}), long: window.__longTasks.filter((e) => e.start >= ${lt0}), renderer: (() => { const gl = document.createElement('canvas').getContext('webgl2'); const e = gl && gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown'; })() }; })()`);
    const iv = s.at.slice(1).map((t, i) => t - s.at[i]);
    const fps = (s.at.length - 1) / ((s.at.at(-1) - s.at[0]) / 1000);
    const lat = s.taps.map((t) => t.tapToRenderMs + t.baseLatencyMs);
    console.log(`DPR ${dpr} (${1440 * dpr}x${900 * dpr} backing, cap ${s.render.dpr}): ${s.render.pipeline}, ${s.render.samples}x MSAA, bloom ${s.render.bloomMips} levels, tier ${s.render.tier}; GPU ${s.renderer}`);
    console.log(`  ${s.at.length} frames: ${fps.toFixed(1)} fps rendered; interval median ${q(iv, 0.5).toFixed(1)} ms, p95 ${q(iv, 0.95).toFixed(1)} ms, max ${Math.max(...iv).toFixed(1)} ms`);
    console.log(`  main-thread work per frame: median ${q(s.work, 0.5).toFixed(2)} ms, p95 ${q(s.work, 0.95).toFixed(2)} ms, max ${Math.max(...s.work).toFixed(2)} ms`);
    console.log(`  tap to sound excluding device output: median ${q(lat, 0.5).toFixed(1)} ms, max ${Math.max(...lat).toFixed(1)} ms (${s.taps.length} taps)`);
    console.log(`  long tasks over 50 ms since the stroke began: ${s.long.length}${s.long.length ? ` (${s.long.map((e) => e.ms.toFixed(0)).join(', ')} ms)` : ''}`);
    console.log(`  main-thread steps over 8 ms: ${(await page.evaluate('JSON.stringify(window.__app.slow.map((e) => e.what + " " + e.ms.toFixed(0)))'))}`);
    return { fps, s, lat };
  } finally {
    await page.close();
  }
}

const one = await ringing(1);
check(one.s.render.pipeline === 'hdr' && one.s.render.bloomMips === 5 && one.s.render.tier === 0, 'DPR 1: full pipeline (HDR, bloom 5 levels, tier 0)');
check(one.fps >= 57, `DPR 1: ${one.fps.toFixed(1)} fps rendered (target 60)`);
check(q(one.lat, 0.5) < 20, `DPR 1: tap to sound median ${q(one.lat, 0.5).toFixed(1)} ms (M3: 16.8 ms)`);
const two = await ringing(2);
check(two.fps >= 57 || two.s.render.tier > 0, `DPR 2: ${two.fps.toFixed(1)} fps at tier ${two.s.render.tier}`);

// Long tasks during interaction: drawing, tapping and mode switches (first visits included), after the page has
// settled (audio is built in idle time once the intro has played). PerformanceObserver 'longtask', with
// long-animation-frame entries for attribution.
{
  const { page, r, mouse, tap } = await open(1);
  try {
    await page.evaluate(`(() => { const f = []; Object.defineProperty(window, '__loaf', { value: f }); new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.duration > 50) f.push({ start: e.startTime, ms: e.duration, scripts: e.scripts.map((s) => (s.invoker || '') + ' ' + Math.round(s.duration) + ' ms') }); }).observe({ type: 'long-animation-frame' }); })()`);
    await sleep(4000);
    const t0 = await page.evaluate('performance.now()');
    const marks = [];
    const mark = async (what) => marks.push({ what, at: await page.evaluate('performance.now()') });
    const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const cx = r.x + r.w / 2 - 250, cy = r.y + r.h / 2;
    await mark('drawing');
    await mouse('mouseMoved', cx + 170, cy, 0);
    await mouse('mousePressed', cx + 170, cy);
    for (let i = 1; i <= 64; i++) await mouse('mouseMoved', cx + 170 * Math.cos((2 * Math.PI * i) / 64), cy + 130 * Math.sin((2 * Math.PI * i) / 64));
    await mouse('mouseReleased', cx + 170, cy);
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);
    await mark('tapping');
    for (let i = 0; i < 10; i++) {
      await tap(cx + 40 * Math.cos(i), cy + 30 * Math.sin(i));
      await sleep(120);
    }
    await mark('switch to hear (first visit)');
    await click('[data-mode="hear"]');
    await page.waitFor('window.__app.hear.hiddenReady', 60_000);
    await mark('switch to iso (first visit)');
    await click('[data-mode="iso"]');
    await page.waitFor('window.__app.iso.done', 60_000);
    await click('#strike-both');
    await sleep(300);
    await mark('switch draw, hear, iso again');
    for (const m of ['draw', 'hear', 'iso', 'draw']) {
      await click(`[data-mode="${m}"]`);
      await sleep(600);
    }
    const end = await page.evaluate('performance.now()');
    const long = await page.evaluate(`window.__longTasks.filter((e) => e.start >= ${t0})`);
    const loaf = await page.evaluate(`window.__loaf.filter((e) => e.start >= ${t0})`);
    const phase = (t) => [...marks].reverse().find((m) => m.at <= t)?.what ?? 'before';
    console.log(`interaction (${((end - t0) / 1000).toFixed(1)} s: ${marks.map((m) => m.what).join(', ')}): long tasks over 50 ms: ${long.length}${long.length ? ` (${long.map((e) => `${e.ms.toFixed(0)} ms during ${phase(e.start)}`).join('; ')})` : ''}`);
    for (const f of loaf) console.log(`  long frame ${f.ms.toFixed(0)} ms during ${phase(f.start)}: ${f.scripts.join(', ')}`);
    console.log(`  main-thread steps over 8 ms: ${(await page.evaluate(`JSON.stringify(window.__app.slow.filter((e) => e.at >= ${t0}).map((e) => e.what + ' ' + e.ms.toFixed(0)))`))}`);
    check(long.length === 0, 'no long task over 50 ms during drawing, tapping and mode switches');
  } finally {
    await page.close();
  }
}

// Forced slow frames: 45 ms of busy work in every rendered frame.
{
  const { page } = await open(1);
  try {
    await page.waitFor('window.__app.render.pipeline === "hdr"', 10_000);
    const t0 = Date.now();
    await page.evaluate('window.__app.debug.slowFrameMs = 45');
    const steps = [];
    let last = 0;
    while (Date.now() - t0 < 12_000) {
      const t = await page.evaluate('window.__app.render.tier');
      if (t !== last) {
        steps.push(`tier ${t} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        last = t;
      }
      if (t === 2) break;
      await sleep(100);
    }
    const st = await page.evaluate('({ ...window.__app.render, log: null, w: document.getElementById("gl").width })');
    await page.evaluate('window.__app.debug.slowFrameMs = 0');
    console.log(`forced 45 ms frames: ${steps.join(', ') || 'no change'}; now DPR ${st.dpr}, bloom ${st.bloomMips} levels, canvas ${st.w} px wide`);
    check(st.tier === 2 && st.bloomMips === 0 && st.dpr === 1, 'adaptive quality steps down to DPR 1 without bloom under slow frames');
  } finally {
    await page.close();
  }
}
console.log(ok ? 'PERF PASS' : 'PERF FAIL');
process.exitCode = ok ? 0 : 1;
