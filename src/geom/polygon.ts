import { orient2d } from 'robust-predicates';

// Closed polygons as flat [x0, y0, x1, y1, ...]; the closing edge (last -> first) is implicit.

export function pointCount(p: ArrayLike<number>): number {
  return p.length >> 1;
}

// Positive for counter-clockwise (shoelace).
export function signedArea(p: ArrayLike<number>): number {
  const n = p.length >> 1;
  let s = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) s += p[2 * j] * p[2 * i + 1] - p[2 * i] * p[2 * j + 1];
  return s / 2;
}

export function perimeter(p: ArrayLike<number>, closed = true): number {
  const n = p.length >> 1;
  let s = 0;
  for (let i = 1; i < n; i++) s += Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]);
  if (closed && n > 1) s += Math.hypot(p[0] - p[2 * n - 2], p[1] - p[2 * n - 1]);
  return s;
}

export function reversed(p: ArrayLike<number>): Float64Array {
  const n = p.length >> 1;
  const out = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) {
    out[2 * i] = p[2 * (n - 1 - i)];
    out[2 * i + 1] = p[2 * (n - 1 - i) + 1];
  }
  return out;
}

// Drops points closer than eps to their predecessor (and, if closed, the last point if it repeats the first).
export function dedupe(p: ArrayLike<number>, eps: number, closed: boolean): Float64Array {
  const out: number[] = [];
  for (let i = 0; i < p.length; i += 2) {
    const n = out.length;
    if (n && Math.hypot(p[i] - out[n - 2], p[i + 1] - out[n - 1]) <= eps) continue;
    out.push(p[i], p[i + 1]);
  }
  while (closed && out.length >= 4 && Math.hypot(out[0] - out[out.length - 2], out[1] - out[out.length - 1]) <= eps) out.length -= 2;
  return Float64Array.from(out);
}

// Points at equal arc-length spacing (about ds) along the polyline; the closing edge is included if closed.
export function resample(p: ArrayLike<number>, ds: number, closed: boolean): Float64Array {
  const n = p.length >> 1;
  if (n < 2) return Float64Array.from(p);
  const L = perimeter(p, closed);
  const m = Math.max(closed ? 3 : 2, Math.round(L / ds));
  const step = L / (closed ? m : m - 1);
  const out = new Float64Array(2 * m);
  const segs = closed ? n : n - 1;
  let seg = 0;
  let segStart = 0;
  let segLen = Math.hypot(p[2] - p[0], p[3] - p[1]);
  for (let k = 0; k < m; k++) {
    const s = Math.min(k * step, L);
    while (seg < segs - 1 && segStart + segLen < s) {
      segStart += segLen;
      seg++;
      const b = (seg + 1) % n;
      segLen = Math.hypot(p[2 * b] - p[2 * seg], p[2 * b + 1] - p[2 * seg + 1]);
    }
    const b = (seg + 1) % n;
    const u = segLen > 0 ? Math.min(1, Math.max(0, (s - segStart) / segLen)) : 0;
    out[2 * k] = p[2 * seg] + u * (p[2 * b] - p[2 * seg]);
    out[2 * k + 1] = p[2 * seg + 1] + u * (p[2 * b + 1] - p[2 * seg + 1]);
  }
  return out;
}

// Chaikin corner cutting on a closed polygon: each edge (a, b) becomes (3a + b) / 4, (a + 3b) / 4.
export function chaikinClosed(p: ArrayLike<number>, iterations: number): Float64Array {
  let cur = Float64Array.from(p);
  for (let it = 0; it < iterations; it++) {
    const n = cur.length >> 1;
    const out = new Float64Array(4 * n);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [ax, ay, bx, by] = [cur[2 * i], cur[2 * i + 1], cur[2 * j], cur[2 * j + 1]];
      out.set([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by, 0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by], 4 * i);
    }
    cur = out;
  }
  return cur;
}

// Ramer-Douglas-Peucker on a closed polygon: split at the point farthest from point 0, simplify both chains.
export function rdpClosed(p: ArrayLike<number>, eps: number): Float64Array {
  const n = p.length >> 1;
  if (n <= 3) return Float64Array.from(p);
  let far = 0;
  let best = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(p[2 * i] - p[0], p[2 * i + 1] - p[1]);
    if (d > best) [best, far] = [d, i];
  }
  const keep = new Uint8Array(n);
  keep[0] = keep[far] = 1;
  const stack: [number, number][] = [
    [0, far],
    [far, n],
  ];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const bi = b % n;
    const [ax, ay, bx, by] = [p[2 * a], p[2 * a + 1], p[2 * bi], p[2 * bi + 1]];
    const dx = bx - ax;
    const dy = by - ay;
    const L = Math.hypot(dx, dy);
    let idx = -1;
    let dmax = eps;
    for (let i = a + 1; i < b; i++) {
      const d = L > 0 ? Math.abs((p[2 * i] - ax) * dy - (p[2 * i + 1] - ay) * dx) / L : Math.hypot(p[2 * i] - ax, p[2 * i + 1] - ay);
      if (d > dmax) [dmax, idx] = [d, i];
    }
    if (idx >= 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[2 * i], p[2 * i + 1]);
  return Float64Array.from(out);
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return -orient2d(ax, ay, bx, by, cx, cy); // robust-predicates is negative for counter-clockwise
}

