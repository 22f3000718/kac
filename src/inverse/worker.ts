/// <reference lib="webworker" />
import type { FromInverse, ToInverse } from './protocol';
import { multiStart } from './search';

declare const self: DedicatedWorkerGlobalScope;

// Runs one search at a time. Between iterations it yields to the event loop, so a cancel message is seen within one
// eigenvalue solve.
let current = 0;
const cancelled = new Set<number>();
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

self.onmessage = async (ev: MessageEvent<ToInverse>) => {
  const m = ev.data;
  if (m.type === 'cancel') {
    cancelled.add(m.id);
    return;
  }
  current = m.id;
  const post = (x: FromInverse) => self.postMessage(x);
  try {
    const g = multiStart(m.options, m.inits);
    let r = g.next();
    while (!r.done) {
      post({ type: 'progress', id: m.id, progress: r.value });
      await tick();
      if (cancelled.has(m.id) || current !== m.id) {
        post({ type: 'cancelled', id: m.id });
        return;
      }
      r = g.next();
    }
    post({ type: 'done', id: m.id, best: r.value.best, starts: r.value.starts });
  } catch (err) {
    post({ type: 'error', id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
};
