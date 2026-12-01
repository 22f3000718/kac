/// <reference lib="webworker" />
import type { SolveRequest, SolveResponse } from './protocol';
import { solveDrum } from './solve';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (ev: MessageEvent<SolveRequest>) => {
  const { id, vertices, triangles, options } = ev.data;
  let msg: SolveResponse;
  try {
    const s = solveDrum({ vertices, triangles }, options);
    msg = {
      id,
      ok: true,
      values: s.values,
      modes: s.modes,
      nVertices: s.nVertices,
      nFree: s.nFree,
      converged: s.converged,
      krylovDim: s.krylovDim,
      timings: s.timings,
    };
    self.postMessage(msg, [s.values.buffer, s.modes.buffer]);
  } catch (err) {
    msg = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
    self.postMessage(msg);
  }
};
