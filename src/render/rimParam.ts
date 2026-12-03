// Arc-length parameter along the boundary, for drawing the rim progressively ("the rim draws itself"). Boundary edges
// (boundaryEdges: a -> b, oriented by their triangle) are chained into loops; each loop starts at its vertex nearest
// to (ox, oy) and runs 0 -> 1. Returns (s0, s1) per edge, in the order of `edges`.
export function rimParameter(vertices: ArrayLike<number>, edges: Int32Array, ox: number, oy: number): Float32Array {
  const m = edges.length / 2;
  const out = new Float32Array(2 * m);
  const next = new Map<number, number>(); // start vertex -> edge index
  for (let i = 0; i < m; i++) next.set(edges[2 * i], i);
  const done = new Uint8Array(m);
  const len = (i: number) => Math.hypot(vertices[2 * edges[2 * i + 1]] - vertices[2 * edges[2 * i]], vertices[2 * edges[2 * i + 1] + 1] - vertices[2 * edges[2 * i] + 1]);
  for (let seed = 0; seed < m; seed++) {
    if (done[seed]) continue;
    const loop: number[] = [];
    for (let i: number | undefined = seed; i !== undefined && !done[i]; i = next.get(edges[2 * i + 1])) {
      done[i] = 1;
      loop.push(i);
    }
    let first = 0;
    let best = Infinity;
    loop.forEach((i, k) => {
      const d = Math.hypot(vertices[2 * edges[2 * i]] - ox, vertices[2 * edges[2 * i] + 1] - oy);
      if (d < best) {
        best = d;
        first = k;
      }
    });
    const total = loop.reduce((s, i) => s + len(i), 0) || 1;
    let s = 0;
    for (let k = 0; k < loop.length; k++) {
      const i = loop[(first + k) % loop.length];
      out[2 * i] = s / total;
      s += len(i);
      out[2 * i + 1] = s / total;
    }
  }
  return out;
}
