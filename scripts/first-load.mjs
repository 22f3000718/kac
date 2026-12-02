// First load of the app as deployed: builds, serves dist/ like a static host (gzip, the headers from vercel.json),
// and opens index.html in headless Chrome with an empty cache. Reports what the first screen transfers and the time
// to the first drawn frame, unthrottled and with "Slow 4G" throttling (150 ms round trip, 1.6 Mbps down).
// Usage: npm run first-load
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip, gzipSync } from 'node:zlib';
import { ensureBuild, openPage, sleep } from './cdp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
await ensureBuild();
const site = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers.find((h) => h.source === '/(.*)').headers;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = normalize(join(dist, decodeURIComponent(url.pathname)));
  if (!p.startsWith(dist)) return res.writeHead(403).end();
  try {
    if (statSync(p).isDirectory()) p = join(p, 'index.html');
    statSync(p);
  } catch {
    return res.writeHead(404).end();
  }
  const ext = extname(p);
  const headers = { 'content-type': types[ext] ?? 'application/octet-stream' };
  for (const h of site) headers[h.key] = h.value;
  const gz = ext !== '.png' && /gzip/.test(req.headers['accept-encoding'] ?? '');
  if (gz) headers['content-encoding'] = 'gzip';
  res.writeHead(200, headers);
  const s = createReadStream(p);
  (gz ? s.pipe(createGzip({ level: 9 })) : s).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const runs = [];
for (const throttle of [false, false, false, true]) {
  const page = await openPage('index.html', ['--window-size=1440,900'], { baseUrl: base });
  try {
    const sizes = new Map();
    await page.call('Network.enable');
    await page.call('Network.setCacheDisabled', { cacheDisabled: true });
    if (throttle) await page.call('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6e6 / 8) * 0.9, uploadThroughput: (750e3 / 8) * 0.9 });
    // Only requests of the measured navigation count (the page's first load, before throttling, does not).
    const urls = new Map();
    let counting = false;
    page.on('Network.requestWillBeSent', (e) => counting && urls.set(e.requestId, e.request.url.replace(base, '/')));
    page.on('Network.loadingFinished', (e) => urls.has(e.requestId) && sizes.set(e.requestId, e.encodedDataLength));
    // Worker scripts load in the workers' own targets: attach to each and count its requests too.
    page.on('Target.attachedToTarget', (e) => {
      void page
        .call('Network.enable', {}, e.sessionId)
        .catch(() => undefined)
        .then(() => throttle && page.call('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6e6 / 8) * 0.9, uploadThroughput: (750e3 / 8) * 0.9 }, e.sessionId).catch(() => undefined))
        .then(() => page.call('Runtime.runIfWaitingForDebugger', {}, e.sessionId).catch(() => undefined));
    });
    await page.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await page.call('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    counting = true;
    await page.call('Page.navigate', { url: base + 'index.html' });
    await sleep(200);
    await page.waitFor('window.__app && window.__app.firstFrameAt != null', 60_000);
    const nav = await page.evaluate("(() => { const n = performance.getEntriesByType('navigation')[0]; return { html: n.responseEnd, dcl: n.domContentLoadedEventEnd, frame: window.__app.firstFrameAt }; })()");
    await sleep(1500); // the drawing workers' modules load after the first frame
    // Each distinct file once, at the size this server sends it (gzip level 9; PNG as is). Chrome's own byte counts
    // for worker scripts are unreliable (header-sized), so they are not used.
    let bytes = 0;
    const files = [];
    for (const u of new Set(urls.values())) {
      const p = join(dist, u.split('?')[0]);
      let n;
      try {
        const raw = readFileSync(p.endsWith('/') ? join(p, 'index.html') : p);
        n = p.endsWith('.png') ? raw.length : gzipSync(raw, { level: 9 }).length;
      } catch {
        continue;
      }
      bytes += n;
      files.push(`${u} ${(n / 1024).toFixed(1)} kB`);
    }
    runs.push({ throttle, ...nav, bytes, files });
    console.log(`${throttle ? 'Slow 4G   ' : 'unthrottled'}: HTML received ${nav.html.toFixed(0)} ms, DOMContentLoaded ${nav.dcl.toFixed(0)} ms, first frame ${nav.frame.toFixed(0)} ms; ${files.length} requests, ${(bytes / 1024).toFixed(1)} kB transferred`);
  } finally {
    await page.close();
  }
}
console.log(`files (last run):\n  ${runs.at(-1).files.sort().join('\n  ')}`);
server.close();
