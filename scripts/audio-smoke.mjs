// Clicks the drums on audio.html in headless Chrome and prints tap-to-sound timings and the output peak.
// Headless Chrome has no real audio device, so device output latency here is not representative.
// Usage: npm run smoke:audio
import { openPage, sleep } from './cdp.mjs';

const page = await openPage('dev/audio.html', ['--autoplay-policy=no-user-gesture-required', '--window-size=1400,1000']);
try {
  await page.waitFor('window.__audio.ready || window.__audio.error');
  const err = await page.evaluate('window.__audio.error');
  if (err) throw new Error(err);
  const rects = await page.evaluate(
    `Object.fromEntries(['square', 'disk'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [id, { x: r.left, y: r.top, w: r.width, h: r.height }]; }))`,
  );
  const click = async (id, fx, fy) => {
    const r = rects[id];
    const x = r.x + r.w * fx;
    const y = r.y + r.h * fy;
    await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  // Alternate drums at a relaxed pace, then 20 taps within 1 s on the square.
  for (let i = 0; i < 12; i++) {
    await click(i % 2 ? 'disk' : 'square', 0.3 + 0.4 * ((i * 0.37) % 1), 0.3 + 0.4 * ((i * 0.61) % 1));
    await sleep(150);
  }
  for (let i = 0; i < 20; i++) {
    await click('square', 0.25 + 0.5 * ((i * 0.23) % 1), 0.25 + 0.5 * ((i * 0.71) % 1));
    await sleep(45);
  }
  await sleep(800);
  const s = await page.evaluate('({ taps: window.__audio.taps, peak: window.__audio.peak, sent: window.__audio.sent, missed: window.__audio.missed })');
  console.log(`clicks: ${s.sent} struck, ${s.missed} outside the drum`);
  const taps = s.taps;
  if (taps.length !== 32) throw new Error(`expected 32 strike timings, got ${taps.length}`);
  const med = (xs) => {
    const a = [...xs].sort((p, q) => p - q);
    return a.length % 2 ? a[a.length >> 1] : 0.5 * (a[a.length / 2 - 1] + a[a.length / 2]);
  };
  const render = taps.map((t) => t.tapToRenderMs);
  const gated = taps.map((t) => t.tapToRenderMs + t.baseLatencyMs);
  console.log(await page.evaluate('navigator.userAgent'));
  console.log(`strikes acknowledged by the worklet: ${taps.length}, steals: ${taps.filter((t) => t.stole).length}, max voices: ${Math.max(...taps.map((t) => t.voices))}`);
  console.log(`tap to render (upper bound): median ${med(render).toFixed(2)} ms, max ${Math.max(...render).toFixed(2)} ms`);
  console.log(`  = event to handler: median ${med(taps.map((t) => t.eventToHandlerMs)).toFixed(2)} ms  +  handler to render: median ${med(taps.map((t) => t.handlerToRenderMs)).toFixed(2)} ms, max ${Math.max(...taps.map((t) => t.handlerToRenderMs)).toFixed(2)} ms`);
  console.log(`baseLatency ${taps[0].baseLatencyMs.toFixed(2)} ms, outputLatency ${taps[0].outputLatencyMs.toFixed(2)} ms (headless: no real device)`);
  console.log(`tap to sound excluding device output: median ${med(gated).toFixed(2)} ms, max ${Math.max(...gated).toFixed(2)} ms`);
  console.log(`output peak seen by the analyser: ${s.peak.toFixed(4)} (${(20 * Math.log10(s.peak)).toFixed(2)} dBFS)`);
  const ok = med(gated) < 20 && s.peak > 0.01 && s.peak <= 10 ** (-0.3 / 20);
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  await page.close();
}
