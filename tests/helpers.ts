import type { Mesh } from '../src/spectral/mesh';
import type { DrumSpectrum } from '../src/spectral/solve';

// Zeros of J_m, to 15 digits.
export const BESSEL_ZEROS = {
  j01: 2.404825557695773,
  j11: 3.831705970207512,
  j21: 5.135622301840683,
  j02: 5.520078110286311,
  j31: 6.380161895923984,
  j12: 7.015586669815619,
} as const;

export interface RectMode {
  lambda: number;
  m: number;
  n: number;
}

// lambda = pi^2 (m^2/a^2 + n^2/b^2), sorted ascending.
export function rectangleModes(a: number, b: number, count: number): RectMode[] {
  const out: RectMode[] = [];
  const lim = count + 2;
  for (let m = 1; m <= lim; m++) {
    for (let n = 1; n <= lim; n++) {
      out.push({ lambda: Math.PI * Math.PI * ((m * m) / (a * a) + (n * n) / (b * b)), m, n });
    }
  }
  out.sort((p, q) => p.lambda - q.lambda);
  return out.slice(0, count);
}

export function relErr(x: number, ref: number): number {
  return (x - ref) / ref;
}

export function lumpedWeights(mesh: Mesh): Float64Array {
  const { vertices: v, triangles: t } = mesh;
  const w = new Float64Array(v.length / 2);
  for (let e = 0; e < t.length; e += 3) {
    const a = t[e], b = t[e + 1], c = t[e + 2];
    const area = 0.5 * ((v[2 * b] - v[2 * a]) * (v[2 * c + 1] - v[2 * a + 1]) - (v[2 * c] - v[2 * a]) * (v[2 * b + 1] - v[2 * a + 1]));
    w[a] += area / 3;
    w[b] += area / 3;
    w[c] += area / 3;
  }
  return w;
}

// For each analytic eigenfunction, the discrete mode with the largest normalized overlap.
export function matchModes(mesh: Mesh, spec: DrumSpectrum, fns: ((x: number, y: number) => number)[]): { index: number; overlap: number }[] {
  const w = lumpedWeights(mesh);
  const nv = spec.nVertices;
  const nev = spec.values.length;
  return fns.map((f) => {
    const fv = new Float64Array(nv);
    let ff = 0;
    for (let i = 0; i < nv; i++) {
      fv[i] = f(mesh.vertices[2 * i], mesh.vertices[2 * i + 1]);
      ff += w[i] * fv[i] * fv[i];
    }
    let best = -1;
    let bestOv = 0;
    for (let k = 0; k < nev; k++) {
      let c = 0;
      let pp = 0;
      for (let i = 0; i < nv; i++) {
        const p = spec.modes[k * nv + i];
        c += w[i] * p * fv[i];
        pp += w[i] * p * p;
      }
      const ov = Math.abs(c) / Math.sqrt(ff * pp);
      if (ov > bestOv) {
        bestOv = ov;
        best = k;
      }
    }
    return { index: best, overlap: bestOv };
  });
}

export function pct(x: number, digits = 4): string {
  return (100 * x).toFixed(digits) + '%';
}
