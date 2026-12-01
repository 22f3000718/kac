import { spmv, type Csr } from './csr';
import { factorEnvelope, solveEnvelope } from './envelope';
import { rcmOrder } from './rcm';
import { mulberry32 } from './rng';
import { symmetricEigen } from './symeig';

export interface LanczosOptions {
  nev: number;
  // Shift below the smallest eigenvalue, so that K - sigma M is positive definite.
  sigma?: number;
  // Eigenvalues of multiplicity up to blockSize are resolved.
  blockSize?: number;
  // Convergence when ||Op x - theta x||_M <= tol * theta for every wanted Ritz pair.
  tol?: number;
  maxDim?: number;
  seed?: number;
}

export interface LanczosResult {
  values: Float64Array; // ascending
  vectors: Float64Array[]; // x^T M x = 1
  residuals: Float64Array; // ||K x - lambda M x|| / ||lambda M x||
  converged: boolean;
  dim: number;
  timings: { order: number; factor: number; iterate: number };
}

function dot(a: Float64Array, b: Float64Array): number {
  const n = a.length;
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
  let i = 0;
  for (; i + 3 < n; i += 4) {
    s0 += a[i] * b[i];
    s1 += a[i + 1] * b[i + 1];
    s2 += a[i + 2] * b[i + 2];
    s3 += a[i + 3] * b[i + 3];
  }
  for (; i < n; i++) s0 += a[i] * b[i];
  return s0 + s1 + s2 + s3;
}

function norm2(a: Float64Array): number {
  return Math.sqrt(dot(a, a));
}