function onSegment(ax: number, ay: number, bx: number, by: number, px: number, py: number): boolean {
  return Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(ay, by) <= py && py <= Math.max(ay, by);
}

// Closed segments [a, b] and [c, d] share a point (exact predicates).
export function segmentsIntersect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  if (o1 === 0 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (o2 === 0 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (o3 === 0 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (o4 === 0 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

// True if any two non-adjacent edges of the closed polygon touch, or adjacent edges fold back onto each other.
// Edges are bucketed on a uniform grid, so this is about linear for drawn outlines.
export function selfIntersects(p: ArrayLike<number>): boolean {
  const n = p.length >> 1;
  if (n < 3) return true;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, p[2 * i]);
    x1 = Math.max(x1, p[2 * i]);
    y0 = Math.min(y0, p[2 * i + 1]);
    y1 = Math.max(y1, p[2 * i + 1]);
  }
  const g = Math.max(1, Math.ceil(Math.sqrt(n)));
  const cw = (x1 - x0) / g || 1;
  const ch = (y1 - y0) / g || 1;
  const cells: number[][] = Array.from({ length: g * g }, () => []);
  const cell = (x: number, y: number) => [Math.min(g - 1, Math.max(0, Math.floor((x - x0) / cw))), Math.min(g - 1, Math.max(0, Math.floor((y - y0) / ch)))];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [i0, j0] = cell(Math.min(p[2 * i], p[2 * j]), Math.min(p[2 * i + 1], p[2 * j + 1]));
    const [i1, j1] = cell(Math.max(p[2 * i], p[2 * j]), Math.max(p[2 * i + 1], p[2 * j + 1]));
    for (let b = j0; b <= j1; b++) for (let a = i0; a <= i1; a++) cells[b * g + a].push(i);
  }
  const checked = new Set<number>();
  for (const list of cells) {
    for (let s = 0; s < list.length; s++) {
      for (let t = s + 1; t < list.length; t++) {
        let e = list[s];
        let f = list[t];
        if (e > f) [e, f] = [f, e];
        const key = e * n + f;
        if (checked.has(key)) continue;
        checked.add(key);
        const e1 = (e + 1) % n;
        const f1 = (f + 1) % n;
        const adjacent = e1 === f || f1 === e;
        if (adjacent) {
          // Adjacent edges share one vertex; they intersect elsewhere only if they are collinear and overlap.
          const [shared, a, b] = e1 === f ? [f, e, f1] : [e, f, e1];
          if (orient(p[2 * a], p[2 * a + 1], p[2 * shared], p[2 * shared + 1], p[2 * b], p[2 * b + 1]) === 0) {
            const dot = (p[2 * a] - p[2 * shared]) * (p[2 * b] - p[2 * shared]) + (p[2 * a + 1] - p[2 * shared + 1]) * (p[2 * b + 1] - p[2 * shared + 1]);
            if (dot > 0) return true;
          }
          continue;
        }
        if (segmentsIntersect(p[2 * e], p[2 * e + 1], p[2 * e1], p[2 * e1 + 1], p[2 * f], p[2 * f + 1], p[2 * f1], p[2 * f1 + 1])) return true;
      }
    }
  }
  return false;
}

export function pointInPolygon(p: ArrayLike<number>, x: number, y: number): boolean {
  const n = p.length >> 1;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = p[2 * i + 1];
    const yj = p[2 * j + 1];
    if (yi > y !== yj > y && x < ((p[2 * j] - p[2 * i]) * (y - yi)) / (yj - yi) + p[2 * i]) inside = !inside;
  }
  return inside;
}

export function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const u = L > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - ax - u * dx, py - ay - u * dy);
}

export function distanceToBoundary(p: ArrayLike<number>, x: number, y: number): number {
  const n = p.length >> 1;
  let d = Infinity;
  for (let i = 0, j = n - 1; i < n; j = i++) d = Math.min(d, distanceToSegment(x, y, p[2 * j], p[2 * j + 1], p[2 * i], p[2 * i + 1]));
  return d;
}

