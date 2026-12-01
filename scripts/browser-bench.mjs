// Runs bench.html in headless Chrome (the installed one, no browser download) and prints the results.
// Uses the Chrome DevTools Protocol over Node's built-in WebSocket. Usage: npm run bench:browser
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const chrome =
  process.env.CHROME_PATH ??
  ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
if (!chrome) throw new Error('Chrome not found; set CHROME_PATH');

const server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } });
await server.listen();
const url = `${server.resolvedUrls.local[0]}bench.html`;

const profile = join(root, 'node_modules', '.cache', 'chrome-bench-profile');
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', url], { stdio: 'ignore' });

let result;
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    const f = join(profile, 'DevToolsActivePort');
    if (existsSync(f)) port = readFileSync(f, 'utf8').split('\n')[0].trim();
  }
  if (!port) throw new Error('Chrome did not open a debugging port');
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page' && t.url.includes('bench.html'));
    if (!target) await sleep(100);
  }
  if (!target) throw new Error('bench page not found');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
  let id = 0;
  const call = (method, params) =>
    new Promise((res) => {
      const my = ++id;
      const onMsg = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id !== my) return;
        ws.removeEventListener('message', onMsg);
        res(msg.result);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id: my, method, params }));
    });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const r = await call('Runtime.evaluate', { expression: 'window.__bench', returnByValue: true });
    if (r?.result?.value) {
      result = r.result.value;
      break;
    }
    await sleep(250);
  }
  const ua = await call('Runtime.evaluate', { expression: 'navigator.userAgent', returnByValue: true });
  ws.close();
  if (!result) throw new Error('benchmark timed out');
  if (!result.ok) throw new Error(result.error);
  console.log(ua.result.value);
  for (const r of result.results) {
    const rt = r.roundTrip.map((x) => x.toFixed(0)).join(' ');
    console.log(`\n${r.name}: ${r.vertices} vertices, krylov dim ${r.krylovDim}, lambda_1 ${r.lambda1.toFixed(6)}`);
    console.log(`  round trip (runs 2-11): ${rt} ms`);
    console.log(`  median round trip ${r.median.toFixed(1)} ms, median in-worker ${r.medianWorker.toFixed(1)} ms`);
    console.log(`  last run phases: assemble ${r.phases.assemble.toFixed(1)}, order ${r.phases.order.toFixed(1)}, factor ${r.phases.factor.toFixed(1)}, lanczos ${r.phases.lanczos.toFixed(1)} ms`);
  }
  const gate = result.results[0].median;
  console.log(`\nGATE (median round trip < 500 ms): ${gate < 500 ? 'PASS' : 'FAIL'} at ${gate.toFixed(1)} ms`);
  process.exitCode = gate < 500 ? 0 : 1;
} finally {
  proc.kill();
  await server.close();
}
