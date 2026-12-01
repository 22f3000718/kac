import { describe, expect, it } from 'vitest';
import { shapeError } from '../../src/inverse/shapeError';
import { mulberry32 } from '../../src/spectral/rng';
import { fiveStarts, multiFrom, randomSmooth } from '../inverseTrials';

// Report only: success rate with 5 multi-starts, and every failure classified. No claim about uniqueness.
describe('M5 smooth random targets (K <= 4, moderate amplitude), 5 multi-starts', () => {
  it('reports the success rate and classifies every failure', () => {
    const rnd = mulberry32(31415);
    const N = 20;
    const rows: string[] = [];
    const counts = { success: 0, 'local minimum': 0, 'matched spectrum, different shape': 0 };
    for (let i = 0; i < N; i++) {
      const { params, truth, t } = randomSmooth(rnd);
      const { best, starts } = multiFrom({ target: t }, fiveStarts(t, rnd));
      const e = shapeError(truth, best.outline).error;
      // Success: shape error < 2%. Failure: residual still high (> 1e-3, ten times the fine-mesh floor) is a local
      // minimum; residual small with shape error large is a matched spectrum with a different shape.
      const kind = e < 0.02 ? 'success' : best.rms > 1e-3 ? 'local minimum' : 'matched spectrum, different shape';
      counts[kind]++;
      rows.push(`${String(i + 1).padStart(2)} coeffs ${params.slice(1).map((x) => x.toFixed(2)).join(' ')}  starts' coarse rms ${starts.map((s) => s.rms.toExponential(1)).join(' ')}  best rms ${best.rms.toExponential(2)}  shape error ${(100 * e).toFixed(2)}%  ${kind}`);
    }
    console.log(`${rows.join('\n')}\n${N} targets: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    expect(counts.success + counts['local minimum'] + counts['matched spectrum, different shape']).toBe(N);
  });
});
