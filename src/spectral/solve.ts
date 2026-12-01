import { assembleP1 } from './fem';
import { shiftInvertLanczos } from './lanczos';
import { boundaryVertexMask, vertexCount, type Mesh } from './mesh';

export interface SolveOptions {
  nev?: number;
  blockSize?: number;
  tol?: number;
  seed?: number;
}

export interface SolveTimings {
  assemble: number;
  order: number;
  factor: number;
  lanczos: number;
  total: number;
}

export interface DrumSpectrum {
  values: Float64Array; // ascending Dirichlet eigenvalues
  modes: Float64Array; // mode k at [k * nVertices, (k + 1) * nVertices), zero on the boundary, int phi^2 = 1
  nVertices: number;
  nFree: number;
  residuals: Float64Array;
  converged: boolean;
  krylovDim: number;
  timings: SolveTimings;
}

// Lowest Dirichlet eigenpairs of -Laplace u = lambda u on the mesh: P1 elements, K x = lambda M x.
export function solveDrum(mesh: Mesh, opts: SolveOptions = {}): DrumSpectrum {
  const t0 = performance.now();
  const nv = vertexCount(mesh);
  const free = boundaryVertexMask(mesh).map((b) => 1 - b);
  const sys = assembleP1(mesh, free);
  if (sys.K.n === 0) throw new Error('mesh has no interior vertices');
  const t1 = performance.now();
  const res = shiftInvertLanczos(sys.K, sys.M, {
    nev: opts.nev ?? 40,
    blockSize: opts.blockSize,
    tol: opts.tol,
    seed: opts.seed,
  });
  const nev = res.values.length;
  const modes = new Float64Array(nev * nv);
  for (let k = 0; k < nev; k++) {
    const x = res.vectors[k];
    // Fix the sign so the largest-magnitude entry is positive: deterministic across runs.
    let big = 0;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > Math.abs(big)) big = x[i];
    const s = big < 0 ? -1 : 1;
    for (let i = 0; i < x.length; i++) modes[k * nv + sys.freeToVertex[i]] = s * x[i];
  }
  const t2 = performance.now();
  return {
    values: res.values,
    modes,
    nVertices: nv,
    nFree: sys.K.n,
    residuals: res.residuals,
    converged: res.converged,
    krylovDim: res.dim,
    timings: {
      assemble: t1 - t0,
      order: res.timings.order,
      factor: res.timings.factor,
      lanczos: res.timings.iterate,
      total: t2 - t0,
    },
  };
}
