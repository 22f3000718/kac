// Starts the Vite dev server and the installed Chrome (headless, throwaway profile, no download), opens a
// page and returns a Chrome DevTools Protocol client for it. Uses Node's built-in WebSocket.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

export { sleep };

const root = fileURLToPath(new URL('..', import.meta.url));

export async function openPage(path, chromeFlags = []) {
  const chrome =
    process.env.CHROME_PATH ??
    ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  if (!chrome) throw new Error('Chrome not found; set CHROME_PATH');

  const server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } });
  await server.listen();
  const url = `${server.resolvedUrls.local[0]}${path}`;
  const profile = join(root, 'node_modules', '.cache', 'chrome-cdp-profile');
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...chromeFlags, url], { stdio: 'ignore' });
  const close = async () => {
    proc.kill();
    await server.close();
  };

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
      target = list.find((t) => t.type === 'page' && t.url.includes(path));
      if (!target) await sleep(100);
    }
    if (!target) throw new Error(`page ${path} not found`);
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
    let id = 0;
    const call = (method, params = {}) =>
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
        ws.send(JSON.stringify({ id: my, method, params }));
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
