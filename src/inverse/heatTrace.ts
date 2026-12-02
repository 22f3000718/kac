import { FINE } from '../draw/stroke';
// Area and perimeter from the low spectrum through the heat trace
//   Z(t) = sum_n exp(-lambda_n t) ~ A / (4 pi t) - L / (8 sqrt(pi t)) + C   (t -> 0).
// Only the first N eigenvalues are known, so the fit compares like with like: the truncated sum
//   Z_N(t) = sum_{n<N} exp(-lambda_n t) + exp(-lambda_N t) / 2
// (half weight on lambda_N: the staircase at its own jump) against the same three-term Weyl density integrated up to
// lambda* = lambda_N, which is still linear in (A, L, C):
//   M(t) = A (1 - exp(-lambda* t)) / (4 pi t) - L erf(sqrt(lambda* t)) / (8 sqrt(pi t)) + C.

export interface HeatTraceFit {
  area: number;
  perimeter: number;
  constant: number;
  window: [number, number]; // t range of the fit
  rms: number; // rms relative misfit of M(t) to Z_N(t) over the window
}

export interface HeatTraceOptions {
  n?: number; // eigenvalues used (default all)
  alpha?: number; // window [alpha, beta] / lambda_N
  beta?: number;
  samples?: number;
  constant?: number | null; // fixed C, or null to fit it
}

// Maclaurin series below 2.5, the continued fraction for erfc above (Abramowitz and Stegun 7.1.5 and 7.1.14);
// relative error about 1e-15. The usual rational approximation (7.1.26) is only good to 1.5e-7.
export function erf(x: number): number {
  if (x < 0) return -erf(-x);
  if (x < 2.5) {
    // Maclaurin series: erf x = 2/sqrt(pi) sum (-1)^k x^(2k+1) / (k! (2k+1))
    let term = x;
    let sum = x;
    const x2 = x * x;
    for (let k = 1; k < 200; k++) {
      term *= -x2 / k;
      const add = term / (2 * k + 1);
      sum += add;
      if (Math.abs(add) < 1e-17 * Math.abs(sum)) break;
    }
    return (2 / Math.sqrt(Math.PI)) * sum;
  }
  // erfc by Lentz's continued fraction: erfc x = exp(-x^2)/sqrt(pi) * 1/(x + 1/2/(x + 1/(x + 3/2/(x + ...))))
  let f = x;
  let C = x;
  let D = 0;
  for (let k = 1; k < 300; k++) {
    const a = k / 2;
    D = x + a * D;
    D = D === 0 ? 1e-300 : 1 / D;
    C = x + a / C;
    if (C === 0) C = 1e-300;
    const delta = C * D;
    f *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return 1 - Math.exp(-x * x) / (Math.sqrt(Math.PI) * f);
}

export function heatTraceFit(lambdas: ArrayLike<number>, opts: HeatTraceOptions = {}): HeatTraceFit {
  const N = Math.min(opts.n ?? lambdas.length, lambdas.length);
  if (N < 8) throw new Error('heat trace fit needs at least 8 eigenvalues');
  const lN = lambdas[N - 1];
  const t0 = (opts.alpha ?? 1) / lN;
  const t1 = (opts.beta ?? 6) / lN;
  const S = opts.samples ?? 48;
  const fixedC = opts.constant === undefined ? null : opts.constant;
  const P = fixedC === null ? 3 : 2;
  const G = new Float64Array(P * P);
  const g = new Float64Array(P);
  const rows: { basis: number[]; z: number }[] = [];
  for (let s = 0; s < S; s++) {
    const t = t0 * Math.pow(t1 / t0, s / (S - 1));
    let z = 0.5 * Math.exp(-lN * t);
    for (let n = 0; n < N - 1; n++) z += Math.exp(-lambdas[n] * t);
    const a = (1 - Math.exp(-lN * t)) / (4 * Math.PI * t);
    const b = -erf(Math.sqrt(lN * t)) / (8 * Math.sqrt(Math.PI * t));
    const basis = fixedC === null ? [a, b, 1] : [a, b];
    const rhs = fixedC === null ? z : z - fixedC;
    // Relative least squares: each row divided by Z_N(t).
    const w = 1 / z;
    for (let i = 0; i < P; i++) {
      g[i] += basis[i] * w * rhs * w;
      for (let j = 0; j < P; j++) G[i * P + j] += basis[i] * w * basis[j] * w;
    }
    rows.push({ basis, z });
  }
  const x = solveSmall(G, g, P);
  const C = fixedC === null ? x[2] : fixedC;
  let rms = 0;
  for (const r of rows) {
    let m = fixedC === null ? 0 : fixedC;
    for (let i = 0; i < P; i++) m += r.basis[i] * x[i];
    rms += ((m - r.z) / r.z) ** 2;
  }
  return { area: x[0], perimeter: x[1], constant: C, window: [t0, t1], rms: Math.sqrt(rms / rows.length) };
}

// Gaussian elimination with partial pivoting on a small dense system.
function solveSmall(A0: Float64Array, b0: Float64Array, n: number): Float64Array {
  const A = Float64Array.from(A0);
  const b = Float64Array.from(b0);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[p * n + c])) p = r;
    if (p !== c) {
      for (let k = 0; k < n; k++) [A[c * n + k], A[p * n + k]] = [A[p * n + k], A[c * n + k]];
      [b[c], b[p]] = [b[p], b[c]];
    }
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / A[c * n + c];
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      b[r] -= f * b[c];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k];
    x[r] = s / A[r * n + r];
  }
  return x;
}

