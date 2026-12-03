// Short clips of the app (production build, headless Chrome, 1440x900), recorded in the page: after every frame
// (window.__app.debug.afterFrame) the WebGL canvas, the ink layer and the visible stage text are composited onto a
// recording canvas, and MediaRecorder encodes it (WebM, VP8: headless Chrome's VP9 encoder silently produced nothing
// at some frame sizes; CLIP_MIME overrides). Input is replayed in real time.
// Usage: npm run clips -- <out-dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPage, sleep } from './cdp.mjs';

const OUT = process.argv[2] ?? 'screens-v2/clips';
mkdirSync(OUT, { recursive: true });

const START = `(() => {
  const gl = document.getElementById('gl'), ink = document.getElementById('ink'), stage = document.getElementById('stage');
  const rec = document.createElement('canvas');
  // VP9 needs even frame sizes; an odd stage height silently records nothing.
  rec.width = stage.clientWidth & ~1;
  rec.height = stage.clientHeight & ~1;
  const c = rec.getContext('2d');
  let frames = 0;
  window.__app.debug.afterFrame = () => {
    frames++;
    c.fillStyle = '#05070b';
    c.fillRect(0, 0, rec.width, rec.height);
    c.drawImage(gl, 0, 0, rec.width, rec.height);
    c.drawImage(ink, 0, 0, rec.width, rec.height);
    const s = stage.getBoundingClientRect();
    for (const el of stage.querySelectorAll('.lbl, .hint, .toast, .strip-axis span, .strip-side')) {
      if (el.closest('[hidden]')) continue;
      let o = 1; for (let e = el; e && e !== stage; e = e.parentElement) o *= +getComputedStyle(e).opacity;
      if (o < 0.05) continue;
      const lines = el.classList.contains('hint') ? [...el.childNodes].map((n) => [n.textContent, n.nodeType === 1 ? n : el]) : [[el.textContent, el]];
      let y = el.getBoundingClientRect().top - s.top;
      for (const [text, styled] of lines) {
        const cs = getComputedStyle(styled);
        c.globalAlpha = o;
        c.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        c.fillStyle = cs.color;
        c.textBaseline = 'top';
        const r = el.getBoundingClientRect();
        const w = c.measureText(text).width;
        c.fillText(text, r.left - s.left + (r.width - w) / 2, y);
        y += parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
      }
      c.globalAlpha = 1;
    }
  };
  const chunks = [];
  const mr = new MediaRecorder(rec.captureStream(30), { mimeType: window.__clipMime || 'video/webm;codecs=vp8', videoBitsPerSecond: 8e6 });
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  mr.start(250);
  window.__clip = { still: () => rec.toDataURL('image/png').split(',')[1], info: () => ({ w: rec.width, h: rec.height, state: mr.state, mime: mr.mimeType, errors: window.__app.drawErrors.slice(-2) }), frames: () => frames, state: () => mr.state, bytes: () => chunks.reduce((s, b) => s + b.size, 0), stop: () => new Promise((done) => { mr.requestData(); mr.onstop = async () => { window.__app.debug.afterFrame = null; const b = new Blob(chunks, { type: 'video/webm' }); const u8 = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); done(btoa(s)); }; mr.stop(); }) };
})()`;

async function clip(name, prepare, act) {
  const page = await openPage('index.html?seed=1&order=1', ['--autoplay-policy=no-user-gesture-required', '--window-size=1440,900', '--ignore-gpu-blocklist']);
  try {
    await page.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const mouse = (type, x, y, b = 1) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: b } : {}) });
    const tap = async (x, y) => {
      await mouse('mouseMoved', x, y, 0);
      await mouse('mousePressed', x, y);
      await mouse('mouseReleased', x, y);
    };
    const still = async (tag) => writeFileSync(join(OUT, `${name}-${tag}.png`), Buffer.from(await page.evaluate('window.__clip.still()'), 'base64'));
    const h = { page, mouse, tap, still, r: null, click: (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`) };
    await prepare(h);
    h.r = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    if (process.env.CLIP_MIME) await page.evaluate(`window.__clipMime = ${JSON.stringify(process.env.CLIP_MIME)}`);
    await page.evaluate(START);
    const t0 = Date.now();
    await act(h);
    await sleep(400);
    console.log(`  ${name}: ${await page.evaluate('window.__clip.frames()')} frames composited, ${await page.evaluate('window.__clip.bytes()')} bytes encoded before stop`);
    const data = await page.evaluate('window.__clip.stop()');
    const file = join(OUT, `${name}.webm`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`${file}: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${(Buffer.byteLength(data, 'base64') / 1024).toFixed(0)} kB`);
  } finally {
    await page.close();
  }
}

// 1. The intro: the rim draws itself, the membrane fades up and breathes; the first tap rings it.
await clip(
  'intro',
  async ({ page }) => {
    await page.call('Page.reload');
    await page.waitFor('window.__app && window.__app.ready', 30_000);
  },
  async ({ tap, r, still }) => {
    await sleep(700);
    await still('rim');
    await sleep(2900);
    await still('breathing');
    await tap(r.x + r.w / 2 + 40, r.y + (r.h - 90) / 2 + 10);
    await sleep(250);
    await still('struck');
    await sleep(2350);
  },
);

// 2. Draw and ring: a hand-drawn loop snaps to its outline, the membrane floods in, three taps, the view tilts.
await clip(
  'draw-and-ring',
  async ({ page }) => {
    await page.waitFor('window.__app && window.__app.ready', 30_000);
    await page.evaluate("document.getElementById('clear').click()");
    await sleep(900);
  },
  async ({ mouse, tap, r, page, still }) => {
    const cx = r.x + r.w / 2, cy = r.y + (r.h - 90) / 2;
    const pts = Array.from({ length: 91 }, (_, i) => {
      const t = (2 * Math.PI * i) / 90;
      const w = 1 + 0.16 * Math.sin(3 * t + 0.4) + 0.08 * Math.cos(5 * t) + 0.05 * Math.sin(2 * t);
      return [cx + 230 * w * Math.cos(t), cy + 175 * w * Math.sin(t)];
    });
    await sleep(300);
    await mouse('mouseMoved', ...pts[0], 0);
    await mouse('mousePressed', ...pts[0]);
    for (const p of pts.slice(1)) {
      await mouse('mouseMoved', ...p);
      await sleep(12);
    }
    await mouse('mouseReleased', ...pts.at(-1));
    await page.waitFor('window.__app.draw.level === "fine"', 30_000);
    await sleep(500);
    for (const [k, [dx, dy]] of [[0, 0], [-70, 30], [80, -20]].entries()) {
      await tap(cx + dx, cy + dy);
      await sleep(250);
      await still(`tap${k + 1}`);
      await sleep(1050);
    }
    await sleep(800);
  },
);

// 3. The isospectral pair, struck together: the identical combs light at once.
await clip(
  'strike-both',
  async ({ page, click }) => {
    await page.waitFor('window.__app && window.__app.ready', 30_000);
    await click('[data-mode="iso"]');
    await page.waitFor('window.__app.iso.done', 60_000);
    await sleep(800);
  },
  async ({ click, still }) => {
    await sleep(400);
    await click('#strike-both');
    await sleep(250);
    await still('struck');
    await sleep(1950);
    await click('#strike-both');
    await sleep(2400);
  },
);
