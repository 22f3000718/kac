import { describe, expect, it } from 'vitest';
import { csrFromTriplets, spmv, type Csr } from '../src/spectral/csr';
import { factorEnvelope, solveEnvelope } from '../src/spectral/envelope';
import { assembleP1 } from '../src/spectral/fem';
import { shiftInvertLanczos } from '../src/spectral/lanczos';
import { boundaryVertexMask, meshArea } from '../src/spectral/mesh';
import { diskMesh } from '../src/spectral/meshgen/disk';
import { rectangleMesh } from '../src/spectral/meshgen/rectangle';
import { envelopeSize, rcmOrder } from '../src/spectral/rcm';
import { mulberry32 } from '../src/spectral/rng';
import { symmetricEigen } from '../src/spectral/symeig';

function laplace1d(n: number, copies = 1): Csr {
  const rows: number[] = [];
  const cols: number[] = [];
  const vals: number[] = [];
  for (let c = 0; c < copies; c++) {
    const o = c * n;
    for (let i = 0; i < n; i++) {
      rows.push(o + i), cols.push(o + i), vals.push(2);
      if (i > 0) rows.push(o + i), cols.push(o + i - 1), vals.push(-1);
      if (i < n - 1) rows.push(o + i), cols.push(o + i + 1), vals.push(-1);
    }
  }
  return csrFromTriplets(n * copies, rows, cols, vals);
}

function identity(n: number): Csr {
  const idx = Array.from({ length: n }, (_, i) => i);
  return csrFromTriplets(n, idx, idx, new Array(n).fill(1));
}

describe('dense symmetric eigensolver', () => {
  it('matches the analytic spectrum of the 1D Laplacian matrix', () => {
    const n = 25;
    const A = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      A[i * n + i] = 2;
      if (i > 0) A[i * n + i - 1] = A[(i - 1) * n + i] = -1;
    }
    const { values } = symmetricEigen(A, n);
    for (let k = 0; k < n; k++) {
      expect(values[k]).toBeCloseTo(2 - 2 * Math.cos(((k + 1) * Math.PI) / (n + 1)), 12);
    }
  });

  it('A V = V Lambda and V is orthogonal for a random symmetric matrix', () => {
    const n = 40;
    const rnd = mulberry32(3);
    const A = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) A[i * n + j] = A[j * n + i] = rnd() - 0.5;
    const { values, vectors: V } = symmetricEigen(A, n);
    let res = 0;
    let orth = 0;
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let j = 0; j < n; j++) s += A[i * n + j] * V[j * n + k];
        res = Math.max(res, Math.abs(s - values[k] * V[i * n + k]));
      }
      for (let l = 0; l < n; l++) {
        let s = 0;
        for (let i = 0; i < n; i++) s += V[i * n + k] * V[i * n + l];
        orth = Math.max(orth, Math.abs(s - (k === l ? 1 : 0)));
      }
      if (k > 0) expect(values[k]).toBeGreaterThanOrEqual(values[k - 1]);
    }
    expect(res).toBeLessThan(1e-12);
    expect(orth).toBeLessThan(1e-12);
  });

  it('row-restricted mode returns the same values and the requested rows of V', () => {
    const n = 30;
    const rnd = mulberry32(4);
    const A = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) A[i * n + j] = A[j * n + i] = rnd() - 0.5;
    const full = symmetricEigen(A, n);
    const part = symmetricEigen(A, n, [20, 23]);
    for (let k = 0; k < n; k++) expect(part.values[k]).toBe(full.values[k]);
    for (let i = 20; i < 23; i++) for (let k = 0; k < n; k++) expect(part.vectors[i * n + k]).toBe(full.vectors[i * n + k]);
  });
});

