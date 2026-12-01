import type { Mesh } from '../spectral/mesh';

// Zero set of the P1 interpolant of per-vertex values, as segments [x0, y0, x1, y1, ...]. On each triangle the
// interpolant is linear, so its zero set is a segment (sign change), an edge (two zero vertices) or a point.
// An edge whose ends are both zero is reported once by each triangle that owns it. A triangle with three zero
// vertices vanishes identically; it is skipped, as the renderer skips it, rather than drawn as a filled region.
// With a boundary mask, segments whose two ends are both boundary vertices are dropped: those values are zero by
// the Dirichlet condition, not nodal lines (the rim is drawn by its own pass). Nodal lines that reach the boundary
// keep their segment from the crossing to the boundary vertex.
export function p1ZeroSet(mesh: Mesh, values: ArrayLike<number>, boundary?: Uint8Array): Float64Array {
  const v = mesh.vertices;
  const t = mesh.triangles;
  const out: number[] = [];
  const pts: number[] = [];
  let forced = 0;
  for (let e = 0; e < t.length; e += 3) {
    pts.length = 0;
    forced = 0;
    for (let k = 0; k < 3; k++) {
      const i = t[e + k];
      const j = t[e + ((k + 1) % 3)];
      const fi = values[i];
      const fj = values[j];
      if (fi === 0) {
        pts.push(v[2 * i], v[2 * i + 1]);
        if (boundary?.[i]) forced++;
      }
      if ((fi < 0 && fj > 0) || (fi > 0 && fj < 0)) {
        const u = fi / (fi - fj);
        pts.push(v[2 * i] + u * (v[2 * j] - v[2 * i]), v[2 * i + 1] + u * (v[2 * j + 1] - v[2 * i + 1]));
      }
    }
    // Two points: the zero segment. One: an isolated zero vertex. Three: the triangle vanishes identically.
    if (pts.length === 4 && forced < 2) out.push(pts[0], pts[1], pts[2], pts[3]);
  }
  return Float64Array.from(out);
}
