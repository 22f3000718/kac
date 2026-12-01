import { describe, expect, it } from 'vitest';
import { nearCircle } from '../src/inverse/search';
import { shapeError } from '../src/inverse/shapeError';
import { gwwPolygon } from '../src/spectral/meshgen/gww';
import { mulberry32 } from '../src/spectral/rng';
import { gwwSearch, gwwTargets, jitterPolygon, randomEllipse, searchFrom } from './inverseTrials';

// Quick versions of the M5 searches; the statistics run in tests/slow (npm run test:slow).
describe('inverse problem: Levenberg-Marquardt on eigenvalues', () => {
  it('recovers an ellipse from a near-circle start', () => {
    const rnd = mulberry32(77);
    const { aspect, truth, t } = randomEllipse(rnd);
    const r = searchFrom({ target: t }, nearCircle(t[0], 6, rnd));
    const e = shapeError(truth, r.outline).error;
    console.log(`ellipse aspect ${aspect.toFixed(2)}: rms ${r.rms.toExponential(2)}, shape error ${(100 * e).toFixed(2)}%, ${r.iterations} iterations, ${r.solves} solves, ${r.ms.toFixed(0)} ms`);
    expect(e).toBeLessThan(0.02);
    expect(r.rms).toBeLessThan(1e-3);
  });

  it('GWW: from jittered A, the search for the spectrum of B lands on A', () => {
    const targets = gwwTargets();
    const r = gwwSearch('A', jitterPolygon(gwwPolygon('A'), mulberry32(4)), targets);
    const eA = shapeError(gwwPolygon('A'), r.outline).error;
    const eB = shapeError(gwwPolygon('B'), r.outline).error;
    console.log(`GWW from jittered A: rms ${r.rms.toExponential(2)}, shape error vs A ${(100 * eA).toFixed(4)}%, vs B ${(100 * eB).toFixed(1)}%, ${r.iterations} iterations, ${r.ms.toFixed(0)} ms`);
    expect(r.rms).toBeLessThan(1e-8);
    expect(eA).toBeLessThan(1e-3);
    expect(eB).toBeGreaterThan(0.1);
  });
});
