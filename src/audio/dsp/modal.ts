export interface SynthParams {
  f0: number; // Hz, frequency of mode 1
  dampA: number; // 1/s, sigma_n = dampA + dampB * omega_n^2
  dampB: number; // s
  contactMs: number; // duration of the raised-cosine contact force (soft mallet ~5 ms, hard stick ~0.3 ms)
  maxVoices: number;
  fadeMs: number; // fade applied to a stolen voice
  masterGain: number;
}

export const DEFAULT_PARAMS: SynthParams = {
  f0: 110,
  dampA: 3,
  dampB: 1.2e-6,
  contactMs: 1.5,
  maxVoices: 16,
  fadeMs: 5,
  masterGain: 0.5,
};

// Eigen-data as the synthesizer stores it: rows[v * nModes + n] = phi_n(vertex v), int phi_n^2 = 1.
export interface DrumData {
  lambdas: Float64Array;
  rows: Float32Array;
  nModes: number;
  nVertices: number;
}

// From mode-major solver output (mode k at [k * nVertices, ...)) to vertex-major rows.
export function makeDrumData(lambdas: Float64Array, modes: Float64Array, nVertices: number): DrumData {
  const nModes = lambdas.length;
  const rows = new Float32Array(nModes * nVertices);
  for (let k = 0; k < nModes; k++) for (let v = 0; v < nVertices; v++) rows[v * nModes + k] = modes[k * nVertices + v];
  return { lambdas: Float64Array.from(lambdas), rows, nModes, nVertices };
}

export function modeFrequencies(lambdas: Float64Array, f0: number): Float64Array {
  return Float64Array.from(lambdas, (l) => f0 * Math.sqrt(l / lambdas[0]));
}

export function modeDamping(freqs: Float64Array, a: number, b: number): Float64Array {
  return Float64Array.from(freqs, (f) => a + b * (2 * Math.PI * f) ** 2);
}

// Contact force F(t) = (1 - cos(2 pi t / tau)) / 2 on [0, tau]. With x = omega tau / 2,
// |F^(omega)| / F^(0) = | pi^2 sin x / (x (pi^2 - x^2)) |, removable singularities at x = 0 (value 1) and x = pi (1/2).
export function contactWeight(omega: number, tau: number): number {
  const x = Math.abs(omega * tau) / 2;
  if (x < 1e-6) return 1 - x * x * (1 / 6 - 1 / (Math.PI * Math.PI));
  const d = Math.PI - x;
  if (Math.abs(d) < 1e-6) return 0.5 + (0.75 * d) / Math.PI; // first-order expansion about x = pi
  return Math.abs((Math.PI * Math.PI * Math.sin(x)) / (x * (Math.PI * Math.PI - x * x)));
}

// lambda_1 * area is scale-free and, by Faber-Krahn, smallest for the disk (pi j01^2). The disk maps to
// A2 = 110 Hz and other shapes higher: f = 110 sqrt(lambda_1 A / (pi j01^2)), clamped to [110, 220] Hz
// and rounded to the nearest equal-tempered semitone.
export function defaultF0(lambda1: number, area: number): number {
  const J01 = 2.404825557695773;
  const f = Math.min(220, Math.max(110, 110 * Math.sqrt((lambda1 * area) / (Math.PI * J01 * J01))));
  return 440 * 2 ** (Math.round(12 * Math.log2(f / 440)) / 12);
}

// Level normalization: the loudest vertex gets sqrt(sum_n phi_n^2) = 1. Modes start in sine phase at
// different frequencies, so the waveform peak tracks this root-sum-square, not the worst case sum_n |phi_n|.
export function drumGain(drum: DrumData): number {
  let worst = 0;
  for (let v = 0; v < drum.nVertices; v++) {
    let s = 0;
    for (let n = 0; n < drum.nModes; n++) s += drum.rows[v * drum.nModes + n] ** 2;
    worst = Math.max(worst, s);
  }
  return worst > 0 ? 1 / Math.sqrt(worst) : 0;
}
