import { incircle, orient2d } from 'robust-predicates';

// Positive iff (a, b, c) is counter-clockwise; exact (robust-predicates' orient2d has the opposite sign).
export function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return -orient2d(ax, ay, bx, by, cx, cy);
}

export interface Location {
  t: number; // triangle containing the point (inside or on its boundary); -1 if the walk left the domain
  edge: number; // edge of t the point lies on, or -1
  vertex: number; // existing vertex at the point, or -1
  exitEdge: number; // when t = -1: the domain edge (of triangle exitTri) the walk crossed
  exitTri: number;
}

interface Cavity {
  tris: number[];
  // Boundary edges (a, b) seen from inside the cavity, with the triangle beyond and the constraint flag.
  ea: number[];
  eb: number[];
  en: number[];
  ec: number[];
}

// Constrained Delaunay triangulation with incremental (Bowyer-Watson) insertion. Edge k of triangle t runs from
// vertex tv[3t + k] to tv[3t + (k + 1) % 3]; tn[3t + k] is the triangle across it (-1: none), tc[3t + k] = 1 if the
// edge is a constraint (a boundary segment). Insertion never crosses a constraint, so they are preserved.
export class Triangulation {
  x: Float64Array;
  y: Float64Array;
  bnd: Uint8Array; // vertex lies on a constraint
  vt: Int32Array; // some live triangle incident to each vertex
  nV = 0;
  tv: Int32Array;
  tn: Int32Array;
  tc: Uint8Array;
  alive: Uint8Array;
  nT = 0;
  private freeTris: number[] = [];
  private mark: Int32Array;
  private stamp = 0;
  last = 0;
  created: number[] = []; // triangles made by the last fill
  private walkSeed = 1;

  constructor(capV = 1024) {
    this.x = new Float64Array(capV);
    this.y = new Float64Array(capV);
    this.bnd = new Uint8Array(capV);
    this.vt = new Int32Array(capV).fill(-1);
    const capT = 2 * capV + 8;
    this.tv = new Int32Array(3 * capT);
    this.tn = new Int32Array(3 * capT).fill(-1);
    this.tc = new Uint8Array(3 * capT);
    this.alive = new Uint8Array(capT);
    this.mark = new Int32Array(capT);
  }

  private growV(): void {
    const cap = 2 * this.x.length;
    const grow = <T extends Float64Array | Uint8Array | Int32Array>(a: T, fill = 0): T => {
      const b = new (a.constructor as new (n: number) => T)(cap);
      b.set(a);
      if (fill) b.fill(fill as never, a.length);
      return b;
    };
    this.x = grow(this.x);
    this.y = grow(this.y);
    this.bnd = grow(this.bnd);
    this.vt = grow(this.vt, -1);
  }

  private growT(): void {
    const cap = 2 * this.alive.length;
    const tv = new Int32Array(3 * cap);
    tv.set(this.tv);
    const tn = new Int32Array(3 * cap).fill(-1);
    tn.set(this.tn);
    const tc = new Uint8Array(3 * cap);
    tc.set(this.tc);
    const alive = new Uint8Array(cap);
    alive.set(this.alive);
    const mark = new Int32Array(cap);
    mark.set(this.mark);
    Object.assign(this, { tv, tn, tc, alive, mark });
  }

  addVertex(x: number, y: number, onBoundary = false): number {
    if (this.nV === this.x.length) this.growV();
    const v = this.nV++;
    this.x[v] = x;
    this.y[v] = y;
    this.bnd[v] = onBoundary ? 1 : 0;
    return v;
  }

  private newTri(): number {
    const t = this.freeTris.pop();
    if (t !== undefined) return t;
    if (this.nT === this.alive.length) this.growT();
    return this.nT++;
  }

  setTri(t: number, a: number, b: number, c: number): void {
    this.tv[3 * t] = a;
    this.tv[3 * t + 1] = b;
    this.tv[3 * t + 2] = c;
    this.alive[t] = 1;
    this.vt[a] = this.vt[b] = this.vt[c] = t;
  }

  deleteTri(t: number): void {
    this.alive[t] = 0;
    this.freeTris.push(t);
  }

  // Index k of edge (a -> b) in triangle t, or -1.
  edgeIndex(t: number, a: number, b: number): number {
    for (let k = 0; k < 3; k++) if (this.tv[3 * t + k] === a && this.tv[3 * t + ((k + 1) % 3)] === b) return k;
    return -1;
  }

