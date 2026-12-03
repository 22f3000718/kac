// No network at runtime: builds the site, serves dist/ statically, and opens every page in headless Chrome with
// fetch, XMLHttpRequest, WebSocket, EventSource and sendBeacon replaced by stubs that fail and record any call
// (installed before any page script runs). Each page is exercised (benchmark, audio, GPU checks, a drawn drum, the
// mystery page's GWW replay, a candidate check and an investigation). The browser's own request log is checked too:
// any Fetch, XHR, WebSocket, EventSource or Ping request, or any request to another origin, fails the check.
// Usage: npm run check:network
import { openPage, sleep } from './cdp.mjs';

const STUB = `(() => {
  const calls = [];
  Object.defineProperty(window, '__netBlocked', { value: calls });
  const fail = (api, arg) => { calls.push(api + ' ' + String(arg)); throw new Error('network call blocked: ' + api); };
  window.fetch = function (u) { return fail('fetch', u && u.url ? u.url : u); };
  window.XMLHttpRequest = function () { fail('XMLHttpRequest', ''); };
  window.WebSocket = function (u) { fail('WebSocket', u); };
  window.EventSource = function (u) { fail('EventSource', u); };
  navigator.sendBeacon = function (u) { return fail('sendBeacon', u); };
})();`;

const FORBIDDEN_TYPES = new Set(['Fetch', 'XHR', 'WebSocket', 'EventSource', 'Ping', 'SignedExchange']);

const pages = [
  { path: 'index.html', ready: 'document.readyState === "complete"', control: true },
  {
    // The app: a drawn drum, a full investigation, a candidate check and the isospectral drums.
    path: 'index.html?seed=1&order=1',
    ready: 'window.__app && (window.__app.ready || window.__app.error)',
    act: async (page) => {
      const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const rect = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
      const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
      await mouse('mouseMoved', cx + 150, cy);
      await mouse('mousePressed', cx + 150, cy);
      for (let i = 1; i <= 64; i++) await mouse('mouseMoved', cx + 150 * Math.cos((2 * Math.PI * i) / 64), cy + 120 * Math.sin((2 * Math.PI * i) / 64));
      await mouse('mouseReleased', cx + 150, cy);
      await page.waitFor('window.__app.draw.level === "fine"', 30_000);
      await mouse('mousePressed', cx, cy);
      await mouse('mouseReleased', cx, cy);
      await click('[data-mode="hear"]');
      await page.waitFor('window.__app.hear.hiddenReady', 60_000);
      await click('#investigate');
      await sleep(300);
      await page.waitFor('window.__app.hear.investigation && window.__app.hear.investigation.done', 240_000);
      await click('[data-mode="iso"]');
      await page.waitFor('window.__app.iso.done', 60_000);
      await click('[data-view="gww"]');
      await sleep(300);
      await page.waitFor('window.__app.iso.check && window.__app.iso.check.kind === "gww" && window.__app.iso.check.done', 120_000);
    },
  },
  { path: 'dev/bench.html', ready: 'window.__bench', timeout: 180_000 },
  { path: 'dev/audio.html', ready: 'window.__audio && (window.__audio.ready || window.__audio.error)' },
  { path: 'dev/glcheck.html', ready: 'window.__glcheck && window.__glcheck.done', timeout: 180_000 },
  { path: 'dev/visual.html', ready: 'window.__visual && (window.__visual.ready || window.__visual.error)' },
  {
    path: 'dev/draw.html',
    ready: 'window.__draw && (window.__draw.ready || window.__draw.error)',
    act: async (page) => {
      const rect = await page.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      const mouse = (type, x, y) => page.call('Input.dispatchMouseEvent', { type, x: rect.x + x, y: rect.y + y, button: 'left', clickCount: 1, ...(type === 'mouseMoved' ? { buttons: 1 } : {}) });
      const cx = rect.w / 2, cy = rect.h / 2;
      const pts = [];
      for (let i = 0; i <= 64; i++) pts.push(cx + 150 * Math.cos((2 * Math.PI * i) / 64), cy + 120 * Math.sin((2 * Math.PI * i) / 64));
      await mouse('mouseMoved', pts[0], pts[1]);
      await mouse('mousePressed', pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) await mouse('mouseMoved', pts[i], pts[i + 1]);
      await mouse('mouseReleased', pts[pts.length - 2], pts[pts.length - 1]);
      await page.waitFor('window.__draw.level === "fine"', 30_000);
    },
  },
  {
    path: 'dev/mystery.html?seed=1&order=1',
    ready: 'window.__mystery && (window.__mystery.hiddenReady || window.__mystery.error)',
    timeout: 60_000,
    act: async (page) => {
      const click = (id) => page.evaluate(`document.getElementById('${id}').click()`);
      await click('m-gww');
      await page.waitFor('window.__mystery.gwwDone', 60_000);
      await sleep(1500);
      await click('m-mystery');
      await click('cand-gww');
      await sleep(300);
      await page.waitFor('window.__mystery.investigation && window.__mystery.investigation.kind === "gww" && window.__mystery.investigation.done', 120_000);
      await click('new');
      await page.waitFor('window.__mystery.hiddenReady', 60_000);
      await click('investigate');
      await sleep(300);
      await page.waitFor('window.__mystery.investigation && window.__mystery.investigation.kind === "mystery" && window.__mystery.investigation.done', 180_000);
    },
  },
];

