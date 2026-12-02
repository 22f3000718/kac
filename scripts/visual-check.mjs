// Runs glcheck.html in headless Chrome: shader displacement readback and nodal-line pixel checks.
// Usage: npm run check:visual
import { openPage } from './cdp.mjs';

const page = await openPage('dev/glcheck.html', ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...(process.env.CHROME_GL_FLAGS?.split(' ') ?? [])]);
try {
  const r = await page.waitFor('window.__glcheck && window.__glcheck.done && window.__glcheck');
  console.log(await page.evaluate("document.getElementById('out').textContent"));
  if (r.error) throw new Error(r.error);
  process.exitCode = r.ok ? 0 : 1;
} finally {
  await page.close();
}
