import { describe, expect, it } from 'vitest';
import { alignLoop, resampleCount } from '../src/app/outline';

describe('outline correspondence', () => {
  it('resamples a square to equally spaced points', () => {
    const sq = [0, 0, 1, 0, 1, 1, 0, 1];
    const r = resampleCount(sq, 8, true);
    expect(Array.from(r)).toEqual([0, 0, 0.5, 0, 1, 0, 1, 0.5, 1, 1, 0.5, 1, 0, 1, 0, 0.5]);
  });

  it('recovers the shift and direction of a reversed, rotated copy', () => {
    const n = 24;
    const a = Float64Array.from({ length: 2 * n }, (_, i) => (i & 1 ? Math.sin : Math.cos)((2 * Math.PI * (i >> 1)) / n) * (1 + 0.2 * Math.cos((3 * 2 * Math.PI * (i >> 1)) / n)));
    const b = new Float64Array(2 * n);
    for (let k = 0; k < n; k++) {
      const j = (((7 - k) % n) + n) % n;
      b[2 * j] = a[2 * k];
      b[2 * j + 1] = a[2 * k + 1];
    }
    expect(Array.from(alignLoop(a, b))).toEqual(Array.from(a));
  });
});
