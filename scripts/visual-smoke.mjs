// Drives visual.html in headless Chrome with the renderer running: taps, frame timing and tap-to-sound latency.
// Usage: npm run smoke:visual [-- screenshot-dir]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPage, sleep } from './cdp.mjs';

const shots = process.argv[2];
const page = await openPage('dev/visual.html', ['--autoplay-policy=no-user-gesture-required', '--window-size=1400,1000', '--ignore-gpu-blocklist']);
try {
  await page.waitFor('window.__visual.ready || window.__visual.error');
  const err = await page.evaluate('window.__visual.error');
  if (err) throw new Error(err);
  const rect = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const click = async (fx, fy) => {
    const x = rect.x + rect.w * fx;
    const y = rect.y + rect.h * fy;
    await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
  };
  await sleep(1500);
  await page.evaluate('window.__visual.frameMs.length = 0; window.__visual.intervals.length = 0');
  // Square: relaxed taps, then 20 taps within 1 s.
  for (let i = 0; i < 12; i++) {
    await click(0.42 + 0.16 * ((i * 0.37) % 1), 0.35 + 0.3 * ((i * 0.61) % 1));
    await sleep(150);
    if (i === 1) await shot('square-live.png');
  }
  for (let i = 0; i < 20; i++) {
    await click(0.42 + 0.16 * ((i * 0.23) % 1), 0.35 + 0.3 * ((i * 0.71) % 1));
    await sleep(45);
  }
  // GWW pair: alternate drums.
  await page.evaluate("document.getElementById('p-gww').click()");
  await sleep(200);
  for (let i = 0; i < 12; i++) {
    await click(i % 2 ? 0.75 : 0.25, 0.45 + 0.1 * ((i * 0.37) % 1));
    await sleep(150);
    if (i === 3) await shot('gww-live.png');
  }
  await sleep(600);
  await page.evaluate("document.getElementById('v-mode').click(); document.getElementById('mode').value = '5'");
  await sleep(400);
  await shot('gww-mode5.png');
  const s = await page.evaluate('({ taps: window.__visual.taps, frameMs: window.__visual.frameMs, intervals: window.__visual.intervals, sent: window.__visual.sent, missed: window.__visual.missed, renderer: window.__visual.renderer })');
  const q = (xs, p) => {
    const a = [...xs].sort((u, v) => u - v);
    return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
  };
  console.log(await page.evaluate('navigator.userAgent'));
  console.log(`WebGL renderer: ${s.renderer}`);
  console.log(`clicks: ${s.sent} struck, ${s.missed} missed the drum; strikes acknowledged: ${s.taps.length}`);
  console.log(`frames: ${s.intervals.length}, rAF interval median ${q(s.intervals, 0.5).toFixed(2)} ms (${(1000 / q(s.intervals, 0.5)).toFixed(1)} fps), p95 ${q(s.intervals, 0.95).toFixed(2)} ms, max ${Math.max(...s.intervals).toFixed(2)} ms`);
  console.log(`main-thread frame work: median ${q(s.frameMs, 0.5).toFixed(3)} ms, p95 ${q(s.frameMs, 0.95).toFixed(3)} ms, p99 ${q(s.frameMs, 0.99).toFixed(3)} ms, max ${Math.max(...s.frameMs).toFixed(3)} ms`);
  const gated = s.taps.map((t) => t.tapToRenderMs + t.baseLatencyMs);
  console.log(`tap to sound excluding device output (renderer active): median ${q(gated, 0.5).toFixed(2)} ms, max ${Math.max(...gated).toFixed(2)} ms`);
  const ok = s.taps.length === s.sent && s.sent >= 40 && q(s.intervals, 0.5) < 17.5 && q(s.frameMs, 0.95) < 4 && q(gated, 0.5) < 20;
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  await page.close();
}
