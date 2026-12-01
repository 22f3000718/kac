import { clipSharpCorners, perimeter, pointInPolygon, selfIntersects, signedArea } from '../geom/polygon';
import type { Mesh } from '../spectral/mesh';
import { mulberry32 } from '../spectral/rng';
import { Triangulation } from './cdt';

// Corners below 80 degrees are cut (or kept as one tip triangle). With a 25-degree minimum angle an all-boundary
// triangle is forced only below 50 degrees; the cut sits higher because near 60 degrees Ruppert refinement can keep
// splitting the two segments that meet at the corner.
export const SHARP_CORNER = (80 * Math.PI) / 180;

export interface MeshOptions {
  h: number; // target edge length (world units)
  minAngle?: number; // degrees; refinement makes every triangle at least this good (default 26)
  maxVertices?: number; // give up (too thin for this resolution) beyond this many vertices
  seed?: number;
  // Corners sharper than SHARP_CORNER: 'clip' cuts the tip off at distance h; 'ear' keeps it as one triangle with all
  // three vertices on the boundary. Both give the same P1 space (the tip triangle carries no free vertex); 'ear' keeps
  // the mesh boundary equal to the input polygon. Drawn shapes are clipped before they get here.
  sharpCorners?: 'clip' | 'ear';
  smoothingPasses?: number;
}

export interface MeshStats {
  h: number;
  vertices: number;
  boundaryVertices: number;
  triangles: number;
  minAngle: number; // degrees
  allBoundaryTriangles: number;
  tips: number; // sharp corners cut (clip) or kept as one triangle (ear)
  refinements: number; // points added by refinement (circumcentres, corner points, segment midpoints)
  ms: number;
}

export type MeshResult = { ok: true; mesh: Mesh; boundary: Uint8Array; stats: MeshStats } | { ok: false; reason: 'thin' | 'invalid'; detail: string };

const SQRT3_2 = Math.sqrt(3) / 2;

function triAngles(x: Float64Array, y: Float64Array, a: number, b: number, c: number): number {
  const ab = Math.hypot(x[b] - x[a], y[b] - y[a]);
  const bc = Math.hypot(x[c] - x[b], y[c] - y[b]);
  const ca = Math.hypot(x[a] - x[c], y[a] - y[c]);
  const ang = (o: number, p: number, q: number) => Math.acos(Math.min(1, Math.max(-1, (p * p + q * q - o * o) / (2 * p * q))));
  return Math.min(ang(bc, ab, ca), ang(ca, ab, bc), ang(ab, bc, ca));
}