  // Sets t's neighbour across edge k to n and n's back pointer (n's edge is the reverse of t's).
  link(t: number, k: number, n: number, constrained: number): void {
    this.tn[3 * t + k] = n;
    this.tc[3 * t + k] = constrained;
    if (n < 0) return;
    const a = this.tv[3 * t + k];
    const b = this.tv[3 * t + ((k + 1) % 3)];
    const kn = this.edgeIndex(n, b, a);
    if (kn < 0) throw new Error('triangulation: neighbour does not share the edge');
    this.tn[3 * n + kn] = t;
    this.tc[3 * n + kn] = constrained;
  }

  orientV(a: number, b: number, c: number): number {
    return orient(this.x[a], this.y[a], this.x[b], this.y[b], this.x[c], this.y[c]);
  }

  private orientP(a: number, b: number, px: number, py: number): number {
    return orient(this.x[a], this.y[a], this.x[b], this.y[b], px, py);
  }

  // > 0 iff (px, py) is strictly inside the circumcircle of live triangle t.
  inCircle(t: number, px: number, py: number): number {
    const [a, b, c] = [this.tv[3 * t], this.tv[3 * t + 1], this.tv[3 * t + 2]];
    return incircle(this.x[a], this.y[a], this.x[b], this.y[b], this.x[c], this.y[c], px, py);
  }

  // Visibility walk with a rotating edge order (terminates with probability 1 on any triangulation), then a scan.
  locate(px: number, py: number, start = this.last): Location {
    let t = start >= 0 && this.alive[start] ? start : this.anyTri();
    const maxSteps = 4 * this.nT + 16;
    for (let step = 0; step < maxSteps; step++) {
      this.walkSeed = (this.walkSeed * 1103515245 + 12345) & 0x7fffffff;
      const r = this.walkSeed % 3;
      let moved = false;
      for (let i = 0; i < 3; i++) {
        const k = (r + i) % 3;
        const a = this.tv[3 * t + k];
        const b = this.tv[3 * t + ((k + 1) % 3)];
        if (this.orientP(a, b, px, py) < 0) {
          const n = this.tn[3 * t + k];
          if (n < 0) return { t: -1, edge: -1, vertex: -1, exitEdge: k, exitTri: t };
          t = n;
          moved = true;
          break;
        }
      }
      if (!moved) return this.classify(t, px, py);
    }
    return this.scan(px, py);
  }

  scan(px: number, py: number): Location {
    for (let t = 0; t < this.nT; t++) {
      if (!this.alive[t]) continue;
      let inside = true;
      for (let k = 0; k < 3 && inside; k++) if (this.orientP(this.tv[3 * t + k], this.tv[3 * t + ((k + 1) % 3)], px, py) < 0) inside = false;
      if (inside) return this.classify(t, px, py);
    }
    return { t: -1, edge: -1, vertex: -1, exitEdge: -1, exitTri: -1 };
  }

  private classify(t: number, px: number, py: number): Location {
    this.last = t;
    for (let k = 0; k < 3; k++) {
      const v = this.tv[3 * t + k];
      if (this.x[v] === px && this.y[v] === py) return { t, edge: -1, vertex: v, exitEdge: -1, exitTri: -1 };
    }
    for (let k = 0; k < 3; k++) {
      if (this.orientP(this.tv[3 * t + k], this.tv[3 * t + ((k + 1) % 3)], px, py) === 0) return { t, edge: k, vertex: -1, exitEdge: -1, exitTri: -1 };
    }
    return { t, edge: -1, vertex: -1, exitEdge: -1, exitTri: -1 };
  }

  anyTri(): number {
    for (let t = 0; t < this.nT; t++) if (this.alive[t]) return t;
    throw new Error('triangulation is empty');
  }

