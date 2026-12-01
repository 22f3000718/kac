import { describe, expect, it } from 'vitest';
import { meshShape } from '../src/draw/drum';
import { strokeToShape } from '../src/draw/stroke';
import { clusterGradient, eigenvalueGradient } from '../src/inverse/derivative';
import { PolygonShape } from '../src/inverse/polygonShape';
import { buildResiduals, makeTarget } from '../src/inverse/residuals';
import { SmoothShape } from '../src/inverse/smoothShape';
import type { Mesh } from '../src/spectral/mesh';
import { diskMesh } from '../src/spectral/meshgen/disk';
import { gwwPolygon } from '../src/spectral/meshgen/gww';
import { mulberry32 } from '../src/spectral/rng';
import { solveDrum } from '../src/spectral/solve';
import { blob } from './strokes';

const TOL = 1e-12;
const solve = (m: Mesh, nev: number) => solveDrum(m, { nev, tol: TOL });
const mode = (s: ReturnType<typeof solve>, k: number) => s.modes.subarray(k * s.nVertices, (k + 1) * s.nVertices);

function blobMesh(): Mesh {
  const s = strokeToShape(blob(mulberry32(31), 500, 400, 150, { wobble: 0.35 }));
  if (!s.ok) throw new Error(s.detail);
  const m = meshShape(s, 'coarse');
  if (!m.ok) throw new Error(m.detail);
  return m.mesh;
}

// Central difference of eigenvalue k (or of a cluster sum) along vertex direction V.
function fd(mesh: Mesh, V: Float64Array, eps: number, f: (s: ReturnType<typeof solve>) => number, nev: number): number {
  const at = (e: number) => f(solve({ vertices: mesh.vertices.map((x, i) => x + e * V[i]), triangles: mesh.triangles }, nev));
  return (at(eps) - at(-eps)) / (2 * eps);
}

