import { describe, expect, it } from 'vitest';
import { nearCircle } from '../../src/inverse/search';
import { shapeError } from '../../src/inverse/shapeError';
import { mulberry32 } from '../../src/spectral/rng';
import { randomEllipse, searchFrom } from '../inverseTrials';

describe('M5 ellipses: 50 trials from a slightly perturbed near-circle', () => {
  it('success (shape error < 2% modulo rigid motion and reflection) in >= 95% of trials', () => {
    const rnd = mulberry32(2026);
    const rows: string[] = [];
    const errs: number[] = [];
    let ok = 0;
    let ms = 0;
    for (let i = 0; i < 50; i++) {
      const { aspect, truth, t } = randomEllipse(rnd);
      const r = searchFrom({ target: t }, nearCircle(t[0], 6, rnd));
      const e = shapeError(truth, r.outline).error;
      errs.push(e);
      ms += r.ms;
      if (e < 0.02) ok++;
      rows.push(`${String(i + 1).padStart(2)} aspect ${aspect.toFixed(2)}  rms ${r.rms.toExponential(2)}  shape error ${(100 * e).toFixed(2)}%  ${r.iterations} it  ${r.ms.toFixed(0)} ms${e < 0.02 ? '' : '  FAIL'}`);
    }
    const s = [...errs].sort((a, b) => a - b);
    console.log(`${rows.join('\n')}\nsuccess ${ok}/50; shape error median ${(100 * s[25]).toFixed(2)}%, max ${(100 * s[49]).toFixed(2)}%; mean time ${(ms / 50).toFixed(0)} ms`);
    expect(ok).toBeGreaterThanOrEqual(48);
  });
});
