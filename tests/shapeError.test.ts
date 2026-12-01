import { describe, expect, it } from 'vitest';
import { ellipse, shapeError, xorArea } from '../src/inverse/shapeError';
import { gwwPolygon } from '../src/spectral/meshgen/gww';

describe('shape error modulo rigid motion and reflection', () => {
  it('is zero for a moved, rotated, mirrored copy and (k^2 - 1) for a concentric scaled copy', () => {
    const A = ellipse(1.3, 0.7, 0.4, 0.2, -0.1);
    const moved = ellipse(1.3, 0.7, 2.1, 3, 5);
    const mirrored = Float64Array.from(moved, (v, i) => (i % 2 === 0 ? -v : v));
    expect(shapeError(A, moved).error).toBeLessThan(2e-3);
    expect(shapeError(A, mirrored).error).toBeLessThan(2e-3);
    // Scaling about the centroid by k: |A xor kA| = (k^2 - 1)|A| exactly, and no rigid motion does better.
    const k = 1.05;
    const scaled = ellipse(1.3 * k, 0.7 * k, 1.0, -2, 1);
    const e = shapeError(A, scaled).error;
    console.log(`scaled by 1.05: shape error ${e.toFixed(5)} (exact ${(k * k - 1).toFixed(5)})`);
    expect(Math.abs(e - (k * k - 1))).toBeLessThan(2e-3);
    expect(Math.abs(xorArea(A, A))).toBeLessThan(1e-12);
  });

  it('tells the two GWW drums apart: they differ by a large area under every rigid motion', () => {
    const a = gwwPolygon('A');
    const b = gwwPolygon('B');
    const e = shapeError(a, b).error;
    console.log(`GWW A vs B: best-aligned shape error ${(100 * e).toFixed(1)}%`);
    expect(e).toBeGreaterThan(0.1);
    expect(shapeError(a, Float64Array.from(a, (v, i) => (i % 2 ? v + 3 : -v))).error).toBeLessThan(2e-3);
  });
});
