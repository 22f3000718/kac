import { describe, expect, it } from 'vitest';
import { rectangleMesh } from '../src/spectral/meshgen/rectangle';
import { solveDrum } from '../src/spectral/solve';
import { matchModes, pct, rectangleModes, relErr } from './helpers';

const A = 1.25;
const B = 1;
const NEV = 40;

function solveRect(a: number, b: number, cellsPerUnit: number) {
  const mesh = rectangleMesh(a, b, Math.round(a * cellsPerUnit), Math.round(b * cellsPerUnit));
  const spec = solveDrum(mesh, { nev: NEV });
  expect(spec.converged).toBe(true);
  return { mesh, spec };
}

describe('rectangle a x b, Dirichlet', () => {
  it('first 20 eigenvalues within 0.5% of pi^2 (m^2/a^2 + n^2/b^2); all 40 reported', () => {
    const { mesh, spec } = solveRect(A, B, 100);
    const exact = rectangleModes(A, B, NEV);
    const rows: string[] = [];
    let worst20 = 0;
    for (let k = 0; k < NEV; k++) {
      const e = relErr(spec.values[k], exact[k].lambda);
      if (k < 20) worst20 = Math.max(worst20, Math.abs(e));
      rows.push(`${String(k + 1).padStart(2)} (${exact[k].m},${exact[k].n})  exact ${exact[k].lambda.toFixed(6).padStart(12)}  fem ${spec.values[k].toFixed(6).padStart(12)}  err ${pct(e)}`);
    }
    console.log(`rectangle ${A}x${B}, h = 1/100, ${mesh.vertices.length / 2} vertices, krylov dim ${spec.krylovDim}\n${rows.join('\n')}\nworst |err| modes 1-20: ${pct(worst20)}`);
    for (let k = 0; k < 20; k++) {
      expect(Math.abs(relErr(spec.values[k], exact[k].lambda))).toBeLessThan(0.005);
    }
  });

  it('observed convergence order is between 1.8 and 2.2 for modes 1-20 when h halves', () => {
    const exact = rectangleModes(A, B, 20);
    const fns = exact.map(({ m, n }) => (x: number, y: number) => Math.sin((m * Math.PI * x) / A) * Math.sin((n * Math.PI * y) / B));
    const levels = [40, 80].map((c) => {
      const { mesh, spec } = solveRect(A, B, c);
      const match = matchModes(mesh, spec, fns);
      return match.map(({ index, overlap }, k) => {
        expect(overlap).toBeGreaterThan(0.95);
        return { err: relErr(spec.values[index], exact[k].lambda), overlap };
      });
    });
    const rows: string[] = [];
    for (let k = 0; k < 20; k++) {
      const e1 = levels[0][k].err;
      const e2 = levels[1][k].err;
      const order = Math.log2(e1 / e2);
      rows.push(`${String(k + 1).padStart(2)} (${exact[k].m},${exact[k].n})  err h=1/40 ${pct(e1)}  err h=1/80 ${pct(e2)}  ratio ${(e1 / e2).toFixed(3)}  order ${order.toFixed(3)}`);
      expect(e1).toBeGreaterThan(0);
      expect(e2).toBeGreaterThan(0);
      expect(order).toBeGreaterThan(1.8);
      expect(order).toBeLessThan(2.2);
    }
    console.log(`rectangle ${A}x${B} convergence (modes matched by eigenvector overlap)\n${rows.join('\n')}`);
  });

  it('unit square: repeated analytic eigenvalues are all found', () => {
    const { mesh, spec } = solveRect(1, 1, 100);
    const exact = rectangleModes(1, 1, NEV);
    const rows: string[] = [];
    for (let k = 0; k < 20; k++) {
      const e = relErr(spec.values[k], exact[k].lambda);
      rows.push(`${String(k + 1).padStart(2)} (${exact[k].m},${exact[k].n})  exact/pi^2 ${(exact[k].lambda / Math.PI ** 2).toFixed(0).padStart(3)}  fem/pi^2 ${(spec.values[k] / Math.PI ** 2).toFixed(6)}  err ${pct(e)}`);
      expect(Math.abs(e)).toBeLessThan(0.005);
    }
    console.log(`unit square, h = 1/100, ${mesh.vertices.length / 2} vertices\n${rows.join('\n')}`);
  });
});
