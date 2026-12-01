import type { DrumSpectrum } from '../spectral/solve';
import { eigenvalueGradient } from './derivative';
import type { ShapeModel } from './shapeModel';

export interface Target {
  t: Float64Array; // target eigenvalues used (n of them)
  clusters: number[][]; // consecutive index groups; a group of more than one is fitted by its power sums
}

// The first nModes target eigenvalues, grouped where neighbours lie within clusterTol (relative) of each other.
// A cluster cut by the nModes window is extended to its end if the target has the values.
export function makeTarget(values: ArrayLike<number>, nModes: number, clusterTol = 0.01): Target {
  let n = Math.min(nModes, values.length);
  while (n < values.length && (values[n] - values[n - 1]) / values[n - 1] < clusterTol) n++;
  const t = Float64Array.from({ length: n }, (_, i) => values[i]);
  const clusters: number[][] = [[0]];
  for (let i = 1; i < n; i++) {
    if ((t[i] - t[i - 1]) / t[i - 1] < clusterTol) clusters[clusters.length - 1].push(i);
    else clusters.push([i]);
  }
  return { t, clusters };
}

export interface Residuals {
  r: Float64Array;
  J: Float64Array | null; // row-major, r.length x nParams
  rms: number;
}

// Residuals on relative eigenvalue errors. A simple mode gives lambda_n / t_n - 1. A cluster C of size m gives, for
// j = 1..m, (S_j / T_j)^(1/j) - 1 with S_j = sum_C lambda^j and T_j = sum_C t^j: symmetric in the cluster, hence
// differentiable through crossings inside it, and zero exactly when the cluster matches as a set.
//   d (S_j / T_j)^(1/j) = (S_j / T_j)^(1/j - 1) (sum_C lambda^(j-1) dlambda) / T_j.
export function buildResiduals(shape: ShapeModel, spec: Pick<DrumSpectrum, 'values' | 'modes' | 'nVertices'>, target: Target, withJacobian: boolean): Residuals {
  const n = target.t.length;
  if (spec.values.length < n) throw new Error(`need ${n} eigenvalues, have ${spec.values.length}`);
  const P = shape.params.length;
  const r = new Float64Array(n);
  const J = withJacobian ? new Float64Array(n * P) : null;
  const dl: Float64Array[] = [];
  if (J) {
    const g = new Float64Array(shape.mesh.vertices.length);
    for (let k = 0; k < n; k++) {
      eigenvalueGradient(shape.mesh, spec.modes.subarray(k * spec.nVertices, (k + 1) * spec.nVertices), spec.values[k], g);
      dl.push(shape.pullGradient(g));
    }
  }
  let row = 0;
  for (const c of target.clusters) {
    for (let j = 1; j <= c.length; j++) {
      let S = 0;
      let T = 0;
      for (const i of c) {
        S += spec.values[i] ** j;
        T += target.t[i] ** j;
      }
      const q = (S / T) ** (1 / j);
      r[row] = q - 1;
      if (J) {
        const f = (S / T) ** (1 / j - 1) / T;
        for (const i of c) {
          const w = f * spec.values[i] ** (j - 1);
          for (let p = 0; p < P; p++) J[row * P + p] += w * dl[i][p];
        }
      }
      row++;
    }
  }
  let ss = 0;
  for (const x of r) ss += x * x;
  return { r, J, rms: Math.sqrt(ss / n) };
}
