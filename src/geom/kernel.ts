import { signedArea } from './polygon';

// The kernel of a polygon: the points that see the whole boundary, the intersection of the inner half-planes of all
// its edges. A polygon is star-shaped exactly when its kernel is not empty; the smooth radial search
// r(theta) about a centre can only represent star-shaped outlines.
export function kernel(p: ArrayLike<number>): Float64Array {
  let poly: number[] = [];
  for (let i = 0; i < p.length; i++) poly.push(p[i]);
  if (signedArea(poly) < 0) {
    const r: number[] = [];
    for (let i = poly.length - 2; i >= 0; i -= 2) r.push(poly[i], poly[i + 1]);
    poly = r;
  }
  const n = poly.length >> 1;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, poly[2 * i]);
    x1 = Math.max(x1, poly[2 * i]);
    y0 = Math.min(y0, poly[2 * i + 1]);
    y1 = Math.max(y1, poly[2 * i + 1]);
  }
  let k = [x0, y0, x1, y0, x1, y1, x0, y1];
  // Clip by each edge a -> b: the interior of a counter-clockwise polygon lies to its left, cross(b - a, x - a) >= 0.
  for (let i = 0; i < n && k.length >= 6; i++) {
    const ax = poly[2 * i], ay = poly[2 * i + 1];
    const bx = poly[2 * ((i + 1) % n)], by = poly[2 * ((i + 1) % n) + 1];
    const ex = bx - ax, ey = by - ay;
    const side = (x: number, y: number) => ex * (y - ay) - ey * (x - ax);
    const out: number[] = [];
    const m = k.length >> 1;
    for (let j = 0; j < m; j++) {
      const px = k[2 * j], py = k[2 * j + 1];
      const qx = k[2 * ((j + 1) % m)], qy = k[2 * ((j + 1) % m) + 1];
      const sp = side(px, py), sq = side(qx, qy);
      if (sp >= 0) out.push(px, py);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push(px + t * (qx - px), py + t * (qy - py));
      }
    }
    k = out;
  }
  return Float64Array.from(k.length >= 6 ? k : []);
}

export function kernelArea(p: ArrayLike<number>): number {
  const k = kernel(p);
  return k.length >= 6 ? Math.max(0, signedArea(k)) : 0;
}

// Star-shaped with a kernel of non-negligible size (a kernel of one point would not leave the search any room).
export function isStarShaped(p: ArrayLike<number>): boolean {
  return kernelArea(p) > 1e-6 * Math.abs(signedArea(p));
}