let ok = true;
for (const p of pages) {
  const page = await openPage(p.path, ['--autoplay-policy=no-user-gesture-required', '--window-size=1400,1000', '--ignore-gpu-blocklist'], { preview: true });
  const origin = new URL(page.url).origin;
  const requests = [];
  try {
    await page.call('Page.enable');
    await page.call('Network.enable');
    page.on('Network.requestWillBeSent', (e) => requests.push({ type: e.type ?? 'Other', url: e.request.url }));
    // Workers are separate targets: attach to each as it starts (paused), switch its request log on, then let it run.
    const workers = [];
    page.on('Target.attachedToTarget', (e) => {
      workers.push(e.targetInfo.type);
      void page
        .call('Network.enable', {}, e.sessionId)
        .catch(() => undefined)
        .then(() => page.call('Runtime.runIfWaitingForDebugger', {}, e.sessionId).catch(() => undefined));
    });
    await page.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    // Pages are served with the deployment's Content-Security-Policy (connect-src 'none'), which would itself stop a
    // control fetch; the control page bypasses it so the controls test this check's own instrumentation.
    if (p.control) await page.call('Page.setBypassCSP', { enabled: true });
    await page.call('Page.reload', { ignoreCache: true });
    await sleep(300);
    await page.waitFor(p.ready, p.timeout ?? 60_000);
    if (p.act) await p.act(page);
    const blocked = await page.evaluate('window.__netBlocked ? window.__netBlocked.slice() : null');
    const pageErr = await page.evaluate('(window.__app && window.__app.error) || (window.__app && window.__app.drawErrors && window.__app.drawErrors[0]) || (window.__mystery && window.__mystery.error) || (window.__draw && window.__draw.error) || (window.__visual && window.__visual.error) || (window.__audio && window.__audio.error) || ""');
    const bad = requests.filter((r) => FORBIDDEN_TYPES.has(r.type) || !(r.url.startsWith(origin) || r.url.startsWith('data:') || r.url.startsWith('blob:')));
    const types = {};
    for (const r of requests) types[r.type] = (types[r.type] ?? 0) + 1;
    const pass = blocked !== null && blocked.length === 0 && bad.length === 0 && !pageErr;
    ok &&= pass;
    if (p.control) {
      // Negative controls, after the page's own check: a fetch on the main thread must hit the stub, and one from a
      // worker (which the stub cannot reach) must show up in the request log as a Fetch.
      const n = requests.length;
      await page.evaluate("(() => { try { fetch('/control-main'); } catch {} })()");
      await page.evaluate(`new Worker(URL.createObjectURL(new Blob(["fetch('${origin}/control-worker').catch(() => 0)"], { type: "text/javascript" }))) && 1`);
      await sleep(1500);
      const caughtMain = (await page.evaluate('window.__netBlocked.slice()')).some((c) => c.includes('/control-main'));
      const caughtWorker = requests.slice(n).some((r) => r.type === 'Fetch' && r.url.endsWith('/control-worker'));
      console.log(`control: main-thread fetch ${caughtMain ? 'caught by the stub' : 'NOT caught'}; worker fetch ${caughtWorker ? 'seen in the request log' : 'NOT seen'}`);
      ok &&= caughtMain && caughtWorker;
    }
    console.log(`${pass ? 'PASS' : 'FAIL'} ${p.path}: ${requests.length} requests (${Object.entries(types).map(([k, v]) => `${k} ${v}`).join(', ')}), all from ${origin}, ${workers.length} workers watched; blocked API calls ${blocked === null ? 'stub missing' : blocked.length}${blocked && blocked.length ? `: ${blocked.join('; ')}` : ''}${bad.length ? `; forbidden requests: ${bad.map((r) => `${r.type} ${r.url}`).join('; ')}` : ''}${pageErr ? `; page error: ${pageErr}` : ''}`);
  } catch (e) {
    ok = false;
    const blocked = await page.evaluate('window.__netBlocked ? window.__netBlocked.slice() : null').catch(() => null);
    console.log(`FAIL ${p.path}: ${e instanceof Error ? e.message : e}; blocked API calls: ${JSON.stringify(blocked)}`);
  } finally {
    await page.close();
  }
}
console.log(ok ? 'NETWORK CHECK PASS' : 'NETWORK CHECK FAIL');
process.exitCode = ok ? 0 : 1;
