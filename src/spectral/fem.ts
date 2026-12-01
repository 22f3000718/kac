import type { Csr } from './csr';
import { vertexCount, type Mesh } from './mesh';

export interface FemSystem {
  readonly K: Csr; // stiffness, int grad(phi_i) . grad(phi_j)
  readonly M: Csr; // consistent mass, int phi_i phi_j
  readonly freeToVertex: Int32Array;
  readonly vertexToFree: Int32Array; // -1 for constrained vertices
}

// Linear elements on triangles, restricted to the free vertices (Dirichlet rows and columns removed).
// K and M share one sparsity pattern.
export function assembleP1(mesh: Mesh, free: Uint8Array): FemSystem {
  const nv = vertexCount(mesh);
  const v = mesh.vertices;
  const t = mesh.triangles;
  const vertexToFree = new Int32Array(nv).fill(-1);
  let n = 0;
  for (let i = 0; i < nv; i++) if (free[i]) vertexToFree[i] = n++;
  const freeToVertex = new Int32Array(n);
  for (let i = 0; i < nv; i++) if (vertexToFree[i] >= 0) freeToVertex[vertexToFree[i]] = i;

  const nbrs: number[][] = Array.from({ length: n }, (_, i) => [i]);
  for (let e = 0; e < t.length; e += 3) {
    for (let a = 0; a < 3; a++) {
      const ia = vertexToFree[t[e + a]];
      if (ia < 0) continue;
      for (let b = 0; b < 3; b++) {
        const ib = vertexToFree[t[e + b]];
        if (ib >= 0 && ia !== ib) nbrs[ia].push(ib);
      }
    }
  }
  const rowPtr = new Int32Array(n + 1);
  const rows = nbrs.map((r) => Int32Array.from(new Set(r)).sort());
  for (let i = 0; i < n; i++) rowPtr[i + 1] = rowPtr[i] + rows[i].length;
  const colIdx = new Int32Array(rowPtr[n]);
  for (let i = 0; i < n; i++) colIdx.set(rows[i], rowPtr[i]);
  const kv = new Float64Array(rowPtr[n]);
  const mv = new Float64Array(rowPtr[n]);

  const loc = (i: number, j: number) => {
    for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) if (colIdx[p] === j) return p;
    throw new Error('pattern miss');
  };
  const bx = new Float64Array(3);
  const cy = new Float64Array(3);
  const ids = new Int32Array(3);
  for (let e = 0; e < t.length; e += 3) {
    const p0 = t[e], p1 = t[e + 1], p2 = t[e + 2];
    const x0 = v[2 * p0], y0 = v[2 * p0 + 1];
    const x1 = v[2 * p1], y1 = v[2 * p1 + 1];
    const x2 = v[2 * p2], y2 = v[2 * p2 + 1];
    const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0); // 2 * area
    if (!(det > 0)) throw new Error(`triangle ${e / 3} is degenerate or clockwise`);
    // grad(phi_i) = (b_i, c_i) / det
    bx[0] = y1 - y2; bx[1] = y2 - y0; bx[2] = y0 - y1;
    cy[0] = x2 - x1; cy[1] = x0 - x2; cy[2] = x1 - x0;
    ids[0] = vertexToFree[p0]; ids[1] = vertexToFree[p1]; ids[2] = vertexToFree[p2];
    for (let a = 0; a < 3; a++) {
      if (ids[a] < 0) continue;
      for (let b = 0; b < 3; b++) {
        if (ids[b] < 0) continue;
        const p = loc(ids[a], ids[b]);
        // K_ab = area * grad(phi_a) . grad(phi_b);  M_ab = area / 12 * (1 + delta_ab)
        kv[p] += (bx[a] * bx[b] + cy[a] * cy[b]) / (2 * det);
        mv[p] += (det / 24) * (a === b ? 2 : 1);
      }
    }
  }
  return {
    K: { n, rowPtr, colIdx, values: kv },
    M: { n, rowPtr, colIdx, values: mv },
    freeToVertex,
    vertexToFree,
  };
}
