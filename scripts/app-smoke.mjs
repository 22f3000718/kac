// The app (index.html, production build) in headless Chrome: first load, Draw (stroke, first tap rings, tilt, tap in
// the tilted view, presets), Hear the shape (a full investigation against the 12 s target, reveal, both candidate
// checks), The isospectral drums (replay, both drums tapped), a 375 px phone viewport with touch drawing, reduced
// motion, and the fallback page with WebGL switched off.
// Usage: npm run smoke:app [-- screenshot-dir]
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { openPage, sleep } from './cdp.mjs';

const shots = process.argv[2];
const TARGET_MS = 12_000;
let ok = true;
// Share of CPU time other processes used over one second (this machine runs other apps).
async function cpuBusy() {
  const tot = (o) => o.times.user + o.times.nice + o.times.sys + o.times.irq + o.times.idle;
  const a = cpus();
  await sleep(1000);
  const b = cpus();
  let busy = 0, all = 0;
  for (let i = 0; i < a.length; i++) {
    all += tot(b[i]) - tot(a[i]);
    busy += tot(b[i]) - tot(a[i]) - (b[i].times.idle - a[i].times.idle);
  }
  return busy / all;
}
const check = (cond, what) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  ok &&= !!cond;
};

async function helpers(page) {
  const shot = async (name) => shots && writeFileSync(join(shots, name), Buffer.from((await page.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  const rect = async () => page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
  const tap = async (x, y) => {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  };
  const stroke = async (pts) => {
    await mouse('mouseMoved', pts[0], pts[1]);
    await mouse('mousePressed', pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) await mouse('mouseMoved', pts[i], pts[i + 1]);
    await mouse('mouseReleased', pts[pts.length - 2], pts[pts.length - 1]);
  };
  const circle = (cx, cy, rx, ry, n = 64) => Array.from({ length: 2 * (n + 1) }, (_, k) => (k & 1 ? cy + ry * Math.sin((2 * Math.PI * (k >> 1)) / n) : cx + rx * Math.cos((2 * Math.PI * (k >> 1)) / n)));
  const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const app = (expr) => page.evaluate(`window.__app.${expr}`);
  return { shot, rect, tap, stroke, circle, click, app, mouse };
}

// ---- Desktop ----
{
  const t0 = Date.now();
  const page = await openPage('index.html?seed=1&order=1', ['--autoplay-policy=no-user-gesture-required', '--window-size=1440,900', '--ignore-gpu-blocklist']);
  try {
    const h = await helpers(page);
    await page.waitFor('window.__app && (window.__app.ready || window.__app.error)', 30_000);
    const readyMs = Date.now() - t0;
    check(!(await h.app('error')), `app ready ${readyMs} ms after launch (Chrome start included)`);
    const hero = await page.evaluate("({ on: window.__app.hero, text: document.getElementById('band-main').innerText })");
    const headline = hero.text.split(/\r?\n/)[0];
    check(hero.on && headline === 'Every shape makes its own sound.', `first visit: the hero ("${headline}")`);
    await h.click('#hero-play');
    await sleep(300);
    const hint = await page.evaluate("document.getElementById('hint').textContent");
    check(hint.startsWith('Tap the drum.') && !(await page.evaluate('window.__app.hero')), `"Just play": the intro drum and "${hint}"`);
    await page.waitFor('window.__app.render.pipeline === "hdr" || window.__app.render.note', 10_000);
    check(true, `render pipeline: ${await page.evaluate('window.__app.render.pipeline + ", " + window.__app.render.samples + "x MSAA, bloom " + window.__app.render.bloomMips')}`);
    await h.shot('app-first.png');

    // Draw: a closed stroke becomes a drum; the first tap rings it and tilts the view.
    const r = await h.rect();
    await h.stroke(h.circle(r.x + r.w / 2, r.y + r.h / 2, 170, 130));
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);
    const run = (await h.app('draw.runs')).at(-1);
    check(run.outcome === 'drum', `drawn drum: playable ${run.coarseMs?.toFixed(0)} ms after the stroke, fine mesh ${run.fineMs?.toFixed(0)} ms`);
    const sent0 = await page.evaluate('window.__app.sound.sent');
    await h.tap(r.x + r.w / 2 + 40, r.y + r.h / 2 + 20);
    await page.waitFor('window.__app.draw.tilted', 5000);
    check((await page.evaluate('window.__app.sound.sent')) === sent0 + 1, 'the first tap strikes the drum and the view tilts');
    await sleep(300);
    // Tap through the tilted camera: the drum's centre is still where it was drawn, now seen at an angle.
    const before = await page.evaluate('window.__app.sound.sent');
    await h.tap(r.x + r.w / 2, r.y + r.h / 2);
    check((await page.evaluate('window.__app.sound.sent')) === before + 1, 'a tap in the tilted view hits the drum');
    await sleep(400);
    await h.shot('app-draw-tilted.png');
    await h.click('[data-preset="guitar"]');
    await page.waitFor('window.__app.draw.level === "fine" && window.__app.draw.drum !== ' + JSON.stringify(await h.app('draw.drum')), 30_000);
    check(true, 'guitar preset becomes a drum');

    // Hear the shape: listen on the sound tile, then a full investigation, timed.
    await h.click('[data-mode="hear"]');
    await page.waitFor('window.__app.hear.hiddenReady', 60_000);
    const tile = await page.evaluate(`(() => { const r = document.querySelector('.tile').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const s0 = await page.evaluate('window.__app.sound.sent');
    for (let i = 0; i < 3; i++) await h.tap(tile.x + tile.w * (0.3 + 0.2 * i), tile.y + tile.h * 0.45);
    check((await page.evaluate('window.__app.sound.sent')) === s0 + 3, 'the sound tile plays the hidden drum');
    check(await page.evaluate('!document.getElementById("investigate").hidden && document.getElementById("listen").hidden'), 'after listening, the next step (Investigate) is the only step action shown');
    const load = await cpuBusy();
    await h.click('#investigate');
    await sleep(3000);
    await h.shot('app-hear-searching.png');
    await page.waitFor('window.__app.hear.investigation && window.__app.hear.investigation.kind === "mystery" && window.__app.hear.investigation.done', 240_000);
    const inv = await h.app('hear.investigation');
    check(inv.verdict && !inv.error, `investigation: ${inv.verdict}, searches fitting ${JSON.stringify(inv.fits)}`);
    check(inv.ms < TARGET_MS, `investigation time ${(inv.ms / 1000).toFixed(1)} s (target ${TARGET_MS / 1000} s, ${await page.evaluate('navigator.hardwareConcurrency')} logical cores, ${(100 * load).toFixed(0)}% CPU busy before it started)`);
    await h.click('#reveal');
    await sleep(500);
    check((await page.evaluate("document.getElementById('side').innerText")).includes('True: area'), 'reveal shows the true area and perimeter');
    await h.click('#math-toggle');
    await sleep(200);
    const mathText = await page.evaluate("document.getElementById('side').innerText");
    check(mathText.includes('L²/(4πA)') && mathText.includes('±') && /residual over 20 modes/.test(mathText), 'Show the math reveals the heat-trace table and residuals');
    await h.click('#math-toggle');
    const rh = await h.rect();
    await h.tap(rh.x + rh.w * 0.6, rh.y + rh.h * 0.45);
    await h.shot('app-hear-reveal.png');

    // The isospectral drums: the pair, then the candidate checks.
    await h.click('[data-mode="iso"]');
    await page.waitFor('window.__app.iso.done', 60_000);
    const ri = await h.rect();
    const s1 = await page.evaluate('window.__app.sound.sent');
    await h.tap(ri.x + ri.w * 0.25, ri.y + ri.h * 0.45);
    await h.tap(ri.x + ri.w * 0.75, ri.y + ri.h * 0.45);
    check((await page.evaluate('window.__app.sound.sent')) === s1 + 2, 'isospectral drums: both drums ring when tapped');
    await h.click('#strike-both');
    await sleep(100);
    check((await page.evaluate('window.__app.sound.sent')) === s1 + 4, 'strike both plays the two drums together');
    await sleep(500);
    await h.shot('app-iso.png');
    await h.click('[data-view="gww"]');
    await sleep(300);
    await page.waitFor('window.__app.iso.check && window.__app.iso.check.kind === "gww" && window.__app.iso.check.done', 120_000);
    const g = await h.app('iso.check');
    check(g.verdict === 'several' && g.fits.every(Boolean), `candidates, GWW pair: ${g.verdict} ${JSON.stringify(g.fits)}`);
    check((await page.evaluate("document.getElementById('labels').innerText")).includes('Fits (within mesh error)'), 'candidates show "Fits (within mesh error)"');
    await h.shot('app-iso-gww.png');
    await h.click('[data-view="decoy"]');
    await sleep(300);
    await page.waitFor('window.__app.iso.check && window.__app.iso.check.kind === "decoy" && window.__app.iso.check.done', 120_000);
    const d = await h.app('iso.check');
    check(d.verdict === 'one' && d.fits.filter(Boolean).length === 1, `candidates, decoy: ${d.verdict} ${JSON.stringify(d.fits)}`);

    await sleep(800);
    const st = await page.evaluate('({ errors: window.__app.drawErrors, sent: window.__app.sound.sent, acked: window.__app.sound.taps.length })');
    check(st.errors.length === 0, `draw loop errors: ${st.errors.length}${st.errors.length ? ` (${st.errors[0]})` : ''}`);
    check(st.sent === st.acked, `strikes ${st.sent} sent, ${st.acked} acknowledged by the synthesizer`);
  } finally {
    await page.close();
  }
}

// ---- Phone: 375 px, touch, reduced motion ----
{
  const page = await openPage('index.html', ['--autoplay-policy=no-user-gesture-required', '--window-size=375,812', '--ignore-gpu-blocklist']);
  try {
    const h = await helpers(page);
    await page.call('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await page.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.call('Page.reload');
    await sleep(500);
    await page.waitFor('window.__app && window.__app.ready', 30_000);
    const r = await h.rect();
    const touch = (type, x, y) => page.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const pts = h.circle(r.x + r.w / 2, r.y + r.h / 2, 120, 140);
    await touch('touchStart', pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) await touch('touchMove', pts[i], pts[i + 1]);
    await touch('touchEnd');
    await page.waitFor('window.__app.draw.drum !== ""', 30_000);
    check(true, 'touch: a finger-drawn shape becomes a drum');
    await touch('touchStart', r.x + r.w / 2, r.y + r.h / 2);
    await touch('touchEnd');
    await sleep(50);
    check(await h.app('draw.tilted'), 'reduced motion: the view tilts at once, no camera animation');
    for (const m of ['draw', 'hear', 'iso']) {
      await h.click(`[data-mode="${m}"]`);
      await sleep(400);
      const over = await page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
      check(over <= 0, `375 px, ${m}: no horizontal overflow`);
      if (m === 'hear') {
        await page.waitFor('window.__app.hear.hiddenReady', 60_000);
        await h.shot('app-phone-hear.png');
      }
    }
    await h.click('[data-mode="draw"]');
    await sleep(300);
    await h.shot('app-phone-draw.png');
  } finally {
    await page.close();
  }
}

// Pixels of the WebGL canvas, read right after a frame is composited: the mean and maximum luminance (0..255) of a
// region, and a hash of it.
const PIXELS = (x, y, w, h) => `new Promise((done) => {
  window.__app.debug.afterFrame = () => {
    window.__app.debug.afterFrame = null;
    const c = document.getElementById('gl');
    const gl = c.getContext('webgl2');
    const k = c.width / c.clientWidth;
    const px = new Uint8Array(4 * Math.round(${w} * k) * Math.round(${h} * k));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(Math.round(${x} * k), Math.round(c.height - (${y} + ${h}) * k), Math.round(${w} * k), Math.round(${h} * k), gl.RGBA, gl.UNSIGNED_BYTE, px);
    let sum = 0, max = 0, hash = 2166136261;
    for (let i = 0; i < px.length; i += 4) { const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; sum += l; max = Math.max(max, l); hash = Math.imul(hash ^ px[i] ^ (px[i + 1] << 8) ^ (px[i + 2] << 16), 16777619); }
    done({ mean: sum / (px.length / 4), max, hash: hash >>> 0 });
  };
})`;

// ---- LDR fallback: no float render targets (EXT_color_buffer_float hidden): the scene is drawn and tone-mapped
// straight into an 8-bit target, without bloom; a drawn drum must still render and ring ----
{
  const page = await openPage('index.html', ['--autoplay-policy=no-user-gesture-required', '--window-size=1200,800', '--ignore-gpu-blocklist']);
  try {
    const h = await helpers(page);
    await page.call('Page.enable');
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: "{ const g = WebGL2RenderingContext.prototype.getExtension; WebGL2RenderingContext.prototype.getExtension = function (n) { return n === 'EXT_color_buffer_float' ? null : g.call(this, n); }; }" });
    await page.call('Page.reload');
    await sleep(500);
    await page.waitFor('window.__app && window.__app.ready', 30_000);
    await sleep(1500);
    const st = await page.evaluate('({ ...window.__app.render, log: null })');
    check(st.pipeline === 'ldr' && st.bloomMips === 0 && st.samples > 0, `LDR fallback: pipeline ${st.pipeline}, ${st.samples}x MSAA, bloom ${st.bloomMips} ("${st.note}")`);
    const r = await h.rect();
    const cx = r.x + r.w / 2 - 200, cy = r.y + r.h / 2 - 40;
    await h.stroke(h.circle(cx, cy, 150, 110));
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);
    const empty = await page.evaluate(PIXELS(r.w - 200, 40, 120, 120));
    await h.tap(cx, cy);
    await sleep(250);
    const drum = await page.evaluate(PIXELS(cx - r.x - 140, cy - r.y - 100, 280, 200));
    check(drum.max > empty.max + 60 && drum.mean > empty.mean + 3, `LDR fallback: the ringing drum is drawn (luminance mean ${drum.mean.toFixed(1)}, max ${drum.max.toFixed(0)}; empty stage mean ${empty.mean.toFixed(1)}, max ${empty.max.toFixed(0)})`);
    check((await h.app('drawErrors.length')) === 0, 'LDR fallback: no draw errors');
  } finally {
    await page.close();
  }
}

// ---- Reduced motion: with no input, nothing on the stage moves (no idle breathing, drift, parallax or grain
// animation); normal motion is the control. Strikes still move the membrane (it is the content). ----
for (const reduce of [true, false]) {
  const page = await openPage('index.html', ['--autoplay-policy=no-user-gesture-required', '--window-size=1200,800', '--ignore-gpu-blocklist']);
  try {
    const h = await helpers(page);
    if (reduce) await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.call('Page.reload');
    await sleep(500);
    await page.waitFor('window.__app && window.__app.ready && window.__app.render.pipeline === "hdr"', 30_000);
    await sleep(3500);
    const r = await h.rect();
    await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + r.w * 0.9, y: r.y + r.h * 0.2 });
    await sleep(600);
    const par = await page.evaluate('window.__app.parallax()');
    const box = [r.w / 2 - 250, r.h / 2 - 180, 500, 300];
    const a = await page.evaluate(PIXELS(...box));
    await sleep(900);
    const b = await page.evaluate(PIXELS(...box));
    if (reduce) {
      check(par.yaw === 0 && par.pitch === 0 && a.hash === b.hash, `reduced motion: intro still (frames 0.9 s apart identical: ${a.hash === b.hash}; parallax ${par.yaw}, ${par.pitch})`);
      const before = await page.evaluate(PIXELS(...box));
      await h.tap(r.x + r.w / 2, r.y + r.h / 2 - 40);
      await sleep(200);
      const after = await page.evaluate(PIXELS(...box));
      check(before.hash !== after.hash, 'reduced motion: a strike still moves the membrane');
    } else check(a.hash !== b.hash && Math.abs(par.yaw) > 0, `control, normal motion: the idle intro moves (frames differ: ${a.hash !== b.hash}; parallax yaw ${par.yaw.toFixed(3)})`);
  } finally {
    await page.close();
  }
}

// ---- No WebGL: a clear message, not a blank page ----
{
  const page = await openPage('index.html', ['--disable-3d-apis', '--disable-webgl']);
  try {
    await page.waitFor('window.__app && window.__app.error', 20_000);
    const vis = await page.evaluate("(() => { const f = document.getElementById('fallback'); return !f.hidden && f.innerText.length > 40 ? f.innerText.split('\\n')[0] : ''; })()");
    check(!!vis, `without WebGL: fallback shown ("${vis}")`);
  } finally {
    await page.close();
  }
}

console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
process.exitCode = ok ? 0 : 1;
