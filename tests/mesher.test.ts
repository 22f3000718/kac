import { describe, expect, it } from 'vitest';
import { interiorAngle, signedArea } from '../src/geom/polygon';
import { meshPolygon, meshToTarget, SHARP_CORNER } from '../src/mesh/mesher';
import { checkMesh } from '../src/mesh/quality';
import { gwwPolygon } from '../src/spectral/meshgen/gww';

const disk = (R: number, n: number) => Float64Array.from({ length: 2 * n }, (_, i) => (i % 2 === 0 ? R * Math.cos((2 * Math.PI * (i >> 1)) / n) : R * Math.sin((2 * Math.PI * (i >> 1)) / n)));

describe('quality mesher', () => {
  it('meshes basic shapes with min angle >= 25 degrees, no all-boundary triangles, conforming boundary', () => {
    const shapes: [string, Float64Array][] = [
      ['square', Float64Array.from([0, 0, 1, 0, 1, 1, 0, 1])],
      ['disk', disk(1, 180)],
      ['L', Float64Array.from([0, 0, 2, 0, 2, 1, 1, 1, 1, 2, 0, 2])],
      ['thin rect', Float64Array.from([0, 0, 3, 0, 3, 0.4, 0, 0.4])],
    ];
    const rows: string[] = [];
    for (const [name, poly] of shapes) {
      for (const target of [700, 2600]) {
        const r = meshToTarget(poly, { target, max: target === 700 ? 900 : 3000, seed: 3 });
        if (!r.ok) throw new Error(`${name}: ${r.reason} ${r.detail}`);
        const q = checkMesh(r.mesh, poly);
        rows.push(`${name.padEnd(10)} target ${target}: ${q.vertices} vertices, h ${r.stats.h.toPrecision(3)}, min angle ${q.minAngle.toFixed(2)}, all-boundary ${q.allBoundaryTriangles}, refinements ${r.stats.refinements}, ${r.stats.ms.toFixed(1)} ms ${q.detail}`);
        expect(q.manifold).toBe(true);
        expect(q.conforming).toBe(true);
        expect(q.minAngle).toBeGreaterThanOrEqual(25);
        expect(q.allBoundaryTriangles).toBe(0);
        expect(q.vertices).toBeLessThanOrEqual(target === 700 ? 900 : 3000);
      }
    }
    console.log(rows.join('\n'));
  });

  it('GWW outlines: corners under 80 degrees (the two 45-degree ones) kept as one tip triangle each, everything else meets the rules', () => {
    for (const d of ['A', 'B'] as const) {
      const poly = gwwPolygon(d);
      expect(signedArea(poly)).toBeCloseTo(3.5, 12);
      const sharp = Array.from({ length: poly.length / 2 }, (_, i) => interiorAngle(poly, i)).filter((a) => a < SHARP_CORNER).length;
      const r = meshPolygon(poly, { h: 0.05, sharpCorners: 'ear' });
      if (!r.ok) throw new Error(`${d}: ${r.reason} ${r.detail}`);
      const q = checkMesh(r.mesh, poly);
      console.log(`GWW ${d}: ${poly.length / 2} corners (${sharp} sharper than 80 deg), ${q.vertices} vertices, min angle ${q.minAngle.toFixed(2)}, all-boundary ${q.allBoundaryTriangles}, ${r.stats.ms.toFixed(1)} ms ${q.detail}`);
      expect(q.conforming).toBe(true);
      expect(q.manifold).toBe(true);
      expect(q.minAngle).toBeGreaterThanOrEqual(25);
      expect(q.allBoundaryTriangles).toBe(sharp);
    }
  });
});
