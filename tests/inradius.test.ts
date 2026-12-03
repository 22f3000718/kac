import { describe, expect, it } from 'vitest';
import { distanceToBoundary, inradius, pointInPolygon } from '../src/geom/polygon';
import { gwwPolygon } from '../src/spectral/meshgen/gww';
import { mulberry32 } from '../src/spectral/rng';

// The implementation before the pruning (src/geom/polygon.ts at M7): the pruned search must return the same disk.
function inradiusReference(p: ArrayLike<number>): { r: number; x: number; y: number } {
  const n = p.length >> 1;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, p[2 * i]);
    x1 = Math.max(x1, p[2 * i]);
    y0 = Math.min(y0, p[2 * i + 1]);
    y1 = Math.max(y1, p[2 * i + 1]);
  }
  const G = 48;
  const cands: { r: number; x: number; y: number }[] = [];
  for (let j = 0; j < G; j++) {
    for (let i = 0; i < G; i++) {
      const x = x0 + ((i + 0.5) / G) * (x1 - x0);
      const y = y0 + ((j + 0.5) / G) * (y1 - y0);
      if (!pointInPolygon(p, x, y)) continue;
      cands.push({ r: distanceToBoundary(p, x, y), x, y });
    }
  }
  cands.sort((a, b) => b.r - a.r);
  let best = { r: 0, x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  for (const c of cands.slice(0, 6)) {
    let cur = { ...c };
    let step = Math.max(x1 - x0, y1 - y0) / G;
    while (step > 1e-4 * cur.r) {
      let moved = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]]) {
        const x = cur.x + step * dx;
        const y = cur.y + step * dy;
        if (!pointInPolygon(p, x, y)) continue;
        const r = distanceToBoundary(p, x, y);
        if (r > cur.r) {
          cur = { r, x, y };
          moved = true;
        }
      }
      if (!moved) step /= 2;
    }
    if (cur.r > best.r) best = cur;
  }
  return best;
}

describe('inradius', () => {
  it('pruned search returns exactly the reference result', () => {
    const rnd = mulberry32(11);
    const shapes: Float64Array[] = [gwwPolygon('A'), gwwPolygon('B')];
    for (let s = 0; s < 40; s++) {
      const n = 12 + Math.floor(rnd() * 250);
      const k = [1 + Math.floor(rnd() * 5), 2 + Math.floor(rnd() * 6)];
      const a = [0.3 * rnd(), 0.2 * rnd()];
      const ph = [6 * rnd(), 6 * rnd()];
      shapes.push(Float64Array.from({ length: 2 * n }, (_, i) => {
        const th = (2 * Math.PI * (i >> 1)) / n;
        const r = (1 + a[0] * Math.cos(k[0] * th + ph[0]) + a[1] * Math.sin(k[1] * th + ph[1])) * (s % 7 === 0 && (i >> 1) % 2 ? 0.55 : 1);
        return (i & 1 ? Math.sin(th) : Math.cos(th)) * r + (i & 1 ? 0.3 : -1.7);
      }));
    }
    for (const p of shapes) expect(inradius(p)).toEqual(inradiusReference(p));
  });
});
