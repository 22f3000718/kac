// Serves the production build (built once per process into dist/, then a static preview server), or with KAC_DEV=1
// the Vite dev server, starts the installed Chrome (headless, throwaway profile, no download), opens a page and
// returns a Chrome DevTools Protocol client for it. Uses Node's built-in WebSocket.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build, createServer, preview } from 'vite';

export { sleep };

const root = fileURLToPath(new URL('..', import.meta.url));

let built = null;
let profiles = 0;
export function ensureBuild() {
  built ??= build({ root, logLevel: 'warn' });
  return built;
}

// baseUrl: open the page from a server the caller runs instead.
export async function openPage(path, chromeFlags = [], { preview: usePreview = !process.env.KAC_DEV, baseUrl = null } = {}) {
  if (usePreview && !baseUrl) await ensureBuild();
  const chrome =
    process.env.CHROME_PATH ??
    ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  if (!chrome) throw new Error('Chrome not found; set CHROME_PATH');

  const server = baseUrl ? { resolvedUrls: { local: [baseUrl] }, close: async () => {} } : usePreview ? await preview({ root, logLevel: 'error', preview: { port: 0, strictPort: false } }) : await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } });
  if (!usePreview && !baseUrl) await server.listen();
  const url = `${server.resolvedUrls.local[0]}${path}`;
  // A fresh profile folder per page: a Chrome that is slow to exit (a loaded machine) cannot block the next check.
  const cache = join(root, 'node_modules', '.cache');
  for (const old of existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith('chrome-cdp-')) : []) {
    try {
      rmSync(join(cache, old), { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch {
      // still held by a Chrome that is exiting: removed by a later run
    }
  }
  const profile = join(cache, `chrome-cdp-${process.pid}-${++profiles}`);
  mkdirSync(profile, { recursive: true });
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...chromeFlags, url], { stdio: 'ignore' });
  const close = async () => {
    // Wait for Chrome to exit, so the next page can reuse the profile folder.
    const exited = new Promise((r) => proc.once('exit', r));
    proc.kill();
    await Promise.race([exited, sleep(5000)]);
    await server.close();
  };

  try {
    let port;
    for (let i = 0; i < 100 && !port; i++) {
      await sleep(100);
      const f = join(profile, 'DevToolsActivePort');
      try {
        if (existsSync(f)) port = readFileSync(f, 'utf8').split('\n')[0].trim();
      } catch {
        // Chrome is still writing it (EBUSY on a loaded Windows machine): try again on the next poll
      }
    }
    if (!port) throw new Error('Chrome did not open a debugging port');
    let target;
    for (let i = 0; i < 50 && !target; i++) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.includes(path));
      if (!target) await sleep(100);
    }
    if (!target) throw new Error(`page ${path} not found`);
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
    let id = 0;
    // sessionId addresses an attached child target (a worker) on the same connection (Target.setAutoAttach, flatten).
    const call = (method, params = {}, sessionId) =>
      new Promise((res, rej) => {
        const my = ++id;
        const onMsg = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.id !== my) return;
          ws.removeEventListener('message', onMsg);
          if (msg.error) rej(new Error(`${method}: ${msg.error.message}`));
          else res(msg.result);
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id: my, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    // Protocol events: on('Network.requestWillBeSent', (params) => ...).
    const on = (method, cb) => ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === method) cb(msg.params);
    });
    const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
    const waitFor = async (expression, timeoutMs = 120_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const v = await evaluate(expression);
        if (v) return v;
        await sleep(200);
      }
      throw new Error(`timed out waiting for ${expression}`);
    };
    return {
      url,
      on,
      call,
      evaluate,
      waitFor,
      close: async () => {
        ws.close();
        await close();
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}
