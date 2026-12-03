import { describe, expect, it } from 'vitest';
import { SPRINGS, springStep } from '../src/app/spring';

// Damped spring x'' = -omega^2 (x - target) - 2 zeta omega x', stepped with its exact solution.
describe('spring', () => {
  it('steps exactly: one step of 1 s equals 100 steps of 10 ms', () => {
    for (const zeta of [0.4, 1, 1.6]) {
      const a = { x: 1, v: -2 };
      springStep(a, 0, 6, zeta, 1);
      const b = { x: 1, v: -2 };
      for (let i = 0; i < 100; i++) springStep(b, 0, 6, zeta, 0.01);
      expect(Math.abs(a.x - b.x)).toBeLessThan(1e-12);
      expect(Math.abs(a.v - b.v)).toBeLessThan(1e-12);
    }
  });

  it('critically damped: no overshoot, (1 + wt) e^(-wt) from rest', () => {
    const s = { x: 1, v: 0 };
    const w = 5;
    let min = Infinity;
    for (let i = 1; i <= 400; i++) {
      springStep(s, 0, w, 1, 0.005);
      min = Math.min(min, s.x);
      const t = i * 0.005;
      expect(Math.abs(s.x - (1 + w * t) * Math.exp(-w * t))).toBeLessThan(1e-12);
    }
    expect(min).toBeGreaterThanOrEqual(0);
  });

  it('underdamped overshoot is exp(-pi zeta / sqrt(1 - zeta^2))', () => {
    const zeta = 0.5;
    const s = { x: 1, v: 0 };
    let min = Infinity;
    for (let i = 0; i < 2000; i++) {
      springStep(s, 0, 8, zeta, 0.001);
      min = Math.min(min, s.x);
    }
    const expected = Math.exp((-Math.PI * zeta) / Math.sqrt(1 - zeta * zeta));
    expect(Math.abs(-min - expected)).toBeLessThan(1e-4);
  });

  it('presets are stable and settle within their stated time', () => {
    for (const [name, p] of Object.entries(SPRINGS)) {
      const s = { x: 1, v: 0 };
      springStep(s, 0, p.omega, p.zeta, p.settleMs / 1000);
      expect(Math.abs(s.x), name).toBeLessThan(0.01);
    }
  });
});
