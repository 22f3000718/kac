import type { Csr } from './csr';

// Cholesky factor L of P (K - sigma M) P^T in envelope (skyline) storage: row i of L holds columns
// first[i]..i contiguously at env[rowStart[i] ..]. The envelope of L equals that of the matrix.
export interface EnvelopeFactor {
  readonly n: number;
  readonly perm: Int32Array; // perm[new] = old
  readonly first: Int32Array;
  readonly rowStart: Int32Array;
  readonly env: Float64Array;
  readonly work: Float64Array;
}

export function factorEnvelope(K: Csr, M: Csr, sigma: number, perm: Int32Array): EnvelopeFactor {
  const n = K.n;
  const inv = new Int32Array(n);
  for (let i = 0; i < n; i++) inv[perm[i]] = i;
  const first = new Int32Array(n);
  const rowStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    const old = perm[i];
    let f = i;
    for (let p = K.rowPtr[old]; p < K.rowPtr[old + 1]; p++) f = Math.min(f, inv[K.colIdx[p]]);
    if (sigma !== 0) for (let p = M.rowPtr[old]; p < M.rowPtr[old + 1]; p++) f = Math.min(f, inv[M.colIdx[p]]);
    first[i] = f;
    rowStart[i + 1] = rowStart[i] + (i - f + 1);
  }
  const env = new Float64Array(rowStart[n]);
  for (let i = 0; i < n; i++) {
    const old = perm[i];
    const base = rowStart[i] - first[i];
    for (let p = K.rowPtr[old]; p < K.rowPtr[old + 1]; p++) {
      const j = inv[K.colIdx[p]];
      if (j <= i) env[base + j] += K.values[p];
    }
    if (sigma !== 0) {
      for (let p = M.rowPtr[old]; p < M.rowPtr[old + 1]; p++) {
        const j = inv[M.colIdx[p]];
        if (j <= i) env[base + j] -= sigma * M.values[p];
      }
    }
  }

  // Row-oriented (bordering) Cholesky: L_ij = (A_ij - sum_k L_ik L_jk) / L_jj, L_ii = sqrt(A_ii - sum_k L_ik^2).
  for (let i = 0; i < n; i++) {
    const fi = first[i];
    const bi = rowStart[i] - fi;
    for (let j = fi; j < i; j++) {
      const fj = first[j];
      const bj = rowStart[j] - fj;
      let s = env[bi + j];
      for (let k = fi > fj ? fi : fj; k < j; k++) s -= env[bi + k] * env[bj + k];
      env[bi + j] = s / env[bj + j];
    }
    let d = env[bi + i];
    for (let k = fi; k < i; k++) d -= env[bi + k] * env[bi + k];
    if (!(d > 0)) throw new Error(`matrix is not positive definite (pivot ${i} = ${d})`);
    env[bi + i] = Math.sqrt(d);
  }
  return { n, perm, first, rowStart, env, work: new Float64Array(n) };
}

// x = (K - sigma M)^{-1} b. b and x may alias.
export function solveEnvelope(f: EnvelopeFactor, b: Float64Array, x: Float64Array): void {
  const { n, perm, first, rowStart, env, work: y } = f;
  for (let i = 0; i < n; i++) y[i] = b[perm[i]];
  for (let i = 0; i < n; i++) {
    const bi = rowStart[i] - first[i];
    let s = y[i];
    for (let k = first[i]; k < i; k++) s -= env[bi + k] * y[k];
    y[i] = s / env[bi + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    const bi = rowStart[i] - first[i];
    const xi = y[i] / env[bi + i];
    y[i] = xi;
    for (let k = first[i]; k < i; k++) y[k] -= env[bi + k] * xi;
  }
  for (let i = 0; i < n; i++) x[perm[i]] = y[i];
}