// Smallest eigenpairs of K x = lambda M x by block Lanczos on Op = (K - sigma M)^{-1} M, which is
// self-adjoint in the M inner product. Ritz values theta map back as lambda = sigma + 1 / theta.
// Full reorthogonalization against the whole basis at every step.
export function shiftInvertLanczos(K: Csr, M: Csr, opts: LanczosOptions): LanczosResult {
  const n = K.n;
  const nev = Math.min(opts.nev, n);
  const p = Math.max(1, Math.min(opts.blockSize ?? 3, nev));
  const sigma = opts.sigma ?? 0;
  const tol = opts.tol ?? 1e-10;
  const maxDim = Math.min(n, opts.maxDim ?? Math.max(5 * nev, nev + 160));
  const rnd = mulberry32(opts.seed ?? 12345);

  const t0 = performance.now();
  const perm = rcmOrder(K);
  const t1 = performance.now();
  const factor = factorEnvelope(K, M, sigma, perm);
  const t2 = performance.now();

  const Q: Float64Array[] = [];
  const MQ: Float64Array[] = [];
  const S = maxDim;
  const T = new Float64Array(S * S);
  const coefs = new Float64Array(maxDim + p);

  // Modified Gram-Schmidt of v against the basis, M inner product. A second pass runs only when the
  // first cancelled most of v (DGKS criterion, ||v_after|| < ||v_before|| / sqrt(2)).
  const orthogonalize = (v: Float64Array) => {
    const k = Q.length;
    coefs.fill(0, 0, k);
    for (let pass = 0; pass < 2; pass++) {
      const before = norm2(v);
      for (let i = 0; i < k; i++) {
        const c = dot(MQ[i], v);
        coefs[i] += c;
        const q = Q[i];
        for (let r = 0; r < n; r++) v[r] -= c * q[r];
      }
      if (norm2(v) > Math.SQRT1_2 * before) break;
    }
  };
  // M-normalizes v (already orthogonal to the basis) and appends it; returns its M-norm.
  const append = (v: Float64Array): number => {
    const mv = new Float64Array(n);
    spmv(M, v, mv);
    const nrm = Math.sqrt(dot(v, mv));
    for (let r = 0; r < n; r++) {
      v[r] /= nrm;
      mv[r] /= nrm;
    }
    Q.push(v);
    MQ.push(mv);
    return nrm;
  };
  const appendRandom = () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const v = Float64Array.from({ length: n }, () => rnd() - 0.5);
      orthogonalize(v);
      const mv = new Float64Array(n);
      spmv(M, v, mv);
      if (dot(v, mv) > 1e-20) {
        append(v);
        return;
      }
    }
    throw new Error('could not extend the Krylov basis');
  };

  for (let c = 0; c < p; c++) appendRandom();

  let k0 = 0;
  let m = 0; // dimension whose projected matrix T is complete
  let converged = false;
  // Each check is a dense O(m^3) eigensolve of T. All nev pairs converge only once m is about 3.5 nev (measured on
  // the meshes here), so checking before 3 nev only costs time; the basis and the stopping rule are unchanged.
  let checkAt = Math.max(nev + 2 * p, 3 * nev);
  const checkStride = p * Math.max(1, Math.ceil(12 / p));

  const projected = (dim: number) => {
    const Tm = new Float64Array(dim * dim);
    for (let i = 0; i < dim; i++) for (let j = 0; j < dim; j++) Tm[i * dim + j] = T[i * S + j];
    return Tm;
  };

  while (Q.length + p <= maxDim) {
    const mNext = Q.length;
    for (let c = 0; c < p; c++) {
      const v = new Float64Array(n);
      solveEnvelope(factor, MQ[k0 + c], v);
      const wNorm = norm2(v);
      orthogonalize(v);
      for (let a = 0; a < p; a++) T[(k0 + a) * S + k0 + c] = coefs[k0 + a];
      for (let a = 0; a < c; a++) T[(mNext + a) * S + k0 + c] = coefs[mNext + a];
      if (norm2(v) > 1e-12 * wNorm) {
        T[(mNext + c) * S + k0 + c] = append(v);
      } else {
        // Invariant subspace reached in this direction: continue with a fresh random direction.
        T[(mNext + c) * S + k0 + c] = 0;
        appendRandom();
      }
    }
    for (let a = 0; a < p; a++) {
      for (let c = a + 1; c < p; c++) {
        const s = 0.5 * (T[(k0 + a) * S + k0 + c] + T[(k0 + c) * S + k0 + a]);
        T[(k0 + a) * S + k0 + c] = T[(k0 + c) * S + k0 + a] = s;
      }
      for (let c = 0; c < p; c++) T[(k0 + c) * S + mNext + a] = T[(mNext + a) * S + k0 + c];
    }
    m = mNext;

    if (m >= checkAt) {
      checkAt = m + checkStride;
      // Only the last block's rows of the eigenvectors of T are needed for the residuals.
      const { values: th, vectors: V } = symmetricEigen(projected(m), m, [k0, k0 + p]);
      converged = true;
      // Residual of Ritz pair i is || B_j s_i(last block) ||_2, with B_j coupling the next block.
      for (let i = m - 1; i >= m - nev && converged; i--) {
        let r2 = 0;
        for (let a = 0; a < p; a++) {
          let s = 0;
          for (let c = 0; c < p; c++) s += T[(m + a) * S + k0 + c] * V[(k0 + c) * m + i];
          r2 += s * s;
        }
        if (Math.sqrt(r2) > tol * Math.abs(th[i])) converged = false;
      }
      if (converged) break;
    }
    k0 = mNext;
  }
  if (!converged) {
    m = Q.length - p;
    converged = m === n;
  }
  const { vectors: V } = symmetricEigen(projected(m), m);

  // Ritz vectors x_w = sum_k V[k, i_w] q_k, streaming each basis vector once.
  const X = Array.from({ length: nev }, () => new Float64Array(n));
  for (let k = 0; k < m; k++) {
    const q = Q[k];
    for (let w = 0; w < nev; w++) {
      const s = V[k * m + (m - 1 - w)];
      const x = X[w];
      for (let r = 0; r < n; r++) x[r] += s * q[r];
    }
  }
  const values = new Float64Array(nev);
  const residuals = new Float64Array(nev);
  const kx = new Float64Array(n);
  const mx = new Float64Array(n);
  for (let w = 0; w < nev; w++) {
    const x = X[w];
    spmv(K, x, kx);
    spmv(M, x, mx);
    const xmx = dot(x, mx);
    const lambda = dot(x, kx) / xmx;
    const sc = 1 / Math.sqrt(xmx);
    let rr = 0;
    let mm = 0;
    for (let r = 0; r < n; r++) {
      x[r] *= sc;
      const d = kx[r] - lambda * mx[r];
      rr += d * d;
      mm += mx[r] * mx[r];
    }
    values[w] = lambda;
    residuals[w] = Math.sqrt(rr / mm) / Math.abs(lambda);
  }
  const t3 = performance.now();
  const order = Array.from({ length: nev }, (_, i) => i).sort((a, b) => values[a] - values[b]);
  return {
    values: Float64Array.from(order, (i) => values[i]),
    vectors: order.map((i) => X[i]),
    residuals: Float64Array.from(order, (i) => residuals[i]),
    converged,
    dim: m,
    timings: { order: t1 - t0, factor: t2 - t1, iterate: t3 - t2 },
  };
}
