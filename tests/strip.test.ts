import { describe, expect, it } from 'vitest';
import { STRIP_MAX_HZ, STRIP_MIN_HZ, stripTicks, stripX } from '../src/app/stripScale';

describe('spectrum strip scale', () => {
  it('is logarithmic from 40 Hz to 2 kHz: octaves are equally spaced', () => {
    expect(stripX(STRIP_MIN_HZ)).toBe(0);
    expect(stripX(STRIP_MAX_HZ)).toBeCloseTo(1, 12);
    const d1 = stripX(220) - stripX(110);
    const d2 = stripX(880) - stripX(440);
    expect(d1).toBeCloseTo(d2, 12);
    expect(d1).toBeCloseTo(Math.log(2) / Math.log(STRIP_MAX_HZ / STRIP_MIN_HZ), 12);
  });

  it('labels every A from A1 (55 Hz) to A6 (1760 Hz)', () => {
    expect(stripTicks().map((t) => [t.label, t.hz])).toEqual([
      ['A1', 55],
      ['A2', 110],
      ['A3', 220],
      ['A4', 440],
      ['A5', 880],
      ['A6', 1760],
    ]);
  });
});
