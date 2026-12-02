// Drives draw.html in headless Chrome: draws shapes with the mouse, measures stroke end -> coarse drum playable and
// -> fine drum swapped in (10 runs), taps each drum, checks every rejection path and that a new stroke cancels a solve.
// Usage: npm run smoke:draw [-- screenshot-dir]
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep } from './cdp.mjs';

const shots = process.argv[2];

// CPU busy fraction over a short window, from os.cpus() tick counters.
async function cpuBusy(ms = 1000) {
  const a = cpus();
  await sleep(ms);
  const b = cpus();
  let busy = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const t = (o) => o.times.user + o.times.nice + o.times.sys + o.times.irq + o.times.idle;
    total += t(b[i]) - t(a[i]);
    busy += t(b[i]) - t(a[i]) - (b[i].times.idle - a[i].times.idle);
  }
  return busy / total;
}

const page = await openPage('dev/draw.html', ['--autoplay-policy=no-user-gesture-required', '--window-size=1400,1000', '--ignore-gpu-blocklist']);
try {
  await page.waitFor('window.__draw.ready || window.__draw.error');
  const err = await page.evaluate('window.__draw.error');
  if (err) throw new Error(err);
  const rect = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x: rect.x + x, y: rect.y + y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
  const draw = async (pts) => {
    await mouse('mouseMoved', pts[0], pts[1]);
    await mouse('mousePressed', pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) await mouse('mouseMoved', pts[i], pts[i + 1]);
    await mouse('mouseReleased', pts[pts.length - 2], pts[pts.length - 1]);
  };
  const tap = async (x, y) => {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  };
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
  };
  const clear = () => page.evaluate("document.getElementById('clear').click()");
  const lastRun = () => page.evaluate('window.__draw.runs[window.__draw.runs.length - 1]');
  // A wobbly hand-drawn blob about 2R across, closed, drawn with n samples.
  const blob = (cx, cy, R, k, n = 90) => {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = (2 * Math.PI * i) / n;
      const r = R * (1 + 0.18 * Math.cos(2 * t + k) + 0.08 * Math.sin(3 * t + 2 * k) + 0.05 * Math.cos(5 * t + k));
      pts.push(cx + r * Math.cos(t) + 0.8 * Math.sin(17 * t + k), cy + r * Math.sin(t));
    }
    return pts;
  };
  const cx = rect.w / 2;
  const cy = rect.h / 2;
  await sleep(1500);
  const load = await cpuBusy();

  // 10 timed drawings, each tapped five times.
  const runs = [];
  for (let k = 0; k < 10; k++) {
    await clear();
    await sleep(300);
    const R = 135 + 12 * (k % 4);
    await draw(blob(cx + 40 * ((k % 3) - 1), cy + 20 * ((k % 2) - 0.5), R, k));
    await page.waitFor(`(() => { const r = window.__draw.runs[window.__draw.runs.length - 1]; return r && r.gen && (r.fineMs !== null || !['pending', 'drum'].includes(r.outcome)); })()`, 20_000);
    const r = await lastRun();
    runs.push(r);
    for (let i = 0; i < 5; i++) {
      await tap(cx + 40 * ((k % 3) - 1) + 50 * Math.cos(i * 1.7), cy + 50 * Math.sin(i * 1.7));
      await sleep(120);
    }
    if (k === 0) await shot('draw-ringing.png');
  }

  // A new stroke while the fine solve is running cancels it.
  await clear();
  await sleep(300);
  await draw(blob(cx - 200, cy, 150, 1));
  await page.waitFor(`(() => { const r = window.__draw.runs[window.__draw.runs.length - 1]; return r && r.coarseMs !== null; })()`, 20_000);
  await draw(blob(cx + 260, cy, 120, 2)); // starts outside the first drum
  await page.waitFor(`(() => { const r = window.__draw.runs[window.__draw.runs.length - 1]; return r && r.fineMs !== null; })()`, 20_000);
  const all = await page.evaluate('window.__draw.runs');
  const cancelRuns = all.slice(-2);

  // Rejections: each reason with its message on the canvas.
  const rejections = [];
  const tryReject = async (name, pts, expected) => {
    await clear();
    await sleep(200);
    await draw(pts);
    await page.waitFor(`(() => { const r = window.__draw.runs[window.__draw.runs.length - 1]; return r && r.outcome !== 'pending'; })()`, 20_000);
    const r = await lastRun();
    rejections.push({ name, expected, got: r.outcome, detail: r.detail });
    await sleep(150);
    await shot(`reject-${expected}.png`);
  };
  const arc = blob(cx, cy, 150, 0, 90).slice(0, 140);
  await tryReject('open arc', arc, 'open');
  await tryReject('tiny scribble', [cx, cy, cx + 6, cy + 3, cx + 2, cy + 7, cx - 3, cy + 2], 'tiny');
  const eight = [];
  for (let i = 0; i <= 120; i++) eight.push(cx + 200 * Math.sin((2 * Math.PI * i) / 120), cy + 100 * Math.sin((4 * Math.PI * i) / 120));
  await tryReject('figure eight', eight, 'self-intersecting');
  await tryReject('small circle', blob(cx, cy, 35, 0), 'too-small');
  const big = [];
  for (let i = 0; i <= 120; i++) big.push(cx + 640 * Math.cos((2 * Math.PI * i) / 120), cy + 395 * Math.sin((2 * Math.PI * i) / 120));
  await tryReject('huge ellipse', big, 'too-large');
  const chan = [];
  const corners = [cx - 450, cy - 180, cx - 100, cy - 180, cx - 100, cy - 1, cx + 500, cy - 1, cx + 500, cy + 1, cx - 100, cy + 1, cx - 100, cy + 180, cx - 450, cy + 180, cx - 450, cy - 180];
  for (let i = 0; i + 3 < corners.length; i += 2) for (let s = 0; s < 20; s++) chan.push(corners[i] + ((corners[i + 2] - corners[i]) * s) / 20, corners[i + 1] + ((corners[i + 3] - corners[i + 1]) * s) / 20);
  await tryReject('thin channel', chan, 'thin');

  const st = await page.evaluate('({ taps: window.__draw.taps, sent: window.__draw.sent, frameMs: window.__draw.frameMs })');
  const q = (xs, p) => {
    const a = [...xs].sort((u, v) => u - v);
    return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
  };
  console.log(await page.evaluate('navigator.userAgent'));
  console.log(`machine load before the runs: ${(100 * load).toFixed(0)}% CPU busy (${cpus().length} logical cores)`);
  for (const [i, r] of runs.entries()) console.log(`run ${String(i + 1).padStart(2)}: ${r.outcome}, coarse ${r.coarseVertices} v playable at ${r.coarseMs?.toFixed(0)} ms (f1 ${r.f1Coarse.toFixed(1)} Hz), fine ${r.fineVertices} v swapped at ${r.fineMs?.toFixed(0)} ms (f1 ${r.f1Fine.toFixed(1)} Hz), ${r.flipped} modes sign-flipped; stages: outline ${r.stages.shapeMs.toFixed(0)}, coarse mesh ${r.stages.coarseMeshMs.toFixed(0)}, solve ${r.stages.coarseSolveMs.toFixed(0)}, install ${r.stages.coarseInstallMs.toFixed(0)} ms`);
  const coarse = runs.map((r) => r.coarseMs ?? Infinity);
  const fine = runs.map((r) => r.fineMs ?? Infinity);
  console.log(`stroke end -> coarse playable: median ${q(coarse, 0.5).toFixed(0)} ms (max ${Math.max(...coarse).toFixed(0)}); -> fine swap: median ${q(fine, 0.5).toFixed(0)} ms (max ${Math.max(...fine).toFixed(0)})`);
  console.log(`taps: ${st.sent} sent, ${st.taps.length} acknowledged by the worklet; tap to sound excl. device output median ${q(st.taps.map((t) => t.tapToRenderMs + t.baseLatencyMs), 0.5).toFixed(1)} ms`);
  console.log(`main-thread frame work: median ${q(st.frameMs, 0.5).toFixed(2)} ms, p95 ${q(st.frameMs, 0.95).toFixed(2)} ms`);
  console.log(`cancel: first stroke ${cancelRuns[0].outcome} (coarse at ${cancelRuns[0].coarseMs?.toFixed(0)} ms, fine ${cancelRuns[0].fineMs === null ? 'cancelled' : `${cancelRuns[0].fineMs.toFixed(0)} ms`}), second stroke ${cancelRuns[1].outcome} (fine at ${cancelRuns[1].fineMs?.toFixed(0)} ms)`);
  for (const r of rejections) console.log(`reject ${r.name.padEnd(14)} expected ${r.expected.padEnd(18)} got ${r.got}${r.detail ? ` (${r.detail})` : ''}`);
  const ok =
    runs.every((r) => r.outcome === 'drum') &&
    q(coarse, 0.5) < 250 &&
    q(fine, 0.5) < 1500 &&
    st.taps.length === st.sent &&
    st.sent >= 50 &&
    rejections.every((r) => r.got === r.expected) &&
    cancelRuns[1].outcome === 'drum';
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  await page.close();
}
