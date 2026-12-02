// Drives mystery.html in headless Chrome: five hidden drums solved (time to solution, frame rate while the shape
// morphs), taps on the pad and the answer, reveal, then the GWW replay with both final drums tapped.
// Usage: npm run smoke:mystery [-- screenshot-dir]
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep } from './cdp.mjs';

const shots = process.argv[2];

async function cpuBusy(ms = 1000) {
  const t = (o) => o.times.user + o.times.nice + o.times.sys + o.times.irq + o.times.idle;
  const a = cpus();
  await sleep(ms);
  const b = cpus();
  let busy = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    total += t(b[i]) - t(a[i]);
    busy += t(b[i]) - t(a[i]) - (b[i].times.idle - a[i].times.idle);
  }
  return busy / total;
}

const page = await openPage('dev/mystery.html?seed=11', ['--autoplay-policy=no-user-gesture-required', '--window-size=1400,1000', '--ignore-gpu-blocklist']);
try {
  await page.waitFor('window.__mystery.ready || window.__mystery.error');
  const err = await page.evaluate('window.__mystery.error');
  if (err) throw new Error(err);
  const rect = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const tap = async (fx, fy) => {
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
  const click = (id) => page.evaluate(`document.getElementById('${id}').click()`);
  const load = await cpuBusy();
  const q = (xs, p) => {
    const a = [...xs].sort((u, v) => u - v);
    return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
  };

  const solves = [];
  for (let k = 0; k < 5; k++) {
    if (k > 0) await click('new');
    await page.waitFor('window.__mystery.hiddenReady', 30_000);
    for (let i = 0; i < 4; i++) {
      await tap(0.25 + 0.08 * Math.cos(i * 1.9), 0.5 + 0.1 * Math.sin(i * 1.9));
      await sleep(150);
    }
    await click('solve');
    await sleep(1500);
    if (k === 0) await shot('mystery-morph.png');
    await page.waitFor('window.__mystery.solve && window.__mystery.solve.ms > 0', 60_000);
    await sleep(1200); // the answer drum is meshed and solved for playing
    for (let i = 0; i < 3; i++) {
      await tap(0.75 + 0.05 * i, 0.5);
      await sleep(150);
    }
    await click('reveal');
    await sleep(800);
    if (k === 0) await shot('mystery-reveal.png');
    solves.push(await page.evaluate('window.__mystery.solve'));
  }

  await click('m-gww');
  try {
    await page.waitFor('window.__mystery.gwwDone', 60_000);
  } catch (e) {
    console.log(await page.evaluate("JSON.stringify({ drawErrors: window.__mystery.drawErrors, error: window.__mystery.error, status: document.getElementById('status').textContent })"));
    throw e;
  }
  await sleep(2500);
  for (let i = 0; i < 3; i++) {
    await tap(0.25, 0.5 + 0.03 * i);
    await sleep(150);
    await tap(0.75, 0.5 + 0.03 * i);
    await sleep(150);
  }
  await shot('gww-two-answers.png');
  const st = await page.evaluate('({ taps: window.__mystery.taps.length, sent: window.__mystery.sent, drawErrors: window.__mystery.drawErrors })');
  if (st.drawErrors.length) console.log(`draw loop errors: ${st.drawErrors.length}, first: ${st.drawErrors[0]}`);

  console.log(await page.evaluate('navigator.userAgent'));
  console.log(`machine load before the runs: ${(100 * load).toFixed(0)}% CPU busy (${cpus().length} logical cores)`);
  for (const [i, s] of solves.entries()) {
    const fi = s.frameIntervals;
    console.log(
      `solve ${i + 1}: ${(s.ms / 1000).toFixed(2)} s, ${s.iterations} iterations, ${s.events} progress events, residual ${s.rms.toExponential(2)}, shape error after reveal ${(100 * s.shapeError).toFixed(2)}%; ` +
        `frames while morphing: ${fi.length}, interval median ${q(fi, 0.5).toFixed(2)} ms (${(1000 / q(fi, 0.5)).toFixed(0)} fps), p95 ${q(fi, 0.95).toFixed(2)} ms, ${fi.filter((x) => x > 20).length} over 20 ms`,
    );
  }
  const times = solves.map((s) => s.ms);
  console.log(`solve time median ${(q(times, 0.5) / 1000).toFixed(2)} s, max ${(Math.max(...times) / 1000).toFixed(2)} s; taps ${st.sent} sent, ${st.taps} acknowledged`);
  const allFi = solves.flatMap((s) => s.frameIntervals);
  const ok = st.drawErrors.length === 0 && Math.max(...times) < 10_000 && q(allFi, 0.5) < 17.5 && st.taps === st.sent && st.sent >= 30;
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  await page.close();
}
