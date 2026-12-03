import type { Mesh } from '../spectral/mesh';

// Smooth shading needs normals at vertices. The P1 gradient of each mode is constant on a triangle; its area-weighted
// average over the triangles around a vertex is exact for linear fields and first-order accurate otherwise. Only the
// shading uses it; the displacement and the nodal lines stay exactly P1.
// rows[v * nModes + n] = phi_n(v); returns gx, gy in the same layout.
export function vertexGradients(mesh: Mesh, rows: Float32Array, nModes: number): { gx: Float32Array; gy: Float32Array } {
  const { vertices: p, triangles: t } = mesh;
  const nV = p.length / 2;
  const sx = new Float64Array(nV * nModes);
  const sy = new Float64Array(nV * nModes);
  const w = new Float64Array(nV);
  const ids = [0, 0, 0];
  for (let e = 0; e < t.length; e += 3) {
    ids[0] = t[e];
    ids[1] = t[e + 1];
    ids[2] = t[e + 2];
    const [a, b, c] = ids;
    const x1 = p[2 * b] - p[2 * a], y1 = p[2 * b + 1] - p[2 * a + 1];
    const x2 = p[2 * c] - p[2 * a], y2 = p[2 * c + 1] - p[2 * a + 1];
    const det = x1 * y2 - x2 * y1; // twice the signed area
    if (det === 0) continue;
    const area = Math.abs(det) / 2;
    for (let n = 0; n < nModes; n++) {
      const fa = rows[a * nModes + n];
      const d1 = rows[b * nModes + n] - fa;
      const d2 = rows[c * nModes + n] - fa;
      // grad f solves [x1 y1; x2 y2] g = [d1; d2].
      const gx = (d1 * y2 - d2 * y1) / det;
      const gy = (x1 * d2 - x2 * d1) / det;
      for (const v of ids) {
        sx[v * nModes + n] += area * gx;
        sy[v * nModes + n] += area * gy;
      }
    }
    for (const v of ids) w[v] += area;
  }
  const gx = new Float32Array(nV * nModes);
  const gy = new Float32Array(nV * nModes);
  for (let v = 0; v < nV; v++) {
    if (w[v] === 0) continue;
    for (let n = 0; n < nModes; n++) {
      gx[v * nModes + n] = sx[v * nModes + n] / w[v];
      gy[v * nModes + n] = sy[v * nModes + n] / w[v];
    }
  }
  return { gx, gy };
}
