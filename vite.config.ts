import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  worker: { format: 'es' },
  build: {
    rollupOptions: { input: { main: page('./index.html'), bench: page('./bench.html'), audio: page('./audio.html'), glcheck: page('./glcheck.html'), visual: page('./visual.html'), draw: page('./draw.html') } },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 120_000,
    // Sequential files, so the timing guard measures the solver rather than CPU contention.
    fileParallelism: false,
  },
});
