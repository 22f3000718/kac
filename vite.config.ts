import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Share cards need an absolute og:image URL: SITE_URL (for example https://kac.vercel.app) is prefixed at build time.
const absoluteOgImage = (): Plugin => ({
  name: 'kac-og-image',
  transformIndexHtml: (html) => (process.env.SITE_URL ? html.replace('content="/og.png"', `content="${process.env.SITE_URL.replace(/\/$/, '')}/og.png"`) : html),
});

// The preview server (used by every browser check) sends the same headers as the deployment, Content-Security-Policy
// included, so the checks run under the policy the site is served with.
const deployed = JSON.parse(readFileSync(page('./vercel.json'), 'utf8')) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
const siteHeaders = Object.fromEntries(deployed.headers.find((h) => h.source === '/(.*)')!.headers.map((h) => [h.key, h.value]));

export default defineConfig({
  plugins: [absoluteOgImage()],
  // The public source repository, linked from the About panel and the footer (VITE_REPO_URL overrides it).
  define: { 'import.meta.env.VITE_REPO_URL': JSON.stringify(process.env.VITE_REPO_URL ?? 'https://github.com/22f3000718/kac') },
  preview: { headers: siteHeaders },
  worker: { format: 'es' },
  build: {
    // No modulepreload polyfill: it would fetch chunks with fetch() on browsers without modulepreload support.
    modulePreload: { polyfill: false },
    // The app is index.html; the developer and test pages live under /dev/.
    rollupOptions: { input: { main: page('./index.html'), bench: page('./dev/bench.html'), audio: page('./dev/audio.html'), glcheck: page('./dev/glcheck.html'), visual: page('./dev/visual.html'), draw: page('./dev/draw.html'), mystery: page('./dev/mystery.html') } },
  },
  test: {
    environment: 'node',
    // npm run test:slow (KAC_SLOW=1) runs only the statistical suites in tests/slow, files in parallel.
    include: process.env.KAC_SLOW ? ['tests/slow/**/*.test.ts'] : ['tests/**/*.test.ts'],
    exclude: process.env.KAC_SLOW ? [] : ['tests/slow/**'],
    testTimeout: process.env.KAC_SLOW ? 3_600_000 : 120_000,
    // Sequential files, so the timing guard measures the solver rather than CPU contention.
    fileParallelism: !!process.env.KAC_SLOW,
  },
});
