import type { AppState } from './context';

// Runs f and records it in state.slow when it takes over 8 ms of main-thread time.
export function timed<T>(state: AppState, what: string, f: () => T): T {
  const t0 = performance.now();
  const r = f();
  const ms = performance.now() - t0;
  if (ms > 8) {
    state.slow.push({ what, ms, at: t0 });
    if (state.slow.length > 200) state.slow.splice(0, 100);
  }
  return r;
}
