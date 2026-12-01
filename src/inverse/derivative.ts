import type { Mesh } from '../spectral/mesh';

// Exact derivative of a discrete Dirichlet eigenvalue with respect to every vertex coordinate:
//   dlambda = x^T (dK - lambda dM) x,  x M-normalized (x^T M x = 1), x = 0 on the boundary.
// Element by element, with e_i = p_{i+2} - p_{i+1} (edge opposite vertex i), w = sum_i x_i e_i and area A:
//   x_e^T K_e x_e = |w|^2 / (4 A),   x_e^T M_e x_e = A s,  s = (sum x_i^2 + (sum x_i)^2) / 12  (consistent mass),
//   dw/dp_k = (x_{k+1} - x_{k+2}) I,   dA/dp_k = (y_{k+1} - y_{k+2}, x_{k+2} - x_{k+1}) / 2.
// Returns g with g[2v], g[2v + 1] = dlambda / d(x_v, y_v).
export function eigenvalueGradient(mesh: Mesh, x: ArrayLike<number>, lambda: number, out = new Float64Array(mesh.vertices.length)): Float64Array {
  const v = mesh.vertices;
  const t = mesh.triangles;
  out.fill(0);
  for (let e = 0; e < t.length; e += 3) {
    const i0 = t[e], i1 = t[e + 1], i2 = t[e + 2];
    const u0 = x[i0], u1 = x[i1], u2 = x[i2];
    if (u0 === 0 && u1 === 0 && u2 === 0) continue;
    const x0 = v[2 * i0], y0 = v[2 * i0 + 1];
    const x1 = v[2 * i1], y1 = v[2 * i1 + 1];
    const x2 = v[2 * i2], y2 = v[2 * i2 + 1];
    const A = 0.5 * ((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0));
    // w = u0 (p2 - p1) + u1 (p0 - p2) + u2 (p1 - p0)
    const wx = u0 * (x2 - x1) + u1 * (x0 - x2) + u2 * (x1 - x0);
    const wy = u0 * (y2 - y1) + u1 * (y0 - y2) + u2 * (y1 - y0);
    const EK = (wx * wx + wy * wy) / (4 * A);
    const s = (u0 * u0 + u1 * u1 + u2 * u2 + (u0 + u1 + u2) ** 2) / 12;
    const cA = -EK / A - lambda * s; // coefficient of dA/dp_k
    const cW = 1 / (2 * A); // dE_K/dp_k from w: w (x_{k+1} - x_{k+2}) / (2 A)
    // k = 0
    let d = u1 - u2;
    out[2 * i0] += cW * wx * d + cA * 0.5 * (y1 - y2);
    out[2 * i0 + 1] += cW * wy * d + cA * 0.5 * (x2 - x1);
    // k = 1
    d = u2 - u0;
    out[2 * i1] += cW * wx * d + cA * 0.5 * (y2 - y0);
    out[2 * i1 + 1] += cW * wy * d + cA * 0.5 * (x0 - x2);
    // k = 2
    d = u0 - u1;
    out[2 * i2] += cW * wx * d + cA * 0.5 * (y0 - y1);
    out[2 * i2 + 1] += cW * wy * d + cA * 0.5 * (x1 - x0);
  }
  return out;
}

// Derivative of the sum of a cluster's eigenvalues: the trace of the projected derivative, independent of the basis
// chosen inside the cluster, so it exists through exact degeneracies.
export function clusterGradient(mesh: Mesh, xs: ArrayLike<number>[], lambdas: ArrayLike<number>): Float64Array {
  const out = new Float64Array(mesh.vertices.length);
  const g = new Float64Array(mesh.vertices.length);
  for (let k = 0; k < xs.length; k++) {
    eigenvalueGradient(mesh, xs[k], lambdas[k], g);
    for (let i = 0; i < out.length; i++) out[i] += g[i];
  }
  return out;
}
