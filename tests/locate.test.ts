import { describe, expect, it } from 'vitest';
import { locate } from '../src/geom/locate';
import { diskMesh } from '../src/spectral/meshgen/disk';
import { mulberry32 } from '../src/spectral/rng';

describe('point location', () => {
  it('returns a containing triangle whose barycentric weights reproduce the point', () => {
    const mesh = diskMesh(1, 12);
    const rnd = mulberry32(2);
    for (let s = 0; s < 500; s++) {
      const r = 0.99 * Math.sqrt(rnd());
      const th = 2 * Math.PI * rnd();
      const x = r * Math.cos(th);
      const y = r * Math.sin(th);
      const hit = locate(mesh, x, y);
      expect(hit).not.toBeNull();
      const { vertices: v } = mesh;
      const [a, b, c] = hit!.vertices;
      const [wa, wb, wc] = hit!.weights;
      expect(wa + wb + wc).toBeCloseTo(1, 12);
      for (const w of hit!.weights) expect(w).toBeGreaterThanOrEqual(-1e-12);
      expect(wa * v[2 * a] + wb * v[2 * b] + wc * v[2 * c]).toBeCloseTo(x, 12);
      expect(wa * v[2 * a + 1] + wb * v[2 * b + 1] + wc * v[2 * c + 1]).toBeCloseTo(y, 12);
    }
  });

  it('returns null outside the mesh', () => {
    expect(locate(diskMesh(1, 8), 1.5, 0)).toBeNull();
  });
});
