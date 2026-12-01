import { describe, expect, it } from 'vitest';
import { diskMesh } from '../src/spectral/meshgen/disk';
import { solveDrum } from '../src/spectral/solve';

// Regression guard only. The real gate (500 ms) is the browser Web Worker benchmark in bench.html.
describe('solve timing (Node)', () => {
  it('~3k-vertex disk, 40 modes: median of 10 runs after warm-up under 1 s', () => {
    const mesh = diskMesh(1, 31);
    const runs: number[] = [];
    let last = solveDrum(mesh, { nev: 40 });
    for (let r = 0; r < 10; r++) {
      const t0 = performance.now();
      last = solveDrum(mesh, { nev: 40 });
      runs.push(performance.now() - t0);
    }
    runs.sort((a, b) => a - b);
    const median = (runs[4] + runs[5]) / 2;
    const t = last.timings;
    console.log(
      `disk 31 rings, ${last.nVertices} vertices (${last.nFree} free), 40 modes, krylov dim ${last.krylovDim}\n` +
        `median ${median.toFixed(1)} ms  min ${runs[0].toFixed(1)}  max ${runs[9].toFixed(1)}\n` +
        `last run phases: assemble ${t.assemble.toFixed(1)}  order ${t.order.toFixed(1)}  factor ${t.factor.toFixed(1)}  lanczos ${t.lanczos.toFixed(1)}  total ${t.total.toFixed(1)} ms`,
    );
    expect(last.converged).toBe(true);
    expect(median).toBeLessThan(1000);
  });
});