// Quality triangulation of a simple counter-clockwise polygon: boundary nodes every ~h along each edge, interior
// points on a jittered triangular lattice of spacing h, constrained Delaunay triangulation, Ruppert refinement
// (circumcentres, corner points, and midpoints of encroached boundary segments) until every triangle has its smallest
// angle >= minAngle, no triangle has all three vertices on the boundary and none is much larger than h, then smart
// Laplacian smoothing with Delaunay flips (neither can lower the smallest angle).
export function meshPolygon(polygon: ArrayLike<number>, opts: MeshOptions): MeshResult {
  const t0 = performance.now();
  const h = opts.h;
  const minAngle = ((opts.minAngle ?? 26) * Math.PI) / 180;
  const maxVertices = opts.maxVertices ?? 20000;
  const rnd = mulberry32(opts.seed ?? 1);
  if (!(h > 0) || polygon.length < 6) return { ok: false, reason: 'invalid', detail: 'need a positive h and at least 3 points' };
  for (let i = 0; i < polygon.length; i++) if (!Number.isFinite(polygon[i])) return { ok: false, reason: 'invalid', detail: 'non-finite coordinate' };
  if (!(signedArea(polygon) > 0)) return { ok: false, reason: 'invalid', detail: 'polygon must be counter-clockwise with positive area' };
  if (selfIntersects(polygon)) return { ok: false, reason: 'invalid', detail: 'polygon intersects itself' };

  const { poly, tips } = clipSharpCorners(polygon, h, SHARP_CORNER);
  if (tips.length && selfIntersects(poly)) return { ok: false, reason: 'thin', detail: 'a sharp corner is too close to another part of the outline' };
  const np = poly.length >> 1;

  // Boundary nodes: polygon vertices, plus round(len / h) - 1 equally spaced points inside each edge.
  const bx: number[] = [];
  const by: number[] = [];
  const corner: number[] = []; // index into bx of each polygon vertex
  for (let i = 0; i < np; i++) {
    const j = (i + 1) % np;
    const [ax, ay, cx, cy] = [poly[2 * i], poly[2 * i + 1], poly[2 * j], poly[2 * j + 1]];
    const m = Math.max(1, Math.round(Math.hypot(cx - ax, cy - ay) / h));
    corner.push(bx.length);
    for (let k = 0; k < m; k++) {
      bx.push(ax + ((cx - ax) * k) / m);
      by.push(ay + ((cy - ay) * k) / m);
    }
  }
  const nb = bx.length;
  if (nb > maxVertices) return { ok: false, reason: 'thin', detail: `${nb} boundary nodes exceed the vertex budget` };

  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < nb; i++) {
    x0 = Math.min(x0, bx[i]);
    x1 = Math.max(x1, bx[i]);
    y0 = Math.min(y0, by[i]);
    y1 = Math.max(y1, by[i]);
  }
  const span = Math.max(x1 - x0, y1 - y0);
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;

  const T = new Triangulation(Math.max(64, Math.ceil(1.3 * (nb + (signedArea(poly) / (SQRT3_2 * h * h)) * 1.2))));
  const s0 = T.addVertex(mx - 20 * span, my - 20 * span);
  const s1 = T.addVertex(mx + 20 * span, my - 20 * span);
  const s2 = T.addVertex(mx, my + 20 * span);
  const st = 0;
  T.nT = 1;
  T.setTri(st, s0, s1, s2);
  T.tn.fill(-1, 0, 3);

  const bnode = new Int32Array(nb);
  for (let i = 0; i < nb; i++) {
    const v = T.insert(bx[i], by[i], T.last, true);
    if (v < 0 || v !== T.nV - 1) return { ok: false, reason: 'invalid', detail: 'duplicate or unplaceable boundary point' };
    bnode[i] = v;
  }

  // Recover the boundary segments; a missing one is split at its midpoint until its pieces are Delaunay edges.
  const markConstraint = (a: number, b: number): boolean => {
    const t = T.triWithEdge(a, b);
    if (t < 0) return false;
    let k = T.edgeIndex(t, a, b);
    if (k < 0) k = T.edgeIndex(t, b, a);
    T.link(t, k, T.tn[3 * t + k], 1);
    return true;
  };
  const segQueue: [number, number][] = [];
  for (let i = 0; i < nb; i++) segQueue.push([bnode[i], bnode[(i + 1) % nb]]);
  const minSeg = h * 2 ** -10;
  let refinements = 0;
  while (segQueue.length) {
    const [a, b] = segQueue.pop()!;
    if (markConstraint(a, b)) continue;
    const L = Math.hypot(T.x[b] - T.x[a], T.y[b] - T.y[a]);
    if (L < minSeg) return { ok: false, reason: 'thin', detail: 'boundary segment cannot be recovered' };
    const m = T.insert((T.x[a] + T.x[b]) / 2, (T.y[a] + T.y[b]) / 2, T.vt[a], true);
    if (m < 0) return { ok: false, reason: 'invalid', detail: 'boundary segment crosses another' };
    refinements++;
    segQueue.push([a, m], [m, b]);
  }

  // Remove everything outside: flood from the super-triangle corners across unconstrained edges.
  const outside = new Uint8Array(T.nT);
  const stack: number[] = [];
  for (let t = 0; t < T.nT; t++) {
    if (!T.alive[t]) continue;
    const [a, b, c] = [T.tv[3 * t], T.tv[3 * t + 1], T.tv[3 * t + 2]];
    if (a < 3 || b < 3 || c < 3) {
      outside[t] = 1;
      stack.push(t);
    }
  }
  while (stack.length) {
    const t = stack.pop()!;
    for (let k = 0; k < 3; k++) {
      const n = T.tn[3 * t + k];
      if (n < 0 || outside[n] || T.tc[3 * t + k]) continue;
      outside[n] = 1;
      stack.push(n);
    }
  }
  let inner = 0;
  for (let t = 0; t < T.nT; t++) {
    if (!T.alive[t]) continue;
    if (outside[t]) {
      for (let k = 0; k < 3; k++) {
        const n = T.tn[3 * t + k];
        if (n >= 0 && !outside[n]) {
          const kn = T.edgeIndex(n, T.tv[3 * t + ((k + 1) % 3)], T.tv[3 * t + k]);
          T.tn[3 * n + kn] = -1;
        }
      }
      T.deleteTri(t);
    } else inner++;
  }
  if (!inner) return { ok: false, reason: 'invalid', detail: 'nothing inside the boundary' };
  for (let t = 0; t < T.nT; t++) if (T.alive[t]) T.vt[T.tv[3 * t]] = T.vt[T.tv[3 * t + 1]] = T.vt[T.tv[3 * t + 2]] = t;
  T.last = T.vt[bnode[0]];

  // Interior lattice, kept clear of the boundary: outside every segment's diametral circle (so no segment starts out
  // encroached) and at least 0.45 h from it.
  const cell = 1.5 * h;
  const gx = Math.max(1, Math.ceil((x1 - x0) / cell) + 1);
  const gy = Math.max(1, Math.ceil((y1 - y0) / cell) + 1);
  const grid: number[][] = Array.from({ length: gx * gy }, () => []);
  const segA: number[] = [];
  const segB: number[] = [];
  for (let t = 0; t < T.nT; t++) {
    if (!T.alive[t]) continue;
    for (let k = 0; k < 3; k++) {
      if (T.tn[3 * t + k] >= 0) continue;
      const a = T.tv[3 * t + k];
      const b = T.tv[3 * t + ((k + 1) % 3)];
      const s = segA.length;
      segA.push(a);
      segB.push(b);
      const i0 = Math.floor((Math.min(T.x[a], T.x[b]) - x0) / cell), i1 = Math.floor((Math.max(T.x[a], T.x[b]) - x0) / cell);
      const j0 = Math.floor((Math.min(T.y[a], T.y[b]) - y0) / cell), j1 = Math.floor((Math.max(T.y[a], T.y[b]) - y0) / cell);
      for (let j = Math.max(0, j0); j <= Math.min(gy - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(gx - 1, i1); i++) grid[j * gx + i].push(s);
    }
  }
  const clear = (px: number, py: number): boolean => {
    const ci = Math.floor((px - x0) / cell);
    const cj = Math.floor((py - y0) / cell);
    for (let j = Math.max(0, cj - 1); j <= Math.min(gy - 1, cj + 1); j++) {
      for (let i = Math.max(0, ci - 1); i <= Math.min(gx - 1, ci + 1); i++) {
        for (const s of grid[j * gx + i]) {
          const [a, b] = [segA[s], segB[s]];
          const ax = T.x[a], ay = T.y[a], cx = T.x[b], cy = T.y[b];
          const r2 = ((cx - ax) ** 2 + (cy - ay) ** 2) / 4;
          if ((px - (ax + cx) / 2) ** 2 + (py - (ay + cy) / 2) ** 2 <= 1.1 * r2) return false;
          const dx = cx - ax, dy = cy - ay;
          const u = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
          if (Math.hypot(px - ax - u * dx, py - ay - u * dy) < 0.45 * h) return false;
        }
      }
    }
    return true;
  };
  const rot = (rnd() * Math.PI) / 3;
  const [cr, sr] = [Math.cos(rot), Math.sin(rot)];
  const R = 0.75 * Math.hypot(x1 - x0, y1 - y0) + 2 * h;
  const ox = rnd() * h;
  const oy = rnd() * h;
  const rows = Math.ceil(R / (SQRT3_2 * h));
  const cols = Math.ceil(R / h) + 1;
  for (let j = -rows; j <= rows; j++) {
    for (let i = -cols; i <= cols; i++) {
      const u = (i + (j & 1 ? 0.5 : 0)) * h + ox;
      const w = j * SQRT3_2 * h + oy;
      const jr = 0.1 * h * Math.sqrt(rnd());
      const ja = 2 * Math.PI * rnd();
      const px = mx + cr * u - sr * w + jr * Math.cos(ja);
      const py = my + sr * u + cr * w + jr * Math.sin(ja);
      if (px < x0 || px > x1 || py < y0 || py > y1) continue;
      if (!pointInPolygon(poly, px, py) || !clear(px, py)) continue;
      let v = T.insert(px, py, T.last);
      if (v < 0) {
        const loc = T.scan(px, py);
        if (loc.t >= 0) v = T.insert(px, py, loc.t);
      }
      if (T.nV > maxVertices) return { ok: false, reason: 'thin', detail: 'vertex budget exceeded by the lattice' };
    }
  }

  // Ruppert refinement.
  const rMax = 1.0 * h;
  const triQueue: number[] = [];
  for (let t = 0; t < T.nT; t++) if (T.alive[t]) triQueue.push(t);
  const segSplit: [number, number][] = [];
  const encroachedBy = (a: number, b: number, px: number, py: number) => (T.x[a] - px) * (T.x[b] - px) + (T.y[a] - py) * (T.y[b] - py) < 0;
  const queueNew = (): void => {
    // New triangles: refine later; a constraint whose apex now sits in its diametral circle is encroached.
    for (const t of T.created) {
      triQueue.push(t);
      for (let k = 0; k < 3; k++) {
        if (!T.tc[3 * t + k]) continue;
        const a = T.tv[3 * t + k], b = T.tv[3 * t + ((k + 1) % 3)], c = T.tv[3 * t + ((k + 2) % 3)];
        if (encroachedBy(a, b, T.x[c], T.y[c])) segSplit.push([a, b]);
      }
    }
  };
  for (let t = 0; t < T.nT; t++) {
    if (!T.alive[t]) continue;
    for (let k = 0; k < 3; k++) {
      if (!T.tc[3 * t + k]) continue;
      const a = T.tv[3 * t + k], b = T.tv[3 * t + ((k + 1) % 3)], c = T.tv[3 * t + ((k + 2) % 3)];
      if (encroachedBy(a, b, T.x[c], T.y[c])) segSplit.push([a, b]);
    }
  }
  const splitSegment = (a: number, b: number): MeshResult | null => {
    if (T.triWithEdge(a, b) < 0) return null; // already split
    if (Math.hypot(T.x[b] - T.x[a], T.y[b] - T.y[a]) < minSeg) return { ok: false, reason: 'thin', detail: 'boundary refinement does not terminate' };
    const m = T.splitEdge(a, b, (T.x[a] + T.x[b]) / 2, (T.y[a] + T.y[b]) / 2);
    if (m < 0) return { ok: false, reason: 'thin', detail: 'cannot split a boundary segment' };
    refinements++;
    queueNew();
    return null;
  };
  const isBad = (t: number): boolean => {
    const [a, b, c] = [T.tv[3 * t], T.tv[3 * t + 1], T.tv[3 * t + 2]];
    if (T.bnd[a] && T.bnd[b] && T.bnd[c]) return true;
    if (triAngles(T.x, T.y, a, b, c) < minAngle) return true;
    const la = Math.hypot(T.x[b] - T.x[c], T.y[b] - T.y[c]), lb = Math.hypot(T.x[c] - T.x[a], T.y[c] - T.y[a]), lc = Math.hypot(T.x[a] - T.x[b], T.y[a] - T.y[b]);
    const area2 = T.orientV(a, b, c);
    return (la * lb * lc) / (2 * area2) > rMax;
  };
  // Point to insert for bad triangle t: on the bisector of a boundary corner if t has two boundary edges (a
  // circumcentre there would encroach both and refine forever), else the circumcentre.
  const steiner = (t: number): [number, number] => {
    for (let k = 0; k < 3; k++) {
      if (T.tc[3 * t + k] && T.tc[3 * t + ((k + 2) % 3)]) {
        const v = T.tv[3 * t + k];
        const nx = T.tv[3 * t + ((k + 1) % 3)];
        const pv = T.tv[3 * t + ((k + 2) % 3)];
        const l1 = Math.hypot(T.x[nx] - T.x[v], T.y[nx] - T.y[v]);
        const l2 = Math.hypot(T.x[pv] - T.x[v], T.y[pv] - T.y[v]);
        const ux = (T.x[nx] - T.x[v]) / l1 + (T.x[pv] - T.x[v]) / l2;
        const uy = (T.y[nx] - T.y[v]) / l1 + (T.y[pv] - T.y[v]) / l2;
        const ul = Math.hypot(ux, uy);
        const l = Math.min(l1, l2);
        return [T.x[v] + (l * ux) / ul, T.y[v] + (l * uy) / ul];
      }
    }
    const [a, b, c] = [T.tv[3 * t], T.tv[3 * t + 1], T.tv[3 * t + 2]];
    const ax = T.x[a], ay = T.y[a];
    const bx2 = T.x[b] - ax, by2 = T.y[b] - ay, cx2 = T.x[c] - ax, cy2 = T.y[c] - ay;
    const d = 2 * (bx2 * cy2 - by2 * cx2);
    const b2 = bx2 * bx2 + by2 * by2, c2 = cx2 * cx2 + cy2 * cy2;
    return [ax + (cy2 * b2 - by2 * c2) / d, ay + (bx2 * c2 - cx2 * b2) / d];
  };
  let guard = 0;
  const guardMax = 40 * maxVertices;
  while (segSplit.length || triQueue.length) {
    if (++guard > guardMax) return { ok: false, reason: 'thin', detail: 'refinement did not converge' };
    if (T.nV > maxVertices) return { ok: false, reason: 'thin', detail: 'vertex budget exceeded by refinement' };
    if (segSplit.length) {
      const [a, b] = segSplit.pop()!;
      const r = splitSegment(a, b);
      if (r) return r;
      continue;
    }
    const t = triQueue.pop()!;
    if (!T.alive[t] || !isBad(t)) continue;
    const [px, py] = steiner(t);
    const loc = T.locate(px, py, t);
    if (loc.t < 0) {
      // Outside: the boundary edge the walk crossed lies between t and the point; split it.
      const k = loc.exitEdge;
      segSplit.push([T.tv[3 * loc.exitTri + k], T.tv[3 * loc.exitTri + ((k + 1) % 3)]]);
      triQueue.push(t);
      continue;
    }
    if (loc.vertex >= 0) return { ok: false, reason: 'thin', detail: 'refinement point coincides with a vertex' };
    if (loc.edge >= 0 && (T.tc[3 * loc.t + loc.edge] || T.tn[3 * loc.t + loc.edge] < 0)) {
      const k = loc.edge;
      segSplit.push([T.tv[3 * loc.t + k], T.tv[3 * loc.t + ((k + 1) % 3)]]);
      triQueue.push(t);
      continue;
    }
    const seeds = [loc.t];
    if (loc.edge >= 0) seeds.push(T.tn[3 * loc.t + loc.edge]);
    const cav = T.cavity(px, py, seeds);
    let enc = false;
    for (let i = 0; i < cav.ea.length; i++) {
      if (cav.ec[i] && encroachedBy(cav.ea[i], cav.eb[i], px, py)) {
        segSplit.push([cav.ea[i], cav.eb[i]]);
        enc = true;
      }
    }
    if (enc) {
      triQueue.push(t);
      continue;
    }
    const p = T.addVertex(px, py);
    if (!T.fill(p, cav)) return { ok: false, reason: 'thin', detail: 'invalid refinement cavity' };
    refinements++;
    queueNew();
  }

  // Smart Laplacian smoothing of interior vertices, each pass followed by Delaunay flips.
  const fan: number[] = [];
  for (let pass = 0; pass < (opts.smoothingPasses ?? 3); pass++) {
    for (let v = 3; v < T.nV; v++) {
      if (T.bnd[v]) continue;
      T.around(v, fan);
      if (!fan.length) continue;
      let sx = 0, sy = 0, worst = Infinity;
      for (const t of fan) {
        for (let k = 0; k < 3; k++) {
          const u = T.tv[3 * t + k];
          if (u !== v) {
            sx += T.x[u];
            sy += T.y[u];
          }
        }
        worst = Math.min(worst, triAngles(T.x, T.y, T.tv[3 * t], T.tv[3 * t + 1], T.tv[3 * t + 2]));
      }
      const [ox2, oy2] = [T.x[v], T.y[v]];
      T.x[v] = sx / (2 * fan.length);
      T.y[v] = sy / (2 * fan.length);
      let ok = true;
      let after = Infinity;
      for (const t of fan) {
        const [a, b, c] = [T.tv[3 * t], T.tv[3 * t + 1], T.tv[3 * t + 2]];
        if (T.orientV(a, b, c) <= 0) {
          ok = false;
          break;
        }
        after = Math.min(after, triAngles(T.x, T.y, a, b, c));
      }
      if (!ok || after < worst) {
        T.x[v] = ox2;
        T.y[v] = oy2;
      }
    }
    T.makeDelaunay(1 << 20, true);
  }

  // Output: drop the super-triangle vertices, renumber, and add the kept sharp-corner tips.
  const ear = (opts.sharpCorners ?? 'ear') === 'ear';
  const map = new Int32Array(T.nV).fill(-1);
  const xy: number[] = [];
  const bndOut: number[] = [];
  const tris: number[] = [];
  for (let t = 0; t < T.nT; t++) {
    if (!T.alive[t]) continue;
    for (let k = 0; k < 3; k++) {
      const v = T.tv[3 * t + k];
      if (map[v] < 0) {
        map[v] = xy.length / 2;
        xy.push(T.x[v], T.y[v]);
        bndOut.push(T.bnd[v]);
      }
      tris.push(map[v]);
    }
  }
  if (ear && tips.length) {
    const find = (px: number, py: number) => {
      for (let i = 0; i < xy.length; i += 2) if (xy[i] === px && xy[i + 1] === py) return i / 2;
      return -1;
    };
    for (let i = 0; i < tips.length; i += 6) {
      const p1 = find(tips[i + 2], tips[i + 3]);
      const p2 = find(tips[i + 4], tips[i + 5]);
      if (p1 < 0 || p2 < 0) return { ok: false, reason: 'invalid', detail: 'corner tip lost its base' };
      const v = xy.length / 2;
      xy.push(tips[i], tips[i + 1]);
      bndOut.push(1);
      tris.push(p1, v, p2);
    }
  }
  const vertices = Float64Array.from(xy);
  const triangles = Int32Array.from(tris);
  const boundary = Uint8Array.from(bndOut);
  let worst = Infinity;
  let allB = 0;
  for (let e = 0; e < triangles.length; e += 3) {
    const [a, b, c] = [triangles[e], triangles[e + 1], triangles[e + 2]];
    worst = Math.min(worst, triAnglesFlat(vertices, a, b, c));
    if (boundary[a] && boundary[b] && boundary[c]) allB++;
  }
  let nbOut = 0;
  for (const b of boundary) nbOut += b;
  return {
    ok: true,
    mesh: { vertices, triangles },
    boundary,
    stats: {
      h,
      vertices: vertices.length / 2,
      boundaryVertices: nbOut,
      triangles: triangles.length / 3,
      minAngle: (worst * 180) / Math.PI,
      allBoundaryTriangles: allB,
      tips: tips.length / 6,
      refinements,
      ms: performance.now() - t0,
    },
  };
}

