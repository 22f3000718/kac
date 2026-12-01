import { describe, expect, it } from 'vitest';
import { contactWeight, F1_MAX, F1_MIN, modeDamping, modeFrequencies, modeFrequency, PITCH_C, pitchScale, R_REF } from '../src/audio/dsp/modal';
import { BESSEL_ZEROS } from './helpers';

// |integral_0^tau (1 - cos(2 pi t / tau)) / 2 * exp(-i omega t) dt| / (tau / 2), by composite Simpson.
function contactWeightQuadrature(omega: number, tau: number): number {
  const n = 4000;
  const h = tau / n;
  let re = 0;
  let im = 0;
  for (let k = 0; k <= n; k++) {
    const t = k * h;
    const f = 0.5 * (1 - Math.cos((2 * Math.PI * t) / tau));
    const c = k === 0 || k === n ? 1 : k % 2 ? 4 : 2;
    re += c * f * Math.cos(omega * t);
    im -= c * f * Math.sin(omega * t);
  }
  return (Math.hypot(re, im) * h) / 3 / (tau / 2);
}

describe('strike filter: raised-cosine contact of duration tau', () => {
  it('equals the normalized Fourier magnitude of the contact force, checked by quadrature', () => {
    const tau = 0.002;
    for (const f of [0, 37, 120, 249.9, 250, 250.1, 400, 499.99, 500, 777, 1500, 4000]) {
      const w = 2 * Math.PI * f;
      expect(contactWeight(w, tau)).toBeCloseTo(contactWeightQuadrature(w, tau), 9);
    }
  });

  it('is 1 at DC, 1/2 at f = 1/tau, and vanishes at f = k / tau for k >= 2', () => {
    const tau = 0.001;
    expect(contactWeight(0, tau)).toBe(1);
    expect(contactWeight(2 * Math.PI * 1000, tau)).toBeCloseTo(0.5, 12);
    for (const k of [2, 3, 5]) expect(contactWeight((2 * Math.PI * k) / tau, tau)).toBeLessThan(1e-12);
  });

  it('a softer (longer) contact attenuates a high mode more than a hard one', () => {
    const w = 2 * Math.PI * 800;
    expect(contactWeight(w, 0.005)).toBeLessThan(0.01);
    expect(contactWeight(w, 0.0003)).toBeGreaterThan(0.9);
  });
});

describe('mode tuning', () => {
  it('f_n = PITCH_C sqrt(lambda_n), one constant for every drum; a disk of radius R_REF plays A2', () => {
    const f = modeFrequencies(Float64Array.from([2, 5, 8, 18]));
    expect(f[1] / f[0]).toBeCloseTo(Math.sqrt(2.5), 12);
    expect(f[3] / f[0]).toBeCloseTo(3, 12);
    expect(f[0]).toBeCloseTo(PITCH_C * Math.sqrt(2), 12);
    const j = BESSEL_ZEROS.j01;
    expect(R_REF).toBe(1);
    expect(modeFrequency((j * j) / (R_REF * R_REF))).toBeCloseTo(110, 10);
    // Unit square: f_1 = PITCH_C pi sqrt(2), about 203.2 Hz.
    expect(modeFrequency(2 * Math.PI ** 2)).toBeCloseTo((110 * Math.PI * Math.SQRT2) / j, 10);
  });

  it('sigma_n = a + b omega_n^2', () => {
    const s = modeDamping(Float64Array.from([100, 1000]), 3, 1e-6);
    expect(s[0]).toBeCloseTo(3 + 1e-6 * (2 * Math.PI * 100) ** 2, 12);
    expect(s[1]).toBeCloseTo(3 + 1e-6 * (2 * Math.PI * 1000) ** 2, 12);
  });

  it('pitchScale brings the fundamental into [55, 440] Hz and leaves in-range shapes alone', () => {
    const lambdaFor = (f1: number) => (f1 / PITCH_C) ** 2;
    for (const f1 of [55, 110, 203.2, 440]) expect(pitchScale(lambdaFor(f1))).toBe(1);
    expect(pitchScale(lambdaFor(880))).toBeCloseTo(2, 12);
    expect(pitchScale(lambdaFor(27.5))).toBeCloseTo(0.5, 12);
    for (const f1 of [5, 30, 54.9, 440.1, 1000, 1e4]) {
      const k = pitchScale(lambdaFor(f1));
      const scaled = modeFrequency(lambdaFor(f1) / (k * k));
      expect(scaled).toBeGreaterThanOrEqual(F1_MIN - 1e-9);
      expect(scaled).toBeLessThanOrEqual(F1_MAX + 1e-9);
    }
  });
});
