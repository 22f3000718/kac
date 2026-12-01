import { fft } from '../src/audio/dsp/fft';

// 4-term Blackman-Harris window (sidelobes below -92 dB).
export function blackmanHarris(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / (n - 1);
    w[i] = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t);
  }
  return w;
}

// |sum_k x[start + k] w[k] exp(-2 pi i f k / fs)|, evaluated at an arbitrary frequency.
export function dtftMag(x: ArrayLike<number>, start: number, w: Float64Array, f: number, fs: number): number {
  const c = Math.cos((2 * Math.PI * f) / fs);
  const s = Math.sin((2 * Math.PI * f) / fs);
  let pr = 1;
  let pi = 0;
  let re = 0;
  let im = 0;
  for (let k = 0; k < w.length; k++) {
    const v = x[start + k] * w[k];
    re += v * pr;
    im -= v * pi;
    const npr = pr * c - pi * s;
    pi = pr * s + pi * c;
    pr = npr;
  }
  return Math.hypot(re, im);
}

export interface Peak {
  f: number;
  db: number;
}

// Windowed, zero-padded FFT; local maxima above (global max - floorDb), refined by parabolic interpolation in dB.
export function spectralPeaks(x: ArrayLike<number>, len: number, nfft: number, fs: number, fmin: number, fmax: number, floorDb: number): Peak[] {
  const w = blackmanHarris(len);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  for (let i = 0; i < len; i++) re[i] = x[i] * w[i];
  fft(re, im);
  const half = nfft / 2;
  const db = new Float64Array(half);
  let top = -Infinity;
  for (let i = 0; i < half; i++) {
    db[i] = 10 * Math.log10(re[i] * re[i] + im[i] * im[i] + 1e-300);
    top = Math.max(top, db[i]);
  }
  const df = fs / nfft;
  const out: Peak[] = [];
  const lo = Math.max(1, Math.floor(fmin / df));
  const hi = Math.min(half - 2, Math.ceil(fmax / df));
  for (let i = lo; i <= hi; i++) {
    if (db[i] < top - floorDb || db[i] < db[i - 1] || db[i] <= db[i + 1]) continue;
    const a = db[i - 1];
    const b = db[i];
    const c = db[i + 1];
    const d = (0.5 * (a - c)) / (a - 2 * b + c);
    out.push({ f: (i + d) * df, db: b - 0.25 * (a - c) * d - top });
  }
  return out;
}

export function cents(f: number, ref: number): number {
  return 1200 * Math.log2(f / ref);
}

export function dbfs(x: number): number {
  return 20 * Math.log10(x);
}

// Exact modal sum sum_n a_n exp(-sigma_n t) sin(omega_n t), evaluated directly (no recurrence).
export function exactModalSum(amps: ArrayLike<number>, freqs: ArrayLike<number>, sigma: ArrayLike<number>, fs: number, length: number): Float64Array {
  const out = new Float64Array(length);
  for (let k = 0; k < amps.length; k++) {
    if (amps[k] === 0) continue;
    for (let i = 0; i < length; i++) out[i] += amps[k] * Math.exp((-sigma[k] * i) / fs) * Math.sin((2 * Math.PI * freqs[k] * i) / fs);
  }
  return out;
}