describe('P1 assembly', () => {
  it('without Dirichlet rows: sum of M is the area and K annihilates constants', () => {
    const mesh = diskMesh(1.3, 8);
    const { K, M } = assembleP1(mesh, new Uint8Array(mesh.vertices.length / 2).fill(1));
    let sumM = 0;
    for (let i = 0; i < M.values.length; i++) sumM += M.values[i];
    expect(sumM).toBeCloseTo(meshArea(mesh), 12);
    const ones = new Float64Array(K.n).fill(1);
    const y = new Float64Array(K.n);
    spmv(K, ones, y);
    for (let i = 0; i < K.n; i++) expect(Math.abs(y[i])).toBeLessThan(1e-12);
  });

  it('K reproduces the Dirichlet energy of a linear function', () => {
    const mesh = rectangleMesh(2, 1, 6, 3);
    const nv = mesh.vertices.length / 2;
    const { K } = assembleP1(mesh, new Uint8Array(nv).fill(1));
    const u = new Float64Array(nv);
    for (let i = 0; i < nv; i++) u[i] = 3 * mesh.vertices[2 * i] - 2 * mesh.vertices[2 * i + 1];
    const Ku = new Float64Array(nv);
    spmv(K, u, Ku);
    let energy = 0;
    for (let i = 0; i < nv; i++) energy += u[i] * Ku[i];
    expect(energy).toBeCloseTo((9 + 4) * 2, 10);
  });
});

describe('RCM ordering and envelope Cholesky', () => {
  it('RCM returns a permutation and shrinks the envelope of a shuffled mesh', () => {
    const mesh = rectangleMesh(1, 1, 30, 30);
    const free = boundaryVertexMask(mesh).map((b) => 1 - b);
    const { K } = assembleP1(mesh, free);
    const perm = rcmOrder(K);
    expect(new Set(perm).size).toBe(K.n);
    const rnd = mulberry32(5);
    const shuffled = Int32Array.from({ length: K.n }, (_, i) => i);
    for (let i = K.n - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    expect(envelopeSize(K, perm)).toBeLessThan(envelopeSize(K, shuffled) / 5);
  });

  it('solves K x = b to near machine precision', () => {
    const mesh = diskMesh(1, 15);
    const free = boundaryVertexMask(mesh).map((b) => 1 - b);
    const { K, M } = assembleP1(mesh, free);
    const f = factorEnvelope(K, M, 0, rcmOrder(K));
    const rnd = mulberry32(9);
    const b = Float64Array.from({ length: K.n }, () => rnd() - 0.5);
    const x = new Float64Array(K.n);
    solveEnvelope(f, b, x);
    const r = new Float64Array(K.n);
    spmv(K, x, r);
    let err = 0;
    let nb = 0;
    for (let i = 0; i < K.n; i++) {
      err = Math.max(err, Math.abs(r[i] - b[i]));
      nb = Math.max(nb, Math.abs(b[i]));
    }
    expect(err / nb).toBeLessThan(1e-12);
  });

  it('rejects an indefinite shifted matrix', () => {
    const K = laplace1d(10);
    expect(() => factorEnvelope(K, identity(10), 3, rcmOrder(K))).toThrow();
  });
});

describe('block shift-invert Lanczos', () => {
  it('finds the smallest eigenvalues of the 1D Laplacian matrix', () => {
    const n = 400;
    const K = laplace1d(n);
    const res = shiftInvertLanczos(K, identity(n), { nev: 15 });
    expect(res.converged).toBe(true);
    for (let k = 0; k < 15; k++) {
      expect(res.values[k]).toBeCloseTo(2 - 2 * Math.cos(((k + 1) * Math.PI) / (n + 1)), 13);
    }
  });

  it('finds every copy of an exactly repeated eigenvalue', () => {
    const n = 300;
    const K = laplace1d(n, 3);
    const res = shiftInvertLanczos(K, identity(3 * n), { nev: 12, blockSize: 3 });
    expect(res.converged).toBe(true);
    for (let k = 0; k < 12; k++) {
      const j = Math.floor(k / 3) + 1;
      expect(res.values[k]).toBeCloseTo(2 - 2 * Math.cos((j * Math.PI) / (n + 1)), 13);
    }
  });
});
