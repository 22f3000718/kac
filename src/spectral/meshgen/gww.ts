import { boundaryEdges, orientCCW, signedArea2, type Mesh } from '../mesh';
import { mulberry32 } from '../rng';

export type GwwDrum = 'A' | 'B';

type P = readonly [number, number];
type Tile = readonly [P, P, P];

// Each drum is seven copies of the half-square with corners (0,0), (1,0), (0,1), in units of the leg.
// Tile [T0, T1, T2] is the image of the reference triangle under x -> T0 + x (T1 - T0) + y (T2 - T0).
// Adjacent tiles are mirror images across their shared edge. Gluings follow Sunada's construction on
// the Fano plane: three involutions of GL(3,2) glue the tiles of drum A through their action on points
// and those of drum B through their action on lines (Gordon-Webb-Wolpert 1992; Buser-Conway-Doyle-
// Semmler 1994). Among all choices this is the only pair that embeds in the plane without being congruent.
export const GWW_TILES: Record<GwwDrum, readonly Tile[]> = {
  A: [
    [[0, 0], [1, 0], [0, 1]],
    [[-1, 1], [-1, 0], [0, 1]],
    [[1, -1], [1, 0], [0, -1]],
    [[0, 0], [-1, 0], [0, 1]],
    [[0, 0], [1, 0], [0, -1]],
    [[1, -1], [1, -2], [0, -1]],
    [[1, -1], [1, 0], [2, -1]],
  ],
  B: [
    [[0, 0], [1, 0], [0, 1]],
    [[-1, 1], [-1, 0], [0, 1]],
    [[-1, -1], [-1, 0], [0, -1]],
    [[0, 0], [-1, 0], [0, 1]],
    [[0, 0], [-1, 0], [0, -1]],
    [[-1, -1], [-1, -2], [0, -1]],
    [[-1, -1], [-1, -2], [-2, -1]],
  ],
};

export interface GwwMeshOptions {
  leg?: number;
  // Random displacement of tile-interior vertices, as a fraction of the sub-triangle leg.
  jitter?: number;
  seed?: number;
}

// Every tile carries the image of the same structured mesh of the reference triangle (n segments per
// leg), so with jitter = 0 the two drums share one reference mesh.
export function gwwMesh(drum: GwwDrum, n: number, opts: GwwMeshOptions = {}): Mesh {
  const leg = opts.leg ?? 1;
  const jitter = opts.jitter ?? 0;
  const rnd = mulberry32(opts.seed ?? 1);
  const ref: number[] = [];
  const local = new Map<number, number>();
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i + j <= n; i++) {
      local.set(i * (n + 1) + j, ref.length / 2);
      ref.push(i, j);
    }
  }
  const id = (i: number, j: number) => local.get(i * (n + 1) + j)!;
  const refTris: number[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i + j < n; i++) {
      refTris.push(id(i, j), id(i + 1, j), id(i, j + 1));
      if (i + j < n - 1) refTris.push(id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
    }
  }

  // Lattice coordinates in units of leg / n are integers, so shared vertices weld exactly.
  const weld = new Map<string, number>();
  const xy: number[] = [];
  const interior: boolean[] = [];
  const tris: number[] = [];
  for (const [t0, t1, t2] of GWW_TILES[drum]) {
    const map = new Int32Array(ref.length / 2);
    for (let v = 0; v < ref.length / 2; v++) {
      const i = ref[2 * v];
      const j = ref[2 * v + 1];
      const X = n * t0[0] + i * (t1[0] - t0[0]) + j * (t2[0] - t0[0]);
      const Y = n * t0[1] + i * (t1[1] - t0[1]) + j * (t2[1] - t0[1]);
      const key = `${X},${Y}`;
      let g = weld.get(key);
      if (g === undefined) {
        g = xy.length / 2;
        weld.set(key, g);
        xy.push(X, Y);
        interior.push(i > 0 && j > 0 && i + j < n);
      }
      map[v] = g;
    }
    for (const v of refTris) tris.push(map[v]);
  }

  const h = leg / n;
  const vertices = Float64Array.from(xy, (c) => c * h);
  const triangles = Int32Array.from(tris);
  orientCCW(vertices, triangles);
  if (jitter > 0) {
    for (let v = 0; v < interior.length; v++) {
      if (!interior[v]) continue;
      const r = jitter * h * Math.sqrt(rnd());
      const th = 2 * Math.PI * rnd();
      vertices[2 * v] += r * Math.cos(th);
      vertices[2 * v + 1] += r * Math.sin(th);
    }
    for (let e = 0; e < triangles.length; e += 3) {
      if (signedArea2(vertices, triangles[e], triangles[e + 1], triangles[e + 2]) <= 0) throw new Error('jitter inverted a triangle');
    }
  }
  return { vertices, triangles };
}

// Outline of a drum as a counter-clockwise polygon (corners only, collinear points dropped), in units of leg.
export function gwwPolygon(drum: GwwDrum, leg = 1): Float64Array {
  const m = gwwMesh(drum, 1, { leg });
  const be = boundaryEdges(m);
  const next = new Map<number, number>();
  for (let i = 0; i < be.length; i += 2) next.set(be[i], be[i + 1]);
  const loop: number[] = [be[0]];
  for (let v = next.get(be[0])!; v !== be[0]; v = next.get(v)!) loop.push(v);
  const v = m.vertices;
  const out: number[] = [];
  for (let i = 0; i < loop.length; i++) {
    const [a, b, c] = [loop[(i + loop.length - 1) % loop.length], loop[i], loop[(i + 1) % loop.length]];
    const cross = (v[2 * b] - v[2 * a]) * (v[2 * c + 1] - v[2 * a + 1]) - (v[2 * c] - v[2 * a]) * (v[2 * b + 1] - v[2 * a + 1]);
    if (cross !== 0) out.push(v[2 * b], v[2 * b + 1]);
  }
  return Float64Array.from(out);
}