// Largest inscribed disk, from below: the best of a grid search refined by compass search. Any interior point at
// distance r from the boundary is the centre of an inscribed disk of radius r, so the result never overestimates.
export function inradius(p: ArrayLike<number>): { r: number; x: number; y: number } {
  const n = p.length >> 1;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, p[2 * i]);
    x1 = Math.max(x1, p[2 * i]);
    y0 = Math.min(y0, p[2 * i + 1]);
    y1 = Math.max(y1, p[2 * i + 1]);
  }
  const G = 48;
  // Only the six largest grid distances seed the refinement. A distance is a minimum over the edges, so a partial
  // minimum is an upper bound: once it falls below the sixth largest so far, the point cannot be among the six, and its
  // distance is not finished. The result is the same as computing every distance.
  const cands: { r: number; x: number; y: number }[] = [];
  const top: number[] = []; // the six largest distances so far, ascending
  for (let j = 0; j < G; j++) {
    for (let i = 0; i < G; i++) {
      const x = x0 + ((i + 0.5) / G) * (x1 - x0);
      const y = y0 + ((j + 0.5) / G) * (y1 - y0);
      if (!pointInPolygon(p, x, y)) continue;
      const bound = top.length < 6 ? -Infinity : top[0];
      let d = Infinity;
      for (let a = 0, b = n - 1; a < n && d >= bound; b = a++) d = Math.min(d, distanceToSegment(x, y, p[2 * b], p[2 * b + 1], p[2 * a], p[2 * a + 1]));
      if (d < bound) continue;
      cands.push({ r: d, x, y });
      top.push(d);
      top.sort((u, v) => u - v);
      if (top.length > 6) top.shift();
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

// Removes vertices until no edge is shorter than minLen: at the shortest edge, the endpoint whose removal changes the
// area least goes. Features smaller than minLen (a rounded tip, a kink) become single corners at that scale.
export function mergeShortEdges(p: ArrayLike<number>, minLen: number): Float64Array {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < p.length; i += 2) {
    xs.push(p[i]);
    ys.push(p[i + 1]);
  }
  const tri = (i: number) => {
    const n = xs.length;
    const a = (i + n - 1) % n;
    const b = (i + 1) % n;
    return Math.abs((xs[i] - xs[a]) * (ys[b] - ys[a]) - (xs[b] - xs[a]) * (ys[i] - ys[a]));
  };
  while (xs.length > 3) {
    const n = xs.length;
    let k = -1;
    let best = minLen;
    for (let i = 0; i < n; i++) {
      const L = Math.hypot(xs[(i + 1) % n] - xs[i], ys[(i + 1) % n] - ys[i]);
      if (L < best) [best, k] = [L, i];
    }
    if (k < 0) break;
    const j = (k + 1) % n;
    const drop = tri(k) <= tri(j) ? k : j;
    xs.splice(drop, 1);
    ys.splice(drop, 1);
  }
  const out = new Float64Array(2 * xs.length);
  for (let i = 0; i < xs.length; i++) [out[2 * i], out[2 * i + 1]] = [xs[i], ys[i]];
  return out;
}

// Cuts every convex corner sharper than minAngle: vertex v is replaced by the points at distance d along its two
// edges (d capped at 0.45 of either edge), so the new corners measure 90 + theta / 2 degrees. Returns the clipped
// polygon and the cut-off tips as triangles [vx, vy, p1x, p1y, p2x, p2y] (p1 on the incoming edge).
export function clipSharpCorners(p: ArrayLike<number>, d: number, minAngle: number): { poly: Float64Array; tips: number[] } {
  const n = p.length >> 1;
  const out: number[] = [];
  const tips: number[] = [];
  for (let i = 0; i < n; i++) {
    const [vx, vy] = [p[2 * i], p[2 * i + 1]];
    if (interiorAngle(p, i) >= minAngle) {
      out.push(vx, vy);
      continue;
    }
    const a = (i + n - 1) % n;
    const b = (i + 1) % n;
    const la = Math.hypot(p[2 * a] - vx, p[2 * a + 1] - vy);
    const lb = Math.hypot(p[2 * b] - vx, p[2 * b + 1] - vy);
    const s = Math.min(d, 0.45 * la, 0.45 * lb);
    const p1 = [vx + ((p[2 * a] - vx) * s) / la, vy + ((p[2 * a + 1] - vy) * s) / la];
    const p2 = [vx + ((p[2 * b] - vx) * s) / lb, vy + ((p[2 * b + 1] - vy) * s) / lb];
    out.push(p1[0], p1[1], p2[0], p2[1]);
    tips.push(vx, vy, p1[0], p1[1], p2[0], p2[1]);
  }
  return { poly: Float64Array.from(out), tips };
}

// Interior angle at vertex i of a counter-clockwise polygon, in radians (in (0, 2 pi)).
export function interiorAngle(p: ArrayLike<number>, i: number): number {
  const n = p.length >> 1;
  const a = (i + n - 1) % n;
  const b = (i + 1) % n;
  const ux = p[2 * a] - p[2 * i], uy = p[2 * a + 1] - p[2 * i + 1];
  const vx = p[2 * b] - p[2 * i], vy = p[2 * b + 1] - p[2 * i + 1];
  // Angle swept counter-clockwise from (v -> next) to (v -> prev) is the interior angle of a CCW polygon.
  let t = Math.atan2(vx * uy - vy * ux, vx * ux + vy * uy);
  if (t < 0) t += 2 * Math.PI;
  return t;
}
