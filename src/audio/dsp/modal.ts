export interface SynthParams {
  dampA: number; // 1/s, sigma_n = dampA + dampB * omega_n^2
  dampB: number; // s
  contactMs: number; // duration of the raised-cosine contact force (soft mallet ~5 ms, hard stick ~0.3 ms)
  maxVoices: number;
  fadeMs: number; // fade applied to a stolen voice
  masterGain: number;
}

export const DEFAULT_PARAMS: SynthParams = {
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

// Pitch is one global constant: f_n = PITCH_C sqrt(lambda_n), lambda_n in world units^-2. Size counts:
// scaling a shape by k divides every lambda_n by k^2 and so every f_n by k. PITCH_C puts the fundamental of
// a disk of radius R_REF on A2, f_1 = PITCH_C j01 / R_REF = 110 Hz.
export const J01 = 2.404825557695773;
export const R_REF = 1;
export const PITCH_C = (110 * R_REF) / J01;
export const F1_MIN = 55;
export const F1_MAX = 440;

export function modeFrequency(lambda: number): number {
  return PITCH_C * Math.sqrt(lambda);
}

export function modeFrequencies(lambdas: Float64Array): Float64Array {
  return Float64Array.from(lambdas, modeFrequency);
}

// Factor k to scale a shape by so that its fundamental lies in [F1_MIN, F1_MAX]; 1 if it already does.
// The shape scaled by k has lambda_1 / k^2, so its fundamental is f_1 / k.
export function pitchScale(lambda1: number): number {
  const f1 = modeFrequency(lambda1);
  if (f1 > F1_MAX) return f1 / F1_MAX;
  if (f1 < F1_MIN) return f1 / F1_MIN;
  return 1;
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
