import { describe, expect, it } from 'vitest';
import { locate } from '../src/geom/locate';
import { PointLocator } from '../src/geom/locator';
import type { Mesh } from '../src/spectral/mesh';
import { diskMesh } from '../src/spectral/meshgen/disk';
import { gwwMesh } from '../src/spectral/meshgen/gww';
import { rectangleMesh } from '../src/spectral/meshgen/rectangle';
import { mulberry32 } from '../src/spectral/rng';

const meshes: [string, Mesh][] = [
  ['rectangle 1.25 x 1', rectangleMesh(1.25, 1, 60, 48)],
  ['disk', diskMesh(1, 31)],
  ['GWW A, jittered', gwwMesh('A', 28, { jitter: 0.3, seed: 5 })],
  ['GWW B', gwwMesh('B', 28)],
];

function checkHit(mesh: Mesh, x: number, y: number, hit: NonNullable<ReturnType<typeof locate>>) {
  const v = mesh.vertices;
  const t = mesh.triangles;
  const [a, b, c] = hit.vertices;
  expect([t[3 * hit.triangle], t[3 * hit.triangle + 1], t[3 * hit.triangle + 2]]).toEqual([a, b, c]);
  const [wa, wb, wc] = hit.weights;
  expect(Math.abs(wa + wb + wc - 1)).toBeLessThan(1e-12);
  for (const w of hit.weights) expect(w).toBeGreaterThanOrEqual(-1e-12);
  expect(Math.abs(wa * v[2 * a] + wb * v[2 * b] + wc * v[2 * c] - x)).toBeLessThan(1e-12);
  expect(Math.abs(wa * v[2 * a + 1] + wb * v[2 * b + 1] + wc * v[2 * c + 1] - y)).toBeLessThan(1e-12);
}

describe('uniform-grid point locator', () => {
  for (const [name, mesh] of meshes) {
    it(`${name}: 10k random points agree with brute force; triangle and barycentrics are correct`, () => {
      const loc = new PointLocator(mesh);
      const v = mesh.vertices;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < v.length; i += 2) {
        x0 = Math.min(x0, v[i]);
        x1 = Math.max(x1, v[i]);
        y0 = Math.min(y0, v[i + 1]);
        y1 = Math.max(y1, v[i + 1]);
      }
      const pad = 0.05 * Math.max(x1 - x0, y1 - y0);
      const rnd = mulberry32(11);
      const pts: [number, number][] = [];
      for (let i = 0; i < 10_000; i++) pts.push([x0 - pad + (x1 - x0 + 2 * pad) * rnd(), y0 - pad + (y1 - y0 + 2 * pad) * rnd()]);
      let inside = 0;
      let sameTriangle = 0;
      const t0 = performance.now();
      const hits = pts.map(([x, y]) => loc.locate(x, y));
      const ms = performance.now() - t0;
      pts.forEach(([x, y], i) => {
        const ref = locate(mesh, x, y);
        const hit = hits[i];
        expect(hit === null).toBe(ref === null);
        if (!hit || !ref) return;
        inside++;
        if (hit.triangle === ref.triangle) sameTriangle++;
        checkHit(mesh, x, y, hit);
      });
      // Points on mesh vertices and edge midpoints lie on several triangles; any containing one is correct.
      const t = mesh.triangles;
      for (let e = 0; e < t.length; e += 3 * 7) {
        for (let k = 0; k < 3; k++) {
          const a = t[e + k];
          const b = t[e + ((k + 1) % 3)];
          for (const [x, y] of [
            [v[2 * a], v[2 * a + 1]],
            [0.5 * (v[2 * a] + v[2 * b]), 0.5 * (v[2 * a + 1] + v[2 * b + 1])],
          ]) {
            const hit = loc.locate(x, y);
            expect(hit).not.toBeNull();
            checkHit(mesh, x, y, hit!);
          }
        }
      }
      console.log(`${name}: ${t.length / 3} triangles, grid ${loc.stats.nx} x ${loc.stats.ny}, mean ${loc.stats.meanPerCell.toFixed(2)} / max ${loc.stats.maxPerCell} triangles per cell; 10k queries in ${ms.toFixed(1)} ms, ${inside} inside, ${sameTriangle} same triangle as brute force`);
    });
  }
});