describe('exact discrete eigenvalue derivatives', () => {
  it('satisfy the exact invariances: translation, rotation and scaling (dlambda along X = -2 lambda)', () => {
    const mesh = blobMesh();
    const s = solve(mesh, 12);
    const v = mesh.vertices;
    let worst = 0;
    for (let k = 0; k < 12; k++) {
      const g = eigenvalueGradient(mesh, mode(s, k), s.values[k]);
      let tx = 0, ty = 0, rot = 0, scale = 0, mag = 0;
      for (let i = 0; i < v.length; i += 2) {
        tx += g[i];
        ty += g[i + 1];
        rot += -v[i + 1] * g[i] + v[i] * g[i + 1];
        scale += v[i] * g[i] + v[i + 1] * g[i + 1];
        mag += Math.hypot(g[i], g[i + 1]) * Math.hypot(v[i], v[i + 1]);
      }
      const lam = s.values[k];
      worst = Math.max(worst, Math.abs(tx) / mag, Math.abs(ty) / mag, Math.abs(rot) / mag, Math.abs(scale + 2 * lam) / (2 * lam));
    }
    console.log(`invariances over 12 modes, ${v.length / 2} vertices: worst relative violation ${worst.toExponential(2)}`);
    expect(worst).toBeLessThan(1e-10);
  });

  it('match central finite differences to 1e-5 for simple eigenvalues (vertex coordinates)', () => {
    const mesh = blobMesh();
    const s = solve(mesh, 12);
    const rnd = mulberry32(5);
    const V = Float64Array.from(mesh.vertices, () => rnd() - 0.5);
    const rows: string[] = [];
    let worst = 0;
    for (const k of [0, 1, 2, 5, 8, 11]) {
      const g = eigenvalueGradient(mesh, mode(s, k), s.values[k]);
      let an = 0;
      for (let i = 0; i < V.length; i++) an += g[i] * V[i];
      const num = fd(mesh, V, 1e-5, (q) => q.values[k], 14);
      const rel = Math.abs(an - num) / Math.abs(num);
      worst = Math.max(worst, rel);
      rows.push(`mode ${k + 1}: lambda ${s.values[k].toFixed(4)}, discrete ${an.toExponential(8)}, central FD ${num.toExponential(8)}, rel err ${rel.toExponential(2)}`);
    }
    console.log(rows.join('\n'));
    expect(worst).toBeLessThan(1e-5);
  });

  it('cluster sums are differentiable through an exact degeneracy and match finite differences', () => {
    // The structured hex disk has exactly degenerate pairs (lambda_2 = lambda_3, lambda_4 = lambda_5).
    const mesh = diskMesh(1, 14);
    const s = solve(mesh, 8);
    expect(Math.abs(s.values[2] - s.values[1]) / s.values[1]).toBeLessThan(1e-12);
    const rnd = mulberry32(9);
    const V = Float64Array.from(mesh.vertices, () => rnd() - 0.5); // splits the pairs
    const rows: string[] = [];
    let worst = 0;
    for (const c of [[1, 2], [3, 4]]) {
      const g = clusterGradient(mesh, c.map((k) => mode(s, k)), c.map((k) => s.values[k]));
      let an = 0;
      for (let i = 0; i < V.length; i++) an += g[i] * V[i];
      const num = fd(mesh, V, 1e-5, (q) => c.reduce((a, k) => a + q.values[k], 0), 8);
      const rel = Math.abs(an - num) / Math.abs(num);
      worst = Math.max(worst, rel);
      rows.push(`cluster lambda_${c[0] + 1} + lambda_${c[1] + 1}: discrete ${an.toExponential(8)}, central FD ${num.toExponential(8)}, rel err ${rel.toExponential(2)}`);
    }
    console.log(rows.join('\n'));
    expect(worst).toBeLessThan(1e-5);
  });

  it('chain through both parameterizations: residual Jacobian vs central finite differences', () => {
    const rows: string[] = [];
    let worst = 0;
    // Smooth r(theta) shape, K = 6, and the GWW polygon; target spectra chosen nearby so residuals are generic.
    const smooth = SmoothShape.create(6, Float64Array.from([Math.log(0.9), 0.05, -0.03, 0.12, 0.04, -0.02, 0.03, 0.01, -0.015, 0.008, 0.006, -0.004, 0.003]));
    smooth.remesh(800, 900, 2);
    const poly = PolygonShape.create(gwwPolygon('A'), 'ear');
    poly.remesh(800, 900, 2);
    for (const [name, shape] of [['smooth', smooth], ['polygon', poly]] as const) {
      const sp = solve(shape.mesh, 16);
      // Target: the current spectrum scaled by 1.02, with one artificial cluster (modes 4 and 5) to exercise power sums.
      const t = Float64Array.from(sp.values.subarray(0, 12), (x) => 1.02 * x);
      t[4] = t[3] * 1.001;
      const target = makeTarget(t, 12, 0.01);
      const base = buildResiduals(shape, sp, target, true);
      const p0 = shape.params.slice();
      const rnd = mulberry32(13);
      const dir = Float64Array.from(p0, () => rnd() - 0.5);
      let an = 0;
      const r0 = base.r;
      // Directional derivative of every residual.
      const dr = new Float64Array(r0.length);
      for (let i = 0; i < r0.length; i++) for (let j = 0; j < p0.length; j++) dr[i] += base.J![i * p0.length + j] * dir[j];
      const eps = 1e-5;
      const at = (e: number) => {
        shape.setParams(p0.map((x, j) => x + e * dir[j]));
        return buildResiduals(shape, solve(shape.mesh, 16), target, false).r;
      };
      const rp = at(eps);
      const rm = at(-eps);
      shape.setParams(p0);
      let w = 0;
      for (let i = 0; i < r0.length; i++) {
        const num = (rp[i] - rm[i]) / (2 * eps);
        w = Math.max(w, Math.abs(dr[i] - num) / Math.max(Math.abs(num), 1e-3 * Math.max(...dr.map(Math.abs))));
        an += dr[i];
      }
      worst = Math.max(worst, w);
      rows.push(`${name}: ${p0.length} parameters, ${r0.length} residuals (clusters ${JSON.stringify(target.clusters.filter((c) => c.length > 1))}), worst rel err ${w.toExponential(2)}`);
    }
    console.log(rows.join('\n'));
    expect(worst).toBeLessThan(1e-5);
  });
});
