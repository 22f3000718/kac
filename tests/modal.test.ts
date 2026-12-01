import { describe, expect, it } from 'vitest';
import { contactWeight, defaultF0, modeDamping, modeFrequencies } from '../src/audio/dsp/modal';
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
  it('f_n = f0 sqrt(lambda_n / lambda_1)', () => {
    const f = modeFrequencies(Float64Array.from([2, 5, 8, 18]), 110);
    expect(f[0]).toBe(110);
    expect(f[1]).toBeCloseTo(110 * Math.sqrt(2.5), 12);
    expect(f[3]).toBeCloseTo(330, 12);
  });

  it('sigma_n = a + b omega_n^2', () => {
    const s = modeDamping(Float64Array.from([100, 1000]), 3, 1e-6);
    expect(s[0]).toBeCloseTo(3 + 1e-6 * (2 * Math.PI * 100) ** 2, 12);
    expect(s[1]).toBeCloseTo(3 + 1e-6 * (2 * Math.PI * 1000) ** 2, 12);
  });

  it('default f0: the disk is A2 = 110 Hz and other shapes are higher (Faber-Krahn); scale-free; on a semitone', () => {
    const j = BESSEL_ZEROS.j01;
    expect(defaultF0(j * j, Math.PI)).toBeCloseTo(110, 9);
    expect(defaultF0((j * j) / 9, 9 * Math.PI)).toBeCloseTo(110, 9);
    const square = defaultF0(2 * Math.PI ** 2, 1);
    expect(square).toBeGreaterThan(110);
    expect(defaultF0(2 * Math.PI ** 2 / 4, 4)).toBeCloseTo(square, 9);
    for (const la of [18.2, 19.7, 25, 35.6, 60, 500]) {
      const f = defaultF0(la, 1);
      expect(f).toBeGreaterThanOrEqual(110 - 1e-9);
      expect(f).toBeLessThanOrEqual(220 + 1e-9);
      const semis = 12 * Math.log2(f / 440);
      expect(Math.abs(semis - Math.round(semis))).toBeLessThan(1e-9);
    }
  });
});
