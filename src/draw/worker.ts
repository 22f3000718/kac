/// <reference lib="webworker" />
import { solveDrum } from '../spectral/solve';
import { meshShape } from './drum';
import type { DrumJob, DrumJobResult } from './protocol';

export const DRAWN_TOL = 1e-8;

declare const self: DedicatedWorkerGlobalScope;

// Mesh the outline at one resolution, then solve it. One job at a time; cancelling a job terminates the worker.
self.onmessage = (ev: MessageEvent<DrumJob>) => {
  const { id, polygon, level, seed, nev, sharpCorners } = ev.data;
  let msg: DrumJobResult;
  try {
    const t0 = performance.now();
    const m = meshShape({ polygon }, level, seed, sharpCorners);
    const t1 = performance.now();
    if (!m.ok) {
      msg = { id, ok: false, reason: m.reason === 'thin' ? 'thin' : 'error', detail: m.detail };
      self.postMessage(msg);
      return;
    }
    // Residual tolerance 1e-8 instead of the solver's 1e-10: eigenvalues agree to 1e-15 and eigenvectors to ~3e-9 of
    // their peak, below the float32 precision (6e-8) they are stored in, for about 20% less time.
    const s = solveDrum(m.mesh, { nev, tol: DRAWN_TOL });
    const t2 = performance.now();
    msg = { id, ok: true, level, vertices: m.mesh.vertices, triangles: m.mesh.triangles, values: s.values, modes: s.modes, nVertices: s.nVertices, minAngle: m.stats.minAngle, meshMs: t1 - t0, solveMs: t2 - t1 };
    self.postMessage(msg, [m.mesh.vertices.buffer, m.mesh.triangles.buffer, s.values.buffer, s.modes.buffer]);
  } catch (err) {
    msg = { id, ok: false, reason: 'error', detail: err instanceof Error ? err.message : String(err) };
    self.postMessage(msg);
  }
};