export interface Estimate {
  value: number;
  uncertainty: number;
}

export interface WeylEstimates {
  area: Estimate;
  perimeter: Estimate;
  isoperimetric: Estimate; // L^2 / (4 pi A), 1 for a disk
  modes: number;
  window: [number, number];
}

// P1 eigenvalues exceed the exact ones by a relative amount c lambda h^2 (O(h^2) convergence). On the app's fine
// meshes, with h^2 measured as area per vertex, c = 0.0757 to 0.0775 for every one of modes 1 to 40 on three
// rectangles (exact spectra known). The spectra the investigator sees all come from such meshes (FINE.target
// vertices), so the excess is removed before the fit: lambda = lambda_h / (1 + c lambda A / N_v), with A the
// current area estimate (iterated).
export const P1_EXCESS = 0.0767;

// The fits behind an estimate: several t-windows (in units of 1 / lambda_N), with C fitted. Windows starting
// below 3 / lambda_N are dominated by the discreteness of the staircase at the cutoff (errors of 10% and more were
// measured there). The value is the median over the windows; the uncertainty is half their spread plus a relative
// floor, set from the calibration shapes in tests/heatTrace.test.ts (docs/RESULTS.md, M6).
export const WEYL_WINDOWS: [number, number][] = [
  [3, 20],
  [4, 30],
  [5, 40],
  [3, 40],
];
export const WEYL_FLOOR = { area: 0.01, perimeter: 0.03, isoperimetric: 0.05 };

const median = (xs: number[]) => {
  const a = [...xs].sort((u, v) => u - v);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : 0.5 * (a[m - 1] + a[m]);
};

// meshVertices: vertex count of the P1 mesh the eigenvalues come from (null for exact eigenvalues).
export function weylEstimates(lambdas: ArrayLike<number>, meshVertices: number | null = FINE.target): WeylEstimates {
  const fitAll = (l: ArrayLike<number>) => WEYL_WINDOWS.map(([alpha, beta]) => heatTraceFit(l, { alpha, beta, constant: null }));
  let fits = fitAll(lambdas);
  if (meshVertices) {
    for (let it = 0; it < 5; it++) {
      const k = (P1_EXCESS * median(fits.map((f) => f.area))) / meshVertices;
      // Exact root of lambda_h = lambda (1 + k lambda).
      fits = fitAll(Float64Array.from(lambdas, (x) => (Math.sqrt(1 + 4 * k * x) - 1) / (2 * k)));
    }
  }
  const est = (xs: number[], floor: number): Estimate => {
    const v = median(xs);
    return { value: v, uncertainty: 0.5 * (Math.max(...xs) - Math.min(...xs)) + floor * Math.abs(v) };
  };
  return {
    area: est(fits.map((f) => f.area), WEYL_FLOOR.area),
    perimeter: est(fits.map((f) => f.perimeter), WEYL_FLOOR.perimeter),
    isoperimetric: est(fits.map((f) => (f.perimeter * f.perimeter) / (4 * Math.PI * f.area)), WEYL_FLOOR.isoperimetric),
    modes: lambdas.length,
    window: [Math.min(...fits.map((f) => f.window[0])), Math.max(...fits.map((f) => f.window[1]))],
  };
}
