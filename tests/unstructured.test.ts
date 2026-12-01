import { describe, expect, it } from 'vitest';
import { meshPolygon } from '../src/mesh/mesher';
import { checkMesh } from '../src/mesh/quality';
import { gwwPolygon } from '../src/spectral/meshgen/gww';
import { solveDrum } from '../src/spectral/solve';
import { BESSEL_ZEROS as J, pct } from './helpers';

// Regular polygon inscribed in the circle of radius R with sides of about h: the boundary nodes lie on the circle.
function diskPolygon(R: number, h: number): Float64Array {
  const n = Math.round((2 * Math.PI * R) / h);
  return Float64Array.from({ length: 2 * n }, (_, i) => (i % 2 === 0 ? R * Math.cos((2 * Math.PI * (i >> 1)) / n) : R * Math.sin((2 * Math.PI * (i >> 1)) / n)));
}

describe('unstructured meshes from the real mesher', () => {
  it('unit disk: lambda_1..6 within 0.5% at live-play resolution, order ~2, degenerate pairs split slightly', () => {
    const exact = [J.j01, J.j11, J.j11, J.j21, J.j21, J.j02].map((j) => j * j);
    const levels = [0.0758, 0.0379, 0.01895]; // the middle one is the fine live-play level (~2600 vertices)
    const errs: number[][] = [];
    const rows: string[] = [];
    const splits: string[] = [];
    for (const [li, h] of levels.entries()) {
      const poly = diskPolygon(1, h);
      const r = meshPolygon(poly, { h, seed: 11 + li });
      if (!r.ok) throw new Error(r.detail);
      const q = checkMesh(r.mesh, poly);
      expect(q.minAngle).toBeGreaterThanOrEqual(25);
      expect(q.allBoundaryTriangles).toBe(0);
      const s = solveDrum(r.mesh, { nev: 6 });
      const e = exact.map((x, k) => (s.values[k] - x) / x);
      errs.push(e);
      rows.push(`h ${h.toFixed(4)}  ${String(q.vertices).padStart(5)} vertices  min angle ${q.minAngle.toFixed(1)}  errors ${e.map((x) => pct(x)).join(' ')}`);
      const sp = (i: number) => (s.values[i + 1] - s.values[i]) / s.values[i];
      splits.push(`h ${h.toFixed(4)}: (lambda_2, lambda_3) split ${sp(1).toExponential(2)}, (lambda_4, lambda_5) split ${sp(3).toExponential(2)}`);
      if (li === 1) {
        for (const x of e) expect(Math.abs(x)).toBeLessThan(0.005);
        expect(sp(1)).toBeGreaterThan(0);
        expect(sp(3)).toBeGreaterThan(0);
        expect(sp(1)).toBeLessThan(0.002);
        expect(sp(3)).toBeLessThan(0.002);
      }
    }
    // Observed order from consecutive halvings of h, per mode and for the summed error.
    const order = (a: number, b: number) => Math.log2(a / b);
    const sum = (e: number[]) => e.reduce((s, x) => s + Math.abs(x), 0);
    const per = [0, 1].map((l) => exact.map((_, k) => order(Math.abs(errs[l][k]), Math.abs(errs[l + 1][k]))));
    const total = [0, 1].map((l) => order(sum(errs[l]), sum(errs[l + 1])));
    console.log(
      `unit disk, unstructured (relative error of lambda_1..6 vs Bessel zeros squared)\n${rows.join('\n')}\n` +
        `observed order per mode: ${per.map((p) => p.map((x) => x.toFixed(2)).join(' ')).join('  |  ')}\n` +
        `observed order of the summed error: ${total.map((x) => x.toFixed(2)).join(', ')}\n${splits.join('\n')}`,
    );
    for (const p of total) {
      expect(p).toBeGreaterThan(1.8);
      expect(p).toBeLessThan(2.2);
    }
  });

  it('GWW pair meshed independently: the spectral gap shrinks with refinement over 3 levels', () => {
    const levels = [0.1, 0.05, 0.025];
    const NEV = 20;
    const rows: string[] = [];
    const gaps: { max: number; rms: number }[] = [];
    const exactErr: number[] = [];
    const ex21 = 5 * Math.PI * Math.PI; // (2,1): an exact eigenvalue of every half-square-tiled drum
    for (const [li, h] of levels.entries()) {
      const spec = (['A', 'B'] as const).map((d, di) => {
        const poly = gwwPolygon(d);
        const r = meshPolygon(poly, { h, seed: 100 * li + 17 * di + 3, sharpCorners: 'ear' });
        if (!r.ok) throw new Error(r.detail);
        const q = checkMesh(r.mesh, poly);
        expect(q.conforming).toBe(true);
        expect(q.minAngle).toBeGreaterThanOrEqual(25);
        return { s: solveDrum(r.mesh, { nev: NEV }), n: q.vertices };
      });
      const [a, b] = [spec[0].s.values, spec[1].s.values];
      let max = 0;
      let ss = 0;
      for (let k = 0; k < NEV; k++) {
        const g = Math.abs(a[k] - b[k]) / ((a[k] + b[k]) / 2);
        max = Math.max(max, g);
        ss += g * g;
      }
      gaps.push({ max, rms: Math.sqrt(ss / NEV) });
      let best = 0;
      for (let k = 0; k < NEV; k++) if (Math.abs(a[k] - ex21) < Math.abs(a[best] - ex21)) best = k;
      exactErr.push((a[best] - ex21) / ex21);
      rows.push(
        `h ${h.toFixed(3)}  vertices A ${spec[0].n}, B ${spec[1].n}  lambda_1 A ${a[0].toFixed(5)} B ${b[0].toFixed(5)}  ` +
          `gap over 20 modes: max ${pct(max)}, rms ${pct(Math.sqrt(ss / NEV))}  |  A's (2,1) mode vs 5 pi^2: ${pct(exactErr[li])}`,
      );
    }
    const ord = (i: number) => Math.log2(gaps[i].rms / gaps[i + 1].rms);
    console.log(`GWW drums, each meshed on its own (different lattices and seeds)\n${rows.join('\n')}\nobserved order of the rms gap: ${ord(0).toFixed(2)}, ${ord(1).toFixed(2)}`);
    expect(gaps[1].max).toBeLessThan(gaps[0].max);
    expect(gaps[2].max).toBeLessThan(gaps[1].max);
    expect(gaps[1].rms).toBeLessThan(gaps[0].rms);
    expect(gaps[2].rms).toBeLessThan(gaps[1].rms);
    expect(gaps[2].max).toBeLessThan(0.01);
  });
});
