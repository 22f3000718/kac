import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  worker: { format: 'es' },
  build: {
    // No modulepreload polyfill: it would fetch chunks with fetch() on browsers without modulepreload support.
    modulePreload: { polyfill: false },
    rollupOptions: { input: { main: page('./index.html'), bench: page('./bench.html'), audio: page('./audio.html'), glcheck: page('./glcheck.html'), visual: page('./visual.html'), draw: page('./draw.html'), mystery: page('./mystery.html') } },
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