  // Triangles whose circumcircle contains p, grown from `seeds` without crossing constraints (except the edge
  // being split, given as split = [a, b]).
  cavity(px: number, py: number, seeds: number[], split: [number, number] | null = null): Cavity {
    const stamp = ++this.stamp;
    const tris: number[] = [];
    for (const s of seeds) {
      if (this.mark[s] !== stamp) {
        this.mark[s] = stamp;
        tris.push(s);
      }
    }
    const isSplit = (a: number, b: number) => split !== null && ((a === split[0] && b === split[1]) || (a === split[1] && b === split[0]));
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      for (let k = 0; k < 3; k++) {
        const n = this.tn[3 * t + k];
        if (n < 0 || this.mark[n] === stamp) continue;
        const a = this.tv[3 * t + k];
        const b = this.tv[3 * t + ((k + 1) % 3)];
        if (isSplit(a, b) || (!this.tc[3 * t + k] && this.inCircle(n, px, py) > 0)) {
          this.mark[n] = stamp;
          tris.push(n);
        }
      }
    }
    const c: Cavity = { tris, ea: [], eb: [], en: [], ec: [] };
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const n = this.tn[3 * t + k];
        if (n >= 0 && this.mark[n] === stamp) continue;
        const a = this.tv[3 * t + k];
        const b = this.tv[3 * t + ((k + 1) % 3)];
        if (isSplit(a, b)) continue; // the split edge disappears (a boundary segment with nothing beyond it)
        c.ea.push(a);
        c.eb.push(b);
        c.en.push(n);
        c.ec.push(this.tc[3 * t + k]);
      }
    }
    return c;
  }

  // Replaces the cavity by the star of the new vertex p. Returns false (and changes nothing) if the star would
  // contain a triangle that is not strictly counter-clockwise.
  fill(p: number, c: Cavity, split: [number, number] | null = null): boolean {
    for (let i = 0; i < c.ea.length; i++) if (this.orientV(c.ea[i], c.eb[i], p) <= 0) return false;
    for (const t of c.tris) this.deleteTri(t);
    const byStart = new Map<number, number>();
    const made: number[] = [];
    for (let i = 0; i < c.ea.length; i++) {
      const t = this.newTri();
      this.setTri(t, c.ea[i], c.eb[i], p);
      this.tn[3 * t + 1] = this.tn[3 * t + 2] = -1;
      this.tc[3 * t + 1] = this.tc[3 * t + 2] = 0;
      this.link(t, 0, c.en[i], c.ec[i]);
      byStart.set(c.ea[i], t);
      made.push(t);
    }
    const onSplit = (v: number) => split !== null && (v === split[0] || v === split[1]);
    for (const t of made) {
      const b = this.tv[3 * t + 1];
      const n = byStart.get(b) ?? -1;
      // Edge (b, p) of t is edge (p, b) = edge 2 of the triangle starting at b.
      const cons = onSplit(b) ? 1 : 0;
      this.tn[3 * t + 1] = n;
      this.tc[3 * t + 1] = cons;
      if (n >= 0) {
        this.tn[3 * n + 2] = t;
        this.tc[3 * n + 2] = cons;
      }
    }
    // Star edges with nothing beyond them lie on the split segment.
    for (const t of made) {
      if (this.tn[3 * t + 2] < 0 && onSplit(this.tv[3 * t])) this.tc[3 * t + 2] = 1;
      if (this.tn[3 * t + 1] < 0 && onSplit(this.tv[3 * t + 1])) this.tc[3 * t + 1] = 1;
    }
    this.vt[p] = made[0];
    this.last = made[0];
    this.created = made;
    return true;
  }

  // Inserts a point inside the domain. Returns the new vertex, an existing vertex at the same place, or -1 if the
  // point lies outside or on a constraint, or the insertion would not be valid.
  insert(px: number, py: number, start = this.last, onBoundary = false): number {
    const loc = this.locate(px, py, start);
    if (loc.t < 0) return -1;
    if (loc.vertex >= 0) return loc.vertex;
    const seeds = [loc.t];
    if (loc.edge >= 0) {
      if (this.tc[3 * loc.t + loc.edge]) return -1;
      const n = this.tn[3 * loc.t + loc.edge];
      if (n < 0) return -1;
      seeds.push(n);
    }
    const c = this.cavity(px, py, seeds);
    const p = this.addVertex(px, py, onBoundary);
    if (!this.fill(p, c)) {
      this.nV--;
      return -1;
    }
    return p;
  }

  // Splits constraint (a, b) at (px, py), a point on or within rounding of the segment.
  splitEdge(a: number, b: number, px: number, py: number): number {
    const t = this.triWithEdge(a, b);
    if (t < 0) throw new Error('splitEdge: edge not found');
    const k = this.edgeIndex(t, a, b);
    const seeds = [t];
    const n = this.tn[3 * t + k];
    if (n >= 0) seeds.push(n);
    const split: [number, number] = [a, b];
    const c = this.cavity(px, py, seeds, split);
    const p = this.addVertex(px, py, true);
    if (!this.fill(p, c, split)) {
      this.nV--;
      return -1;
    }
    return p;
  }

  // Live triangles around vertex v (in rotation order where the fan is closed).
  around(v: number, out: number[]): number[] {
    out.length = 0;
    const start = this.vt[v];
    if (start < 0 || !this.alive[start]) return out;
    let t = start;
    // Rotate one way: across the edge leaving v.
    do {
      out.push(t);
      const k = this.tv[3 * t] === v ? 0 : this.tv[3 * t + 1] === v ? 1 : 2;
      t = this.tn[3 * t + ((k + 2) % 3)]; // edge (prev, v)
    } while (t >= 0 && t !== start && out.length < 1000);
    if (t === start) return out;
    // Open fan: rotate the other way from start.
    t = start;
    for (;;) {
      const k = this.tv[3 * t] === v ? 0 : this.tv[3 * t + 1] === v ? 1 : 2;
      t = this.tn[3 * t + k]; // edge (v, next)
      if (t < 0 || out.length >= 1000) break;
      out.push(t);
    }
    return out;
  }

  triWithEdge(a: number, b: number): number {
    const fan: number[] = [];
    for (const t of this.around(a, fan)) {
      if (this.edgeIndex(t, a, b) >= 0) return t;
      if (this.edgeIndex(t, b, a) >= 0) return t;
    }
    return -1;
  }

  // Lawson flip of edge k of t (must be unconstrained with a neighbour). Triangles (a, b, c) and (b, a, d) become
  // (a, d, c) and (d, b, c).
  flip(t: number, k: number): void {
    const n = this.tn[3 * t + k];
    const a = this.tv[3 * t + k];
    const b = this.tv[3 * t + ((k + 1) % 3)];
    const c = this.tv[3 * t + ((k + 2) % 3)];
    const kn = this.edgeIndex(n, b, a);
    const d = this.tv[3 * n + ((kn + 2) % 3)];
    const nBC = this.tn[3 * t + ((k + 1) % 3)], cBC = this.tc[3 * t + ((k + 1) % 3)];
    const nCA = this.tn[3 * t + ((k + 2) % 3)], cCA = this.tc[3 * t + ((k + 2) % 3)];
    const nAD = this.tn[3 * n + ((kn + 1) % 3)], cAD = this.tc[3 * n + ((kn + 1) % 3)];
    const nDB = this.tn[3 * n + ((kn + 2) % 3)], cDB = this.tc[3 * n + ((kn + 2) % 3)];
    this.setTri(t, a, d, c);
    this.setTri(n, d, b, c);
    this.tn[3 * t + 1] = n;
    this.tc[3 * t + 1] = 0;
    this.tn[3 * n + 2] = t;
    this.tc[3 * n + 2] = 0;
    this.link(t, 0, nAD, cAD);
    this.link(t, 2, nCA, cCA);
    this.link(n, 0, nDB, cDB);
    this.link(n, 1, nBC, cBC);
  }

  // Flips every unconstrained edge that is not locally Delaunay until none is left (or maxFlips). With keepOffBoundary,
  // a flip that would make a triangle with all three vertices on the boundary is skipped.
  makeDelaunay(maxFlips = 1 << 20, keepOffBoundary = false): number {
    let flips = 0;
    const stack: number[] = [];
    for (let t = 0; t < this.nT; t++) if (this.alive[t]) stack.push(t);
    while (stack.length && flips < maxFlips) {
      const t = stack.pop()!;
      if (!this.alive[t]) continue;
      for (let k = 0; k < 3; k++) {
        const n = this.tn[3 * t + k];
        if (n < 0 || this.tc[3 * t + k]) continue;
        const kn = this.edgeIndex(n, this.tv[3 * t + ((k + 1) % 3)], this.tv[3 * t + k]);
        const d = this.tv[3 * n + ((kn + 2) % 3)];
        if (keepOffBoundary && this.bnd[d]) {
          const a = this.tv[3 * t + k], b = this.tv[3 * t + ((k + 1) % 3)], c = this.tv[3 * t + ((k + 2) % 3)];
          if (this.bnd[c] && (this.bnd[a] || this.bnd[b])) continue;
        }
        if (this.inCircle(t, this.x[d], this.y[d]) > 0) {
          this.flip(t, k);
          flips++;
          stack.push(t, n);
          break;
        }
      }
    }
    return flips;
  }
}
