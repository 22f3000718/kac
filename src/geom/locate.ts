import type { Mesh } from '../spectral/mesh';

export interface Location {
  triangle: number;
  vertices: [number, number, number];
  weights: [number, number, number]; // barycentric, sum to 1
}

// Triangle containing (x, y) and its barycentric coordinates; null outside the mesh.
export function locate(mesh: Mesh, x: number, y: number): Location | null {
  const v = mesh.vertices;
  const t = mesh.triangles;
  const eps = -1e-12;
  for (let e = 0; e < t.length; e += 3) {
    const a = t[e], b = t[e + 1], c = t[e + 2];
    const ax = v[2 * a], ay = v[2 * a + 1];
    const bx = v[2 * b], by = v[2 * b + 1];
    const cx = v[2 * c], cy = v[2 * c + 1];
    if ((x < ax && x < bx && x < cx) || (x > ax && x > bx && x > cx) || (y < ay && y < by && y < cy) || (y > ay && y > by && y > cy)) continue;
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    const wb = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det;
    const wc = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det;
    const wa = 1 - wb - wc;
    if (wa >= eps && wb >= eps && wc >= eps) return { triangle: e / 3, vertices: [a, b, c], weights: [wa, wb, wc] };
  }
  return null;
}
