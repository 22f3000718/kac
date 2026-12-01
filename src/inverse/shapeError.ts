import { signedArea } from '../geom/polygon';

function centroid(p: ArrayLike<number>): [number, number] {
  const n = p.length >> 1;
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const c = p[2 * j] * p[2 * i + 1] - p[2 * i] * p[2 * j + 1];
    a += c;
    cx += (p[2 * j] + p[2 * i]) * c;
    cy += (p[2 * j + 1] + p[2 * i + 1]) * c;
  }
  return [cx / (3 * a), cy / (3 * a)];
}

// x positions where the closed polygon crosses the horizontal line y (half-open rule), sorted.
function crossings(p: ArrayLike<number>, y: number, out: number[]): void {
  out.length = 0;
  const n = p.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = p[2 * i + 1], yj = p[2 * j + 1];
    if (yi > y !== yj > y) out.push(p[2 * i] + ((y - yi) * (p[2 * j] - p[2 * i])) / (yj - yi));
  }
  out.sort((a, b) => a - b);
}

// Area of the symmetric difference of two simple polygons, by the midpoint rule over nScan horizontal lines;
// along each line the length of (A xor B) is exact.
export function xorArea(A: ArrayLike<number>, B: ArrayLike<number>, nScan = 1500): number {
  let y0 = Infinity, y1 = -Infinity;
  for (const p of [A, B]) for (let i = 1; i < p.length; i += 2) [y0, y1] = [Math.min(y0, p[i]), Math.max(y1, p[i])];
  const dy = (y1 - y0) / nScan;
  const ca: number[] = [];
  const cb: number[] = [];
  let total = 0;
  for (let s = 0; s < nScan; s++) {
    const y = y0 + (s + 0.5) * dy;
    crossings(A, y, ca);
    crossings(B, y, cb);
    let i = 0, j = 0, inA = false, inB = false, last = 0, len = 0;
    while (i < ca.length || j < cb.length) {
      const takeA = j >= cb.length || (i < ca.length && ca[i] <= cb[j]);
      const x = takeA ? ca[i++] : cb[j++];
      if (inA !== inB) len += x - last;
      if (takeA) inA = !inA;
      else inB = !inB;
      last = x;
    }
    total += len;
  }
  return total * dy;
}

export interface Alignment {
  error: number; // |A xor T(B)| / |A|
  theta: number;
  reflect: boolean;
  aligned: Float64Array; // T(B)
}

function transform(B: ArrayLike<number>, cB: [number, number], cA: [number, number], theta: number, reflect: boolean, tx: number, ty: number): Float64Array {
  const c = Math.cos(theta), s = Math.sin(theta);
  const out = new Float64Array(B.length);
  for (let i = 0; i < B.length; i += 2) {
    const x = B[i] - cB[0];
    const y = (B[i + 1] - cB[1]) * (reflect ? -1 : 1);
    out[i] = cA[0] + tx + c * x - s * y;
    out[i + 1] = cA[1] + ty + s * x + c * y;
  }
  return reflect ? reverseOrder(out) : out;
}

function reverseOrder(p: Float64Array): Float64Array {
  const n = p.length >> 1;
  const out = new Float64Array(p.length);
  for (let i = 0; i < n; i++) [out[2 * i], out[2 * i + 1]] = [p[2 * (n - 1 - i)], p[2 * (n - 1 - i) + 1]];
  return out;
}

function nelderMead(f: (x: number[]) => number, x0: number[], step: number[], iters: number): { x: number[]; f: number } {
  const n = x0.length;
  let pts = [x0, ...step.map((s, i) => x0.map((v, j) => (j === i ? v + s : v)))];
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) {
    const order = vals.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
    pts = order.map((i) => pts[i]);
    vals = order.map((i) => vals[i]);
    const c = Array.from({ length: n }, (_, j) => pts.slice(0, n).reduce((s, p) => s + p[j], 0) / n);
    const w = pts[n];
    const refl = c.map((v, j) => v + (v - w[j]));
    const fr = f(refl);
    if (fr < vals[0]) {
      const exp = c.map((v, j) => v + 2 * (v - w[j]));
      const fe = f(exp);
      [pts[n], vals[n]] = fe < fr ? [exp, fe] : [refl, fr];
    } else if (fr < vals[n - 1]) [pts[n], vals[n]] = [refl, fr];
    else {
      const con = c.map((v, j) => v + 0.5 * (w[j] - v));
      const fc = f(con);
      if (fc < vals[n]) [pts[n], vals[n]] = [con, fc];
      else {
        for (let i = 1; i <= n; i++) {
          pts[i] = pts[i].map((v, j) => pts[0][j] + 0.5 * (v - pts[0][j]));
          vals[i] = f(pts[i]);
        }
      }
    }
  }
  const b = vals.indexOf(Math.min(...vals));
  return { x: pts[b], f: vals[b] };
}

// Shape error the spectrum cannot see past: min over rotation, translation and reflection of |A xor T(B)| / |A|.
// Centroids are matched first; rotation is scanned in 3-degree steps for both mirror images, and the best few are
// refined over (theta, tx, ty) by Nelder-Mead. The minimum found is an upper bound on the true minimum.
export function shapeError(A: ArrayLike<number>, B: ArrayLike<number>): Alignment {
  const area = Math.abs(signedArea(A));
  const cA = centroid(A);
  const cB = centroid(B);
  let R = 0;
  for (let i = 0; i < A.length; i += 2) R = Math.max(R, Math.hypot(A[i] - cA[0], A[i + 1] - cA[1]));
  const cands: { theta: number; reflect: boolean; e: number }[] = [];
  for (const reflect of [false, true]) {
    for (let k = 0; k < 120; k++) {
      const theta = (2 * Math.PI * k) / 120;
      cands.push({ theta, reflect, e: xorArea(A, transform(B, cB, cA, theta, reflect, 0, 0), 300) });
    }
  }
  cands.sort((a, b) => a.e - b.e);
  let best: Alignment | null = null;
  for (const c of cands.slice(0, 4)) {
    const f = (x: number[]) => xorArea(A, transform(B, cB, cA, x[0], c.reflect, x[1], x[2]), 600);
    const r = nelderMead(f, [c.theta, 0, 0], [0.03, 0.02 * R, 0.02 * R], 60);
    const aligned = transform(B, cB, cA, r.x[0], c.reflect, r.x[1], r.x[2]);
    const error = xorArea(A, aligned, 2000) / area;
    if (!best || error < best.error) best = { error, theta: r.x[0], reflect: c.reflect, aligned };
  }
  return best!;
}

export function ellipse(a: number, b: number, theta: number, cx = 0, cy = 0, n = 256): Float64Array {
  const out = new Float64Array(2 * n);
  const c = Math.cos(theta), s = Math.sin(theta);
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const x = a * Math.cos(t);
    const y = b * Math.sin(t);
    out[2 * i] = cx + c * x - s * y;
    out[2 * i + 1] = cy + s * x + c * y;
  }
  return out;
}