export function triAnglesFlat(v: ArrayLike<number>, a: number, b: number, c: number): number {
  const ab = Math.hypot(v[2 * b] - v[2 * a], v[2 * b + 1] - v[2 * a + 1]);
  const bc = Math.hypot(v[2 * c] - v[2 * b], v[2 * c + 1] - v[2 * b + 1]);
  const ca = Math.hypot(v[2 * a] - v[2 * c], v[2 * a + 1] - v[2 * c + 1]);
  const ang = (o: number, p: number, q: number) => Math.acos(Math.min(1, Math.max(-1, (p * p + q * q - o * o) / (2 * p * q))));
  return Math.min(ang(bc, ab, ca), ang(ca, ab, bc), ang(ab, bc, ca));
}

// Vertex count of a lattice mesh at spacing h: interior A / (h^2 sqrt(3) / 2) plus the boundary nodes, less the
// lattice cleared along the boundary strip. Solved for h given a target count.
export function spacingFor(area: number, perim: number, target: number): number {
  const a = target;
  const b = -0.42 * perim;
  const c = -area / SQRT3_2;
  return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
}

export interface TargetOptions {
  target: number;
  max: number;
  seed?: number;
  sharpCorners?: 'clip' | 'ear';
  minAngle?: number;
}

// Meshes at the spacing that lands the vertex count near target and at most max: estimate h, mesh, rescale, retry.
// A shape that still needs more than max vertices has features too thin for this resolution.
export function meshToTarget(polygon: ArrayLike<number>, o: TargetOptions): MeshResult {
  let h = spacingFor(signedArea(polygon), perimeter(polygon), o.target);
  let last: MeshResult | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = meshPolygon(polygon, { h, maxVertices: 2 * o.max, seed: o.seed, sharpCorners: o.sharpCorners, minAngle: o.minAngle });
    if (!r.ok) {
      if (r.reason === 'invalid') return r;
      last = r;
      h *= 1.25;
      continue;
    }
    if (r.stats.vertices <= o.max) return r;
    last = { ok: false, reason: 'thin', detail: `needs ${r.stats.vertices} vertices at h = ${h.toPrecision(3)}` };
    h *= Math.sqrt(r.stats.vertices / o.target) * 1.02;
  }
  return last ?? { ok: false, reason: 'thin', detail: 'no attempt succeeded' };
}
