import { describe, expect, it } from 'vitest';
import { fft } from '../src/audio/dsp/fft';
import { mulberry32 } from '../src/spectral/rng';

describe('radix-2 FFT', () => {
  it('matches the direct DFT', () => {
    const n = 64;
    const rnd = mulberry32(1);
    const xr = Float64Array.from({ length: n }, () => rnd() - 0.5);
    const xi = Float64Array.from({ length: n }, () => rnd() - 0.5);
    const re = xr.slice();
    const im = xi.slice();
    fft(re, im);
    for (let k = 0; k < n; k++) {
      let sr = 0;
      let si = 0;
      for (let j = 0; j < n; j++) {
        const a = (-2 * Math.PI * j * k) / n;
        sr += xr[j] * Math.cos(a) - xi[j] * Math.sin(a);
        si += xr[j] * Math.sin(a) + xi[j] * Math.cos(a);
      }
      expect(re[k]).toBeCloseTo(sr, 12);
      expect(im[k]).toBeCloseTo(si, 12);
    }
  });

  it('puts a bin-centred cosine in exactly one bin pair', () => {
    const n = 1024;
    const re = Float64Array.from({ length: n }, (_, j) => Math.cos((2 * Math.PI * 37 * j) / n));
    const im = new Float64Array(n);
    fft(re, im);
    for (let k = 0; k < n; k++) {
      const mag = Math.hypot(re[k], im[k]);
      expect(mag).toBeCloseTo(k === 37 || k === n - 37 ? n / 2 : 0, 8);
    }
  });
});
